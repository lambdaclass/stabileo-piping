// Installation, heating and cooling history of any normalized piping network.
// The engine command reviewLoadPath carries contact and slip from step to step.
// Only quantities returned by the engine are reported. It returns no contact
// forces for this command, so none are given here. Diagnostic only, always on hold.
// Initialize the WASM module before calling. The solve is synchronous: use a worker.
import * as wasm from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

export const PROJECT_THERMAL_SCHEMA = "project-thermal/1";
export const PROJECT_THERMAL_LIMITS = Object.freeze({ maxStepsPerLeg: 32, maxCycles: 4 });

export interface ProjectThermalOptions {
  stepsPerLeg: number;
  cycles: number;
  conditionIndex: number;
}

export type ThermalLeg = "installation" | "heating" | "cooling";
export type ContactState = "open" | "stick" | "slide";

/** One bearing face. A guide or line stop can have several at the same node. */
export interface ThermalContact {
  gapId: number;
  nodeId: number;
  nodeName: string | null;
  supportKind: string;
  /** Global unit normal, positive away from the bearing face. */
  normal: Vec3;
  initialGapM: number;
}

export interface ThermalContactSample {
  gapId: number;
  /** A face without friction reports "stick" while closed. */
  state: ContactState;
  /** Clearance along the normal. Zero while closed. */
  openingM: number;
  /** Signed pipe motion along the normal relative to ground, from the unloaded line. */
  normalTravelM: number;
}

/** Yielding grounded stop, only where the project defines bilinearStops. */
export interface ThermalStopSample {
  nodeId: number;
  axis: "X" | "Y" | "Z" | "RX" | "RY" | "RZ";
  /** m or rad. */
  travel: number;
  /** kN or kN·m, support acting on the pipe, returned by the engine. */
  reactionOnPipe: number;
  slip: number;
  yielded: boolean;
}

export interface ThermalStep {
  index: number;
  /** 0 for installation, then 1 to cycles. */
  cycle: number;
  leg: ThermalLeg;
  /** 0 is the installed line and 1 the full operating condition. */
  factor: number;
  /** Largest displacement from the installed state anywhere on the line. */
  maxTravelM: number;
  travelAt: { nodeId: number | null; edgeId: number | null; positionM: Vec3 };
  closedContacts: number;
  slidingContacts: number;
  contacts: ThermalContactSample[];
  stops: ThermalStopSample[];
}

export interface ThermalEvent {
  gapId: number;
  nodeId: number;
  event: "lift" | "reseat";
  stepIndex: number;
  cycle: number;
  leg: ThermalLeg;
  /** The change happens somewhere between these two factors. */
  factorFrom: number;
  factorTo: number;
}

export interface ProjectThermalReport {
  schema: typeof PROJECT_THERMAL_SCHEMA;
  status: "hold";
  verdict: null;
  project: string;
  engine: string;
  condition: {
    index: number;
    id: string;
    name: string;
    installTemperatureC: number;
    temperatureC: number;
    pressurePa: number;
  };
  path: { command: "reviewLoadPath"; stepsPerLeg: number; cycles: number; steps: number };
  contacts: ThermalContact[];
  steps: ThermalStep[];
  /** Changes from step to step. Contacts already open at installation are in initiallyOpenGapIds. */
  events: ThermalEvent[];
  initiallyOpenGapIds: number[];
  memory: {
    /** Cold line after each cycle: motion left by slip, contact and yielded stops. */
    coldReturns: { cycle: number; stepIndex: number; residualTravelM: number; changedGapIds: number[] }[];
    /** Same factor in one cycle, different contact state while heating and cooling. */
    pathDependent: {
      cycle: number;
      factor: number;
      gapId: number;
      heating: ContactState;
      cooling: ContactState;
    }[];
  };
  warnings: string[];
  limitations: string[];
}

const LIMITATIONS = Object.freeze([
  "Diagnostic hold: no design, support, nozzle or construction approval.",
  "Supports are fixed to ground. Steel, foundation and equipment flexibility are not coupled to this history.",
  "Contact forces are not reported because the engine does not return them for this command.",
  "Contact travel is along the bearing normal only. Horizontal travel at each support is not returned. The line maximum is.",
  "The factor scales the thermal strain and any prescribed operating movement together. There is no time, thermal gradient, stratification or line-by-line start-up.",
  "Installation is one step from an unstressed line to its sustained load. Lifting, fit-up, welding, filling and hydrotest are not modelled.",
  "Pressure is not ramped and its elongation is off. Elastic properties stay at the condition values.",
  "Linear beam geometry and small displacements. Contact stiffness is a numerical penalty, not a measured support stiffness.",
  "Lift, reseat and slip depend on the step size. Repeat with more steps per leg before relying on them.",
  "A converged history is not proof that the friction equilibrium is unique.",
]);

const AXES = ["X", "Y", "Z", "RX", "RY", "RZ"] as const;

/** Fields used from the reviewLoadPath response. */
interface EngineHistory {
  conditionId: string;
  stepsPerLeg: number;
  cycles: number;
  warnings: string[];
  steps: {
    factor: number;
    maxShiftM: number;
    shiftNode: number | null;
    shiftEdge: number | null;
    shiftPositionM: Vec3;
    closedGaps: number;
    slidingGaps: number;
    contacts: {
      gapId: number;
      nodeId: number;
      closed: boolean;
      sliding: boolean;
      openingM: number;
      initialGapM: number;
      normal: Vec3;
      relativeM: number;
    }[];
    stops: { nodeId: number; dof: number; travel: number; reaction: number; slip: number; branch: number }[];
  }[];
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error("Thermal history: " + message);
}

/** JSON would turn a non-finite number into null and hide a bad input or result. */
function finiteJson(value: unknown, what: string): string {
  return JSON.stringify(value, (key, v) => {
    check(
      typeof v !== "number" || Number.isFinite(v),
      `${what} has a non-finite number in "${key}". Correct it and retry.`,
    );
    return v;
  });
}

/** A history needs a temperature change on at least one line of the condition. */
export function checkThermalInput(network: PipingNetwork, options: ProjectThermalOptions) {
  const { stepsPerLeg, cycles, conditionIndex } = options;
  const { maxStepsPerLeg, maxCycles } = PROJECT_THERMAL_LIMITS;
  check(
    Number.isInteger(stepsPerLeg) && stepsPerLeg >= 1 && stepsPerLeg <= maxStepsPerLeg,
    `use 1 to ${maxStepsPerLeg} whole steps per leg.`,
  );
  check(
    Number.isInteger(cycles) && cycles >= 1 && cycles <= maxCycles,
    `use 1 to ${maxCycles} whole cycles.`,
  );
  check(
    network.nodes.length > 1 && network.edges.length > 0,
    "the project has no piping. Import or draw a line first.",
  );
  check(
    network.conditions.length > 0,
    "the project has no operating condition. Add one with its temperature.",
  );
  const condition = network.conditions[conditionIndex];
  check(
    Number.isInteger(conditionIndex) && condition,
    `condition index ${conditionIndex} does not exist. Use 0 to ${network.conditions.length - 1}.`,
  );
  // The engine selects by ID, so a repeated one could solve another condition.
  check(
    network.conditions.filter((c) => c.id === condition.id).length === 1,
    `condition ID "${condition.id}" is repeated. Give each condition its own ID.`,
  );
  const install = network.installTemperatureC;
  check(
    Number.isFinite(install) && Number.isFinite(condition.temperatureC),
    "installation and operating temperatures must be finite numbers.",
  );
  const overrides = network.stressData?.cases?.[condition.id]?.edges ?? {};
  const heated = network.edges.some((e) => {
    const own = overrides[String(e.id)];
    return own?.thermalStrain != null
      ? own.thermalStrain !== 0
      : (own?.temperatureC ?? condition.temperatureC) !== install;
  });
  check(
    heated,
    `condition "${condition.id}" has no temperature change from installation (${install} °C). Set its operating temperature or choose another condition.`,
  );
  return condition;
}

/** Inputs that this history treats in a way the reader could miss. */
function inputWarnings(network: PipingNetwork, conditionId: string): string[] {
  const out: string[] = [];
  const data = network.stressData;
  const own = data?.cases?.[conditionId];
  const moved = new Set(
    network.nodes
      .filter((n) => !own?.movements?.[String(n.id)] && n.imposedDisplacementM?.some((v) => v !== 0))
      .map((n) => n.id),
  );
  for (const [id, values] of Object.entries(own?.movements ?? {}))
    if (values.some((v) => v != null && v !== 0)) moved.add(Number(id));
  if (moved.size)
    out.push(
      "Prescribed movements at " +
        [...moved].map((id) => "N" + id).join(", ") +
        " grow and return with the temperature factor.",
    );
  if (Object.keys(own?.edges ?? {}).length)
    out.push(
      "Some lines use their own pressure or temperature. The condition temperature does not describe them.",
    );
  if (Object.keys(data?.snubbers ?? {}).length) out.push("Snubbers do not act in this quasi-static history.");
  return out;
}

function solve(
  network: PipingNetwork,
  conditionId: string,
  stepsPerLeg: number,
  cycles: number,
): EngineHistory {
  const request = finiteJson(
    { command: "reviewLoadPath", network: toWasmNetwork(network), conditionId, stepsPerLeg, cycles },
    "the project",
  );
  const reply = JSON.parse(wasm.execute_command_json(request)) as {
    status?: string;
    message?: string;
    data?: EngineHistory;
  };
  if (reply.status === "ok" && reply.data) return reply.data;
  const why = reply.message ?? "the engine gave no reason.";
  const hint = /mechanism/i.test(why)
    ? " Review the supports and the connections between lines: imported files often omit anchors."
    : "";
  throw new Error(`Thermal history: condition "${conditionId}" was not solved. ${why}${hint}`);
}

export function projectThermal(network: PipingNetwork, options: ProjectThermalOptions): ProjectThermalReport {
  let engine: string;
  try {
    engine = wasm.version();
  } catch {
    throw new Error("Thermal history: initialize the WASM module before calling projectThermal.");
  }
  const condition = checkThermalInput(network, options);
  const { stepsPerLeg, cycles, conditionIndex } = options;
  const history = solve(network, condition.id, stepsPerLeg, cycles);
  const turn = 2 * stepsPerLeg;
  check(
    history.conditionId === condition.id &&
      history.stepsPerLeg === stepsPerLeg &&
      history.cycles === cycles &&
      history.steps.length === turn * cycles + 1,
    "the engine returned a different path from the one requested.",
  );

  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const contacts = history.steps[0].contacts.map((c): ThermalContact => {
    const node = nodes.get(c.nodeId);
    check(node, `contact ${c.gapId} is not at a project node.`);
    return {
      gapId: c.gapId,
      nodeId: c.nodeId,
      nodeName: node.name ?? null,
      supportKind: node.support.kind,
      normal: c.normal,
      initialGapM: c.initialGapM,
    };
  });

  const steps = history.steps.map((s, index): ThermalStep => {
    check(
      s.contacts.length === contacts.length && s.contacts.every((c, i) => c.gapId === contacts[i].gapId),
      `contact order changed at step ${index}.`,
    );
    const phase = index % turn;
    return {
      index,
      cycle: Math.ceil(index / turn),
      leg: index === 0 ? "installation" : phase > 0 && phase <= stepsPerLeg ? "heating" : "cooling",
      factor: s.factor,
      maxTravelM: s.maxShiftM,
      travelAt: { nodeId: s.shiftNode, edgeId: s.shiftEdge, positionM: s.shiftPositionM },
      closedContacts: s.closedGaps,
      slidingContacts: s.slidingGaps,
      contacts: s.contacts.map((c) => ({
        gapId: c.gapId,
        state: !c.closed ? "open" : c.sliding ? "slide" : "stick",
        openingM: c.openingM,
        normalTravelM: c.relativeM,
      })),
      stops: s.stops.map((p) => ({
        nodeId: p.nodeId,
        axis: AXES[p.dof],
        travel: p.travel,
        reactionOnPipe: p.reaction,
        slip: p.slip,
        yielded: p.branch !== 0,
      })),
    };
  });

  const isOpen = (step: number, i: number) => steps[step].contacts[i].state === "open";
  const events: ThermalEvent[] = [];
  for (const s of steps.slice(1))
    contacts.forEach((c, i) => {
      if (isOpen(s.index - 1, i) === isOpen(s.index, i)) return;
      events.push({
        gapId: c.gapId,
        nodeId: c.nodeId,
        event: isOpen(s.index, i) ? "lift" : "reseat",
        stepIndex: s.index,
        cycle: s.cycle,
        leg: s.leg,
        factorFrom: steps[s.index - 1].factor,
        factorTo: s.factor,
      });
    });

  const memory: ProjectThermalReport["memory"] = { coldReturns: [], pathDependent: [] };
  for (let cycle = 1; cycle <= cycles; cycle++) {
    const cold = steps[cycle * turn];
    memory.coldReturns.push({
      cycle,
      stepIndex: cold.index,
      residualTravelM: cold.maxTravelM,
      changedGapIds: contacts.filter((_, i) => isOpen(0, i) !== isOpen(cold.index, i)).map((c) => c.gapId),
    });
    for (let k = 1; k < stepsPerLeg; k++) {
      const up = steps[(cycle - 1) * turn + k],
        down = steps[cycle * turn - k];
      contacts.forEach((c, i) => {
        const heating = up.contacts[i].state,
          cooling = down.contacts[i].state;
        if (heating !== cooling)
          memory.pathDependent.push({ cycle, factor: up.factor, gapId: c.gapId, heating, cooling });
      });
    }
  }

  const warnings = [...inputWarnings(network, condition.id), ...history.warnings];
  if (!contacts.length)
    warnings.push("This model has no contact supports. The history has no lift, reseat or friction slip.");
  const report: ProjectThermalReport = {
    schema: PROJECT_THERMAL_SCHEMA,
    status: "hold",
    verdict: null,
    project: network.name,
    engine,
    condition: {
      index: conditionIndex,
      id: condition.id,
      name: condition.name,
      installTemperatureC: network.installTemperatureC,
      temperatureC: condition.temperatureC,
      pressurePa: condition.pressurePa,
    },
    path: { command: "reviewLoadPath", stepsPerLeg, cycles, steps: steps.length },
    contacts,
    steps,
    events,
    initiallyOpenGapIds: contacts.filter((_, i) => isOpen(0, i)).map((c) => c.gapId),
    memory,
    warnings: [...new Set(warnings)],
    limitations: [...LIMITATIONS],
  };
  // The same plain value a saved JSON file or a worker message gives.
  return JSON.parse(finiteJson(report, "the engine result")) as ProjectThermalReport;
}

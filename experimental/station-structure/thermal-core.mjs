import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";

export const THERMAL_PATH_SCHEMA = "hx201-thermal-path/1";
export const THERMAL_PATH_LIMITS = Object.freeze({
  forceKn: 1e-4, // total force at each step against the independent sheet
  momentKnm: 1e-3, // total moment about the plant origin
  frictionKn: 1e-6, // Coulomb excess at any bearing
  sensorKn: 1e-3, // normal force change caused by the sensors
  sensorOpeningM: 1e-8,
});
export const LIMITATIONS = Object.freeze([
  "Synthetic station. Diagnostic hold: no design, support, nozzle or construction approval.",
  "Installation is one step from an unstressed line to full weight with contents. Lift, fit-up, welding, filling and hydrotest sequences are not modelled.",
  "Heating and cooling scale the thermal strain uniformly over the whole line. There is no time, thermal gradient, stratification or line-by-line start-up.",
  "Pressure is not ramped and its elongation is off. Elastic properties stay at the condition values used by the engine at every step.",
  "Linear beam geometry and small displacements. Contact stiffness is a numerical penalty, not a measured support stiffness.",
  "Seats are fixed. Steel flexibility and seat motion are not coupled to this history.",
  "While a seat is open its friction reference follows the pipe. After reseating, friction depends on the step size.",
  "Rest forces are rebuilt from engine motion. The engine does not return them for this command.",
  "The search for other friction equilibria can stop early. A converged history is not proof of uniqueness.",
]);

const SUPPORTS = 27;
const RIGID = 1e9; // kN or kN·m: the sensor stop never yields
const SOFT = 1e-6; // kN/m: carries less than 1e-7 kN at the travels of this line
const PROBE = 1000;
const SEATING = 20; // kN
const ACTIVE = 1e-6;
const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const maxAbs = (v) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

export function command(request) {
  const r = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  if (r.status !== "ok") throw Error(r.message ?? "Engine command failed.");
  return r.data;
}

/**
 * Same pipe with sensors. Each anchor becomes a six-axis rigid stop, whose
 * reaction the engine reports. Each rest gets a coincident node, linked in
 * translation, with negligible X and Y springs that report the pipe travel.
 */
function instrument(network, stops = true) {
  const net = structuredClone(network);
  const fixed = (net.stressData.fixedDofs = { ...net.stressData.fixedDofs });
  const bilinear = {};
  const links = [];
  const flexible = (k) => ({ kind: "flexible", k_trans_kn_m: k, k_rot_knm_rad: [0, 0, 0] });
  for (const n of [...net.nodes]) {
    if (n.support.kind === "anchor") {
      n.support = flexible([0, 0, 0]);
      fixed[n.id] = Array(6).fill(true);
      bilinear[n.id] = [0, 1, 2, 3, 4, 5].map((dof) => ({ dof, yieldLoad: RIGID, secondStiffness: 0 }));
    } else if (["rest", "guide"].includes(n.support.kind)) {
      const id = PROBE + n.id;
      net.nodes.push({ ...structuredClone(n), id, name: "PROBE-" + n.id, support: flexible([SOFT, SOFT, 0]) });
      fixed[id] = [false, false, false, true, true, true];
      links.push({ a: n.id, b: id, dofs: [true, true, true, false, false, false] });
      bilinear[id] = [0, 1].map((dof) => ({ dof, yieldLoad: RIGID, secondStiffness: SOFT }));
    }
  }
  net.stressData.nodeLinks = links;
  if (stops) net.stressData.bilinearStops = bilinear;
  return net;
}

/**
 * Contact stiffness by gap (kN/m), from a cold pressure cycle that reports force
 * and motion. A downward load at every rest closes seats that weight leaves open.
 * It exists only in this calibration. The stiffness depends on the pipe geometry.
 */
function contactStiffness(network) {
  const net = structuredClone(network);
  const cold = { ...net.conditions[0], temperatureC: net.installTemperatureC };
  net.conditions = [{ ...cold, id: "A", pressurePa: 0 }, { ...cold, id: "B", pressurePa: 1000 }];
  const loads = Object.fromEntries(net.nodes.filter((n) => ["rest", "guide"].includes(n.support.kind)).map((n) => [n.id, [0, 0, -SEATING, 0, 0, 0]]));
  net.stressData.cases = { A: { loads }, B: { loads } };
  const r = command({ command: "reviewPressureCycle", network: net, fromCondition: "A", toCondition: "B", stepsPerLeg: 2, cycles: 1 });
  const k = new Map();
  for (const c of r.steps[0].contacts) {
    const travel = c.relativeM.reduce((s, v, i) => s + v * c.normal[i], 0);
    if (c.state !== "open") k.set(c.gapId, -c.normalKn / travel);
  }
  return k;
}

/** Actions of the pipe on all supports at every step, plus the checks of each one. */
function recover(history, supports, stiffness, reference) {
  const offset = new Map();
  const bearingK = new Map();
  for (const c of history.steps[0].contacts)
    if (c.normal[2] === 1) bearingK.set(c.nodeId, stiffness.get(c.gapId));
  let forceKn = 0, momentKnm = 0, frictionExcessKn = 0;
  const steps = history.steps.map((step, index) => {
    const stop = new Map(step.stops.map((s) => [s.nodeId + ":" + s.dof, s]));
    const at = (node, dof) => {
      const s = stop.get(node + ":" + dof);
      if (!s || s.branch !== 0 || s.slip !== 0) throw Error("Sensor at N" + node + " is missing or yielded.");
      return s;
    };
    const rows = supports.map(({ node, type, mu }) => {
      if (type === "anchor")
        return { node, state: "anchor", actionKn: [0, 1, 2, 3, 4, 5].map((d) => -at(node, d).reaction) };
      const gaps = step.contacts.filter((c) => c.nodeId === node);
      const bearing = gaps.find((c) => c.normal[2] === 1);
      const k = bearingK.get(node);
      if (!bearing || gaps.length !== (type === "guide" ? 3 : 1) || !(k > 0)) throw Error("Unreviewed contact at N" + node + ".");
      const travelM = [0, 1].map((d) => at(PROBE + node, d).travel);
      const normalKn = bearing.closed ? -k * bearing.relativeM : 0;
      if (normalKn < -ACTIVE) throw Error("Tension at N" + node + ".");
      // Coulomb slider, as in the engine: tangential stiffness mu*k, the
      // reference moves only while sliding or open.
      let state = "open", on = [0, 0];
      if (!bearing.closed) offset.set(node, travelM);
      else {
        const start = offset.get(node) ?? [0, 0];
        const trial = sub(travelM, start).map((v) => mu * k * v);
        const size = Math.hypot(...trial);
        const limit = mu * normalKn;
        state = bearing.sliding ? "slide" : "stick";
        on = trial;
        if (state === "slide") {
          on = trial.map((v) => (v * limit) / size);
          offset.set(node, travelM.map((v, i) => v - on[i] / (mu * k)));
          frictionExcessKn = Math.max(frictionExcessKn, limit - size);
        } else frictionExcessKn = Math.max(frictionExcessKn, size - limit);
      }
      let guideYKn = 0;
      for (const g of gaps)
        if (g !== bearing && g.closed) guideYKn += k * (g.relativeM + g.initialGapM) * g.normal[1];
      return {
        node, state,
        actionKn: [on[0], on[1] + guideYKn, -normalKn, 0, 0, 0],
        frictionKn: on,
        ...(type === "guide" ? { guideYKn } : {}),
        openingM: bearing.openingM,
        travelM,
      };
    });
    const total = wrench(rows, supports);
    const residual = sub(total, reference);
    forceKn = Math.max(forceKn, maxAbs(residual.slice(0, 3)));
    momentKnm = Math.max(momentKnm, maxAbs(residual.slice(3)));
    const phase = index % (2 * history.stepsPerLeg);
    return {
      index,
      cycle: index === 0 ? 0 : Math.ceil(index / (2 * history.stepsPerLeg)),
      leg: index === 0 ? "installation" : phase > 0 && phase <= history.stepsPerLeg ? "heating" : "cooling",
      factor: step.factor,
      maxShiftM: step.maxShiftM,
      residual,
      supports: rows,
    };
  });
  return { steps, closure: { forceKn, momentKnm, frictionExcessKn } };
}

/** Sum of support actions about the plant origin, at the original positions. */
function wrench(rows, supports) {
  return rows.reduce((sum, r, i) => {
    const [x, y, z] = supports[i].positionM;
    const [fx, fy, fz, mx, my, mz] = r.actionKn;
    return add(sum, [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx]);
  }, Array(6).fill(0));
}

const force = (row) => row.actionKn.slice(0, 3);
/** Force change at each support between two states, largest first. */
function changes(a, b) {
  return a
    .map((r, i) => ({ node: r.node, fromKn: force(r), toKn: force(b[i]), differenceKn: Math.hypot(...sub(force(b[i]), force(r))) }))
    .sort((p, q) => q.differenceKn - p.differenceKn);
}
const largest = (a, b) => changes(a, b)[0].differenceKn;

/** Same value a reader gets from the JSON file. JSON would turn a non-finite number into null. */
const plainJson = (value) =>
  JSON.parse(JSON.stringify(value, (key, v) => {
    check(typeof v !== "number" || Number.isFinite(v), "non-finite " + key + ".");
    return v;
  }));

function check(ok, message) {
  if (!ok) throw Error("Thermal path: " + message);
}

export async function thermalPath(source, run, { stepsPerLeg = 8, cycles = 2 } = {}) {
  check(Number.isInteger(stepsPerLeg) && stepsPerLeg >= 4 && stepsPerLeg <= 32 && stepsPerLeg % 2 === 0, "use an even 4 to 32 steps per leg.");
  check(Number.isInteger(cycles) && cycles >= 2 && cycles <= 4, "use 2 to 4 cycles.");
  const { network } = normalizeBundle(source);
  check(network.conditions.length === 1, "expected one operating condition.");
  check(!network.nodes.some((n) => n.imposedDisplacementM) && !Object.keys(network.stressData?.cases ?? {}).length, "unreviewed movements or loads.");
  check(!network.stressData?.bilinearStops && !network.stressData?.fixedDofs && !network.stressData?.nodeLinks, "the station already uses the sensor fields.");
  const condition = network.conditions[0];
  const plain = toWasmNetwork(network);
  const supports = network.nodes
    .filter((n) => n.support.kind !== "free")
    .map((n) => ({ node: n.id, type: n.support.kind, mu: n.support.friction ?? 0, positionM: n.position }));
  check(supports.length === SUPPORTS && supports.every((s) => s.type === "anchor" || (["rest", "guide"].includes(s.type) && s.mu > 0)), "unexpected supports.");

  // Independent one-step solves of the two end loads, from zero slip.
  const sheet = command({ command: "supportLoadSheet", network: plain, conditionIndex: 0, sheetOptions: { occasional: [] } });
  check(sheet.converged === true && !sheet.transferIssue, "the independent sheet did not converge.");
  const independent = (id) => {
    const column = sheet.cases.findIndex((c) => c.id === id && c.reference);
    return supports.map(({ node }) => ({ node, actionKn: sheet.supports.find((s) => s.nodeId === node).loads[column] }));
  };
  const ope = independent("OPE"), sus = independent("SUS");
  const reference = wrench(ope, supports);

  const sensed = instrument(plain);
  const stiffness = contactStiffness(instrument(plain, false));
  const [history, coarseHistory, original] = await Promise.all([
    run(sensed, condition.id, stepsPerLeg, cycles),
    run(sensed, condition.id, stepsPerLeg / 2, cycles),
    run(plain, condition.id, stepsPerLeg, cycles),
  ]);

  // The sensors must leave the original contact history unchanged.
  const sensor = { normalKn: 0, openingM: 0, stateChanges: 0 };
  original.steps.forEach((s, i) => s.contacts.forEach((c, j) => {
    const d = history.steps[i].contacts[j];
    check(c.gapId === d.gapId && c.nodeId === d.nodeId, "sensor contact order differs.");
    if (c.closed !== d.closed || c.sliding !== d.sliding) sensor.stateChanges++;
    if (c.closed && d.closed && c.normal[2] === 1)
      sensor.normalKn = Math.max(sensor.normalKn, stiffness.get(c.gapId) * Math.abs(c.relativeM - d.relativeM));
    sensor.openingM = Math.max(sensor.openingM, Math.abs(c.openingM - d.openingM));
  }));
  const { steps, closure } = recover(history, supports, stiffness, reference);
  const coarse = recover(coarseHistory, supports, stiffness, reference);
  const limits = THERMAL_PATH_LIMITS;
  check(sensor.stateChanges === 0 && sensor.normalKn <= limits.sensorKn && sensor.openingM <= limits.sensorOpeningM, "the sensors changed the pipe response.");
  for (const c of [closure, coarse.closure])
    check(c.forceKn <= limits.forceKn && c.momentKnm <= limits.momentKnm && c.frictionExcessKn <= limits.frictionKn, "a step does not balance or breaks the friction law.");

  const events = [];
  for (let i = 1; i < steps.length; i++)
    steps[i].supports.forEach((s, j) => {
      const was = steps[i - 1].supports[j].state;
      if ((was === "open") !== (s.state === "open"))
        events.push({ node: s.node, event: s.state === "open" ? "lift" : "reseat", step: i, cycle: steps[i].cycle, leg: steps[i].leg, factorFrom: steps[i - 1].factor, factorTo: steps[i].factor });
    });
  const leg = stepsPerLeg, turn = 2 * leg;
  const at = (i) => steps[i].supports;
  const last = steps.length - 1;
  const half = leg / 2;
  const refinement = coarse.steps.map((s, i) => largest(s.supports, at(2 * i)));
  return plainJson({
    schema: THERMAL_PATH_SCHEMA,
    status: "hold",
    synthetic: true,
    station: network.name,
    condition: { id: condition.id, installTemperatureC: network.installTemperatureC, temperatureC: condition.temperatureC, pressurePa: condition.pressurePa },
    convention: "Actions of the pipe on the support, kN and kN·m, global axes, Z up. Factor 0 is installed weight and 1 is full thermal strain.",
    path: { command: "reviewLoadPath", stepsPerLeg, cycles, steps: steps.length },
    supports,
    steps,
    events,
    memory: {
      // Installed state against the first cold return, then one more full cycle.
      firstReturn: changes(at(0), at(turn)),
      lastCycleKn: largest(at(last - turn), at(last)),
      residualShiftM: steps[turn].maxShiftM,
      // Same thermal strain, opposite directions of travel.
      halfHeating: changes(at(half), at(turn - half)),
    },
    comparison: {
      installationToSheetSusKn: largest(sus, at(0)),
      firstHotToSheetOpe: changes(ope, at(leg)),
      lastHotToSheetOpeKn: largest(ope, at(last - leg)),
    },
    refinement: { coarseStepsPerLeg: half, maxDifferenceKn: Math.max(...refinement), atHotKn: refinement[half], atFirstReturnKn: refinement[leg] },
    checks: { limits, sensor, closure, coarseClosure: coarse.closure, referenceWrench: reference },
    limitations: [...LIMITATIONS],
    warnings: [...new Set([...original.warnings, ...sheet.warnings])],
  });
}

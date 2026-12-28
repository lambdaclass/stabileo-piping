import { readModalDiagnostics } from "./surge-diagnostics.ts";
import * as wasm from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { checkSheetBasis } from "./support-transfer.ts";
import { verifySheetRates } from "./line-stop-input.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import type { PipingNetwork, SupportLoadSheet, Vec3 } from "./types.ts";

// Linear modal response-spectrum study of the pipe. Synthetic demand, no verdict.
// The caller initializes the WASM module. SI, kN and kN·m, plant axes with Z up.

const G = 9.80665; // m/s²
const DAMPING = 0.05;
const MODES = { coarse: 60, fine: 90, mass: 130 };
const MASS_TARGET = 0.9;
/** Above this frequency the assumed spectrum equals its zero-period value. */
const RIGID_HZ = 1 / 0.03;
const ZPA_G = 0.1; // same intensity as the static inertia study of the station
const PLATEAU_G = 0.25;

/** Illustrative horizontal spectrum in g. Not a site hazard or a code spectrum. */
export function demandG(periodS: number): number {
  if (!(periodS >= 0)) throw Error("Invalid period.");
  if (periodS <= 1 / RIGID_HZ) return ZPA_G;
  if (periodS < 0.1) return ZPA_G + ((PLATEAU_G - ZPA_G) * (periodS - 1 / RIGID_HZ)) / (0.1 - 1 / RIGID_HZ);
  return periodS <= 0.5 ? PLATEAU_G : (0.5 * PLATEAU_G) / periodS;
}
/** Part of the demand left after removing the rigid acceleration, in g. */
export const oscillatoryG = (periodS: number) => Math.sqrt(Math.max(0, demandG(periodS) ** 2 - ZPA_G ** 2));

// The engine interpolates linearly in period, so the curved branches are sampled closely.
const PERIODS = [
  0,
  ...Array.from({ length: 601 }, (_, i) => 1 / RIGID_HZ + (i * (1.25 - 1 / RIGID_HZ)) / 600),
  0.1,
  0.5,
  10,
]
  .sort((a, b) => a - b)
  .filter((t, i, all) => !i || t - all[i - 1] > 1e-9);

// Just above the rigid range the oscillatory part grows as a square root. Project modes can
// fall there, so its samples are even in the square root of the period.
const PROJECT_PERIODS = [
  ...PERIODS,
  ...Array.from({ length: 401 }, (_, i) => 1 / RIGID_HZ + (0.1 - 1 / RIGID_HZ) * (i / 400) ** 2),
]
  .sort((a, b) => a - b)
  .filter((t, i, all) => !i || t - all[i - 1] > 1e-9);

interface Mode {
  modeNumber: number;
  frequencyHz: number;
  periodS: number;
  omegaRadS: number;
  participationX: number;
  participationY: number;
  participationZ: number;
  massRatioX: number;
  massRatioY: number;
  massRatioZ: number;
  maxModalDispM: number;
}
interface Modal {
  modalDiagnostics?: unknown;
  modes: Mode[];
  fundamentalFrequencyHz: number;
  totalMassKg: number;
  spanMeshLimited: boolean;
  cumulativeMassRatioX: number;
  cumulativeMassRatioY: number;
  cumulativeMassRatioZ: number;
  shapeMesh?: { positionsM: Vec3[]; shapes: Vec3[][] };
  warnings: string[];
}
interface Occasional {
  verified: boolean;
  warnings: string[];
  reactions: { nodeId: number; occForceKn: Vec3; occMomentKnm: Vec3 }[];
  displacements: { nodeId: number; bendPoint?: string; positionM: Vec3; occ: { translationM: Vec3 } }[];
}
interface Spectrum {
  spectrum: { modal: Modal; baseShearKn: Vec3; modalSaG: number[] };
  occasional: Occasional;
}
type Six = [number, number, number, number, number, number];
type Axis = "X" | "Y";

const norm = (v: readonly number[]) => Math.hypot(...v);
const finite = (v: readonly number[]) => v.every(Number.isFinite);
const srss = (a: number[], b: number[]) => a.map((v, i) => Math.hypot(v, b[i]));

function run<T>(command: object): T {
  const reply = JSON.parse(wasm.execute_command_json(JSON.stringify(command)));
  if (reply.status !== "ok") {
    const why: string = reply.message ?? "Engine command failed.";
    throw Error(
      /does not support constraints/.test(why)
        ? "The spectrum solve does not cover the rigid links of this network, such as a support on a tee."
        : why,
    );
  }
  return reply.data as T;
}

/** CQC sum with one damping ratio, written separately from the engine's. */
export function cqc(values: number[], omegas: number[], damping = DAMPING): number {
  let sum = 0;
  values.forEach((a, i) =>
    values.forEach((b, j) => {
      const r = omegas[j] / omegas[i],
        d = damping * damping;
      const rho = (8 * d * (1 + r) * r ** 1.5) / ((1 - r * r) ** 2 + 4 * d * r * (1 + r) ** 2);
      sum += rho * a * b;
    }),
  );
  return Math.sqrt(Math.max(0, sum));
}

function checkSupported(net: PipingNetwork) {
  const refuse = (why: string): never => {
    throw Error("Dynamic study not available. " + why);
  };
  const data = net.stressData ?? {};
  if (net.conditions.length !== 1) refuse("It covers one operating condition.");
  if (net.edges.length > 120) refuse("The line has more than 120 runs.");
  if (
    net.nodes.some((n) => n.imposedDisplacementM || n.externalLoadKn) ||
    Object.keys(data.cases ?? {}).length
  )
    refuse("Declared loads or movements need a separate study.");
  if ([data.bilinearStops, data.snubbers, data.lineStopStiffnessKnM].some((v) => Object.keys(v ?? {}).length))
    refuse("Snubbers and stops with declared stiffness are not covered.");
  const odd = net.nodes.find((n) => !["free", "anchor", "rest", "guide"].includes(n.support.kind));
  if (odd) refuse("N" + odd.id + " has a support of kind " + odd.support.kind + ".");
  if (!net.nodes.some((n) => n.support.kind === "anchor")) refuse("The line has no anchor.");
}

interface ModeCounts {
  coarse: number;
  fine: number;
  mass: number;
}
interface Basis {
  modal: Modal;
  counts: ModeCounts;
}

function solveModes(wired: object, numModes: number): Modal {
  return run<Modal>({ command: "solveModal", network: wired, options: { numModes, dampingRatio: DAMPING } });
}

// Project limits. Time grows with the runs and with the square of the modes.
const MAX_RUNS = 300;
const PROJECT_MODES = [12, 24, 40, 60, 90, 130, 180, 260, 380, 550];
/** Beyond this count modes are added only to reach the rigid range, not for mass. */
const MASS_MODES = 180;
/** Largest difference allowed between the modal mass and the weight carried in OPE. */
const MASS_TOLERANCE = 0.01;

const refuse = (why: string): never => {
  throw Error("Dynamic study not available. " + why);
};
const filled = (v: unknown) => !!v && typeof v === "object" && Object.keys(v).length > 0;
const nodeList = (ids: (number | string)[]) =>
  ids
    .slice(0, 8)
    .map((id) => "N" + id)
    .join(", ") + (ids.length > 8 ? " and " + (ids.length - 8) + " more" : "");

/** Checks the input and returns the network with only the chosen condition. */
function projectInput(net: PipingNetwork, options: { conditionIndex: number }) {
  if (!net || ![net.nodes, net.edges, net.conditions].every(Array.isArray))
    refuse("The network is incomplete.");
  const index = options?.conditionIndex;
  if (!Number.isInteger(index) || index < 0 || index >= net.conditions.length)
    refuse("conditionIndex must select one of the " + net.conditions.length + " operating conditions.");
  if (!net.edges.length) refuse("The network has no runs.");
  if (net.edges.length > MAX_RUNS) refuse("The network has more than " + MAX_RUNS + " runs.");
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  if (nodes.size !== net.nodes.length || new Set(net.edges.map((e) => e.id)).size !== net.edges.length)
    refuse("Node or run ids repeat.");
  for (const n of net.nodes)
    if (n.position?.length !== 3 || !finite(n.position)) refuse("N" + n.id + " has no valid position.");
  for (const e of net.edges) {
    const a = nodes.get(e.from),
      b = nodes.get(e.to);
    if (!a || !b) refuse("E" + e.id + " refers to a missing node.");
    if (!(norm(a!.position.map((v, i) => v - b!.position[i])) > 0)) refuse("E" + e.id + " has no length.");
    const density = net.materials?.[e.material]?.densityKgM3;
    if (!(density > 0 && Number.isFinite(density))) refuse("E" + e.id + " has no material density.");
  }
  const contents = net.fluid?.densityKgM3;
  if (!(contents >= 0 && Number.isFinite(contents))) refuse("The fluid density is not valid.");
  if (net.nodes.every((n) => n.support.kind === "free")) refuse("The network has no supports.");

  const condition = net.conditions[index];
  if (net.conditions.filter((c) => c.id === condition.id).length !== 1)
    refuse("The condition id " + condition.id + " repeats.");
  const data = net.stressData;
  // The engine keeps stops with a yield load at their first stiffness and then withholds the result.
  if (Object.values(data?.bilinearStops ?? {}).some((v) => v?.length))
    refuse("Stops with a yield load are not covered.");
  const own = data?.cases?.[condition.id];

  const warnings: string[] = [];
  const kind = (...kinds: string[]) => net.nodes.filter((n) => kinds.includes(n.support.kind));
  const list = (found: { id: number }[], text: string) => {
    if (found.length) warnings.push(nodeList(found.map((n) => n.id)) + ": " + text);
  };
  list(
    net.nodes.filter((n) => "friction" in n.support && (n.support.friction ?? 0) > 0),
    "friction acts in OPE only. The dynamic solves have none.",
  );
  list(
    net.nodes.filter((n) => "clearanceM" in n.support && (n.support.clearanceM ?? 0) > 0),
    "clearance acts in OPE only. The dynamic solves hold the support with no gap.",
  );
  list(kind("lineStop"), "line stops hold the pipe both ways along its axis in the dynamic solves.");
  list(
    kind("spring"),
    "springs keep a constant rate. Travel limits and sway of the hanger are not represented.",
  );
  list(
    kind("flexible"),
    "flexible supports keep their linear stiffness in both directions. Any one-way action is lost.",
  );
  if (filled(data?.snubbers))
    warnings.push(
      nodeList(Object.keys(data!.snubbers!)) + ": snubbers are locked in the dynamic solves and free in OPE.",
    );
  if (filled(data?.lineStopStiffnessKnM))
    warnings.push(
      nodeList(Object.keys(data!.lineStopStiffnessKnM!)) +
        ": declared stop stiffness is not used in the dynamic solves.",
    );
  const moved = net.nodes.filter((n) => n.imposedDisplacementM?.some((v) => v !== 0)).map((n) => n.id);
  if (moved.length || filled(own?.movements))
    warnings.push("Declared support movements enter OPE only. They are not a dynamic excitation.");
  const loaded = net.nodes.some((n) => n.externalLoadKn?.some((v) => v !== 0)) || filled(own?.loads);
  if (loaded)
    warnings.push(
      "Declared loads enter OPE only. They add no mass to the dynamic solves, and the mass could not be compared with the OPE weight.",
    );
  const pumps = net.edges.filter((e) => e.kind.kind === "pump").length;
  const light = net.edges
    .filter((e) => e.kind.kind === "valve" && !((e.kind.massKg ?? 0) > 0) && !data?.inlineComponents?.[e.id])
    .map((e) => "E" + e.id);
  if (pumps)
    warnings.push(
      pumps + " pump run(s) carry pipe and contents mass only. Pump and motor mass are not included.",
    );
  if (light.length)
    warnings.push(
      "No valve mass is declared at " +
        light.slice(0, 8).join(", ") +
        (light.length > 8 ? " and " + (light.length - 8) + " more" : "") +
        ". Only pipe and contents are counted there.",
    );
  if (contents > 0)
    warnings.push(
      "Every run is taken as full of " + (net.fluid.name || "fluid") + " at " + contents + " kg/m³.",
    );
  if (net.conditions.length > 1)
    warnings.push("Only condition " + condition.id + " is studied, out of " + net.conditions.length + ".");
  if (net.edges.length > 120)
    warnings.push("The network has " + net.edges.length + " runs. The solve can take minutes.");

  const chosen: PipingNetwork = { ...net, conditions: [condition] };
  if (data?.cases) chosen.stressData = { ...data, cases: own ? { [condition.id]: own } : {} };
  return { chosen, index, warnings, loaded };
}

/** Adds modes until they cover the rigid range and the target mass, or a limit is reached. */
function projectBasis(wired: object): Basis {
  let modal: Modal | undefined,
    stopped = "";
  for (const n of PROJECT_MODES) {
    let next: Modal;
    try {
      next = solveModes(wired, n);
    } catch (e) {
      if (!modal) throw e;
      stopped = String(e);
      break;
    }
    // A finer request can pass the mesh limit of the engine or the modes that exist.
    if (next.spanMeshLimited || !next.modes.length) {
      stopped = "The mesh limit was reached at " + n + " modes.";
      break;
    }
    const full = next.modes.length < n;
    if (modal && next.modes.length <= modal.modes.length) break;
    if (next.shapeMesh?.shapes.length !== next.modes.length) {
      stopped = "The mesh is too large for " + n + " mode shapes.";
      break;
    }
    modal = next;
    const rigid = Math.max(...next.modes.map((m) => m.frequencyHz)) > RIGID_HZ;
    if (
      full ||
      (rigid && n >= MASS_MODES) ||
      (rigid && next.cumulativeMassRatioX >= MASS_TARGET && next.cumulativeMassRatioY >= MASS_TARGET)
    )
      break;
  }
  if (!modal) throw Error("No usable modal basis. " + stopped);
  const hz = modal.modes.map((m) => m.frequencyHz);
  const above = hz.findIndex((f) => f > RIGID_HZ);
  if (above < 0)
    throw Error(
      "The modes solved stop at " + Math.max(...hz).toFixed(1) + " Hz, below the rigid range. " + stopped,
    );
  // Coarse just covers the demand. Fine adds half as many modes, at least four.
  const total = hz.length;
  const coarse = Math.min(total, above + 2);
  const fine = Math.min(total, Math.max(coarse + 4, Math.ceil(1.5 * coarse)));
  return { modal, counts: { coarse, fine, mass: total } };
}

/** Synchronous, about 10 to 25 s for HX-201. Call it from a worker after `await init()`. */
export function stationDynamic(network: PipingNetwork) {
  checkSupported(network);
  return dynamicStudy(network, network, "station-dynamic/1", 0);
}

/**
 * The same study for any project network and one of its operating conditions.
 * Synchronous: call it from a worker after `await init()`. Throws on input it cannot represent.
 */
export function projectDynamic(network: PipingNetwork, options: { conditionIndex: number }) {
  const { chosen, index, warnings, loaded } = projectInput(network, options);
  return dynamicStudy(network, chosen, "project-dynamic/1", index, { warnings, loaded });
}

function dynamicStudy<F extends string>(
  network: PipingNetwork,
  solved: PipingNetwork,
  format: F,
  conditionIndex: number,
  project?: { warnings: string[]; loaded: boolean },
) {
  const wired = toWasmNetwork(solved);
  const base = { network: wired, conditionIndex: 0, options: { useNonlinearContact: false } };
  const warnings = new Set<string>(project?.warnings);
  const note = (list: string[]) => list.forEach((w) => warnings.add(w));

  // Operating contact state, only to judge the linear supports used below.
  const sheet = run<SupportLoadSheet>({
    command: "supportLoadSheet",
    network: wired,
    conditionIndex: 0,
    sheetOptions: { occasional: [] },
  });
  checkSheetBasis(sheet);
  verifySheetRates(solved, sheet);
  if (sheet.conditionId !== solved.conditions[0].id) throw Error("Wrong spectrum reference condition.");
  const ope = sheet.cases.findIndex((c) => c.id === "OPE" && c.reference);
  if (!sheet.converged || sheet.initialStiffnessOnly !== false || sheet.transferIssue || ope < 0)
    throw Error("No settled operating contact state.");
  note(sheet.warnings);

  const { modal, counts }: Basis = project
    ? projectBasis(wired)
    : { modal: solveModes(wired, MODES.mass), counts: MODES };
  // Read the selected solve, not a rejected refinement or a spectrum run.
  const modalDiagnostics = readModalDiagnostics(modal.modalDiagnostics);
  const mesh = modal.shapeMesh;
  if (
    modal.modes.length !== counts.mass ||
    modal.spanMeshLimited ||
    !mesh ||
    mesh.shapes.length !== modal.modes.length
  )
    throw Error("Incomplete modal basis.");
  if (!modal.modes.every((m) => finite([m.omegaRadS, m.maxModalDispM]) && m.omegaRadS > 0))
    throw Error("Invalid vibration mode.");
  note(modal.warnings.filter((w) => !w.startsWith("Cumulative modal mass")));
  const mass = {
    X: modal.cumulativeMassRatioX,
    Y: modal.cumulativeMassRatioY,
    Z: modal.cumulativeMassRatioZ,
  };
  if (!Object.values(mass).every((v) => v >= 0 && v <= 1 + 1e-6))
    throw Error("Modal mass exceeds the model mass.");
  const weightKn = (modal.totalMassKg * G) / 1000;
  if (!(weightKn > 0)) throw Error("The model has no mass.");
  if (project) {
    if (modal.warnings.some((w) => /zero-frequency/.test(w)))
      throw Error("Part of the network can move freely. Review its supports.");
    // The dynamic solves read one fluid density and no imported rigid-element mass. OPE reads both.
    const carried = -sheet.supports.reduce((t, s) => t + s.loads[ope][2], 0);
    if (!project.loaded && !(Math.abs(carried - weightKn) <= MASS_TOLERANCE * weightKn))
      throw Error(
        "The dynamic mass weighs " +
          weightKn.toFixed(3) +
          " kN and the supports carry " +
          carried.toFixed(3) +
          " kN in OPE. Review section fluid densities and rigid element masses.",
      );
    for (const axis of ["X", "Y"] as const)
      if (mass[axis] < MASS_TARGET)
        warnings.add(
          "The modes hold " +
            (100 * mass[axis]).toFixed(1) +
            " % of the mass along " +
            axis +
            ". The rest enters only through the static part.",
        );
  }

  const supports = sheet.supports.map((s) => ({
    node: s.nodeId,
    tag: s.tag,
    type: s.supportType,
    positionM: s.positionM,
    opeKn: s.loads[ope].slice(0, 3) as Vec3,
  }));
  const reactions = (o: Occasional, node: number): Six => {
    const r = o.reactions.find((x) => x.nodeId === node);
    const v = r ? [...r.occForceKn, ...r.occMomentKnm] : [];
    if (v.length !== 6 || !finite(v)) throw Error("N" + node + " has no usable reaction.");
    return v as Six;
  };

  // Rests, and guides and stops on runs that are not vertical, only push up on the pipe.
  // Same 0.95 limit as the engine. A node with any run off vertical counts as bearing.
  const bears = (id: number) => {
    const node = solved.nodes.find((n) => n.id === id);
    if (node?.support.kind === "rest") return true;
    if (node?.support.kind !== "guide" && node?.support.kind !== "lineStop") return false;
    return solved.edges.some((e) => {
      if (e.from !== id && e.to !== id) return false;
      const other = solved.nodes.find((n) => n.id === (e.from === id ? e.to : e.from))!;
      const d = other.position.map((v, i) => v - node.position[i]);
      return Math.abs(d[2]) <= 0.95 * norm(d);
    });
  };

  const study = (axis: Axis) => {
    const k = axis === "X" ? 0 : 1;
    const direction: Vec3 = axis === "X" ? [1, 0, 0] : [0, 1, 0];
    const flat = run<Occasional>({
      ...base,
      command: "solveOccasional",
      loadCase: { name: "Rigid " + axis, accelerationG: direction.map((v) => v * ZPA_G), nodalForcesN: [] },
    });
    const spectrum = (numModes: number) => {
      const r = run<Spectrum>({
        ...base,
        command: "solveResponseSpectrumOccasional",
        modalOptions: { numModes, dampingRatio: DAMPING },
        spectrum: {
          points: (project ? PROJECT_PERIODS : PERIODS).map((periodS) => ({
            periodS,
            saG: oscillatoryG(periodS),
          })),
          direction,
          dampingRatio: DAMPING,
          combinationRule: "cqc",
          scaleFactor: 1,
        },
      });
      const { modes, spanMeshLimited, totalMassKg } = r.spectrum.modal;
      if (spanMeshLimited || !r.occasional.verified || modes.length !== numModes)
        throw Error("Unverified spectrum result.");
      const highest = Math.max(...modes.map((m) => m.frequencyHz));
      if (!(highest > RIGID_HZ))
        throw Error("The modes solved stop at " + highest.toFixed(1) + " Hz, below the rigid range.");
      // Units and combination: base shear again from published masses, periods and demand.
      const shears = modes.map(
        (m) =>
          ((axis === "X" ? m.massRatioX : m.massRatioY) * totalMassKg * oscillatoryG(m.periodS) * G) / 1000,
      );
      const again = cqc(
        shears,
        modes.map((m) => m.omegaRadS),
      );
      // A network with no flexible mode along this axis has no oscillatory part to compare.
      const none = project && again < 1e-9 && Math.abs(r.spectrum.baseShearKn[k]) < 1e-9;
      const error = none ? 0 : Math.abs(again - r.spectrum.baseShearKn[k]) / again;
      if (!(error < 1e-3)) throw Error("Base shear does not agree with the modal masses.");
      return { r, error, diagnostics: readModalDiagnostics(r.spectrum.modal.modalDiagnostics) };
    };
    const coarse = spectrum(counts.coarse),
      fine = spectrum(counts.fine);
    if (!flat.verified) throw Error("Unverified static inertia result.");

    // Static balance: all mass times acceleration must reach the supports.
    const sum = [0, 1, 2].map((i) => supports.reduce((t, s) => t + reactions(flat, s.node)[i], 0));
    const balance = norm(sum.map((v, i) => v + direction[i] * weightKn * ZPA_G));
    if (!(balance < (project ? Math.max(1e-4, 1e-5 * weightKn * ZPA_G) : 1e-4)))
      throw Error("Static inertia does not balance the model mass.");

    // The signed modal sum must rebuild the static displacement. A duplicate, missing or
    // non-orthogonal mode of any importance breaks this. It does not use the spectrum.
    let worst = 0,
      largest = 0,
      compared = 0;
    for (const d of flat.displacements) {
      if (d.bendPoint) continue;
      const at = mesh.positionsM.findIndex((p) => norm(p.map((v, i) => v - d.positionM[i])) < 1e-7);
      if (at < 0) continue;
      const u = [0, 0, 0];
      modal.modes.forEach((m, j) => {
        const q =
          ((axis === "X" ? m.participationX : m.participationY) * m.maxModalDispM * ZPA_G * G) /
          m.omegaRadS ** 2;
        mesh.shapes[j][at].forEach((v, i) => {
          u[i] += q * v;
        });
      });
      compared++;
      worst = Math.max(worst, norm(u.map((v, i) => v - d.occ.translationM[i])));
      largest = Math.max(largest, norm(d.occ.translationM));
    }
    // Short or stiff networks can have few nodes, or none that moves. The check is then void.
    const moves = !project || largest > 1e-9;
    if (compared < (project ? 1 : 10) || (moves && !(worst <= 0.01 * largest)))
      throw Error("The modes do not rebuild the static displacement along " + axis + ".");
    if (!moves)
      warnings.add(
        "No node moves along " +
          axis +
          ", so the modes could not be compared with a static displacement. Movement between nodes is not reported.",
      );

    let change = 0;
    const rows = supports.map((s) => {
      const signed = reactions(flat, s.node);
      const modalPart = reactions(fine.r.occasional, s.node),
        before = reactions(coarse.r.occasional, s.node);
      change = Math.max(change, ...modalPart.map((v, i) => Math.abs(v - before[i])));
      const amplitude = srss(modalPart, signed) as Six;
      const oneWay = project ? bears(s.node) : s.type !== "anchor",
        bearing = Math.max(0, -s.opeKn[2]);
      return {
        node: s.node,
        /** Magnitudes without sign. Components do not peak together. */
        amplitude,
        oscillatory: modalPart,
        /** Pipe on support for inertia along the positive axis. */
        static: signed.map((v) => (v ? -v : 0)) as Six,
        forceRatio:
          norm(signed.slice(0, 3)) > 0.05 ? norm(amplitude.slice(0, 3)) / norm(signed.slice(0, 3)) : null,
        contact: !oneWay
          ? null
          : bearing < 1e-6
            ? "open in OPE"
            : amplitude[2] > bearing
              ? "may lift"
              : "stays loaded",
      };
    });
    const still = new Map(
      flat.displacements.map((d) => [d.nodeId + (d.bendPoint ?? ""), d.occ.translationM]),
    );
    const moved = fine.r.occasional.displacements.map((d) => {
      const rigid = still.get(d.nodeId + (d.bendPoint ?? ""));
      if (!rigid) throw Error("Displacements do not match.");
      return { node: d.nodeId, m: norm(srss(d.occ.translationM, rigid)), staticM: norm(rigid) };
    });
    const peak = moved.reduce((a, b) => (b.m > a.m ? b : a));
    const oscillatory = fine.r.spectrum.baseShearKn[k],
      rigid = weightKn * ZPA_G;
    return {
      axis,
      modalDiagnostics: { coarse: coarse.diagnostics, fine: fine.diagnostics },
      supports: rows,
      baseShearKn: {
        amplitude: Math.hypot(oscillatory, rigid),
        oscillatory,
        static: rigid,
        ratio: Math.hypot(oscillatory, rigid) / rigid,
      },
      peakDisplacement: { node: peak.node, m: peak.m, staticMaxM: Math.max(...moved.map((d) => d.staticM)) },
      linearContactQuestioned: rows
        .filter((r) => r.contact === "open in OPE" || r.contact === "may lift")
        .map((r) => r.node),
      checks: {
        reactionChangeKn: change,
        converged: change <= 0.01,
        baseShearRelativeError: Math.max(coarse.error, fine.error),
        staticBalanceKn: balance,
        modalStaticErrorM: worst,
        modalStaticMaxM: largest,
        comparedNodes: compared,
      },
    };
  };
  const cases = [study("X"), study("Y")];

  return {
    format,
    status: "hold" as const,
    verdict: null,
    synthetic: true as const,
    network: network.name,
    conditionId: network.conditions[conditionIndex].id,
    engine: wasm.version(),
    networkSha256: sha256Hex(new TextEncoder().encode(JSON.stringify(network))),
    units: "Plant axes, Z up. Forces in kN, moments in kN·m, displacements in m, spectrum in g.",
    demand: {
      basis: "Illustrative horizontal spectrum, one direction at a time.",
      dampingRatio: DAMPING,
      zpaG: ZPA_G,
      plateauG: PLATEAU_G,
      rigidHz: RIGID_HZ,
      points: [0, 1 / RIGID_HZ, 0.1, 0.5, 0.75, 1, 1.25, 1.5, 2].map((periodS) => ({
        periodS,
        saG: demandG(periodS),
      })),
    },
    method:
      "Amplitude = SRSS of the CQC modal response to sqrt(Sa² − ZPA²) and the static response of all the mass at ZPA.",
    modal: {
      modeCounts: counts,
      modalDiagnostics,
      totalMassKg: modal.totalMassKg,
      fundamentalHz: modal.fundamentalFrequencyHz,
      highestHz: Math.max(...modal.modes.map((m) => m.frequencyHz)),
      cumulativeMass: mass,
      target: MASS_TARGET,
      targetAxes: ["X", "Y"] as const,
      adequate: { X: mass.X >= MASS_TARGET, Y: mass.Y >= MASS_TARGET, Z: mass.Z >= MASS_TARGET },
      modes: modal.modes.map((m) => ({
        number: m.modeNumber,
        hz: m.frequencyHz,
        saG: demandG(m.periodS),
        mass: [m.massRatioX, m.massRatioY, m.massRatioZ] as Vec3,
      })),
    },
    supports,
    cases,
    limitations: [
      "The spectrum is illustrative. It is not a site hazard, a code spectrum or a load combination, and no compliance is claimed.",
      "Supports are linear in every dynamic solve. " +
        (project
          ? "Rests, guides and stops hold the pipe both ways without friction or clearance, and anchors are rigid."
          : "Rests hold the pipe up and down without friction, the guide has no clearance, and anchors are rigid.") +
        " Lift-off, impact and sliding are not represented.",
      "Seats marked open or able to lift show where the linear model is in doubt. Their amplitudes are neither upper nor lower bounds.",
      "Amplitudes have no sign and do not occur together. They cannot be added to operating loads as an equilibrium state.",
      "Splitting the demand into oscillatory and rigid parts is a modelling choice. For flexible modes it can add or cancel response between modes.",
      "Vertical excitation is not solved. X and Y are separate and are not combined.",
      "The steel, equipment and foundations do not move, so floor amplification and relative support motion are missing.",
      "Pipe stress, nozzles, supports and steel are not checked.",
    ],
    warnings: [...warnings],
  };
}
export type StationDynamic = ReturnType<typeof stationDynamic>;
export type ProjectDynamic = ReturnType<typeof projectDynamic>;

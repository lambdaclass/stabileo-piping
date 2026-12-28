import { checkStiffnessScope, checkSpringRanges } from "../../web/src/station-ranges.ts";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { rackGravity } from "../../web/src/structure-exchange-frame.ts";
import { solveSteel, splitMembers } from "../../web/src/seat-frame.ts";
import { bearingActions } from "./bearing-actions.mjs";
import { checkFeedback } from "./feedback-check.mjs";
import { iterateSeats } from "./feedback-iteration.mjs";

export const SCHEMA = "hx201-flexible-bases/1";
/** Assumed, uncoupled, two-way springs in plant axes: kN/m and kN·m/rad. */
export const ASSUMED_STIFFNESS = Object.freeze({
  pump: Object.freeze({ translationKnM: 50000, rotationKnmRad: 5000 }),
  exchanger: Object.freeze({ translationKnM: 20000, rotationKnmRad: 5000 }),
  steelBase: Object.freeze({ translationKnM: 50000, rotationKnmRad: 5000 }),
});
export const GROUPS = { pump: [4, 5, 6, 7], exchanger: [17, 46] };
const PUMP_RESTS = [4, 6]; // One-way rests with friction. The other four are anchors.
const CASES = [
  { id: "rigid", equipment: false, bases: false },
  { id: "equipment", equipment: true, bases: false },
  { id: "bases", equipment: false, bases: true },
  { id: "both", equipment: true, bases: true },
];
const LIMIT = Object.freeze({ parity: 1e-9, equilibrium: 1e-6, compatibility: 1e-5, meshM: 1e-7 });
const G = 9.80665;

const peak = (v) => Math.max(0, ...v.map(Math.abs));
const minus = (a, b) => a.map((v, i) => v - b[i]);
const xyz = (n) => [n.x, n.y, n.z];
const sum = (rows, n = 6) => rows.reduce((t, r) => t.map((v, i) => v + r[i]), Array(n).fill(0));
/** Six-component action at p, with its moment taken about the plant origin. */
const atOrigin = ([fx, fy, fz, mx, my, mz], [x, y, z]) =>
  [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx];
const kind = (node) => (GROUPS.pump.includes(node) ? "pump" : "exchanger");

/** Plain JSON data: no negative zero, and an error instead of a silent null. */
const jsonSafe = (value) => JSON.parse(JSON.stringify(value, (key, v) => {
  if (typeof v === "number" && !Number.isFinite(v)) throw Error("Non-finite result in " + key + ".");
  return v;
}));

export function checkStiffness(stiffness, factor = 1) {
  if (!Number.isFinite(factor) || factor <= 0) throw Error("The stiffness factor must be finite and positive.");
  if (Object.keys(stiffness ?? {}).sort().join() !== "exchanger,pump,steelBase")
    throw Error("Give pump, exchanger and steelBase stiffnesses.");
  return Object.fromEntries(Object.entries(stiffness).map(([name, s]) => {
    if (Object.keys(s ?? {}).sort().join() !== "rotationKnmRad,translationKnM")
      throw Error(name + " needs translationKnM and rotationKnmRad.");
    const scaled = { translationKnM: s.translationKnM * factor, rotationKnmRad: s.rotationKnmRad * factor };
    for (const v of [s.translationKnM, s.rotationKnmRad, ...Object.values(scaled)])
      if (!Number.isFinite(v) || v <= 0) throw Error(name + " stiffness must be finite and positive.");
    return [name, scaled];
  }));
}

function command(request) {
  const r = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  if (r.status !== "ok") throw Error(r.message ?? "Engine command failed.");
  return r.data;
}

/** Pipe network with moved bearings and, if given, springs at the four anchors. */
function pipeNetwork(source, motion, springs) {
  const { network } = normalizeBundle(source);
  const nodes = network.nodes.map((n) => {
    if (n.id in motion) return { ...n, imposedDisplacementM: motion[n.id] };
    if (!springs || !(GROUPS.pump.includes(n.id) || GROUPS.exchanger.includes(n.id))) return n;
    if (n.support.kind !== "anchor") throw Error("N" + n.id + " is not an anchor.");
    const { translationKnM: t, rotationKnmRad: r } = springs[kind(n.id)];
    return { ...n, support: { kind: "flexible", kTransKnM: [t, t, t], kRotKnmRad: [r, r, r] } };
  });
  return toWasmNetwork({ ...network, nodes });
}

function solvePipe(source, motion, springs) {
  const sheet = command({ command: "supportLoadSheet", network: pipeNetwork(source, motion, springs), conditionIndex: 0,
    sheetOptions: { occasional: [] } });
  const column = sheet.cases.findIndex((c) => c.id === "OPE" && c.reference);
  if (sheet.converged !== true || sheet.initialStiffnessOnly !== false || sheet.transferIssue || column < 0)
    throw Error("The pipe did not converge to a usable operating state.");
  const actions = {}, openings = {};
  for (const s of sheet.supports) {
    const load = s.loads[column];
    if (s.nodeId in actions || load?.length !== 6 || !load.every(Number.isFinite)) throw Error("N" + s.nodeId + " has no usable action.");
    actions[s.nodeId] = [...load];
    if (!(s.nodeId in motion)) continue;
    const { operating, operatingOpeningM } = s.verticalSeat ?? {};
    if (!["open", "closed"].includes(operating) || !Number.isFinite(operatingOpeningM) ||
        s.gaps.some((g) => g.operating?.unsettled !== false)) throw Error("N" + s.nodeId + " has no settled contact state.");
    bearingActions(s.gaps, s.nodeId, operating, load);
    openings[s.nodeId] = operating === "closed" ? 0 : operatingOpeningM;
  }
  return { actions, openings, warnings: sheet.warnings };
}

/**
 * solveSteel() for spring bases. The engine's linear equilibrium summary leaves
 * translational spring reactions out, so its equilibriumOk is false for a sound
 * solve. Every other test is kept, and steelEquilibrium() replaces that flag.
 */
function solveOnSprings(input, { maxIterations, tolerance }) {
  const linear = wasm.solve_3d(input);
  const p = JSON.parse(wasm.solve_pdelta_3d(JSON.stringify(input), maxIterations, tolerance));
  if (!p.converged || !p.isStable || !Number.isFinite(p.b2Factor)) throw Error("No stable P-Delta solution on spring bases.");
  for (const r of [linear, p.results])
    if (!r.equilibrium?.residualOk || !(r.equilibrium.relativeResidual <= 1e-6) ||
        (r.structuredDiagnostics ?? []).some((d) => d.severity === "error")) throw Error("Unresolved steel solve on spring bases.");
  if (!p.results.equilibrium.equilibriumOk) throw Error("Unresolved second-order equilibrium on spring bases.");
  return { linear, second: p.results, iterations: p.iterations, b2Factor: p.b2Factor };
}

/**
 * Same geometry, arms and weight as feedbackStation(), with optional base springs.
 * The rigid version is compared with that function before any result is used.
 */
function steelModel(station, frame, segments, spring) {
  const { scenario, seats } = station;
  const split = splitMembers(frame, seats, segments, scenario.verticalMembersLocalY);
  const fixed = !spring;
  const k = spring && { kx: spring.translationKnM, ky: spring.translationKnM, kz: spring.translationKnM,
    krx: spring.rotationKnmRad, kry: spring.rotationKnmRad, krz: spring.rotationKnmRad };
  const supports = Object.fromEntries(scenario.bases.nodes.map((nodeId, i) => [i + 1,
    { nodeId, rx: fixed, ry: fixed, rz: fixed, rrx: fixed, rry: fixed, rrz: fixed, ...k }]));
  const model = { nodes: split.nodes, elements: split.elements, sections: { ...frame.sections }, supports,
    materials: { 1: { id: 1, e: scenario.material.eMPa, nu: scenario.material.nu } } };
  const gravity = rackGravity(model, scenario.material.densityKgM3).loads; // before the weightless arms
  let node = Math.max(...Object.keys(model.nodes).map(Number)), id = Math.max(...Object.keys(model.elements).map(Number));
  const [localYx, localYy, localYz] = scenario.verticalMembersLocalY, tops = {};
  for (const s of seats) {
    const [x, y, z] = s.positionM;
    model.nodes[++node] = { id: node, x, y, z };
    model.elements[++id] = { id, type: "frame", nodeI: split.feet[s.node], nodeJ: node, materialId: 1, sectionId: 99, localYx, localYy, localYz };
    tops[s.node] = node;
  }
  model.sections[99] = { id: 99, ...Object.fromEntries(["a", "iy", "iz", "j"].map((p) => [p, scenario.seat.armStiffnessFactor * frame.sections[1][p]])) };
  return (actions) => {
    const pipe = seats.map((s) => {
      const [fx, fy, fz, mx, my, mz] = actions[s.node];
      return { type: "nodal", data: { nodeId: tops[s.node], fx, fy, fz, mx, my, mz } };
    });
    const input = { ...model, loads: [...pipe, ...gravity] };
    const out = spring ? solveOnSprings(input, scenario.secondOrder) : solveSteel(input, scenario.secondOrder, "OPE fixed bases");
    const moved = new Map(out.second.displacements.map((d) => [d.nodeId, [d.ux, d.uy, d.uz]]));
    return { ...out, motion: Object.fromEntries(seats.map((s) => [s.node, moved.get(tops[s.node])])) };
  };
}

/** Steel weight from raw outline dimensions, acting at member midpoints. */
function handWeight(frame, density) {
  return sum(Object.values(frame.elements).map((e) => {
    const { shape, b, h, tw, tf, t } = frame.preview.sections[e.sectionId];
    const area = shape === "RHS" ? b * h - (b - 2 * t) * (h - 2 * t) : 2 * b * tf + (h - 2 * tf) * tw;
    const i = xyz(frame.nodes[e.nodeI]), j = xyz(frame.nodes[e.nodeJ]);
    return atOrigin([0, 0, -(density * G) / 1000 * area * Math.hypot(...minus(j, i)), 0, 0, 0], i.map((v, a) => (v + j[a]) / 2));
  }));
}

/**
 * Steel statics from submitted actions and base reactions. With springs the
 * reactions are recomputed as -k·u, not read from the solver. Moments are
 * checked on the linear solve; the P-Delta solve is checked for force only.
 */
function steelEquilibrium(station, frame, actions, out, spring) {
  const bases = station.scenario.bases.nodes;
  const applied = sum([handWeight(frame, station.scenario.material.densityKgM3),
    ...station.seats.map((s) => atOrigin(actions[s.node], s.positionM))]);
  const read = (r) => new Map(r.reactions.map((q) => [q.nodeId, [q.fx, q.fy, q.fz, q.mx, q.my, q.mz]]));
  const reactions = (r) => {
    if (!spring) return read(r);
    const d = new Map(r.displacements.map((q) => [q.nodeId, [q.ux, q.uy, q.uz, q.rx, q.ry, q.rz]]));
    return new Map(bases.map((n) => [n, d.get(n).map((v, i) => -v * (i < 3 ? spring.translationKnM : spring.rotationKnmRad))]));
  };
  const residual = (map) => sum([applied, ...bases.map((n) => atOrigin(map.get(n), xyz(frame.nodes[n])))]);
  const first = reactions(out.linear), second = reactions(out.second);
  const linearResidual = residual(first), secondOrderForceResidual = residual(second).slice(0, 3);
  if (!(peak([...linearResidual, ...secondOrderForceResidual]) <= LIMIT.equilibrium)) throw Error("Independent steel equilibrium failed.");
  return { linearResidual, secondOrderForceResidual, reactions: bases.map((node) => ({ node, actionKn: second.get(node) })) };
}

/** One case: iterate pipe and steel to a common state, then check it. */
export async function runCase({ station, frame, source }, { id, equipment: soft, bases }, springs, progress) {
  const { baseline, seats, scenario } = station;
  const equipment = baseline.supports.filter((s) => s.role === "equipment").map((s) => s.node).sort((a, b) => a - b);
  if (equipment.join() !== [...GROUPS.pump, ...GROUPS.exchanger].join()) throw Error("Review the station equipment supports.");
  const bearings = [...seats.map((s) => s.node), ...PUMP_RESTS];
  const reference = Object.fromEntries(baseline.supports.map((s) => [s.node, s.loads.OPE]));
  const { segmentsPerFrameMember: mesh, checkSegments } = scenario.mesh;

  // This file rebuilds the steel input. Prove that the fixed version is unchanged.
  const own = steelModel(station, frame, mesh)(reference).motion, known = station.steel(reference).motion;
  const steelParityM = peak(seats.flatMap((s) => minus(own[s.node], known[s.node])));
  if (!(steelParityM <= LIMIT.parity)) throw Error("The rebuilt steel differs from the moving-support study.");

  const anchors = soft ? springs : null, base = bases ? springs.steelBase : null;
  const steel = steelModel(station, frame, mesh, base);
  const evaluate = (q) => {
    const motion = Object.fromEntries(bearings.map((n, i) => [n, q.slice(3 * i, 3 * i + 3)]));
    const pipe = solvePipe(source, motion, anchors);
    const equilibrium = checkFeedback(baseline.supports, pipe.actions,
      Object.fromEntries(seats.map((s) => [s.node, pipe.openings[s.node]])));
    const out = steel(pipe.actions);
    steelEquilibrium(station, frame, pipe.actions, out, base);
    // A pump rest sits on its own spring: base travel is action / stiffness.
    const rests = PUMP_RESTS.flatMap((n) => (soft ? pipe.actions[n].slice(0, 3).map((v) => v / springs.pump.translationKnM) : [0, 0, 0]));
    return { motion, pipe, equilibrium, out, next: [...seats.flatMap((s) => out.motion[s.node]), ...rests],
      forces: baseline.supports.flatMap((s) => pipe.actions[s.node].slice(0, 3)),
      moments: baseline.supports.flatMap((s) => pipe.actions[s.node].slice(3)) };
  };
  const { initial, final, history, replay } = iterateSeats(bearings.flatMap(() => [0, 0, 0]), evaluate,
    { progress: (row) => progress({ case: id, ...row }) });
  if (!soft && !(peak(baseline.supports.flatMap((s) => minus(initial.pipe.actions[s.node], reference[s.node]))) <= LIMIT.parity))
    throw Error("The zero-motion pipe differs from the support sheet.");

  // Spring compatibility from a separate command that reports displacements.
  const { actions } = final.pipe;
  const movement = {};
  let compatibilityKn = null;
  if (soft) {
    const stress = command({ command: "solveStress", network: pipeNetwork(source, final.motion, anchors), options: {} });
    const errors = [...GROUPS.pump, ...GROUPS.exchanger].flatMap((n) => {
      if (PUMP_RESTS.includes(n)) {
        movement[n] = [...final.motion[n], 0, 0, 0];
        return final.motion[n].map((v, i) => v * springs.pump.translationKnM - actions[n][i]);
      }
      const rows = stress.displacements.filter((d) => d.nodeId === n && !d.bendPoint);
      if (rows.length !== 1) throw Error("N" + n + " has no single displacement.");
      const k = springs[kind(n)];
      movement[n] = [...rows[0].ope.translationM, ...rows[0].ope.rotationRad];
      return movement[n].map((v, i) => v * (i < 3 ? k.translationKnM : k.rotationKnmRad) - actions[n][i]);
    });
    compatibilityKn = peak(errors);
    if (!(compatibilityKn <= LIMIT.compatibility)) throw Error("Equipment spring compatibility failed: " + compatibilityKn);
  }
  const { reactions, ...statics } = steelEquilibrium(station, frame, actions, final.out, base);
  const fine = steelModel(station, frame, checkSegments, base)(actions);
  const refinedMeshM = peak(seats.flatMap((s) => minus(fine.motion[s.node], final.out.motion[s.node])));
  if (!(refinedMeshM <= LIMIT.meshM)) throw Error("Seat movement depends on the steel mesh.");
  return {
    id, flexibleEquipment: soft, flexibleSteelBases: bases,
    convergence: { iterations: history.length, ...replay },
    checks: {
      pipeForceResidualKn: final.equilibrium.forceResidualKn, pipeMomentResidualKnm: final.equilibrium.momentResidualKnm,
      steelLinearResidual: statics.linearResidual, steelSecondOrderForceResidualKn: statics.secondOrderForceResidual,
      equipmentCompatibility: compatibilityKn, refinedMeshM, steelParityM,
    },
    supports: baseline.supports.map(({ node, role, basis }) => ({ node, role, basis, actionKn: actions[node],
      movementM: (final.motion[node] ?? movement[node] ?? [0, 0, 0]).slice(0, 3),
      rotationRad: movement[node]?.slice(3) ?? null, openingM: final.pipe.openings[node] ?? null })),
    openNodes: bearings.filter((n) => final.pipe.openings[n] > 1e-9).sort((a, b) => a - b),
    steelBases: reactions,
    upliftBases: reactions.filter((r) => r.actionKn[2] < -1e-6).map((r) => r.node),
    b2Factor: final.out.b2Factor,
    warnings: [...new Set([...initial.pipe.warnings, ...final.pipe.warnings, ...(final.out.second.warnings ?? [])])],
  };
}

/**
 * @param stiffness assumed springs, same shape as ASSUMED_STIFFNESS
 * @param factor one multiplier on every spring, for a sensitivity run
 * @param cases flexible cases to solve; the rigid reference always runs
 * @returns JSON-safe summary; docs/STATION_FLEXIBLE_BASES.md describes the schema
 */
export async function flexibleBases(feedbackStation, startCase, { evidence, stiffness = ASSUMED_STIFFNESS, factor = 1, cases = ["equipment", "bases", "both"], progress = () => {} } = {}) {
  if (evidence && (factor !== 1 || stiffness !== ASSUMED_STIFFNESS)) throw Error("Use the fitted stiffness without overrides.");
  const station = await feedbackStation();
  const {baseline,scenario,frameSha256} = station;
  if(evidence)checkStiffnessScope(evidence, scenario.sources);
  const springs = checkStiffness(evidence?.stiffness ?? stiffness, factor);
  if (!Array.isArray(cases) || !cases.length || new Set(cases).size !== cases.length ||
      cases.some((id) => id === "rigid" || !CASES.some((c) => c.id === id))) throw Error("Choose from equipment, bases and both.");
  const studies = CASES.filter((c) => c.id === "rigid" || cases.includes(c.id));
  const results = await Promise.all(studies.map((c) => startCase(c, springs, progress)));
  const extrapolations = evidence ? checkSpringRanges(evidence, results) : [];
  const [rigid] = results;
  const totals = (r) => Object.fromEntries(Object.entries({
    pump: (s) => GROUPS.pump.includes(s.node), exchanger: (s) => GROUPS.exchanger.includes(s.node),
    header: (s) => s.role === "ambiguous", steel: (s) => s.role === "steel",
  }).map(([name, own]) => [name, sum(r.supports.filter(own).map((s) => s.actionKn.slice(0, 3)), 3)]));
  const before = totals(rigid);
  const comparison = results.slice(1).map((r) => {
    const after = totals(r);
    const supports = r.supports.map((s, i) => ({ node: s.node, changeKn: minus(s.actionKn, rigid.supports[i].actionKn) }));
    const largest = (from, to) => supports.map((s) => ({ node: s.node, value: peak(s.changeKn.slice(from, to)) }))
      .reduce((a, b) => (b.value > a.value ? b : a));
    return { id: r.id, against: "rigid", supports,
      groupChangeKn: Object.fromEntries(Object.keys(before).map((g) => [g, minus(after[g], before[g])])),
      largestForceChange: largest(0, 3), largestMomentChange: largest(3, 6),
      opened: r.openNodes.filter((n) => !rigid.openNodes.includes(n)), closed: rigid.openNodes.filter((n) => !r.openNodes.includes(n)) };
  });
  return jsonSafe({
    schema: SCHEMA, status: "hold", verdict: null, synthetic: true, caseId: "OPE", conditionId: baseline.condition,
    engine: baseline.engine, frameSha256, sources: scenario.sources,
    units: { force: "kN", moment: "kN·m", movement: "m", rotation: "rad", axes: "plant", actions: "pipe on support; bases: ground on steel" },
    ...(evidence ? {evidence, extrapolations} : {}),
    stiffness: { basis: evidence?.basis ?? "assumed", factor, applied: springs, model: "uncoupled two-way linear springs; pump rests keep one-way contact and friction" },
    limits: LIMIT, groupTotalsKn: Object.fromEntries(results.map((r) => [r.id, totals(r)])),
    cases: results, comparison,
    warnings: [...new Set([
      ...(extrapolations.length ? ["Action outside the evidence range. Treat the affected spring response as extrapolated."] : []),
      ...(evidence ? evidence.warnings : ["All stiffnesses are invented. No vendor, anchor, soil or foundation data supports them, and they do not bound the real values."]),
      "Each equipment connection has its own spring. The pipe model's stiffened pump element links N4 to N5 and N6 to N7. Nothing links the two exchanger connections, so its shell and common base are not represented.",
      "Steel base springs act in tension and compression. Base uplift, anchor capacity and soil contact are not modelled.",
      "N1 remains rigid. Equipment weight, thermal growth and nozzle capacity are not included.",
      "Only one static operating state is solved. It does not establish uniqueness, sliding history or an expansion range.",
      ...baseline.pipeWarnings, ...results.flatMap((r) => r.warnings),
    ])],
    holds: baseline.holds,
  });
}

// Synthetic steel scenario for HX-201. Read-only diagnostic, never an approval.
// Usage: node experimental/station-structure/scenario.mjs [--json]
// Every invented value lives in hx201-steel.scenario.json. The source fixture
// and the baseline assessment keep their missing data and their holds.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { rackGravity } from "../../web/src/structure-exchange-frame.ts";
import { assess, readFrame, stationFrame, stationSources } from "./assess.mjs"; // also starts the engine

const file = (p) => new URL(p, import.meta.url);
export const steelScenario = () => JSON.parse(readFileSync(file("./hx201-steel.scenario.json"), "utf8"));

const CASES = ["OPE", "SUS"];
const G = 9.80665;
// Absolute limit on every independent force (kN) and moment (kN·m) residual.
export const EQUILIBRIUM_TOL = 1e-6;
const MAX_RELATIVE_RESIDUAL = 1e-6;
const AXES = ["x", "y", "z"];
const xyz = (n) => AXES.map((k) => n[k]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const total = (list) => list.reduce(add, [0, 0, 0, 0, 0, 0]);
const peak = (list) => list.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
/** Six-component action at p, with its moment taken about c. */
const about = (f, p, c) => [...f.slice(0, 3), ...cross(p.map((v, i) => v - c[i]), f).map((m, i) => m + f[i + 3])];
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function checkInput(s) {
  const bad = (what) => { throw Error("Invalid steel scenario: " + what + "."); };
  if (s.format !== "station-steel-scenario-input/1" || s.synthetic !== true) bad("format");
  const { model, eMPa, nu, densityKgM3, yieldMPa } = s.material;
  if (model !== "linear elastic" || !(Number.isFinite(eMPa) && eMPa > 0) || !(Number.isFinite(nu) && nu > -1 && nu < 0.5) || !(Number.isFinite(densityKgM3) && densityKgM3 > 0)) bad("material");
  if (yieldMPa !== null) bad("this solve makes no strength check, so leave the yield strength null");
  if (s.bases.restraint !== "fixed3d" || new Set(s.bases.nodes).size !== s.bases.nodes.length) bad("bases");
  const { segmentsPerFrameMember: n, checkSegments: c } = s.mesh;
  if (![n, c].every((v) => Number.isInteger(v) && v >= 1 && v <= 32) || c <= n) bad("mesh");
  const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  const y = s.verticalMembersLocalY;
  if (!vector(y) || y[2] !== 0 || Math.abs(Math.hypot(...y) - 1) > 1e-9) bad("vertical member local Y");
  const { armStiffnessFactor: k, offsetM } = s.seat;
  if (s.seat.model !== "weightless stiff arm" || !Number.isFinite(k) || k < 1 || k > 1e4 || !vector(offsetM)) bad("seat");
  const { maxIterations, tolerance } = s.secondOrder;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 1000 ||
      !Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 1e-8) bad("second-order settings");
  if (Object.keys(s.sources ?? {}).length !== Object.keys(stationSources).length) bad("sources");
  for (const [name, path] of Object.entries(stationSources)) {
    if (s.sources[name]?.path !== path) bad("source " + name);
    if (createHash("sha256").update(readFileSync(file("../../" + path))).digest("hex") !== s.sources[name].sha256)
      throw Error(path + " changed since this scenario was written. Review the scenario before updating its hash.");
  }
}

function describeAssumptions(s, seatCount) {
  const { eMPa, nu, densityKgM3 } = s.material;
  const offset = s.seat.offsetM.map((v) => v * 1000).join(", ");
  return [
    { id: "material", text: `All members use linear elastic steel with E ${eMPa} MPa, Poisson's ratio ${nu} and density ${densityKgM3} kg/m³. No grade or yield strength is declared, so no strength check is possible.` },
    { id: "bases", text: `The ${s.bases.nodes.length} lowest steel nodes are fully fixed in translation and rotation on rigid ground. No base plate, anchor or foundation is modelled.` },
    { id: "joints", text: "Frame members are rigidly joined at shared nodes. Truss members carry axial force only. X braces do not connect where they cross." },
    { id: "orientation", text: `Vertical members use local Y [${s.verticalMembersLocalY.join(", ")}] in plant coordinates. Beam depth is vertical.` },
    { id: "seats", text: `The ${seatCount} matched pipe actions act at the pipe centre, offset [${offset}] mm from the beam axes. Weightless arms rigidly joined to the beams use the H column section properties multiplied by ${s.seat.armStiffnessFactor}. No shoe exists in the source.` },
    { id: "section-theory", text: "Gross sections omit shear deformation, restrained warping, local buckling, imperfections and residual stress." },
    { id: "actions", text: "Steel self-weight and frozen OPE or SUS pipe totals are applied unfactored, one case at a time. Steel movement does not change the pipe actions." },
    { id: "solver", text: `Frame members use ${s.mesh.segmentsPerFrameMember} divisions and ${s.mesh.checkSegments} for the mesh check, with additional splits at seats. P-Delta uses tolerance ${s.secondOrder.tolerance} and up to ${s.secondOrder.maxIterations} iterations.` },
  ];
}

/**
 * Split every frame member at its pipe seat and into equal lengths. Truss
 * members stay whole: a node inside one would be a mechanism.
 */
export function splitMembers(frame, seats, segments, localY) {
  const nodes = structuredClone(frame.nodes), elements = {}, feet = {}, origin = {};
  let node = Math.max(...Object.keys(nodes).map(Number)), id = Math.max(...Object.keys(frame.elements).map(Number));
  for (const e of Object.values(frame.elements)) {
    const a = xyz(frame.nodes[e.nodeI]), b = xyz(frame.nodes[e.nodeJ]);
    const mine = seats.filter((s) => s.member === e.id);
    if (e.type !== "frame" && mine.length) throw Error("M" + e.id + " is a truss member and cannot carry a pipe seat.");
    const cuts = mine.map((s) => ({ t: s.fraction, seat: s.node }));
    if (e.type === "frame") for (let k = 1; k < segments; k++)
      if (!cuts.some((c) => Math.abs(c.t - k / segments) < 1e-9)) cuts.push({ t: k / segments });
    cuts.sort((p, q) => p.t - q.t);
    const vertical = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9;
    const axis = vertical ? { localYx: localY[0], localYy: localY[1], localYz: localY[2] } : {};
    let left = e.nodeI, span = e.id;
    for (const { t, seat } of cuts) {
      const [x, y, z] = a.map((v, i) => v + t * (b[i] - v));
      nodes[++node] = { id: node, x, y, z };
      if (seat !== undefined) feet[seat] = node;
      elements[span] = { ...e, ...axis, id: span, nodeI: left, nodeJ: node };
      origin[span] = e.id;
      left = node;
      span = ++id;
    }
    elements[span] = { ...e, ...axis, id: span, nodeI: left, nodeJ: e.nodeJ };
    origin[span] = e.id;
  }
  return { nodes, elements, feet, origin };
}

/** Linear and P-Delta solve. Any unresolved result rejects the scenario. */
export function solveSteel(input, { maxIterations, tolerance }, name) {
  const fail = (why) => { throw Error(name + ": " + why + " Result rejected."); };
  const sound = (r, order) => {
    const q = r.equilibrium;
    if (!q?.residualOk || !q.equilibriumOk || !(q.relativeResidual <= MAX_RELATIVE_RESIDUAL)) fail("unresolved " + order + " equilibrium.");
    if ((r.structuredDiagnostics ?? []).some((d) => d.severity === "error")) fail(order + " solver error.");
  };
  const linear = wasm.solve_3d(input);
  sound(linear, "linear");
  const p = JSON.parse(wasm.solve_pdelta_3d(JSON.stringify(input), maxIterations, tolerance));
  if (!p.converged || !p.isStable || !Number.isFinite(p.b2Factor)) fail("no stable P-Delta solution.");
  sound(p.results, "second-order");
  return { linear, second: p.results, iterations: p.iterations, b2Factor: p.b2Factor };
}

/** Lowest elastic load factor on all applied loads together. */
export function lowestFactor(input) {
  const r = JSON.parse(wasm.solve_buckling_3d(JSON.stringify(input), 1));
  const factor = r.modes[0]?.loadFactor;
  if (!(Number.isFinite(factor) && factor > 0) || (r.structuredDiagnostics ?? []).some((d) => d.severity === "error" || d.code === "BU-UNRESOLVED-MODE"))
    throw Error("Unresolved elastic buckling factor.");
  return factor;
}

// Second weight calculation, from the raw outline dimensions instead of the
// engine's section areas and the self-weight helper.
function handArea({ shape, b, h, tw, tf, t }) {
  return shape === "RHS" ? b * h - (b - 2 * t) * (h - 2 * t) : 2 * b * tf + (h - 2 * tf) * tw;
}
function handWeight(frame, members, density, centre) {
  return total(members.map((id) => {
    const e = frame.elements[id], a = xyz(frame.nodes[e.nodeI]), b = xyz(frame.nodes[e.nodeJ]);
    const w = density * G / 1000 * handArea(frame.preview.sections[e.sectionId]) * Math.hypot(...a.map((v, i) => b[i] - v));
    return about([0, 0, -w, 0, 0, 0], a.map((v, i) => (v + b[i]) / 2), centre);
  }));
}

export async function runScenario(scenario = steelScenario()) {
  checkInput(scenario);
  const { material, bases, mesh, secondOrder, seat } = scenario;
  const baseline = await assess({ densityKgM3: material.densityKgM3 });
  const frame = readFrame(stationFrame());
  const candidates = baseline.components.flatMap((c) => c.candidateBases).sort((a, b) => a - b);
  if (!same([...bases.nodes].sort((a, b) => a - b), candidates)) throw Error("The scenario must fix exactly the " + candidates.length + " candidate base nodes.");
  const seats = baseline.supports.filter((s) => s.role === "steel");
  const held = baseline.supports.filter((s) => s.role !== "steel");
  for (const s of seats)
    if (s.offsetM.some((v, i) => Math.abs(v - seat.offsetM[i]) > 1e-9)) throw Error("N" + s.node + " does not sit at the declared seat offset.");

  const supports = Object.fromEntries(bases.nodes.map((nodeId, i) => [i + 1, { nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true }]));
  const force = (nodeId, [fx, fy, fz, mx, my, mz]) => ({ type: "nodal", data: { nodeId, fx, fy, fz, mx, my, mz } });
  // The arm keeps each pipe force at its own height, so its tipping effect
  // enters the second-order and buckling results. The version without arms
  // moves force and moment to the beam axis and is only a check.
  function build(id, segments, { arms = true } = {}) {
    const split = splitMembers(frame, seats, segments, scenario.verticalMembersLocalY);
    const model = { nodes: split.nodes, elements: split.elements, sections: { ...frame.sections }, supports,
      materials: { 1: { id: 1, e: material.eMPa, nu: material.nu } } };
    // Gravity first, so the seat arms below stay weightless.
    const gravity = rackGravity(model, material.densityKgM3).loads;
    const armIds = new Set();
    const pipes = seats.map((s) => {
      const foot = split.feet[s.node];
      if (!arms) return force(foot, about(s.loads[id], s.positionM, s.footM));
      const top = Math.max(...Object.keys(model.nodes).map(Number)) + 1, arm = Math.max(...Object.keys(model.elements).map(Number)) + 1;
      const [x, y, z] = s.positionM, [localYx, localYy, localYz] = scenario.verticalMembersLocalY;
      model.nodes[top] = { id: top, x, y, z };
      model.elements[arm] = { id: arm, type: "frame", nodeI: foot, nodeJ: top, materialId: 1, sectionId: 99, localYx, localYy, localYz };
      split.origin[arm] = s.member;
      armIds.add(arm);
      return force(top, s.loads[id]);
    });
    if (arms) model.sections[99] = { id: 99, ...Object.fromEntries(["a", "iy", "iz", "j"].map((k) => [k, scenario.seat.armStiffnessFactor * frame.sections[1][k]])) };
    return { ...split, armIds, input: { ...model, loads: [...pipes, ...gravity] } };
  }
  const component = new Map(baseline.components.flatMap((c) => c.members.map((m) => [m, c.component])));
  function only(built, c) {
    const elements = Object.fromEntries(Object.entries(built.input.elements).filter(([id]) => component.get(built.origin[id]) === c.component));
    const used = new Set(Object.values(elements).flatMap((e) => [e.nodeI, e.nodeJ]));
    return { ...built.input, elements, nodes: Object.fromEntries(Object.entries(built.input.nodes).filter(([id]) => used.has(+id))),
      supports: Object.fromEntries(Object.entries(supports).filter(([, s]) => used.has(s.nodeId))),
      loads: built.input.loads.filter(({ data: d }) => (d.elementId !== undefined ? d.elementId in elements : used.has(d.nodeId))) };
  }

  let size;
  const cases = CASES.map((id) => {
    const built = build(id, mesh.segmentsPerFrameMember);
    const { input, feet, origin, armIds } = built;
    size = { nodes: Object.keys(input.nodes).length - armIds.size, elements: Object.keys(input.elements).length - armIds.size, seatArms: armIds.size };
    const out = solveSteel(input, secondOrder, id);
    const fine = build(id, mesh.checkSegments), fineOut = solveSteel(fine.input, secondOrder, id + " refined");
    const moved = build(id, mesh.segmentsPerFrameMember, { arms: false }), movedOut = solveSteel(moved.input, secondOrder, id + " transfer");

    const motion = (r) => new Map(r.displacements.map((d) => [d.nodeId, [d.ux, d.uy, d.uz].map((v) => v * 1000)]));
    const linear = motion(out.linear), second = motion(out.second), refined = motion(fineOut.second);
    const movedLinear = motion(movedOut.linear), movedSecond = motion(movedOut.second);
    const reactions = (r) => new Map(r.reactions.map((q) => [q.nodeId, [q.fx, q.fy, q.fz, q.mx, q.my, q.mz]]));
    const first = reactions(out.linear), last = reactions(out.second);
    const seatOf = new Map(seats.map((s) => [feet[s.node], s.node]));
    const shown = [...Object.keys(frame.nodes).map(Number), ...seatOf.keys()];
    const fineNode = (n) => (seatOf.has(n) ? fine.feet[seatOf.get(n)] : n);
    const difference = (a, b, map = (n) => n) => Math.max(...shown.map((n) => peak(a.get(n).map((v, i) => v - b.get(map(n))[i]))));

    // Pipe actions at the pipe, hand weights at member midpoints, engine
    // reactions at the bases. The seat transfer is not used here.
    const balance = (members, on, at, centre, r) => total([handWeight(frame, members, material.densityKgM3, centre),
      ...on.map((s) => about(s.loads[id], s.positionM, centre)), ...at.map((n) => about(r.get(n), xyz(frame.nodes[n]), centre))]);
    const components = baseline.components.map((c) => {
      const own = seats.filter((s) => s.component === c.component);
      const nodes = shown.filter((n) => c.members.some((m) => [frame.elements[m].nodeI, frame.elements[m].nodeJ].includes(n)) || own.some((s) => feet[s.node] === n));
      const worst = (m) => nodes.reduce((w, n) => (Math.hypot(...m.get(n)) > Math.hypot(...m.get(w)) ? n : w), nodes[0]);
      const n = worst(second), abs = Math.hypot(...second.get(n));
      return { component: c.component, seats: c.seats, peakNode: n, peakSeat: seatOf.get(n) ?? null, peakMm: abs,
        linearPeakMm: Math.hypot(...linear.get(worst(linear))),
        horizontalMm: Math.max(...nodes.map((k) => Math.hypot(...second.get(k).slice(0, 2)))), elasticBucklingFactor: lowestFactor(only(built, c)),
        residual: peak(balance(c.members, own, c.candidateBases, c.centreM, first)),
        reactions: c.candidateBases.map((node) => ({ node, linear: first.get(node), secondOrder: last.get(node) })) };
    });
    const all = Object.keys(frame.elements).map(Number);
    const linearResidual = balance(all, seats, bases.nodes, [0, 0, 0], first);
    const secondOrderForceResidual = balance(all, seats, bases.nodes, [0, 0, 0], last).slice(0, 3);
    if (peak([...linearResidual, ...secondOrderForceResidual, ...components.map((c) => c.residual)]) > EQUILIBRIUM_TOL)
      throw Error(id + ": independent equilibrium check failed. Result rejected.");

    // Peaks at segment ends. Compression is negative.
    const members = new Map(all.map((m) => [m, { member: m, type: frame.elements[m].type, component: component.get(m), nMin: Infinity, nMax: -Infinity, my: 0, mz: 0, torsion: 0, shear: 0 }]));
    for (const f of out.second.elementForces) {
      if (armIds.has(f.elementId)) continue;
      const m = members.get(origin[f.elementId]);
      m.nMin = Math.min(m.nMin, f.nStart, f.nEnd);
      m.nMax = Math.max(m.nMax, f.nStart, f.nEnd);
      m.my = peak([m.my, f.myStart, f.myEnd]);
      m.mz = peak([m.mz, f.mzStart, f.mzEnd]);
      m.torsion = peak([m.torsion, f.mxStart, f.mxEnd]);
      m.shear = peak([m.shear, f.vyStart, f.vyEnd, f.vzStart, f.vzEnd]);
    }
    // Frame buckling cannot see a pinned brace bowing between its ends.
    const braces = [...members.values()].filter((m) => m.type === "truss" && m.nMin < -1e-9).map((m) => {
      const e = frame.elements[m.member], s = frame.sections[e.sectionId];
      const length = Math.hypot(...xyz(frame.nodes[e.nodeI]).map((v, i) => v - xyz(frame.nodes[e.nodeJ])[i]));
      const eulerKn = Math.PI ** 2 * material.eMPa * 1000 * Math.min(s.iy, s.iz) / length ** 2;
      return { member: m.member, compressionKn: -m.nMin, eulerKn, ratio: eulerKn / -m.nMin };
    }).sort((a, b) => a.ratio - b.ratio);
    const factor = lowestFactor(input);
    const top = components.reduce((a, b) => (b.peakMm > a.peakMm ? b : a));
    return { id,
      applied: { pipeKn: total(seats.map((s) => s.loads[id])).slice(0, 3), steelWeightKn: -handWeight(frame, all, material.densityKgM3, [0, 0, 0])[2] },
      equilibrium: { toleranceKnKnm: EQUILIBRIUM_TOL, linearResidual, secondOrderForceResidual, maxComponentResidual: Math.max(...components.map((c) => c.residual)),
        engineRelativeResidual: out.second.equilibrium.relativeResidual, engineDeformedImbalance: out.second.equilibrium.maxImbalance },
      peak: { component: top.component, node: top.peakNode, seat: top.peakSeat, mm: top.peakMm, linearMm: top.linearPeakMm },
      secondOrder: { iterations: out.iterations, b2Factor: out.b2Factor },
      buckling: { factor, basis: "lowest elastic factor on pipe actions and steel weight together", criticalComponent: components.reduce((a, b) => (b.elasticBucklingFactor < a.elasticBucklingFactor ? b : a)).component, lowestBrace: braces[0] ?? null },
      checks: { refinedMeshMm: difference(second, refined, fineNode), refinedMeshFactor: lowestFactor(fine.input),
        transferLinearMm: difference(linear, movedLinear), transferSecondOrderMm: difference(second, movedSecond), transferFactor: lowestFactor(moved.input) },
      upliftBases: bases.nodes.filter((n) => last.get(n)[2] < 0),
      components, members: [...members.values()],
      displacementsMm: shown.map((n) => ({ node: n, seat: seatOf.get(n) ?? null, linear: linear.get(n), secondOrder: second.get(n) })) };
  });

  const share = (role) => ({
    loads: held.filter((s) => s.role === role).map((s) => ({ node: s.node, tag: s.tag, basis: s.basis, loads: s.loads })),
    totals: Object.fromEntries(CASES.map((id) => [id, baseline.balance[id][role].slice(0, 3)])) });
  return { format: "station-steel-scenario/1", engine: wasm.version(), scenario: { id: scenario.id, synthetic: true, statement: scenario.statement, sources: scenario.sources, material, bases, verticalMembersLocalY: scenario.verticalMembersLocalY, seat, mesh, secondOrder },
    assumptions: describeAssumptions(scenario, seats.length), pipeWarnings: baseline.pipeWarnings, status: "hold", verdict: null,
    // Copied unchanged. An assumption lets the solve run; it does not close a hold.
    holds: baseline.holds, assumedForSolve: ["material", "restraints", "seat-hardware"],
    units: { force: "kN", moment: "kN·m", displacement: "mm", axes: "plant" },
    model: { sourceMembers: frame.records.member, frameMembers: Object.values(frame.elements).filter((e) => e.type === "frame").length,
      trussMembers: Object.values(frame.elements).filter((e) => e.type === "truss").length, fixedBases: bases.nodes.length, seats: seats.length, components: baseline.components.length, ...size },
    notApplied: { equipment: share("equipment"), ambiguous: share("ambiguous") }, cases };
}

/** Nine significant digits keep the file small; whole numbers stay whole. */
export const compact = (r) => JSON.stringify(r, (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(9)) : v));

function print(r) {
  const f = (v, n = 3) => (Math.abs(v) < 0.5 * 10 ** -n ? 0 : v).toFixed(n);
  const table = (head, body) => [head, head.map(() => "---"), ...body].map((c) => "| " + c.join(" | ") + " |").join("\n");
  const out = ["# HX-201 synthetic steel scenario · " + r.status.toUpperCase() + " · no approval", "", r.scenario.statement, ""];
  out.push(...r.assumptions.map((a) => "- [assumed] " + a.text), "");
  out.push(r.model.sourceMembers + " members (" + r.model.frameMembers + " frame, " + r.model.trussMembers + " truss), " + r.model.fixedBases + " fixed bases, " + r.model.seats + " seats. Mesh: " + r.model.elements + " elements, " + r.model.nodes + " nodes.", "");
  out.push(table(["", ...r.cases.map((c) => c.id)], [
    ["Pipe force on steel Fx Fy Fz kN", (c) => c.applied.pipeKn.map((v) => f(v)).join(" ")],
    ["Steel weight kN", (c) => f(c.applied.steelWeightKn)],
    ["Largest independent residual kN, kN·m", (c) => Math.max(peak(c.equilibrium.linearResidual), c.equilibrium.maxComponentResidual).toExponential(1)],
    ["Peak movement mm, linear / P-Delta", (c) => f(c.peak.linearMm) + " / " + f(c.peak.mm) + " at " + (c.peak.seat ? "seat N" + c.peak.seat : "node " + c.peak.node)],
    ["B2 estimate", (c) => f(c.secondOrder.b2Factor, 4)],
    ["Lowest elastic buckling factor", (c) => f(c.buckling.factor, 1) + ", frame " + c.buckling.criticalComponent],
    ["Same, refined mesh / load moved to beam axis", (c) => f(c.checks.refinedMeshFactor, 1) + " / " + f(c.checks.transferFactor, 1)],
    ["Lowest brace Euler ratio", (c) => (c.buckling.lowestBrace ? f(c.buckling.lowestBrace.ratio, 1) + ", M" + c.buckling.lowestBrace.member : "none")],
    ["Bases in uplift", (c) => c.upliftBases.join(" ") || "none"],
  ].map(([label, get]) => [label, ...r.cases.map(get)])), "");
  out.push(table(["Frame", "Seats", ...r.cases.flatMap((c) => [c.id + " peak mm", c.id + " factor"])], r.cases[0].components.map((c, i) =>
    [c.component, c.seats.map((n) => "N" + n).join(" ") || "none", ...r.cases.flatMap((k) => [f(k.components[i].peakMm), f(k.components[i].elasticBucklingFactor, 1)])])), "");
  out.push("Pipe actions not applied to this steel:", "", table(["Role", "Node", "Basis", "OPE Fx Fy Fz kN", "SUS Fx Fy Fz kN"], Object.entries(r.notApplied).flatMap(([role, s]) =>
    s.loads.map((l) => [role, "N" + l.node, l.basis, ...CASES.map((c) => l.loads[c].slice(0, 3).map((v) => f(v)).join(" "))]))), "");
  out.push("Pipe solver warnings", "", ...r.pipeWarnings.map((w) => "- " + w), "");
  out.push("Holds, all still open:", ...r.holds.map((h) => "- " + h.id + ": " + h.detail));
  return out.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--json")) throw Error("Usage: scenario.mjs [--json]");
  const result = await runScenario();
  console.log(args.length ? compact(result) : print(result));
}

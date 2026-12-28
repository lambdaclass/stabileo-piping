// Synthetic steel scenario for HX-201. Read-only diagnostic, never an approval.
// Usage: node experimental/station-structure/scenario.mjs [--seats] [--json]
// Assumptions live in hx201-steel.scenario.json and hx201-seats.json. The source fixture
// and the baseline assessment keep their missing data and their holds.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { platformLoads, deckLoads } from "./platform.mjs";
import { lateralTrials, lateralLoads, steelActions } from "./lateral.mjs";
import { baseScreen, defaultBaseConfig } from "./base-screen.mjs";
import { shoeScreen } from "./shoe-screen.mjs";
import { rhsScreen } from "./rhs-screen.mjs";
import { screen } from "./member-screen.mjs";
import { stationSeatOption } from "../../web/src/station-seats.ts";
import { splitMembers, solveSteel } from "../../web/src/seat-frame.ts";
import { rackGravity } from "../../web/src/structure-exchange-frame.ts";
import { assess, readFrame, stationFrame, stationSources } from "./assess.mjs"; // also starts the engine

const file = (p) => new URL(p, import.meta.url);
export const steelScenario = () => JSON.parse(readFileSync(file("./hx201-steel.scenario.json"), "utf8"));

export const seatOption = () => JSON.parse(readFileSync(file("./hx201-seats.json"), "utf8"));
export function optionFrame(option) {
  const text = stationSeatOption(stationFrame(), readFileSync(file("../../docs/examples/industrial-station.seats.txt"), "utf8"));
  if (createHash("sha256").update(text).digest("hex") !== option.frameSha256) throw Error("Review the proposed frame hash.");
  return text;
}

export function bracedFrame(option) {
  const text = optionFrame(option) + readFileSync(file("../../docs/examples/industrial-station.braces.txt"), "utf8");
  if (createHash("sha256").update(text).digest("hex") !== option.bracedSha256) throw Error("Review the braced frame hash.");
  return text;
}

const CASES = ["OPE", "SUS"];
const G = 9.80665;
// Absolute limit on every independent force (kN) and moment (kN·m) residual.
export const EQUILIBRIUM_TOL = 1e-6;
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
  if (s.loadStudies !== undefined) {
    if (!Array.isArray(s.loadStudies) || s.loadStudies.length > 8) bad("load studies");
    const seen = new Set(["1/1"]);
    for (const factors of s.loadStudies) {
      if (!factors || Object.keys(factors).sort().join(",") !== "pipe,steel" ||
          ![factors.pipe, factors.steel].every((x) => Number.isFinite(x) && x > 0)) bad("load factors");
      const key = factors.pipe + "/" + factors.steel;
      if (seen.has(key)) bad("duplicate load factors");
      seen.add(key);
    }
  }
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

function describeAssumptions(s, seatCount, strength) {
  const basis = strength
    ? `Member screening assumes Fy ${strength.yieldMPa} MPa, vertical K ${strength.columnK}, other K ${strength.otherK}. No grade is verified.`
    : "No grade or yield strength is declared, so no strength check is possible.";
  const { eMPa, nu, densityKgM3 } = s.material;
  const offset = s.seat.offsetM.map((v) => v * 1000).join(", ");
  return [
    { id: "material", text: `All members use linear elastic steel with E ${eMPa} MPa, Poisson's ratio ${nu} and density ${densityKgM3} kg/m³. ${basis}` },
    { id: "bases", text: `The ${s.bases.nodes.length} lowest steel nodes are fully fixed in translation and rotation on rigid ground. No base plate, anchor or foundation is modelled.` },
    { id: "joints", text: "Frame members are rigidly joined at shared nodes. Truss members carry axial force only. X braces do not connect where they cross." },
    { id: "orientation", text: `Vertical members use local Y [${s.verticalMembersLocalY.join(", ")}] in plant coordinates. Beam depth is vertical.` },
    { id: "seats", text: `The ${seatCount} matched pipe actions act at the pipe centre, offset [${offset}] mm from the beam axes. Weightless arms rigidly joined to the beams use the H column section properties multiplied by ${s.seat.armStiffnessFactor}. No shoe exists in the source.` },
    { id: "section-theory", text: "Gross sections omit shear deformation, restrained warping, local buckling, imperfections and residual stress." },
    { id: "actions", text: "Each solve uses steel weight and one frozen pipe total, OPE or SUS. The baseline uses unit factors. Sensitivity factors apply only to matched seats and steel weight. Steel movement does not change the pipe actions." },
    { id: "solver", text: `Frame members use ${s.mesh.segmentsPerFrameMember} divisions and ${s.mesh.checkSegments} for the mesh check, with additional splits at seats. P-Delta uses tolerance ${s.secondOrder.tolerance} and up to ${s.secondOrder.maxIterations} iterations.` },
  ];
}

/**
 * Split every frame member at its pipe seat and into equal lengths. Truss
 * members stay whole: a node inside one would be a mechanism.
 */
export { splitMembers, solveSteel } from "../../web/src/seat-frame.ts";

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

function seatScenario(option) {
  const s = steelScenario();
  if (option.format !== "hx201-seat-option/1" || option.headerBoundary !== 1 ||
      !same(Object.keys(option.strength ?? {}).sort(), ["columnK", "otherK", "yieldMPa"]) ||
      !Object.values(option.strength).every(n => Number.isFinite(n) && n > 0) ||
      !Array.isArray(option.loadStudies) || !option.loadStudies.length) throw Error("Invalid seat option inputs.");
  const { deckKPa, liveKPa } = option.platform ?? {};
  if (!Number.isFinite(deckKPa) || deckKPa<=0 || !Array.isArray(liveKPa) || !liveKPa.length ||
      liveKPa.length>6 || !liveKPa.every(v=>Number.isFinite(v)&&v>=0) || new Set(liveKPa).size!==liveKPa.length)
    throw Error("Invalid platform loads.");
  s.bases.nodes.push(...option.additionalBases);
  s.loadStudies = option.loadStudies;
  s.id = "hx201-proposed-seats";
  return s;
}

export async function runSeatOption(option = seatOption()) {
  return solveScenario(seatScenario(option), option);
}

export function runScenario(scenario = steelScenario()) {
  return solveScenario(scenario);
}

async function prepareStation(scenario, option, braced) {
  checkInput(scenario);
  const { material, bases, mesh, secondOrder, seat } = scenario;
  const frameText = braced ? bracedFrame(option) : option ? optionFrame(option) : stationFrame();
  const baseline = await assess({ frameText, densityKgM3: material.densityKgM3 });
  const frame = readFrame(frameText);
  const candidates = baseline.components.flatMap((c) => c.candidateBases).sort((a, b) => a - b);
  if (!same([...bases.nodes].sort((a, b) => a - b), candidates)) throw Error("The scenario must fix exactly the " + candidates.length + " candidate base nodes.");
  const seats = baseline.supports.filter((s) => s.role === "steel");
  const held = baseline.supports.filter((s) => s.role !== "steel");
  if (option) {
    const external = held.filter(s => s.role === "ambiguous");
    if (external.length !== 1 || external[0].node !== option.headerBoundary || external[0].type !== "anchor" ||
        seats.length !== 20 || held.length !== 7 || seats.some(s => !(s.insulatedGapM > 0)) ||
        !same(Object.keys(option.newSeats), ["3","10","14","40","41"]) ||
        Object.entries(option.newSeats).some(([key,m]) => !seats.some(s => s.node === +key && s.member === m)))
      throw Error("Check the HX-201 proposed load paths.");
  }
  for (const s of seats)
    if (s.offsetM.some((v, i) => Math.abs(v - seat.offsetM[i]) > 1e-9)) throw Error("N" + s.node + " does not sit at the declared seat offset.");

  const supports = Object.fromEntries(bases.nodes.map((nodeId, i) => [i + 1, { nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true }]));
  const positionsM = Object.fromEntries(bases.nodes.map(n => [n, xyz(frame.nodes[n]).slice(0,2)]));
  const force = (nodeId, [fx, fy, fz, mx, my, mz]) => ({ type: "nodal", data: { nodeId, fx, fy, fz, mx, my, mz } });
  // The arm keeps each pipe force at its own height, so its tipping effect
  // enters the second-order and buckling results. The version without arms
  // moves force and moment to the beam axis and is only a check.
  function build(id, segments, factors, { arms = true, loadedSeats = seats } = {}) {
    const split = splitMembers(frame, seats, segments, scenario.verticalMembersLocalY);
    const model = { nodes: split.nodes, elements: split.elements, sections: { ...frame.sections }, supports,
      materials: { 1: { id: 1, e: material.eMPa, nu: material.nu } } };
    // Gravity first, so the seat arms below stay weightless.
    const gravity = rackGravity(model, material.densityKgM3 * factors.steel).loads;
    const extra = factors.deck ? deckLoads(split, factors.deck) : factors.side ? lateralLoads(split, factors.side) : [];
    const armIds = new Set(), tops = {};
    const pipes = loadedSeats.map((s) => {
      const foot = split.feet[s.node];
      const action = s.loads[id].map((v) => v * factors.pipe);
      if (!arms) return force(foot, about(action, s.positionM, s.footM));
      const top = Math.max(...Object.keys(model.nodes).map(Number)) + 1, arm = Math.max(...Object.keys(model.elements).map(Number)) + 1;
      const [x, y, z] = s.positionM, [localYx, localYy, localYz] = scenario.verticalMembersLocalY;
      model.nodes[top] = { id: top, x, y, z };
      model.elements[arm] = { id: arm, type: "frame", nodeI: foot, nodeJ: top, materialId: 1, sectionId: 99, localYx, localYy, localYz };
      split.origin[arm] = s.member;
      armIds.add(arm);
      tops[s.node] = top;
      return force(top, action);
    });
    if (arms) model.sections[99] = { id: 99, ...Object.fromEntries(["a", "iy", "iz", "j"].map((k) => [k, scenario.seat.armStiffnessFactor * frame.sections[1][k]])) };
    return { ...split, armIds, tops, input: { ...model, loads: [...pipes, ...gravity, ...extra] } };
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
  // Scale the loads before solving. Scaling displacements would miss the
  // change in geometric stiffness and a possible switch of governing frame.
  function solveCase(id, factors, loadedSeats = seats) {
    const built = build(id, mesh.segmentsPerFrameMember, factors, { loadedSeats });
    const { input, feet, origin, armIds } = built;
    size = { nodes: Object.keys(input.nodes).length - armIds.size, elements: Object.keys(input.elements).length - armIds.size, seatArms: armIds.size };
    const out = solveSteel(input, secondOrder, id);
    const fine = build(id, mesh.checkSegments, factors, { loadedSeats }), fineOut = solveSteel(fine.input, secondOrder, id + " refined");
    const moved = build(id, mesh.segmentsPerFrameMember, factors, { arms: false, loadedSeats }), movedOut = solveSteel(moved.input, secondOrder, id + " transfer");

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
    const extra = factors.deck ?? factors.side;
    const balance = (members, on, at, centre, r) => total([handWeight(frame, members, material.densityKgM3, centre).map((v) => factors.steel * v),
      ...(extra ? members.filter(m => extra[m]).map(m => about(extra[m].action, extra[m].centre, centre)) : []),
      ...on.map((s) => about(s.loads[id], s.positionM, centre).map((v) => factors.pipe * v)), ...at.map((n) => about(r.get(n), xyz(frame.nodes[n]), centre))]);
    const components = baseline.components.map((c) => {
      const own = loadedSeats.filter((s) => s.component === c.component);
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
    const linearResidual = balance(all, loadedSeats, bases.nodes, [0, 0, 0], first);
    const secondOrderForceResidual = balance(all, loadedSeats, bases.nodes, [0, 0, 0], last).slice(0, 3);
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
    const capacity = option && screen(frame, built, out.second.elementForces, material, option.strength);
    if (capacity) {
      capacity.bases = baseScreen(components, { ...defaultBaseConfig(), positionsM,
        loadBasis: factors.steel === 1 && factors.pipe === 1 ? "unfactored" : "factored" });
      capacity.shoes = shoeScreen(loadedSeats, id, factors.pipe);
      capacity.rhs = rhsScreen(frame, built, out.second.elementForces, material, option.strength);
      const refinedRhs = rhsScreen(frame, fine, fineOut.second.elementForces, material, option.strength);
      capacity.rhs.refined = { member: refinedRhs.highest.member, ratio: refinedRhs.highest.ratio };
      const refinedScreen = screen(frame, fine, fineOut.second.elementForces, material, option.strength);
      capacity.refined = { member: refinedScreen.highest.member, ratio: refinedScreen.highest.peak.ratio };
    }
    return { id,
      ...(capacity ? { capacity } : {}),
      applied: { pipeKn: total(loadedSeats.map((s) => s.loads[id])).slice(0, 3).map((v) => factors.pipe * v), steelWeightKn: -factors.steel * handWeight(frame, all, material.densityKgM3, [0, 0, 0])[2] },
      equilibrium: { toleranceKnKnm: EQUILIBRIUM_TOL, linearResidual, secondOrderForceResidual, maxComponentResidual: Math.max(...components.map((c) => c.residual)),
        engineRelativeResidual: out.second.equilibrium.relativeResidual, engineDeformedImbalance: out.second.equilibrium.maxImbalance },
      peak: { component: top.component, node: top.peakNode, seat: top.peakSeat, mm: top.peakMm, linearMm: top.linearPeakMm },
      secondOrder: { iterations: out.iterations, b2Factor: out.b2Factor },
      buckling: { factor, basis: "lowest elastic factor on pipe actions and steel weight together" + (factors.deck ? " with deck and live load" : factors.side ? " with horizontal steel load" : ""), criticalComponent: components.reduce((a, b) => (b.elasticBucklingFactor < a.elasticBucklingFactor ? b : a)).component, lowestBrace: braces[0] ?? null },
      checks: { refinedMeshMm: difference(second, refined, fineNode), refinedMeshFactor: lowestFactor(fine.input),
        transferLinearMm: difference(linear, movedLinear), transferSecondOrderMm: difference(second, movedSecond), transferFactor: lowestFactor(moved.input) },
      upliftBases: bases.nodes.filter((n) => last.get(n)[2] < 0),
      components, members: [...members.values()],
      displacementsMm: shown.map((n) => ({ node: n, seat: seatOf.get(n) ?? null, linear: linear.get(n), secondOrder: second.get(n) })) };
  }
  return { baseline, seats, held, frame, build, solveCase, get size() { return size; } };
}

// Reuse the same seat geometry, loads, offsets and independent final checks
// as the frozen-action study. Each invocation owns a private set of seats.
export async function feedbackStation({ braced = false, refined = false, lateral } = {}) {
  const option = seatOption(), scenario = seatScenario(option);
  if (refined) scenario.mesh = { segmentsPerFrameMember: scenario.mesh.checkSegments,
    checkSegments: 2 * scenario.mesh.checkSegments };
  const { baseline, seats, frame, build, solveCase } = await prepareStation(scenario, option, braced);
  const factors = { pipe: 1, steel: 1 };
  if (lateral !== undefined) {
    if (!["Wind", "Inertia"].includes(lateral?.action) || !["+X", "-X", "+Y", "-Y"].includes(lateral.direction))
      throw Error("Choose a lateral action and signed horizontal direction.");
    factors.side = steelActions(frame, lateral, option.lateral, scenario.material.densityKgM3);
  }
  const { input, tops } = build("OPE", scenario.mesh.segmentsPerFrameMember, factors);
  const steel = (actions) => {
    const loads = input.loads.map((load, i) => {
      if (i >= seats.length) return load;
      const id = seats[i].node, v = actions[id];
      if (load.data.nodeId !== tops[id] || !Array.isArray(v) || v.length !== 6 || !v.every(Number.isFinite))
        throw Error("Invalid feedback action at N" + id);
      const [fx, fy, fz, mx, my, mz] = v;
      return { type: "nodal", data: { nodeId: tops[id], fx, fy, fz, mx, my, mz } };
    });
    const out = solveSteel({ ...input, loads }, scenario.secondOrder, "OPE moving support");
    const displacements = new Map(out.second.displacements.map(d => [d.nodeId, [d.ux,d.uy,d.uz]]));
    const motion = Object.fromEntries(seats.map(({node}) => {
      const v = displacements.get(tops[node]);
      if (!v?.every(Number.isFinite)) throw Error("Missing arm-top motion for N" + node);
      return [node, v];
    }));
    return { motion, iterations: out.iterations, b2Factor: out.b2Factor, equilibrium: out.second.equilibrium,
      warnings: out.second.warnings ?? [] };
  };
  const finalCheck = (actions) => solveCase("OPE", factors, seats.map(s => ({
    ...s, loads: { ...s.loads, OPE: actions[s.node] }
  })));
  return { baseline, seats, scenario, steel, finalCheck, steelLateral: factors.side,
    frameSha256: braced ? option.bracedSha256 : option.frameSha256 };
}

async function solveScenario(scenario, option, braced = false) {
  const { material, bases, seat, mesh, secondOrder } = scenario;
  const station = await prepareStation(scenario, option, braced);
  const { baseline, seats, held, frame, solveCase } = station;
  const platform = option && option.platform.liveKPa.map(liveKPa => {
    const deck = platformLoads(frame, option.platform.deckKPa + liveKPa);
    const { capacity, applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases } =
      solveCase("OPE", {steel:1,pipe:1,deck});
    return { liveKPa, deckKPa: option.platform.deckKPa, addedKn: -total(Object.values(deck).map(v=>v.action))[2],
      capacity, applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases };
  });
  if (braced) return { frameSha256: option.bracedSha256, model: station.size, platform, status: "hold", verdict: null };
  const bracedAlternative = option && await solveScenario(scenario, option, true);
  const cases = CASES.map((id) => solveCase(id, { pipe: 1, steel: 1 }));
  const loadStudies = (scenario.loadStudies ?? []).map((factors) => ({
    factors,
    cases: CASES.map((id) => {
      const { applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases, capacity } = solveCase(id, factors);
      return { id, applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases, ...(capacity ? {capacity} : {}) };
    }),
  }));

  // The pipe occasional model holds rests both ways, including open seats.
  // Do not load the steel with those increments. Keep them for contact review.
  const lateral = option && lateralTrials(option.lateral, baseline.supports).map(trial => {
    const side = steelActions(frame, trial, option.lateral, material.densityKgM3);
    const { capacity, applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases } =
      solveCase("OPE", { steel: 1, pipe: 1, side });
    return { ...trial, transferred: false, steelForceKn: total(Object.values(side).map(q => q.action)).slice(0,3),
      capacity, applied, equilibrium, peak, secondOrder, buckling, checks, upliftBases };
  });

  const share = (role) => ({
    loads: held.filter((s) => s.role === role).map((s) => ({ node: s.node, tag: s.tag, basis: s.basis, loads: s.loads })),
    totals: Object.fromEntries(CASES.map((id) => [id, baseline.balance[id][role].slice(0, 3)])) });
  const assumptions = describeAssumptions(scenario, seats.length, option?.strength);
  if (option) {
    assumptions.push({ id: "lateral", text: "Lateral trials keep the OPE pipe actions fixed. Wind and inertia act on steel separately. The bilateral pipe increments are withheld." });
    assumptions.push({ id: "header", text: "N1 is an external header anchor with no verified attachment. Its six actions remain outside the steel model." });
  }
  return { format: "station-steel-scenario/1",
    ...(option ? { option, lateral, platform, bracedAlternative, seats: seats.map(({node,member,insulatedGapM,loads}) => ({node,member,insulatedGapM,loads})) } : {}), engine: wasm.version(), scenario: { id: scenario.id, synthetic: true, statement: scenario.statement, sources: scenario.sources, material, bases, verticalMembersLocalY: scenario.verticalMembersLocalY, seat, mesh, secondOrder },
    assumptions, pipeWarnings: baseline.pipeWarnings, status: "hold", verdict: null,
    // Copied unchanged. An assumption lets the solve run; it does not close a hold.
    holds: baseline.holds, assumedForSolve: ["material", "restraints", "seat-hardware"],
    units: { force: "kN", moment: "kN·m", displacement: "mm", axes: "plant" },
    model: { sourceMembers: frame.records.member, frameMembers: Object.values(frame.elements).filter((e) => e.type === "frame").length,
      trussMembers: Object.values(frame.elements).filter((e) => e.type === "truss").length, fixedBases: bases.nodes.length, seats: seats.length, components: baseline.components.length, ...station.size },
    notApplied: { equipment: share("equipment"), ambiguous: share("ambiguous") }, cases, loadStudies };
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
  if (r.loadStudies.length) {
    out.push("Synthetic load sensitivity · separate solves, no design combinations", "",
      table(["Pipe ×", "Steel ×", "Case", "Pipe Fz kN", "Steel kN", "Peak mm", "Elastic factor", "Frame", "Uplift bases"],
        r.loadStudies.flatMap(({ factors, cases }) => cases.map((c) => [
          factors.pipe, factors.steel, c.id, f(c.applied.pipeKn[2]), f(c.applied.steelWeightKn),
          f(c.peak.mm), f(c.buckling.factor, 2), c.buckling.criticalComponent, c.upliftBases.join(" ") || "none",
        ]))), "");
  }
  if (r.option) {
    const studies = [{ factors: { pipe: 1, steel: 1 }, cases: r.cases }, ...r.loadStudies];
    out.push("Partial member checks · assumed yield strength " + r.option.strength.yieldMPa + " MPa", "",
      table(["Case", "Pipe ×", "Steel ×", "Member", "Engine ratio", "Above unity", "Gross peak MPa"],
        studies.flatMap(({ factors, cases }) => cases.map(({ id, capacity: q }) => [
          id, factors.pipe, factors.steel, "M" + q.highest.member, f(q.highest.peak.ratio),
          q.over.length, "M" + q.grossPeak.member + " · " + f(q.grossPeak.gross.stressMPa),
        ]))), "",
      "See the separate RHS screen for " + r.cases[0].capacity.omitted + " square tubes. Review first yield, connections and omitted checks in the JSON.", "");
  }
  if (r.platform) out.push("Platform trials on OPE · illustrative", "",
    table(["Frame", "Deck kPa", "Live kPa", "Added kN", "Peak tube", "Ratio", "Elastic MPa", "Peak mm", "Uplift bases", "Need anchors"],
      [r, r.bracedAlternative].flatMap((frame, i) => frame.platform.map(c => [
        i ? "Braced" : "Original", c.deckKPa, c.liveKPa, f(c.addedKn), "M" + c.capacity.rhs.highest.member,
        f(c.capacity.rhs.highest.ratio), f(c.capacity.rhs.highest.firstYield.stressMPa), f(c.peak.mm),
        c.upliftBases.join(" ") || "none", c.capacity.bases.summary.requiresAnchors.length,
      ]))), "Above assumed yield, elastic displacements are extrapolations. The lateral trials use the original seat frame.", "");
  if (r.lateral) out.push("Lateral trials on steel only · pipe increments withheld", "",
    table(["Action", "Axis", "P-Δ mm", "Steel bases needing anchors", "Open seats with pipe increments"],
      r.lateral.map(c => [c.action, c.direction, f(c.peak.mm), c.capacity.bases.summary.requiresAnchors.length, c.openLoaded.join(", ")])), "");
  out.push("Pipe actions not applied to this steel:", "", table(["Role", "Node", "Basis", "OPE Fx Fy Fz kN", "SUS Fx Fy Fz kN"], Object.entries(r.notApplied).flatMap(([role, s]) =>
    s.loads.map((l) => [role, "N" + l.node, l.basis, ...CASES.map((c) => l.loads[c].slice(0, 3).map((v) => f(v)).join(" "))]))), "");
  out.push("Pipe solver warnings", "", ...r.pipeWarnings.map((w) => "- " + w), "");
  out.push("Holds, all still open:", ...r.holds.map((h) => "- " + h.id + ": " + h.detail));
  return out.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some(a => !["--json", "--seats"].includes(a))) throw Error("Usage: scenario.mjs [--seats] [--json]");
  const result = args.includes("--seats") ? await runSeatOption() : await runScenario();
  console.log(args.includes("--json") ? compact(result) : print(result));
}

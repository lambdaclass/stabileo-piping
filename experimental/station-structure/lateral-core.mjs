import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { exactPipeOdM } from "../../web/src/pipe-od.ts";
import { directions } from "./signed-directions.mjs";
import { bearingActions } from "./bearing-actions.mjs";

const G = 9.80665;
const FRICTION = 0.3;
const CHORDS = 8; // Bend chords used by the pipe engine.
export const LATERAL_TOLERANCE = Object.freeze({
  forceKn: 1e-5,
  momentKnm: 1e-4,
  contactKn: 1e-5,
  releasedMomentKnm: 1e-6,
  referenceKn: 1e-5, // extra load nodes must not change OPE, kN or kN·m
});

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map((v) => v * k);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a) => Math.hypot(...a);
const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
const finite = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const maxAbs = (v) => Math.max(...v.map(Math.abs));
/** Total force and moment about the plant origin of [position, six actions] rows. */
export const resultant = (rows) =>
  rows.reduce((s, [p, a]) => add(s, [...a.slice(0, 3), ...add(a.slice(3), cross(p, a.slice(0, 3)))]), Array(6).fill(0));

/** ASCE 7-16 velocity pressure, exposure C, Kd 0.95, Kzt 1 (Pa). */
const pressure = (speed, z) => 0.613 * 2.01 * (Math.min(Math.max(z, 4.572), 274.32) / 274.32) ** (2 / 9.5) * 0.95 * speed ** 2;

/**
 * Same pipe with extra free nodes on its straight runs. A load on a bend corner
 * would make the engine drop the bend, so bends are loaded at nodes just beyond
 * their tangent points. `spans` keeps the undeformed geometry that takes load.
 */
export function loadMesh(source, spacingM = 1) {
  if (!Number.isFinite(spacingM) || spacingM < 0.25 || spacingM > 4) throw Error("Load spacing must be 0.25 to 4 m.");
  const { network } = normalizeBundle(source);
  const nodes = [...network.nodes],
    edges = [],
    spans = [];
  const at = new Map(nodes.map((n) => [n.id, n]));
  let nodeId = Math.max(...nodes.map((n) => n.id)),
    edgeId = Math.max(...network.edges.map((e) => e.id));
  const wire = new Map(toWasmNetwork(network).edges.map((e) => [e.id, e.kind]));
  const inline = network.stressData?.inlineComponents ?? {};

  const bends = new Map();
  for (const e of network.edges) {
    const radius = wire.get(e.id).bend_radius_m;
    if (!(radius > 0)) continue;
    const joined = network.edges.filter((o) => [o.from, o.to].includes(e.to));
    if (joined.length !== 2 || at.get(e.to).support.kind !== "free" || joined.some((o) => o.kind.kind !== "pipe" || inline[o.id]))
      throw Error("E" + e.id + " has a bend this study does not cover.");
    const [u1, u2] = [e, joined.find((o) => o !== e)].map((o) => {
      const d = sub(at.get(o.from === e.to ? o.to : o.from).position, at.get(e.to).position);
      return scale(d, 1 / norm(d));
    });
    const theta = Math.acos(dot(u1, u2)); // angle between the legs
    const tangent = radius * Math.tan((Math.PI - theta) / 2);
    bends.set(e.to, { corner: at.get(e.to).position, u1, u2, theta, radius, tangent, near: [], stubs: [] });
  }

  for (const e of network.edges) {
    const a = at.get(e.from).position,
      b = at.get(e.to).position,
      kind = wire.get(e.id);
    const length = norm(sub(b, a)),
      u = scale(sub(b, a), 1 / length);
    const component = inline[e.id];
    if (e.kind.kind !== "pipe" && e.kind.kind !== "pump" && e.kind.kind !== "valve") throw Error("Unreviewed edge E" + e.id);
    const od = exactPipeOdM(kind.dn),
      metal = wasm.pipe_metal_area_m2(kind.dn, kind.schedule);
    const density = network.materials[e.material]?.densityKgM3;
    if (![od, metal, density].every((v) => v > 0)) throw Error("Missing section or material of E" + e.id);
    const cover = kind.insulation_thickness_m ?? 0,
      outer = od + 2 * cover;
    const section = {
      outer,
      kgPerM:
        (component ? component.massKg / length : metal * density) +
        ((Math.PI * od ** 2) / 4 - metal) * network.fluid.densityKgM3 +
        (Math.PI / 4) * (outer ** 2 - od ** 2) * (kind.insulation_density_kg_m3 ?? 0) +
        (kind.mass_kg ?? 0) / length,
    };
    if (kind.kind !== "pipe" || component) {
      edges.push(e);
      spans.push({ nodes: [e.from, e.to], parts: [{ a, b, section }] });
      continue;
    }
    const first = bends.get(e.from),
      last = bends.get(e.to);
    const s0 = first ? 1.05 * first.tangent : 0,
      s1 = length - (last ? 1.05 * last.tangent : 0);
    if (!(s1 - s0 > 0.05)) throw Error("E" + e.id + " is too short for its load nodes.");
    const cuts = Math.ceil((s1 - s0) / spacingM - 1e-9);
    const loaded = Array.from({ length: cuts + 1 }, (_, i) => s0 + ((s1 - s0) * i) / cuts);
    const id = (s) => {
      if (s === 0) return e.from;
      if (!last && s === loaded[cuts]) return e.to;
      nodes.push({ id: ++nodeId, position: add(a, scale(u, s)), hydraulic: { kind: "junction", demandM3S: 0 }, support: { kind: "free" } });
      return nodeId;
    };
    const ids = loaded.map(id);
    const point = (s) => add(a, scale(u, s));
    for (let i = 0; i < cuts; i++)
      spans.push({ nodes: [ids[i], ids[i + 1]], parts: [{ a: point(loaded[i]), b: point(loaded[i + 1]), section }] });
    if (first) {
      first.near.push(ids[0]);
      first.stubs.push({ a: point(first.tangent), b: point(s0), section });
    }
    if (last) {
      last.near.push(ids[cuts]);
      last.stubs.push({ a: point(s1), b: point(length - last.tangent), section });
      last.section = section;
    }
    const chain = [...(first ? [e.from] : []), ...ids, ...(last ? [e.to] : [])];
    for (let i = 0; i + 1 < chain.length; i++) {
      const end = i + 2 === chain.length;
      const { bendRadiusM: _r, bend_radius_m: _s, ...straight } = e.kind;
      edges.push({ ...e, id: i ? ++edgeId : e.id, from: chain[i], to: chain[i + 1], kind: end ? e.kind : straight, hydraulicData: end ? e.hydraulicData : undefined });
    }
  }
  for (const b of bends.values()) {
    if (b.near.length !== 2 || !b.section) throw Error("Incomplete bend load nodes.");
    const mid = add(b.u1, b.u2);
    const centre = add(b.corner, scale(mid, b.radius / Math.sin(b.theta / 2) / norm(mid)));
    const r1 = sub(add(b.corner, scale(b.u1, b.tangent)), centre);
    const t = scale(b.u1, -b.radius); // direction of travel at the first tangent point
    const arc = (i) => {
      const f = ((Math.PI - b.theta) * i) / CHORDS;
      return add(centre, add(scale(r1, Math.cos(f)), scale(t, Math.sin(f))));
    };
    const chords = Array.from({ length: CHORDS }, (_, i) => ({ a: arc(i), b: arc(i + 1), section: b.section }));
    spans.push({ nodes: b.near, parts: [...b.stubs, ...chords] });
  }
  return { network: { ...network, nodes, edges }, spans };
}

/**
 * Nodal forces and moments { [node]: [Fx, Fy, Fz, Mx, My, Mz] }, kN and kN·m.
 * Each span is replaced by a statically equivalent set at its two nodes.
 */
export function lateralNodalLoads({ network, spans }, { action, direction }, { windSpeedMS, accelerationG }) {
  const xy = Object.hasOwn(directions, direction) ? directions[direction] : null;
  const intensity = { Wind: windSpeedMS, Inertia: accelerationG }[action];
  if (!xy || !Number.isFinite(intensity) || intensity <= 0) throw Error("Invalid lateral action.");
  const way = [...xy, 0],
    at = new Map(network.nodes.map((n) => [n.id, n.position])),
    loads = {};
  for (const { nodes, parts } of spans) {
    const rows = parts.map(({ a, b, section }) => {
      const d = sub(b, a),
        length = norm(d),
        centre = scale(add(a, b), 0.5),
        u = scale(d, 1 / length);
      const force =
        action === "Inertia"
          ? scale(way, (section.kgPerM * G * accelerationG * length) / 1000)
          : // Cross-flow drag only: G 0.85, Cf 0.7 on the insulated diameter.
            scale(sub(way, scale(u, dot(way, u))), (pressure(windSpeedMS, centre[2]) * 0.85 * 0.7 * section.outer * length) / 1000);
      return [centre, [...force, 0, 0, 0]];
    });
    const total = resultant(rows),
      force = total.slice(0, 3);
    const middle = scale(add(at.get(nodes[0]), at.get(nodes[1])), 0.5);
    const share = scale([...force, ...sub(total.slice(3), cross(middle, force))], 0.5);
    for (const id of nodes) loads[id] = add(loads[id] ?? Array(6).fill(0), share);
  }
  return loads;
}

function checkMotion(seats, motion) {
  const ids = new Set(seats.map((s) => String(s.node)));
  if (motion === null || typeof motion !== "object" || Array.isArray(motion)) throw Error("Seat motion must be keyed by pipe node.");
  for (const key of Object.keys(motion)) if (!ids.has(key)) throw Error("Motion given for N" + key + ", which is not a steel seat.");
  for (const id of ids) if (!finite(motion[id], 3)) throw Error("N" + id + " needs three finite displacements in metres.");
}

/** One simultaneous OPE + lateral + seat motion solve. Throws if it does not settle. */
function solve(mesh, supports, loads, motion) {
  const { network } = mesh;
  if (network.conditions.length !== 1 || network.stressData?.cases || network.nodes.some((n) => n.imposedDisplacementM || n.externalLoadKn))
    throw Error("The station already declares loads or movements.");
  const wired = toWasmNetwork({
    ...network,
    nodes: network.nodes.map((n) => (motion?.[n.id] ? { ...n, imposedDisplacementM: [...motion[n.id]] } : n)),
    stressData: { ...network.stressData, cases: { [network.conditions[0].id]: { loads } } },
  });
  const reply = JSON.parse(
    wasm.execute_command_json(JSON.stringify({ command: "supportLoadSheet", network: wired, conditionIndex: 0, sheetOptions: { occasional: [] } })),
  );
  if (reply.status !== "ok") throw Error(reply.message ?? "Engine command failed.");
  const sheet = reply.data;
  if (sheet.converged !== true || sheet.initialStiffnessOnly !== false || sheet.transferIssue)
    throw Error("No usable contact state. " + [sheet.transferIssue, ...sheet.warnings].filter(Boolean).join(" "));
  if (sheet.warnings.some((w) => /bend radius|straight corner/.test(w))) throw Error("The engine dropped a bend.");
  const column = sheet.cases.findIndex((c) => c.id === "OPE" && c.reference);
  const rows = new Map(sheet.supports.map((s) => [s.nodeId, s]));
  if (column < 0 || rows.size !== supports.length || sheet.supports.length !== supports.length) throw Error("Incomplete support sheet.");
  const actions = {},
    openings = {},
    contacts = {};
  for (const { node, role } of supports) {
    const row = rows.get(node),
      load = row?.loads[column];
    if (!finite(load, 6)) throw Error("N" + node + " has no usable action.");
    actions[node] = [...load];
    if (role !== "steel") continue;
    const { operating, operatingOpeningM } = row.verticalSeat ?? {};
    if (!["open", "closed"].includes(operating) || !Number.isFinite(operatingOpeningM) || row.gaps.some((g) => g.operating?.unsettled !== false))
      throw Error("N" + node + " has no settled contact state.");
    openings[node] = operating === "closed" ? 0 : operatingOpeningM;
    contacts[node] = bearingActions(row.gaps, node, operating, load);
  }
  return { actions, openings, contacts, warnings: [...sheet.warnings] };
}

/**
 * Independent of the solver: the change of the 27 support actions must equal the
 * resultant of the nodal forces that were sent, and contacts must be admissible.
 */
export function checkLateral(supports, positions, loads, reference, result) {
  const tol = LATERAL_TOLERANCE;
  const applied = resultant(Object.entries(loads).map(([id, v]) => [positions.get(Number(id)), v]));
  const change = resultant(supports.map((s) => [s.positionM, sub(result.actions[s.node], reference.actions[s.node])]));
  const residual = sub(change, applied);
  const forceResidualKn = maxAbs(residual.slice(0, 3)),
    momentResidualKnm = maxAbs(residual.slice(3));
  if (!(forceResidualKn <= tol.forceKn)) throw Error("Force change differs from the applied load by " + forceResidualKn + " kN.");
  if (!(momentResidualKnm <= tol.momentKnm)) throw Error("Moment change differs from the applied load by " + momentResidualKnm + " kN·m.");
  for (const { node, type } of supports) {
    if (type === "anchor") continue;
    const [fx, fy, fz, ...moment] = result.actions[node];
    if (fz > tol.contactKn) throw Error("N" + node + " pulls the pipe down.");
    if (result.openings[node] > 1e-9 && fz < -tol.contactKn) throw Error("N" + node + " is open but loaded.");
    if (maxAbs(moment) > tol.releasedMomentKnm) throw Error("N" + node + " carries a moment.");
    const stop = type === "guide" ? result.contacts[node].guideYKn : 0; // frictionless side stop
    if (Math.hypot(fx, fy - stop) > FRICTION * Math.max(0, -fz) + tol.contactKn) throw Error("N" + node + " exceeds friction.");
  }
  return { applied, change, residual, forceResidualKn, momentResidualKnm };
}

/** Prepares the station once. `solveLateral` can then be called with any seat motion. */
export async function lateralContactStation({source,option,supports,condition}, { spacingM = 1, windSpeedMS, accelerationG } = {}) {
  const settings = { windSpeedMS: windSpeedMS ?? option.lateral.windSpeedMS, accelerationG: accelerationG ?? option.lateral.accelerationG };
  if (!Object.values(settings).every((v) => Number.isFinite(v) && v > 0)) throw Error("Invalid lateral settings.");
  const mesh = loadMesh(source, spacingM);
  const seats = supports.filter((s) => s.role === "steel");
  if (supports.length !== 27 || seats.length !== 20) throw Error("Expected 27 supports and 20 steel seats.");
  const positions = new Map(mesh.network.nodes.map((n) => [n.id, n.position]));
  const still = solve(mesh, supports, {});
  const meshChange = Math.max(...supports.map((s) => maxAbs(sub(still.actions[s.node], s.loads.OPE))));
  if (!(meshChange <= LATERAL_TOLERANCE.referenceKn)) throw Error("Load nodes changed the OPE solution by " + meshChange + ".");

  /** OPE with the given seat translations and no lateral load. */
  const reference = (motion) => {
    if (motion === undefined) return still;
    checkMotion(seats, motion);
    return solve(mesh, supports, {}, motion);
  };
  /**
   * @param trial { action: "Wind" | "Inertia", direction: "+X" | "-X" | "+Y" | "-Y" }
   * @param motion optional { [steel seat node]: [x, y, z] } in metres, all 20 seats
   * @param base optional reference(motion), to avoid solving it again
   */
  const solveLateral = (trial, motion, base = reference(motion)) => {
    if (motion !== undefined) checkMotion(seats, motion);
    const nodalLoads = lateralNodalLoads(mesh, trial, settings);
    const result = solve(mesh, supports, nodalLoads, motion);
    return { ...trial, nodalLoads, ...result, equilibrium: checkLateral(supports, positions, nodalLoads, base, result) };
  };
  return { settings, spacingM, condition, supports, seats, mesh, meshChange, reference, solveLateral };
}

const contactState = (r, node) => {
  if (r.contacts[node].state === "open") return "open";
  const { normalKn, frictionKn } = r.contacts[node];
  return norm(frictionKn) >= FRICTION * normalKn - 1e-5 ? "at friction limit" : "sticking";
};

/** Runs OPE and the eight lateral states. JSON-safe. A state that fails is reported, never replaced. */
export async function lateralContact(station, motion) {
  const { supports, seats } = station;
  const base = station.reference(motion);
  const nodesWhere = (f) => seats.filter((s) => f(s.node)).map((s) => s.node);
  const cases = [];
  for (const action of ["Wind", "Inertia"])
    for (const direction of Object.keys(directions)) {
      const id = action + " " + direction;
      let r;
      try {
        r = station.solveLateral({ action, direction }, motion, base);
      } catch (error) {
        cases.push({ id, action, direction, status: "hold", solved: false, reason: error.message });
        continue;
      }
      const { nodalLoads, equilibrium, actions, openings, contacts, warnings } = r;
      const delta = Object.fromEntries(supports.map((s) => [s.node, sub(actions[s.node], base.actions[s.node])]));
      const largest = supports.reduce((a, s) => (norm(delta[s.node].slice(0, 3)) > norm(delta[a.node].slice(0, 3)) ? s : a));
      cases.push({
        id, action, direction, status: "hold", solved: true,
        appliedKn: equilibrium.applied.slice(0, 3),
        appliedMomentKnm: equilibrium.applied.slice(3),
        equilibrium, nodalLoads, actions, delta, openings, contacts,
        states: Object.fromEntries(seats.map((s) => [s.node, contactState(r, s.node)])),
        openNodes: nodesWhere((n) => contacts[n].state === "open"),
        lifted: nodesWhere((n) => contacts[n].state === "open" && base.contacts[n].state === "closed"),
        reseated: nodesWhere((n) => contacts[n].state === "closed" && base.contacts[n].state === "open"),
        guideYKn: contacts[12].guideYKn,
        largestChange: { node: largest.node, kn: norm(delta[largest.node].slice(0, 3)) },
        warnings,
      });
    }
  return {
    format: "hx201-lateral-contact/1",
    status: "hold", verdict: null, synthetic: true,
    conditionId: station.condition, engine: wasm.version(),
    units: "Global axes, Z up. Actions of pipe on support at the pipe node, kN and kN·m. Openings and motion in m. Moments of resultants about the plant origin.",
    settings: { ...station.settings, spacingM: station.spacingM },
    motion: motion ?? null,
    meshChange: station.meshChange,
    // Original position of every node in `nodalLoads`, to repeat the moment check.
    loadNodesM: Object.fromEntries(station.mesh.network.nodes.map((n) => [n.id, n.position])),
    tolerance: LATERAL_TOLERANCE,
    supports: supports.map(({ node, tag, type, role, positionM }) => ({ node, tag, type, role, positionM })),
    reference: { ...base, openNodes: nodesWhere((n) => base.contacts[n].state === "open"), states: Object.fromEntries(seats.map((s) => [s.node, contactState(base, s.node)])) },
    cases,
    unsolved: cases.filter((c) => !c.solved).map((c) => c.id),
    warnings: [
      ...new Set([
        ...base.warnings,
        ...cases.flatMap((c) => c.warnings ?? []),
        "Wind speed and acceleration are illustrative inputs, not a site hazard or a code combination. No verdict is given.",
        "Each state is one static solve with all loads applied together from the seated condition. Loading order, cyclic sliding and dynamic response are not represented, and equilibrium does not prove a unique friction state.",
        "Steel seats move only as prescribed. Lateral load on the steel and pipe/steel iteration are not included.",
        "N1 and the six equipment supports are fixed. Their capacities are not checked.",
      ]),
    ],
  };
}

// Structural assessment of the synthetic HX-201 station. Read-only.
// Usage: node experimental/station-structure/assess.mjs [--density <kg/m3>] [--json]
// It never adds a restraint, material, member or rating. Missing data is a hold.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { exactPipeOdM } from "../../web/src/pipe-od.ts";
import { StructuralLayer } from "../../web/src/structure.ts";
import { prepareExchange } from "../../web/src/structure-exchange.ts";
import { rackGravity, solveFrame } from "../../web/src/structure-exchange-frame.ts";
import { solveSecondOrder } from "../../web/src/structure-exchange-pdelta.ts";
import { splitSeats } from "../../web/src/structure-exchange-seats.ts";

const file = (p) => new URL(p, import.meta.url);
wasm.initSync({ module: readFileSync(file("../../web/src/wasm/piping_wasm_bg.wasm")) });
export const stationSources = Object.freeze({
  network: "docs/examples/industrial-station.json",
  frame: "docs/examples/industrial-station.frame.txt",
});
export const stationNetwork = () => JSON.parse(readFileSync(file("../../" + stationSources.network), "utf8"));
export const stationFrame = () => readFileSync(file("../../" + stationSources.frame), "utf8");

// Seat search radius. The matched seats are 240 mm above the beam axes, so the
// exporter's 5 mm default finds none. Matching is geometric, not a connection.
export const TOLERANCE_M = 0.25;
const CASES = ["OPE", "SUS"];
const CLOSE = 1e-6;

function unwrap(text) {
  const r = JSON.parse(text);
  if (r.status !== "ok") throw Error(r.message ?? "Engine command failed.");
  return r.data;
}
const command = (request) => unwrap(wasm.execute_command_json(JSON.stringify(request)));
const refusal = (error) => String(error instanceof Error ? error.message : error);
async function attempt(run) {
  try {
    await run();
    return { accepted: true };
  } catch (error) {
    return { accepted: false, message: refusal(error) };
  }
}

/** Wrench of a force and moment acting at p, taken about c. */
function wrench([fx, fy, fz, mx, my, mz], p, c) {
  const [x, y, z] = p.map((v, i) => v - c[i]);
  return [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx];
}
const add = (a, b) => a.map((v, i) => v + b[i]);
const total = (list) => list.reduce(add, [0, 0, 0, 0, 0, 0]);

// The preview omits element types and any record it does not draw. Read those
// from the source and stop on an unknown record instead of ignoring it.
export function readFrame(text) {
  const preview = unwrap(wasm.structural_preview_json(text));
  const records = {};
  const types = new Map();
  const declared = { materials: [], supports: [], materialRefs: 0 };
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const [kind, id, type, ...rest] = line.split(/\s+/);
    if (!["stabileo-model", "mode", "section", "node", "member", "material", "support"].includes(kind))
      throw Error("Unreviewed frame record '" + kind + "' at line " + (i + 1) + ".");
    records[kind] = (records[kind] ?? 0) + 1;
    if (kind === "member") {
      types.set(+id, type);
      if (rest.some((t) => t.startsWith("materialId="))) declared.materialRefs++;
    }
    if (kind === "material") declared.materials.push(+id);
    if (kind === "support") declared.supports.push({ id: +id, node: +type, type: rest.join(" ") });
  }
  if (preview.skipped || preview.members.length !== records.member) throw Error("Unread frame members.");
  const nodes = {}, elements = {}, sections = {};
  for (const m of preview.members) {
    for (const [id, [x, y, z]] of [[m.nodeI, m.start], [m.nodeJ, m.end]]) nodes[id] = { id, x, y, z };
    elements[m.id] = { id: m.id, type: types.get(m.id), nodeI: m.nodeI, nodeJ: m.nodeJ, materialId: 1, sectionId: m.attrs.sectionId };
  }
  if (Object.keys(nodes).length !== records.node) throw Error("The frame has nodes without members.");
  // Exact dimensions only. The canonical builder rejects a missing one.
  for (const [id, { shape, b, h, tw, tf, t }] of Object.entries(preview.sections)) {
    const request = shape === "RHS" ? { kind: "rhs", b, h, t } : ["H", "I"].includes(shape) ? { kind: "iSection", b, h, tw, tf } : null;
    if (!request) throw Error("Unreviewed section shape " + shape + ".");
    const { a, iy, iz, j } = JSON.parse(wasm.build_section_geometry(JSON.stringify(request))).properties;
    sections[id] = { id: +id, a, iy, iz, j };
  }
  return { preview, records, declared, nodes, elements, sections };
}

export function components({ nodes, elements }) {
  const parent = new Map(Object.keys(nodes).map((id) => [+id, +id]));
  const root = (id) => {
    while (parent.get(id) !== id) id = parent.get(id);
    return id;
  };
  for (const e of Object.values(elements)) parent.set(root(e.nodeI), root(e.nodeJ));
  const groups = new Map();
  for (const id of parent.keys()) {
    const r = root(id);
    if (!groups.has(r)) groups.set(r, { nodes: [], members: [] });
    groups.get(r).nodes.push(id);
  }
  for (const e of Object.values(elements)) groups.get(root(e.nodeI)).members.push(e.id);
  return [...groups.values()].sort((a, b) => a.members[0] - b.members[0]);
}

// Stiffness rank with no supports. E = 1 MPa and nu = 0.3 only scale the
// matrix. No displacement, force or steel property comes from this probe.
export function rankProbe({ nodes, elements, sections }, e = 1) {
  const input = { nodes, elements, sections, materials: { 1: { id: 1, e, nu: 0.3 } }, supports: {}, loads: [] };
  const r = JSON.parse(wasm.analyze_kinematics_3d(JSON.stringify(input)));
  if (r.invalidInput) throw Error(r.invalidInput);
  return { input, modes: r.mechanismModes, solvable: r.isSolvable };
}

/** Role recorded in the network. Position alone never makes a node a foundation. */
export function classify(network, support, target) {
  const equipment = (network.plantEquipment ?? []).filter((n) => n.nodeId === support.nodeId);
  const pumps = network.edges.filter((e) => e.kind.kind === "pump" && [e.from, e.to].includes(support.nodeId));
  if (target.kind === "member" || target.kind === "node") {
    if (equipment.length || pumps.length) throw Error("N" + support.nodeId + " matches both steel and equipment.");
    return { role: "steel", basis: "within tolerance of steel geometry" };
  }
  if (equipment.length) return { role: "equipment", basis: equipment.map((n) => n.tag + " " + n.nozzle).join(", ") };
  if (pumps.length) return { role: "equipment", basis: pumps.map((e) => e.name + (e.from === support.nodeId ? " suction" : " discharge")).join(", ") };
  return { role: "ambiguous", basis: "no steel, equipment or foundation record" };
}

export async function assess({ network: source = stationNetwork(), frameText = stationFrame(), densityKgM3 } = {}) {
  const { network } = normalizeBundle(source);
  const wire = toWasmNetwork(network);
  const frame = readFrame(frameText);
  const layer = new StructuralLayer(frame.preview);
  layer.place();

  const conditions = network.conditions.map((c) => c.id);
  if (conditions.length !== 1) throw Error("This assessment covers one operating condition.");
  const sheet = command({ command: "supportLoadSheet", network: wire, conditionIndex: 0, sheetOptions: { occasional: [] } });
  if (!sheet.converged || sheet.initialStiffnessOnly !== false || sheet.transferIssue) throw Error("Support loads are not transferable.");
  const transfer = (toleranceM) =>
    command({ command: "exportStabileoLoads", sheet, options: { structuralModel: frameText, ...(toleranceM ? { toleranceM } : {}) } });
  const placed = transfer(TOLERANCE_M);
  const attached = (out) => out.supports.filter((s) => ["node", "member"].includes(s.target.kind)).length;

  // Totals are kept one case at a time. They are never added to categories.
  const column = Object.fromEntries(CASES.map((id) => [id, sheet.cases.findIndex((c) => c.id === id && c.reference)]));
  if (Object.values(column).some((i) => i < 0)) throw Error("Missing reference totals.");
  const comps = components(frame);
  const compOf = new Map(comps.flatMap((c, i) => c.members.map((id) => [id, i])));
  const supports = sheet.supports.map((s) => {
    const { target } = placed.supports.find((p) => p.nodeId === s.nodeId);
    const loads = Object.fromEntries(CASES.map((id) => [id, s.loads[column[id]]]));
    const row = { node: s.nodeId, tag: s.tag, type: s.supportType, positionM: s.positionM, ...classify(network, s, target), loads };
    if (row.role !== "steel") return { ...row, nearestSteelAxisM: target.nearestM };
    if (target.kind !== "member") throw Error("Review N" + s.nodeId + ": this station seats pipes on beams, not nodes.");
    const e = frame.elements[target.memberId];
    const i = frame.nodes[e.nodeI], j = frame.nodes[e.nodeJ];
    const footM = ["x", "y", "z"].map((k) => i[k] + target.fraction * (j[k] - i[k]));
    const offsetM = s.positionM.map((v, k) => v - footM[k]);
    // Pipe centre to the actual profile, then to bare pipe and insulation.
    const p = layer.position.clone().set(...s.positionM);
    const { distance } = layer.approach({ points: [p, p.clone().setX(p.x + 1e-9)] }, e.id);
    const runs = network.edges.filter((r) => [r.from, r.to].includes(s.nodeId) && r.kind.kind === "pipe");
    const radius = Math.max(...runs.map((r) => exactPipeOdM(r.kind.dn) / 2));
    const insulation = Math.max(...runs.map((r) => r.kind.insulationThicknessM ?? 0));
    return { ...row, member: e.id, fraction: target.fraction, component: compOf.get(e.id) + 1, footM, offsetM,
      bareGapM: distance - radius, insulatedGapM: distance - radius - insulation,
      arm: Object.fromEntries(CASES.map((id) => [id, wrench([...loads[id].slice(0, 3), 0, 0, 0], offsetM, [0, 0, 0]).slice(3)])) };
  });

  const balance = Object.fromEntries(CASES.map((id) => {
    const sum = (roles) => total(supports.filter((s) => roles.includes(s.role)).map((s) => wrench(s.loads[id], s.positionM, [0, 0, 0])));
    return [id, { all: sum(["steel", "equipment", "ambiguous"]), steel: sum(["steel"]), equipment: sum(["equipment"]), ambiguous: sum(["ambiguous"]) }];
  }));

  // Same matched seats through the workbench's own seat splitter.
  const exchange = await prepareExchange({
    network, model: { name: "industrial-station.frame.txt", text: frameText }, sheets: [sheet], exports: [placed],
    cases: CASES.map((type) => ({ type, key: type.toLowerCase() + ":" + conditions[0], conditionId: conditions[0], combo: type })),
  });
  const copy = () => ({ nodes: structuredClone(frame.nodes), elements: structuredClone(frame.elements) });
  const steel = new Set(supports.filter((s) => s.role === "steel").map((s) => s.node));
  const partial = { ...exchange, entries: exchange.entries.map((e) => ({ ...e, supports: e.supports.filter((s) => steel.has(s.pipe)) })) };
  const seats = splitSeats(copy(), partial, network, true);

  const lines = placed.mergedModel.split("\n").filter((l) => l.startsWith("load pointOnElement3d "));
  const field = (l, k) => Number(l.match(new RegExp("\\b" + k + "=(\\S+)"))[1]);
  const memberLoads = { rows: lines.length, withHorizontalForce: lines.filter((l) => Math.hypot(field(l, "px"), field(l, "py")) > CLOSE).length,
    withMoment: lines.filter((l) => ["mx", "my", "mz"].some((k) => field(l, k) !== 0)).length };

  // Reconstruct every exported category about its beam axis, independently
  // of the reference totals used below. The station declares no initial cases.
  const expected = new Map();
  for (const seat of supports.filter((s) => s.role === "steel")) {
    const item = sheet.supports.find((r) => r.nodeId === seat.node);
    let caseId = 0;
    for (const [col, c] of sheet.cases.entries()) {
      if (c.reference) continue;
      const key = seat.member + "/" + ++caseId;
      const v = wrench(item.loads[col], seat.positionM, seat.footM);
      if (v.some((x) => Math.abs(x) >= 1e-9)) {
        if (expected.has(key)) throw Error("Multiple seats on one beam require station-specific matching.");
        expected.set(key, v);
      }
    }
  }
  memberLoads.maxComponentError = 0;
  for (const line of lines) {
    const key = field(line, "elementId") + "/" + field(line, "caseId");
    const target = expected.get(key);
    if (!target) throw Error("Unexpected member load " + key);
    const errors = ["px", "py", "pz", "mx", "my", "mz"].map((k, i) => Math.abs(field(line, k) - target[i]));
    memberLoads.maxComponentError = Math.max(memberLoads.maxComponentError, ...errors);
    expected.delete(key);
  }
  if (expected.size) throw Error("Missing member loads for " + [...expected.keys()].join(", "));

  const probe = rankProbe(frame);
  const gravity = (c) => rackGravity({ ...frame, elements: Object.fromEntries(c.members.map((id) => [id, frame.elements[id]])) }, densityKgM3);
  const rows = comps.map((c, index) => {
    const low = Math.min(...c.nodes.map((id) => frame.nodes[id].z));
    const bases = c.nodes.filter((id) => frame.nodes[id].z - low < CLOSE);
    const at = bases.map((id) => frame.nodes[id]);
    const centreM = ["x", "y", "z"].map((k) => at.reduce((s, n) => s + n[k], 0) / at.length);
    const carried = supports.filter((s) => s.component === index + 1);
    const weight = densityKgM3 === undefined ? null : gravity(c);
    const volumeM3 = c.members.reduce((v, id) => {
      const { nodeI, nodeJ, sectionId } = frame.elements[id];
      const a = frame.nodes[nodeI], b = frame.nodes[nodeJ];
      return v + frame.sections[sectionId].a * Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }, 0);
    // Rigid-body statics: what all bases must supply together, about centreM.
    // The split between bases needs stiffness and restraints that are absent.
    const demand = Object.fromEntries(CASES.map((id) => {
      const pipe = total(carried.map((s) => wrench(s.loads[id], s.positionM, centreM)));
      const [fx, fy, fz, mx, my, mz] = weight?.resultant ?? [0, 0, 0, 0, 0, 0];
      const own = wrench([fx, fy, fz, mx, my, mz], [0, 0, 0], centreM);
      return [id, add(pipe, own).map((v) => (v === 0 ? 0 : -v))];
    }));
    // Forces at two bases cannot resist a moment about the line joining them.
    let outOfPlane = null;
    if (at.length === 2) {
      const [a, b] = at, length = Math.hypot(b.x - a.x, b.y - a.y);
      const axis = [(b.x - a.x) / length, (b.y - a.y) / length];
      outOfPlane = Object.fromEntries(CASES.map((id) => [id, demand[id][3] * axis[0] + demand[id][4] * axis[1]]));
    }
    return { component: index + 1, members: c.members, nodes: c.nodes.length, candidateBases: bases, centreM, seats: carried.map((s) => s.node), volumeM3,
      weightKn: weight?.totalWeightKN ?? null, baseDemand: demand, baseMomentAboutBaseLine: outOfPlane };
  });

  const asDeclared = { nodes: frame.nodes, elements: frame.elements, sections: frame.sections, materials: {}, supports: {}, loads: [] };
  const engine = {
    asDeclared: await attempt(() => wasm.solve_3d(asDeclared)),
    linearProbe: await attempt(() => wasm.solve_3d(probe.input)),
    pdeltaProbe: await attempt(() => wasm.solve_pdelta_3d(JSON.stringify(probe.input), 50, 1e-8)),
    bareLinear: await attempt(() => solveFrame(frameText, exchange, densityKgM3)),
    barePdelta: await attempt(() => solveSecondOrder(frameText, exchange, densityKgM3)),
    allSeats: await attempt(() => splitSeats(copy(), exchange, network, true)),
  };

  const holds = [];
  const hold = (id, scope, detail) => holds.push({ id, scope, detail });
  const by = (role) => supports.filter((s) => s.role === role).map((s) => "N" + s.node);
  if (frame.declared.materialRefs !== frame.records.member) hold("material", "data", frame.records.member - frame.declared.materialRefs + " members have no material.");
  if (!frame.declared.supports.length) hold("restraints", "data", "No support record. Nodes at base level are candidates, not foundations.");
  if (by("ambiguous").length) hold("ambiguous-supports", "data", by("ambiguous").join(", ") + " have no declared supporting structure.");
  if (by("equipment").length) hold("equipment-path", "data", by("equipment").join(", ") + " end at equipment. Its weight, attachment and foundation are not declared.");
  const idle = rows.filter((r) => !r.seats.length).map((r) => r.component);
  if (idle.length) hold("unloaded-steel", "data", "Components " + idle.join(", ") + " carry no declared action beyond their own weight.");
  const gaps = supports.filter((s) => s.role === "steel" && s.bareGapM > CLOSE);
  if (gaps.length) hold("seat-hardware", "data", gaps.length + " pipe seats stand clear of the steel. No shoe or rigid arm is declared.");
  hold("actions", "data", "Only OPE and SUS pipe totals are assessed. Wind, seismic, equipment weight, tray, deck and live loads are not declared.");
  if (sheet.warnings.some((w) => w.includes("other support equilibria"))) hold("friction-equilibrium", "data", "The search for other friction equilibria was cut short.");
  if (!(memberLoads.maxComponentError <= 1e-9)) hold("export-eccentricity", "tool", "Check the exported beam actions against the seat offset and category forces.");
  if (Object.values(frame.elements).some((e) => e.type !== "frame") || Object.values(frame.sections).some((s) => Math.abs(s.iy - s.iz) > 1e-12))
    hold("bare-frame-scope", "tool", "The workbench bare-frame solver takes only frame members with declared equal bending inertias.");
  layer.dispose();

  return { format: "station-structure-assessment/1", engine: wasm.version(), pipingSha256: exchange.pipingSha256, rackSha256: exchange.rackSha256,
    condition: conditions[0], toleranceM: TOLERANCE_M, densityKgM3: densityKgM3 ?? null, verdict: null,
    status: holds.length ? "hold" : "review", holds, records: frame.records, sections: frame.sections,
    mapping: { defaultToleranceMatches: attached(transfer()), matches: attached(placed), seats: seats.attachments, memberLoads },
    supports, balance, connectivity: { components: rows.length, rigidModes: 6 * rows.length, engineModes: probe.modes, solvable: probe.solvable },
    components: rows, totalVolumeM3: rows.reduce((s, r) => s + r.volumeM3, 0),
    totalWeightKn: densityKgM3 === undefined ? null : rows.reduce((s, r) => s + r.weightKn, 0),
    engineAttempts: engine, pipeWarnings: sheet.warnings };
}

function print(r) {
  const f = (v, n = 3) => (Math.abs(v) < 0.5 * 10 ** -n ? 0 : v).toFixed(n);
  const table = (head, body) => [head, head.map(() => "---"), ...body].map((c) => "| " + c.join(" | ") + " |").join("\n");
  const out = ["# HX-201 station structure · " + r.status.toUpperCase() + " · no capacity verdict", ""];
  out.push(...r.holds.map((h) => "- [" + h.scope + "] " + h.id + ": " + h.detail), "");
  out.push(table(["Pipe node", "Role", "Basis", "Steel member", "Nearest axis m", "OPE Fx Fy Fz kN", "SUS Fx Fy Fz kN"], r.supports.map((s) =>
    ["N" + s.node, s.role, s.basis, s.member ? "M" + s.member : "none", f(s.member ? Math.hypot(...s.offsetM) : s.nearestSteelAxisM),
      ...CASES.map((c) => s.loads[c].slice(0, 3).map((v) => f(v)).join(" "))])), "");
  out.push(table(["Case", "Share", "Fx", "Fy", "Fz kN", "Mx", "My", "Mz kN·m, plant origin"], CASES.flatMap((c) =>
    Object.entries(r.balance[c]).map(([k, v]) => [c, k, ...v.map((x) => f(x))]))), "");
  out.push("Connectivity: " + r.connectivity.components + " components, " + r.connectivity.engineModes + " engine zero modes, " + r.connectivity.rigidModes + " expected rigid modes.", "");
  out.push(table(["Component", "Members", "Candidate bases", "Seats", "Volume m3", "Weight kN", "OPE base demand Fx Fy Fz Mx My Mz", "OPE / SUS moment about base line kN·m"], r.components.map((c) =>
    [c.component, c.members.length, c.candidateBases.join(" "), c.seats.map((n) => "N" + n).join(" ") || "none", f(c.volumeM3, 5), c.weightKn === null ? "no density" : f(c.weightKn),
      c.baseDemand.OPE.map((v) => f(v)).join(" "), c.baseMomentAboutBaseLine ? CASES.map((k) => f(c.baseMomentAboutBaseLine[k])).join(" / ") : "n/a"])), "");
  out.push("Steel volume " + f(r.totalVolumeM3, 5) + " m3. Self-weight " + (r.totalWeightKn === null ? "not computed: pass --density." : f(r.totalWeightKn) + " kN at " + r.densityKgM3 + " kg/m3 (entered).") +
    " Base demand " + (r.totalWeightKn === null ? "excludes" : "includes") + " self-weight.", "");
  out.push(...Object.entries(r.engineAttempts).map(([k, v]) => "- " + k + ": " + (v.accepted ? "accepted" : "refused · " + v.message)));
  return out.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let densityKgM3, json = false;
  while (args.length) {
    const a = args.shift();
    if (a === "--json") json = true;
    else if (a === "--density" && Number(args[0]) > 0) densityKgM3 = Number(args.shift());
    else throw Error("Usage: assess.mjs [--density <kg/m3>] [--json]");
  }
  const result = await assess({ densityKgM3 });
  console.log(json ? JSON.stringify(result, null, 1) : print(result));
}

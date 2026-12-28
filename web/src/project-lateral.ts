// Nonlinear static lateral study of any piping network with fixed supports.
// Diagnostic only. Wind or horizontal inertia enters the operating case as nodal
// forces, so lift-off, friction and clearances are solved again with weight,
// temperature and pressure. Lateral reactions are never added to OPE.
// The caller must initialize the WASM module first.
import * as wasm from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { checkSheetBasis } from "./support-transfer.ts";
import { verifySheetRates } from "./line-stop-input.ts";
import { withoutBend } from "./stress-data.ts";
import type {
  PipingEdge,
  PipingNetwork,
  StressModelData,
  SupportLoadSheet,
  SupportSheetRow,
  Vec3,
} from "./types.ts";

export type LateralAction = "Wind" | "Inertia";
export type LateralDirection = "+X" | "-X" | "+Y" | "-Y";
/** Fx, Fy, Fz, Mx, My, Mz. */
export type Six = [number, number, number, number, number, number];
export interface ProjectLateralOptions {
  conditionIndex: number;
  windSpeedMS: number;
  accelerationG: number;
}
export type ProjectLateralCase = {
  id: string;
  action: LateralAction;
  direction: LateralDirection;
  status: "hold";
} & (
  | { solved: false; reason: string }
  | {
      solved: true;
      /** Signed resultant of the forces applied to the pipe, global axes. */
      appliedKn: Vec3;
      /** Signed resultant moment about the plant origin. */
      appliedMomentKnm: Vec3;
      openNodes: number[];
      lifted: number[];
      reseated: number[];
      largestChange: { node: number; kn: number };
      /** Total action of the pipe on each support, and its change from OPE. */
      supports: { node: number; actionKn: Six; changeKn: Six }[];
      equilibrium: { forceResidualKn: number; momentResidualKnm: number };
    }
);
export interface ProjectLateralReport {
  format: "project-lateral/1";
  status: "hold";
  verdict: null;
  conditionId: string;
  engine: string;
  units: string;
  settings: { windSpeedMS: number; accelerationG: number; spacingM: number };
  reference: {
    openNodes: number[];
    supports: { node: number; tag: string; type: string; positionM: Vec3; actionKn: Six }[];
  };
  checks: { meshChange: number; modelWeightKn: number; engineWeightKn: number; teeOverlapKn: number };
  cases: ProjectLateralCase[];
  unsolved: string[];
  warnings: string[];
  limitations: string[];
}

const G = 9.80665;
const SPACINGS_M = [1, 2, 4]; // Coarser only when the engine rejects the added nodes.
const CHORDS = 8; // Bend chords used by the pipe engine.
/** Relative parts apply to the largest support action, for heavy lines. */
export const PROJECT_LATERAL_TOLERANCE = Object.freeze({
  absolute: 1e-4, // kN or kN·m
  relative: 1e-5,
  weight: 1e-3, // relative
});
const DIRECTIONS: Record<LateralDirection, Vec3> = {
  "+X": [1, 0, 0],
  "-X": [-1, 0, 0],
  "+Y": [0, 1, 0],
  "-Y": [0, -1, 0],
};

type V = number[];
type Section = { outerM: number; kgPerM: number };
type Part = { a: V; b: V; section: Section };
type Span = { nodes: [number, number]; parts: Part[] };
type Mesh = { network: PipingNetwork; spans: Span[] };
type Loads = Record<string, V>;

const add = (a: V, b: V) => a.map((v, i) => v + b[i]);
const sub = (a: V, b: V) => a.map((v, i) => v - b[i]);
const scale = (a: V, k: number) => a.map((v) => v * k);
const dot = (a: V, b: V) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a: V) => Math.hypot(...a);
const maxAbs = (a: V) => Math.max(0, ...a.map(Math.abs));
const cross = ([a, b, c]: V, [x, y, z]: V) => [b * z - c * y, c * x - a * z, a * y - b * x];
const finite = (v: unknown, n: number): v is V =>
  Array.isArray(v) && v.length === n && v.every(Number.isFinite);
/** Total force and moment about the plant origin. */
const resultant = (rows: [V, V][]) =>
  rows.reduce(
    (s, [p, a]) => add(s, [...a.slice(0, 3), ...add(a.slice(3), cross(p, a.slice(0, 3)))]),
    Array<number>(6).fill(0),
  );
const six = (v: V) => [...v] as Six;
const three = (v: V) => v.slice(0, 3) as Vec3;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** ASCE 7-16 velocity pressure, exposure C, Kd 0.95, Kzt 1 (Pa). z is height above grade. */
const velocityPressure = (speed: number, z: number) =>
  0.613 * 2.01 * (Math.min(Math.max(z, 4.572), 274.32) / 274.32) ** (2 / 9.5) * 0.95 * speed ** 2;

// Data whose geometry or lateral behaviour this study does not represent.
const UNSUPPORTED: Record<string, string> = {
  nodeLinks: "linked nodes",
  bilinearStops: "bilinear restraints",
  snubbers: "snubbers",
  ciiBends: "imported bend geometry",
  ciiReducerMidpoints: "imported tapered reducers",
};
const present = (v: unknown) =>
  Array.isArray(v) ? v.length > 0 : !!v && typeof v === "object" && Object.keys(v).length > 0;

function checkNetwork(network: PipingNetwork) {
  const { nodes, edges, stressData } = network;
  if (!nodes.length || !edges.length) throw Error("The model has no runs.");
  for (const [what, list] of [
    ["node", nodes],
    ["run", edges],
  ] as const) {
    if (list.some((r) => !Number.isSafeInteger(r.id) || r.id < 0))
      throw Error("Invalid " + what + " number.");
    if (new Set(list.map((r) => r.id)).size !== list.length) throw Error("Duplicate " + what + " number.");
  }
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) if (!finite(n.position, 3)) throw Error("N" + n.id + " has no valid position.");
  for (const e of edges)
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) throw Error("E" + e.id + " has invalid ends.");
  for (const [key, name] of Object.entries(UNSUPPORTED))
    if (present(stressData?.[key])) throw Error("This study does not cover " + name + ".");
  for (const [id, s] of Object.entries(stressData?.sections ?? {}))
    if (s.bendArc) throw Error("This study does not cover the imported bend arc on E" + id + ".");
}

function edgeSection(network: PipingNetwork, e: PipingEdge, length: number): Section {
  const { kind } = e;
  const density = network.materials[e.material]?.densityKgM3;
  const given = network.stressData?.sections?.[e.id];
  const od = given ? given.odM : exactPipeOdM(kind.dn);
  const metal = given
    ? Math.PI * given.wallM * (given.odM - given.wallM)
    : wasm.pipe_metal_area_m2(kind.dn, kind.schedule);
  if (!(od && od > 0) || !(metal && metal > 0) || !(density > 0))
    throw Error("Missing section or material of E" + e.id + ".");
  const bore = (Math.PI * od ** 2) / 4 - metal;
  let fluid = network.fluid.densityKgM3,
    cover = (kind.kind === "pipe" ? kind.insulationThicknessM : 0) ?? 0,
    coverDensity = (kind.kind === "pipe" ? kind.insulationDensityKgM3 : 0) ?? 0,
    metalKgPerM = metal * density;
  const component = network.stressData?.inlineComponents?.[e.id];
  if (given) {
    fluid = given.fluidDensityKgM3 ?? NaN;
    cover = given.insulationThicknessM ?? 0;
    coverDensity = given.insulationDensityKgM3 ?? 0;
    if (given.rigidMassKg !== undefined && given.rigidMassKg !== null) {
      metalKgPerM = given.rigidMassKg / length;
      coverDensity *= given.rigidMassKg ? 1.75 : 0; // Same rule as the pipe engine.
      if (!given.rigidMassKg) fluid = 0;
    }
  } else if (component) metalKgPerM = component.massKg / length;
  else if (kind.kind === "valve") metalKgPerM += (kind.massKg ?? 0) / length;
  const outerM = od + 2 * cover;
  const kgPerM = metalKgPerM + bore * fluid + (Math.PI / 4) * (outerM ** 2 - od ** 2) * coverDensity;
  if (!(bore > 0) || !(cover >= 0) || !(kgPerM >= 0) || !Number.isFinite(kgPerM))
    throw Error("Invalid weight data on E" + e.id + ".");
  return { outerM, kgPerM };
}

type Bend = {
  corner: V;
  u1: V;
  u2: V;
  theta: number;
  radius: number;
  tangent: number;
  near: number[];
  stubs: Part[];
  section?: Section;
};

/**
 * Same pipe with free nodes added on its straight runs. The engine drops a bend
 * whose corner is loaded, so bends are loaded just beyond their tangent points.
 */
function loadMesh(network: PipingNetwork, spacingM: number): Mesh {
  const nodes = [...network.nodes],
    edges: PipingEdge[] = [],
    spans: Span[] = [],
    pieces = new Map<number, number[]>(), // original run -> added runs
    bends = new Map<number, Bend>();
  const at = new Map(nodes.map((n) => [n.id, n]));
  const position = (id: number): V => at.get(id)!.position;
  let nodeId = Math.max(...nodes.map((n) => n.id)),
    edgeId = Math.max(...network.edges.map((e) => e.id));
  const { sections = {}, inlineComponents = {} } = network.stressData ?? {};
  const whole = (e: PipingEdge) =>
    e.kind.kind !== "pipe" || !!inlineComponents[e.id] || sections[e.id]?.rigidMassKg != null;

  for (const e of [...network.edges].sort((a, b) => a.id - b.id)) {
    const radius = e.kind.kind === "pipe" ? e.kind.bendRadiusM : undefined;
    if (!radius || bends.has(e.to)) continue;
    const joined = network.edges.filter((o) => o.from === e.to || o.to === e.to);
    if (!(radius > 0) || joined.length !== 2 || at.get(e.to)!.support.kind !== "free" || joined.some(whole))
      throw Error("The bend at N" + e.to + " is not a free corner between two plain pipes.");
    const [u1, u2] = [e, joined.find((o) => o !== e)!].map((o) => {
      const d = sub(position(o.from === e.to ? o.to : o.from), position(e.to));
      return scale(d, 1 / norm(d));
    });
    const theta = Math.acos(Math.min(1, Math.max(-1, dot(u1, u2))));
    if (!(theta > 1e-3 && Math.PI - theta > 1e-3))
      throw Error("The bend at N" + e.to + " has no usable angle.");
    const tangent = radius * Math.tan((Math.PI - theta) / 2);
    bends.set(e.to, { corner: position(e.to), u1, u2, theta, radius, tangent, near: [], stubs: [] });
  }

  for (const e of network.edges) {
    const a = position(e.from),
      d = sub(position(e.to), a),
      length = norm(d);
    if (!(length > 1e-6)) throw Error("E" + e.id + " has no length.");
    const u = scale(d, 1 / length),
      section = edgeSection(network, e, length);
    if (whole(e)) {
      edges.push(e);
      spans.push({ nodes: [e.from, e.to], parts: [{ a, b: position(e.to), section }] });
      continue;
    }
    const point = (s: number) => add(a, scale(u, s));
    const first = bends.get(e.from),
      last = bends.get(e.to);
    const t0 = first?.tangent ?? 0,
      t1 = last?.tangent ?? 0;
    if (t0 + t1 >= 0.98 * length) throw Error("E" + e.id + " is too short for its bends.");
    let loaded: number[];
    const s0 = 1.05 * t0,
      s1 = length - 1.05 * t1;
    if ((first || last) && s1 - s0 <= 0.05)
      loaded = [(length * t0) / (t0 + t1)]; // One node: between two bends, or the far end.
    else {
      const cuts = Math.ceil((s1 - s0) / spacingM - 1e-9);
      loaded = Array.from({ length: cuts + 1 }, (_, i) => s0 + ((s1 - s0) * i) / cuts);
    }
    const end = loaded.length - 1;
    const ids = loaded.map((s, i) => {
      if (!first && i === 0) return e.from;
      if (!last && i === end) return e.to;
      nodes.push({
        id: ++nodeId,
        position: point(s) as Vec3,
        hydraulic: { kind: "junction", demandM3S: 0 },
        support: { kind: "free" },
      });
      return nodeId;
    });
    for (let i = 0; i < end; i++)
      spans.push({
        nodes: [ids[i], ids[i + 1]],
        parts: [{ a: point(loaded[i]), b: point(loaded[i + 1]), section }],
      });
    if (first) {
      first.near.push(ids[0]);
      first.stubs.push({ a: point(t0), b: point(loaded[0]), section });
      first.section ??= section;
    }
    if (last) {
      last.near.push(ids[end]);
      last.stubs.push({ a: point(loaded[end]), b: point(length - t1), section });
      last.section = section;
    }
    const chain = [...(first ? [e.from] : []), ...ids, ...(last ? [e.to] : [])];
    const added: number[] = [];
    for (let i = 0; i + 1 < chain.length; i++) {
      // The last piece keeps the run number, so bend data stay on the bend.
      if (i + 2 === chain.length) edges.push({ ...e, from: chain[i], to: chain[i + 1] });
      else {
        added.push(++edgeId);
        edges.push({
          ...e,
          id: edgeId,
          from: chain[i],
          to: chain[i + 1],
          hydraulicData: undefined,
          kind: { ...e.kind, bendRadiusM: undefined } as PipingEdge["kind"],
        });
      }
    }
    pieces.set(e.id, added);
  }
  for (const [id, b] of bends) {
    if (b.near.length !== 2 || !b.section) throw Error("Incomplete load nodes at the bend N" + id + ".");
    const mid = add(b.u1, b.u2);
    const centre = add(b.corner, scale(mid, b.radius / Math.sin(b.theta / 2) / norm(mid)));
    const r1 = sub(add(b.corner, scale(b.u1, b.tangent)), centre),
      t = scale(b.u1, -b.radius);
    const arc = (i: number) => {
      const f = ((Math.PI - b.theta) * i) / CHORDS;
      return add(centre, add(scale(r1, Math.cos(f)), scale(t, Math.sin(f))));
    };
    const section = b.section;
    const chords = Array.from({ length: CHORDS }, (_, i) => ({ a: arc(i), b: arc(i + 1), section }));
    spans.push({ nodes: [b.near[0], b.near[1]], parts: [...b.stubs, ...chords] });
  }

  // Added pieces inherit the values recorded for their original run. They are
  // straight, so bend data stay on the last piece together with the bend.
  const spread = <T>(rows: Record<string, T>, piece = (row: T): T => row): Record<string, T> => {
    const out = { ...rows };
    for (const [id, added] of pieces) if (rows[id] !== undefined) for (const n of added) out[n] = piece(rows[id]);
    return out;
  };
  let stressData: StressModelData | undefined = network.stressData;
  if (stressData?.sections) stressData = { ...stressData, sections: spread(stressData.sections, withoutBend) };
  if (stressData?.cases)
    stressData = {
      ...stressData,
      cases: Object.fromEntries(
        Object.entries(stressData.cases).map(([id, c]) => [
          id,
          c.edges ? { ...c, edges: spread(c.edges) } : c,
        ]),
      ),
    };
  return { network: { ...network, nodes, edges, ...(stressData ? { stressData } : {}) }, spans };
}

/**
 * Weight of the branch lengths inside the run pipe of a tee, kN. The engine
 * leaves them out of gravity. This study keeps them, so its loads are slightly high.
 */
function teeOverlapKn(network: PipingNetwork): number {
  const at = new Map(network.nodes.map((n) => [n.id, n.position as V]));
  let total = 0;
  for (const n of network.nodes) {
    const legs = network.edges
      .filter((e) => e.from === n.id || e.to === n.id)
      .map((e) => {
        const d = sub(at.get(e.from === n.id ? e.to : e.from)!, n.position);
        const section = edgeSection(network, e, norm(d));
        const od = network.stressData?.sections?.[e.id]?.odM ?? exactPipeOdM(e.kind.dn)!;
        return { u: scale(d, 1 / norm(d)), od, kgPerM: section.kgPerM };
      });
    if (legs.length < 3) continue;
    const run = legs.filter((a) => legs.some((b) => b !== a && dot(a.u, b.u) < -0.999));
    if (run.length !== 2) continue;
    for (const b of legs)
      if (!run.includes(b)) total += (b.kgPerM * G * Math.max(run[0].od, run[1].od)) / 2000;
  }
  return total;
}

/** Each span is replaced by forces and moments at its two nodes with the same resultant. */
function nodalLoads({ network, spans }: Mesh, action: LateralAction, way: V, intensity: number): Loads {
  const at = new Map(network.nodes.map((n) => [n.id, n.position as V])),
    loads: Loads = {};
  for (const { nodes, parts } of spans) {
    const rows = parts
      .filter((p) => norm(sub(p.b, p.a)) > 1e-12)
      .map(({ a, b, section }): [V, V] => {
        const d = sub(b, a),
          length = norm(d),
          centre = scale(add(a, b), 0.5),
          u = scale(d, 1 / length);
        const force =
          action === "Inertia"
            ? scale(way, (section.kgPerM * G * intensity * length) / 1000)
            : // Drag across the pipe axis: G 0.85, Cf 0.7 on the insulated diameter.
              scale(
                sub(way, scale(u, dot(way, u))),
                (velocityPressure(intensity, centre[2]) * 0.85 * 0.7 * section.outerM * length) / 1000,
              );
        return [centre, [...force, 0, 0, 0]];
      });
    const total = resultant(rows),
      force = total.slice(0, 3);
    const middle = scale(add(at.get(nodes[0])!, at.get(nodes[1])!), 0.5);
    const share = scale([...force, ...sub(total.slice(3), cross(middle, force))], 0.5);
    for (const id of nodes) loads[id] = add(loads[id] ?? Array<number>(6).fill(0), share);
  }
  return loads;
}

type State = {
  rows: SupportSheetRow[];
  actions: Map<number, V>;
  open: Set<number>;
  warnings: string[];
  nonlinear: boolean;
  conditionId: string;
};

/** One simultaneous solve of the selected operating condition. Throws unless every contact settles. */
function solve(network: PipingNetwork, conditionIndex: number, extra?: Loads): State {
  let sent = network;
  if (extra) {
    const id = network.conditions[conditionIndex].id,
      own = network.stressData?.cases?.[id];
    const loads: Loads = { ...own?.loads }; // Declared operating loads stay in place.
    for (const [n, v] of Object.entries(extra)) loads[n] = loads[n] ? add(loads[n], v) : v;
    sent = {
      ...network,
      stressData: { ...network.stressData, cases: { ...network.stressData?.cases, [id]: { ...own, loads } } },
    };
  }
  const reply = JSON.parse(
    wasm.execute_command_json(
      JSON.stringify({
        command: "supportLoadSheet",
        network: toWasmNetwork(sent),
        conditionIndex,
        sheetOptions: { occasional: [] },
      }),
    ),
  ) as { status: string; message?: string; data: SupportLoadSheet };
  if (reply.status !== "ok") throw Error(reply.message ?? "Engine command failed.");
  const sheet = reply.data;
  checkSheetBasis(sheet);
  verifySheetRates(sent, sheet);
  if (sheet.conditionId !== sent.conditions[conditionIndex].id) throw Error("Wrong lateral load condition.");
  const bend = sheet.warnings.find((w) => /straight corner|bend radius/.test(w));
  if (bend) throw Error("The engine did not keep a bend. " + bend);
  const column = sheet.cases.findIndex((c) => c.id === "OPE");
  if (column < 0 || !sheet.supports.length) throw Error("Incomplete support sheet.");
  const actions = new Map<number, V>(),
    open = new Set<number>();
  for (const row of sheet.supports) {
    const load = row.loads[column],
      id = "N" + row.nodeId;
    if (!finite(load, 6) || actions.has(row.nodeId)) throw Error(id + " has no usable action.");
    actions.set(row.nodeId, load);
    const seat = row.verticalSeat?.operating;
    if (seat === "unknown") throw Error(id + " has no settled seat state.");
    if (seat === "open") open.add(row.nodeId);
    const slack = PROJECT_LATERAL_TOLERANCE.absolute + PROJECT_LATERAL_TOLERANCE.relative * maxAbs(load);
    for (const gap of row.gaps ?? []) {
      const a = gap.operating;
      if (!a || a.unsettled !== false || !Number.isFinite(a.normalKn))
        throw Error(id + " has no settled contact state.");
      if (a.normalKn < -slack || (a.status === "open" && Math.abs(a.normalKn) > slack))
        throw Error(id + " has an inadmissible contact force.");
      if (norm(a.frictionKn ?? []) > (gap.frictionCoefficient ?? 0) * Math.max(0, a.normalKn) + slack)
        throw Error(id + " exceeds its friction limit.");
    }
  }
  return {
    rows: sheet.supports,
    actions,
    open,
    warnings: sheet.warnings,
    nonlinear: sheet.nonlinearSupports,
    conditionId: sheet.conditionId,
  };
}

/**
 * Solves OPE and eight lateral states. Throws when the input, the model or OPE
 * cannot be used. A lateral state that fails is reported with its reason.
 */
export function projectLateral(network: PipingNetwork, options: ProjectLateralOptions): ProjectLateralReport {
  const { conditionIndex, windSpeedMS, accelerationG } = options;
  if (![windSpeedMS, accelerationG].every((v) => Number.isFinite(v) && v > 0))
    throw Error("Enter a positive wind speed and acceleration.");
  if (!Number.isInteger(conditionIndex) || !network.conditions[conditionIndex])
    throw Error("Select an operating condition.");
  if (network.conditions.filter((c) => c.id === network.conditions[conditionIndex].id).length !== 1)
    throw Error("The condition name is not unique.");
  checkNetwork(network);
  const tol = PROJECT_LATERAL_TOLERANCE;
  const original = solve(network, conditionIndex);
  const [mesh, base, spacingM] = (() => {
    for (const spacing of SPACINGS_M) {
      const m = loadMesh(network, spacing);
      try {
        return [m, solve(m.network, conditionIndex, {}), spacing] as const;
      } catch (error) {
        if (spacing === SPACINGS_M.at(-1)) throw error;
      }
    }
    throw Error("No usable load nodes.");
  })();
  const nodes = original.rows.map((r) => r.nodeId);
  const limit = tol.absolute + tol.relative * maxAbs([...original.actions.values()].flat());
  const same = (s: State) => {
    if (s.actions.size !== nodes.length || nodes.some((n) => !s.actions.has(n)))
      throw Error("The support list changed.");
  };
  same(base);
  const meshChange = Math.max(
    ...nodes.map((n) => maxAbs(sub(base.actions.get(n)!, original.actions.get(n)!))),
  );
  if (!(meshChange <= limit))
    throw Error(
      "The load nodes changed OPE by " +
        meshChange.toPrecision(3) +
        " kN or kN·m, so lateral loads were not applied.",
    );
  if (nodes.some((n) => base.open.has(n) !== original.open.has(n)))
    throw Error("The load nodes changed a seat state in OPE.");

  // Independent weight check: a mismatch means this study misread a section or component.
  const modelWeightKn = mesh.spans
    .flatMap((s) => s.parts)
    .reduce((sum, p) => sum + (p.section.kgPerM * G * norm(sub(p.b, p.a))) / 1000, 0);
  const declared = [
    ...network.nodes.map((n) => n.externalLoadKn?.[2] ?? 0),
    ...Object.values(network.stressData?.cases?.[base.conditionId]?.loads ?? {}).map((v) => v[2]),
  ].reduce((s, v) => s + v, 0);
  const engineWeightKn = declared - nodes.reduce((s, n) => s + base.actions.get(n)![2], 0);
  const teeKn = teeOverlapKn(network);
  if (!(Math.abs(modelWeightKn - teeKn - engineWeightKn) <= tol.weight * Math.abs(engineWeightKn) + limit))
    throw Error(
      "The pipe weight of this study (" +
        modelWeightKn.toFixed(3) +
        " kN) differs from the engine (" +
        engineWeightKn.toFixed(3) +
        " kN).",
    );

  const positions = new Map(mesh.network.nodes.map((n) => [n.id, n.position as V]));
  const cases: ProjectLateralCase[] = [],
    warnings = new Set([...original.warnings, ...base.warnings]);
  for (const action of ["Wind", "Inertia"] as const)
    for (const direction of Object.keys(DIRECTIONS) as LateralDirection[]) {
      const head = { id: action + " " + direction, action, direction, status: "hold" as const };
      try {
        const loads = nodalLoads(
          mesh,
          action,
          DIRECTIONS[direction],
          action === "Wind" ? windSpeedMS : accelerationG,
        );
        const result = solve(mesh.network, conditionIndex, loads);
        same(result);
        const applied = resultant(Object.entries(loads).map(([id, v]) => [positions.get(Number(id))!, v]));
        const supports = nodes.map((node) => {
          const actionKn = result.actions.get(node)!;
          return { node, actionKn: six(actionKn), changeKn: six(sub(actionKn, base.actions.get(node)!)) };
        });
        // The change of all support actions must equal the load that was sent.
        const residual = sub(resultant(supports.map((s) => [positions.get(s.node)!, s.changeKn])), applied);
        const forceResidualKn = maxAbs(residual.slice(0, 3)),
          momentResidualKnm = maxAbs(residual.slice(3));
        const reach = Math.max(1, ...nodes.map((n) => norm(positions.get(n)!)));
        if (!(forceResidualKn <= limit && momentResidualKnm <= limit * reach))
          throw Error(
            "Support changes do not balance the applied load (" +
              forceResidualKn.toPrecision(3) +
              " kN, " +
              momentResidualKnm.toPrecision(3) +
              " kN·m).",
          );
        const size = (s: { changeKn: Six }) => norm(s.changeKn.slice(0, 3));
        const largest = supports.reduce((a, s) => (size(s) > size(a) ? s : a));
        for (const w of result.warnings) warnings.add(w);
        cases.push({
          ...head,
          solved: true,
          appliedKn: three(applied),
          appliedMomentKnm: applied.slice(3) as Vec3,
          openNodes: nodes.filter((n) => result.open.has(n)),
          lifted: nodes.filter((n) => result.open.has(n) && !base.open.has(n)),
          reseated: nodes.filter((n) => !result.open.has(n) && base.open.has(n)),
          largestChange: { node: largest.node, kn: size(largest) },
          supports,
          equilibrium: { forceResidualKn, momentResidualKnm },
        });
      } catch (error) {
        cases.push({ ...head, solved: false, reason: message(error) });
      }
    }
  if (spacingM !== SPACINGS_M[0])
    warnings.add(
      "The engine rejected load nodes at 1 m, so lateral loads are lumped at up to " + spacingM + " m.",
    );
  const unsolved = cases.filter((c) => !c.solved).map((c) => c.id);
  if (unsolved.length) warnings.add("No support actions are given for " + unsolved.join(", ") + ".");
  if (!base.nonlinear)
    warnings.add("No support of this model can lift, slide or close a gap, so the study is linear.");
  return {
    format: "project-lateral/1",
    status: "hold",
    verdict: null,
    conditionId: base.conditionId,
    engine: wasm.version(),
    units:
      "Global axes, Z up. Applied loads act on the pipe. Support actions are pipe on support at the pipe node, kN and kN·m. Resultant moments about the plant origin.",
    settings: { windSpeedMS, accelerationG, spacingM },
    reference: {
      openNodes: nodes.filter((n) => base.open.has(n)),
      supports: original.rows.map((r) => ({
        node: r.nodeId,
        tag: r.tag,
        type: r.supportType,
        positionM: r.positionM,
        actionKn: six(base.actions.get(r.nodeId)!),
      })),
    },
    checks: { meshChange, modelWeightKn, engineWeightKn, teeOverlapKn: teeKn },
    cases,
    unsolved,
    warnings: [...warnings],
    limitations: [
      "Wind speed and acceleration are entered values, not a site hazard or a code combination. Loads are unfactored and no verdict is given.",
      "Wind uses ASCE 7-16 exposure C with Kd 0.95, Kzt 1, G 0.85 and Cf 0.7, with grade at plant Z = 0. Shielding, uplift and vortex shedding are not included.",
      "Wind acts on the insulated pipe diameter only. Valve bodies, pumps, flanges and equipment have no extra wind area.",
      "Inertia is a uniform static acceleration on pipe, contents, insulation and recorded component masses. It is not a dynamic analysis. A component without a recorded mass counts as pipe.",
      "Branch lengths inside the run pipe of a tee are loaded although the engine omits their weight, so lateral loads are slightly high there.",
      "Supports stay fixed except for movements already in the model. Steel flexibility and lateral load on steel or equipment are not included.",
      "Each state is one static solve with all loads applied together. Load order and repeated sliding are not represented, and other friction states may exist.",
      "Pipe stress, nozzle loads and support capacity are not checked.",
    ],
  };
}

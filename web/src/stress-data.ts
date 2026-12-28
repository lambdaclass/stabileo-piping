import type { PipingNetwork, PipingNode, StressModelData, StressSectionData, Vec3 } from "./types";

// Edits of the model's stress data when runs are split, joined or removed. Its entries are keyed
// by run and point id: a piece without them would fall back to the catalogue wall, no allowance
// and the line's temperature, and a later run given a freed id would take what was left there.

type Keyed = Record<string, unknown>;

const runRecords = ["sections", "miterBends", "pumps", "inlineComponents"];
const pointRecords = ["branches", "pendingBranchSifs", "joints", "snubbers", "guideStops",
  "lineStopStiffnessKnM", "bilinearStops", "fixedDofs", "oneWayDofs"];

type Snubber = NonNullable<StressModelData["snubbers"]>[string][number];

/** Only a rigid snubber exactly along one global axis belongs to its checkbox.
 * Even a small second component is part of the supplied connector direction. */
export function rigidSnubberAxis({direction, stiffnessKnM}: Snubber): number {
  if (stiffnessKnM !== undefined || direction.length !== 3 || !direction.every(Number.isFinite)) return -1;
  const axis = direction.findIndex(value => value !== 0);
  return direction.every((value, i) => i === axis || value === 0) ? axis : -1;
}

/** Preserve the original signed vectors, order and stiffness of all other devices. */
export function editRigidSnubbers(list: Snubber[], axis: number, checked: boolean): Snubber[] {
  if (![0, 1, 2].includes(axis)) throw Error("Choose a global snubber axis.");
  if (!checked) return list.filter(s => rigidSnubberAxis(s) !== axis);
  if (list.some(s => rigidSnubberAxis(s) === axis)) return list;
  const direction: Vec3 = [0, 0, 0];
  direction[axis] = 1;
  return [...list, {direction}];
}

/** Explain which reference would be lost before pruning a point during a geometry edit. */
export function pointReference(net: PipingNetwork, id: number): string | undefined {
  const data = net.stressData;
  for (const [name, c] of Object.entries(data?.cases ?? {})) {
    if (Object.hasOwn(c.loads ?? {}, id)) return `carries a load in case ${name}.`;
    if (Object.hasOwn(c.movements ?? {}, id)) return `has an imposed movement in case ${name}.`;
  }
  if (Array.isArray(data?.nodeLinks) && data.nodeLinks.some(link => link.a === id || link.b === id))
    return "is linked to another node.";
  if (data?.ciiReducerMidpoints?.includes(id)) return "defines an imported reducer.";
  for (const key of pointRecords)
    if (data?.[key] && Object.hasOwn(data[key], id)) return `has structural data (${key}).`;
  if (net.plantEquipment?.some(p => (p as { nodeId?: number })?.nodeId === id))
    return "carries an equipment connection.";
  if (net.linePlans?.some(p => p.breaks.includes(id) || p.welds?.some(w => w.node === id)))
    return "is referenced by a spool break or weld.";
  // A spring preset or directional stiffness can live entirely on the terminal.
  const point = net.nodes?.find(node => node.id === id);
  const support = point?.support;
  if (support && support.kind !== "free") return `carries a support (${support.kind}).`;
  if (point?.externalLoadKn || point?.imposedDisplacementM) return "carries a load or movement.";
  // Append pipe can transfer a demand to an otherwise free endpoint.
  // A zero head or level is a boundary too. Never assign it to a neighbour.
  const h = point?.hydraulic;
  if (!h || (h.kind === "junction" && h.demandM3S === 0)) return;
  const boundary = h.kind === "reservoir" ? `reservoir head of ${h.totalHeadM} m`
    : h.kind === "tank" ? `tank level of ${h.levelM} m`
    : `demand of ${h.demandM3S * 3600} m³/h`;
  return `has a ${boundary}. To remove it intentionally, set Hydraulic BC to Junction with zero demand.`;
}

const caseRuns = (net: PipingNetwork): Keyed[] =>
  Object.values(net.stressData?.cases ?? {}).flatMap((c) => {
    const edges = (c as { edges?: Keyed }).edges;
    return edges ? [edges] : [];
  });

/** A run that is one chord of an imported elbow arc, which cannot be split or joined. */
export function isArcPiece(net: PipingNetwork, edgeId: number): boolean {
  return net.stressData?.sections?.[String(edgeId)]?.bendArc !== undefined;
}

/** Preserve the direction of the straight approaches to a physical arc.
 * Reorienting one would require reconstructing the bend and its stations. */
export function importedBendEdits(net: PipingNetwork, nodes: ReadonlyMap<number,PipingNode>) {
  const stations = new Map<number,string>();
  const ends = new Set<number>();
  const interior = new Set<number>();
  const approaches = new Map<number,{edge:number; station:number}[]>();
  const data = net.stressData;
  const chords = new Set<number>();
  if (Array.isArray(data?.ciiBends)) for (const bend of data.ciiBends) {
    if (Array.isArray(bend?.chords)) for (const id of bend.chords) chords.add(id);
    for (const id of Object.keys(bend?.stations ?? {}))
      stations.set(Number(id), "Coordinates of an imported bend station are locked.");
  }
  if (data?.sections || chords.size) for (const { id, from, to } of net.edges) {
    if (!isArcPiece(net, id) && !chords.has(id)) continue;
    for (const node of [from,to]) {
      stations.set(node, "Coordinates on imported bend E" + id + " are locked.");
      if (ends.has(node)) interior.add(node);
      ends.add(node);
    }
  }
  // A branch attached to an intermediate chord station is not a tangent.
  if (ends.size) for (const { id, from, to, kind } of net.edges) {
    if (kind.kind !== "pipe") continue;
    for (const station of [from,to]) {
      const peer = station === from ? to : from;
      if (!ends.has(station) || interior.has(station) || stations.has(peer)) continue;
      const list = approaches.get(peer) ?? [];
      list.push({edge:id,station});
      approaches.set(peer,list);
    }
  }

  function tangentIssue(id: number, position: Vec3, blocked?: ReadonlyMap<number,unknown>) {
    const runs = approaches.get(id);
    if (!runs) return;
    const old = nodes.get(id)!.position;
    if (old.every((x,j)=>x===position[j])) return;
    for (const {edge,station} of runs) {
      // A movement of the station itself already blocks the entire edit.
      if (blocked?.has(station)) continue;
      const origin = nodes.get(station)?.position;
      if (!origin || !sameRay(origin,old,position))
        return `E${edge} at N${station} joins an imported bend. Move N${id} along the existing pipe without reversing it.`;
    }
  }
  // Joining two nearly collinear runs replaces the immediate neighbour of
  // each tangent with the far end of the other run. Check both rays before
  // removing the point. The ordinary join angle tolerance is too loose here.
  function joinIssue(id: number, a: number, b: number) {
    if (stations.has(id)) return "is a station of an imported bend.";
    for (const {edge,station} of approaches.get(id) ?? []) {
      const origin = nodes.get(station)?.position;
      const old = nodes.get(id)?.position;
      const next = nodes.get(station === a ? b : a)?.position;
      if (!origin || !old || !next || !sameRay(origin,old,next))
        return `would change the direction of E${edge} at imported bend N${station}. Keep the point or align both runs.`;
    }
  }
  return {stations,tangentIssue,joinIssue};
}

// Scale on the largest component. A zero component stays exactly zero.
// Allow subtraction and scaling roundoff when entering oblique coordinates.
function sameRay(origin: Vec3, old: Vec3, next: Vec3): boolean {
  const d = old.map((v,i)=>v-origin[i]);
  const k = d.reduce((k,v,i)=>Math.abs(v)>Math.abs(d[k]) ? i : k,0);
  const scale = (next[k]-origin[k])/d[k];
  if (!Number.isFinite(scale) || scale<=0) return false;
  const roundoff = (i:number) => Math.abs(next[i])+Math.abs(origin[i])+
    scale*(Math.abs(old[i])+Math.abs(origin[i]));
  return d.every((v,i)=>{
    if (v===0) return next[i]===origin[i];
    const error = Math.abs((next[i]-origin[i])-scale*v);
    const bound = 4*Number.EPSILON*(roundoff(i)+Math.abs(v/d[k])*roundoff(k));
    return Number.isFinite(bound) && error<=bound;
  });
}

/** Section data for a straight piece cut from a run whose bend stays on another piece. */
export const withoutBend = (s: StressSectionData): StressSectionData => {
  const { bendFlangedEnds: _ends, bendFlexibilityFactor: _k, ...rest } = s;
  return rest;
};

/**
 * Gives the pieces of run `edgeId`, in order with their share of its length, the run's section
 * and case data. The bend data go with the bend, to the last piece; `fitting` is a valve put
 * between them, which takes the run's temperature and pressure.
 */
export function splitStressData(
  net: PipingNetwork, edgeId: number, pieces: readonly (readonly [id: number, share: number])[], fitting?: number,
): void {
  const data = net.stressData;
  if (!data) return;
  const key = String(edgeId);
  const last = pieces[pieces.length - 1][0];
  const component = data.inlineComponents?.[key];
  if (component && data.inlineComponents) {
    for (const [id, share] of pieces)
      data.inlineComponents[id] = { ...component, massKg: component.massKg * share };
  }
  const section = data.sections?.[key];
  if (section && data.sections) {
    for (const [id, share] of pieces) {
      const own = structuredClone(id === last ? section : withoutBend(section));
      if (section.rigidMassKg !== undefined) own.rigidMassKg = section.rigidMassKg * share;
      data.sections[String(id)] = own;
    }
  }
  for (const edges of caseRuns(net)) {
    if (edges[key] === undefined) continue;
    const ids = [...pieces.map(([id]) => id), ...(fitting === undefined ? [] : [fitting])];
    for (const id of ids) edges[String(id)] = structuredClone(edges[key]);
  }
  const miter = data.miterBends?.[key];
  if (miter && data.miterBends && last !== edgeId) {
    data.miterBends[String(last)] = miter;
    delete data.miterBends[key];
  }
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Keyed).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x) ?? "";

/** Whether two runs carry the same section and case data, so they can become one. */
export function sameStressData(net: PipingNetwork, a: number, b: number): boolean {
  // A join would move a component's mass centroid or merge distinct items.
  if (net.stressData?.inlineComponents?.[a] || net.stressData?.inlineComponents?.[b]) return false;
  const sections = net.stressData?.sections ?? {};
  const shape = (id: number) => {
    const s = sections[String(id)];
    return canonical(s && { ...withoutBend(s), rigidMassKg: s.rigidMassKg === undefined ? undefined : 0 });
  };
  return shape(a) === shape(b)
    && caseRuns(net).every((edges) => canonical(edges[String(a)]) === canonical(edges[String(b)]));
}

/** Joins the data of run `gone` into `kept`; the bend data come from `bend`, the run with the bend. */
export function joinStressData(net: PipingNetwork, kept: number, gone: number, bend?: number): void {
  const data = net.stressData;
  if (!data) return;
  const [k, g] = [String(kept), String(gone)];
  const [a, b] = [data.sections?.[k], data.sections?.[g]];
  if (a && b && data.sections) {
    const from = bend === undefined ? undefined : data.sections[String(bend)];
    const own: StressSectionData = withoutBend(a);
    if (from?.bendFlangedEnds !== undefined) own.bendFlangedEnds = from.bendFlangedEnds;
    if (from?.bendFlexibilityFactor !== undefined) own.bendFlexibilityFactor = from.bendFlexibilityFactor;
    if (a.rigidMassKg !== undefined) own.rigidMassKg = a.rigidMassKg + (b.rigidMassKg ?? 0);
    data.sections[k] = own;
  }
  if (data.miterBends) {
    const miter = bend === undefined ? undefined : data.miterBends[String(bend)];
    delete data.miterBends[k];
    delete data.miterBends[g];
    if (miter) data.miterBends[k] = miter;
  }
}

/** Use the same unsigned decimal keys as the engine. Only copy a map if
 * a key changes. Source and saved-result evidence must remain untouched. */
function numericKeys<T>(map: Record<string, T>, field: string): Record<string, T> {
  if (!map || typeof map !== "object" || Array.isArray(map)) throw Error(`Expected ${field} keyed by ID.`);
  let result = map;
  for (const key of Object.keys(map)) {
    const id = Number(key);
    if (!/^\+?\d+$/.test(key) || !Number.isSafeInteger(id))
      throw Error(`Invalid numeric ID in ${field}: ${key}.`);
    if (key === String(id)) continue;
    if (Object.hasOwn(result, id)) throw Error(`Duplicate numeric ID ${id} in ${field}.`);
    if (result === map) result = {...map};
    result[id] = map[key];
    delete result[key];
  }
  return result;
}

const supportMaps = [
  ["guideStops", "guide_stops", "guide"],
  ["fixedDofs", "fixed_dofs", "flexible"],
  ["oneWayDofs", "one_way_dofs", "flexible"],
  ["snubbers", undefined, undefined], // additional to any support, including a free point
] as const;

/** A saved browser project must use canonical names. Older engines can
 * silently ignore the Rust aliases and still produce an intact digest. */
export function projectStressData(input: unknown) {
  if (!input || typeof input !== "object") return;
  if (Object.hasOwn(input, "stress_data"))
    throw Error("Unsupported stress_data. Use stressData and check the original project.");
  const data = (input as PipingNetwork).stressData;
  if (data) for (const [field, spelling] of supportMaps) {
    if (spelling && Object.hasOwn(data, spelling))
      throw Error(`Unsupported stressData.${spelling}. Use ${field} and check the original project.`);
  }
  return data;
}

// An unrecognized stiffness field would silently turn a flexible device into a rigid one.
// Match the compiler's squared norm, including overflow and underflow, without rounding.
function snubberRows(id: string, rows: unknown) {
  if (!Array.isArray(rows)) throw Error(`Expected a list of snubbers at N${id}.`);
  for (const [i, row] of rows.entries()) {
    const label = `Snubber ${i + 1} at N${id}`;
    if (!row || typeof row !== "object" || Array.isArray(row)) throw Error(`${label}: expected a device.`);
    for (const key of Object.keys(row))
      if (key !== "direction" && key !== "stiffnessKnM")
        throw Error(`${label}: unsupported field ${key}. Use direction and optional stiffnessKnM.`);
    const { direction: v, stiffnessKnM: k } = row;
    const norm2 = Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
      ? v[0]*v[0] + v[1]*v[1] + v[2]*v[2] : NaN;
    if (!Number.isFinite(norm2) || norm2 <= 0) throw Error(`${label}: give a nonzero, finite direction.`);
    if (k != null && (!Number.isFinite(k) || k <= 0))
      throw Error(`${label}: stiffnessKnM must be positive and finite.`);
  }
  return rows as { direction: Vec3; stiffnessKnM?: number | null }[];
}

function sameSnubbers(id: string, requested: unknown, actual: unknown): boolean {
  const rows = snubberRows(id, requested);
  if (!Array.isArray(actual) || actual.length !== rows.length) return false;
  const got = snubberRows(id, actual);
  return rows.every((s, i) => (s.stiffnessKnM ?? null) === (got[i].stiffnessKnM ?? null)
    && s.direction.every((v, j) => v === got[i].direction[j]));
}

// Check only on the way into a project. Deliberate deletion during an edit
// still prunes records belonging to the deleted node.
function checkSupportTargets(net: PipingNetwork) {
  let supports: Map<number, string> | undefined;
  for (const [field, , kind] of supportMaps) {
    const rows = net.stressData?.[field] as Keyed | undefined;
    if (!rows) continue;
    for (const [id, value] of Object.entries(rows)) {
      if (!supports) {
        supports = new Map();
        for (const node of net.nodes) {
          if (supports.has(node.id)) throw Error(`Ambiguous support at duplicate node N${node.id}.`);
          supports.set(node.id, node.support.kind);
        }
      }
      if (field === "snubbers") {
        if (!supports.has(Number(id))) throw Error(`Snubbers refer to missing project node N${id}.`);
        // Legacy JSON null and absence both mean rigid in the engine.
        for (const device of snubberRows(id, value)) if (device.stiffnessKnM === null) delete device.stiffnessKnM;
        continue;
      }
      if (supports.get(Number(id)) !== kind)
        throw Error(`${field} at N${id} requires a ${kind} support at that node.`);
      const valid = field === "guideStops" ? typeof value === "number" && Number.isFinite(value) && value >= 0
        : field === "fixedDofs" ? Array.isArray(value) && value.length === 6 && value.every(v => typeof v === "boolean")
        : Array.isArray(value) && value.length === 3 && value.every(v => v === -1 || v === 0 || v === 1);
      if (!valid) throw Error(`Invalid ${field} at N${id}. Check the original project.`);
    }
  }
}

/** An older WASM can omit a field without a parse error. Compare the input
 * rows with its normalized response before the workbench can attach results. */
export function verifySupportInputs(input: unknown, solved: PipingNetwork) {
  // CII and XML create a new network in Rust. Only project inputs have
  // a source network against which we can check additions as well as losses.
  if (!input || typeof input !== "object") return;
  const source = projectStressData(input);
  for (const [field] of supportMaps) {
    const actual = solved.stressData?.[field] as Keyed | undefined;
    const raw = source?.[field];
    if (raw === undefined && !(field === "snubbers" && actual)) continue;
    const requested = numericKeys(raw === undefined ? {} : raw as Keyed, field);
    if (field === "snubbers" && actual) for (const id of Object.keys(actual))
      if (!Object.hasOwn(requested, id)) throw Error(`The engine returned unexpected snubbers at N${id}.`);
    for (const [id, value] of Object.entries(requested)) {
      const got = actual?.[id];
      const same = field === "snubbers" ? sameSnubbers(id, value, got)
        : Array.isArray(value) ? Array.isArray(got) && value.length === got.length && value.every((v, i) => v === got[i])
        : typeof value === "number" && value === got;
      if (!same) throw Error(`The engine did not retain ${field} at N${id}. Check the project and engine version.`);
    }
  }
}

/** Check the cloned project before pruning. Legacy conversion and offline
 * preview see the original project before a live solve can normalize it. */
export function normalizeStressTargets(net: PipingNetwork, savedFlanges?: unknown): void {
  const data = net.stressData;
  if (!data) {
    checkBendDeclarations(net, savedFlanges);
    return;
  }
  for (const field of [...runRecords, ...pointRecords]) {
    // These fields already require exact project keys and a separate solver echo.
    if (field === "lineStopStiffnessKnM" || field === "pendingBranchSifs") continue;
    const map = data[field];
    if (map !== undefined) data[field] = numericKeys(map as Keyed, field);
  }
  checkSupportTargets(net);
  checkBendDeclarations(net, savedFlanges);
  if (!data.cases) return;
  let points: Set<number> | undefined;
  let runs: Set<number> | undefined;
  const conditions = new Set(net.conditions.map(condition => condition.id));
  if (!conditions.size) conditions.add("DEFAULT");
  for (const [name, c] of Object.entries(data.cases)) {
    if (c.edges !== undefined) {
      c.edges = numericKeys(c.edges, `${name} edges`);
      for (const key of Object.keys(c.edges)) {
        runs ??= new Set(net.edges.map(e => e.id));
        if (!runs.has(Number(key))) throw Error(`${name} references unknown edge E${key}.`);
        if (!conditions.has(name)) throw Error(`Unknown operating condition '${name}' for E${key}.`);
      }
    }
    for (const field of ["loads", "movements"] as const) {
      const rows: Record<string, (number | null)[]> | undefined = c[field];
      if (rows === undefined) continue;
      if (!rows || typeof rows !== "object" || Array.isArray(rows))
        throw Error(`${name} · Expected ${field} keyed by node.`);
      for (const [key, vector] of Object.entries(rows)) {
        const id = Number(key);
        if (!/^\+?\d+$/.test(key) || !Number.isSafeInteger(id))
          throw Error(`${name} · Invalid node key in ${field}: ${key}.`);
        if (key !== String(id)) {
          if (Object.hasOwn(rows, id)) throw Error(`${name} · Duplicate ${field} for N${id}.`);
          // Preserve the row exactly, including prescribed zeros.
          rows[id] = vector;
          delete rows[key];
        }
        if (!Array.isArray(vector) || vector.length !== 6 ||
            !vector.every(v => Number.isFinite(v) || (field === "movements" && v === null)))
          throw Error(`${name} · Invalid ${field} at N${id}. Check all six components.`);
        if (field === "movements" && vector.every(v => v === null)) continue;
        points ??= new Set(net.nodes.map(n => n.id));
        if (!points.has(id)) throw Error(`${name} · ${field} reference unknown node N${id}.`);
        if (!conditions.has(name))
          throw Error(`${name} · ${field} at N${id} reference an unknown operating condition.`);
      }
    }
  }
}

/** Drops the stress data of runs and points that are no longer in the model. */
export function pruneStressData(net: PipingNetwork): void {
  const data = net.stressData;
  if (!data) return;
  const runs = new Set(net.edges.map((e) => String(e.id)));
  const points = new Set(net.nodes.map((n) => String(n.id)));
  const prune = (map: unknown, keep: Set<string>) => {
    if (map && typeof map === "object") for (const key of Object.keys(map)) if (!keep.has(key)) delete (map as Keyed)[key];
  };
  for (const name of runRecords) prune(data[name], runs);
  for (const name of pointRecords) prune(data[name], points);
  for (const c of Object.values(data.cases ?? {}) as Keyed[]) {
    prune(c.edges, runs);
    prune(c.movements, points);
    prune(c.loads, points);
  }
  if (Array.isArray(data.ciiReducerMidpoints)) {
    data.ciiReducerMidpoints = (data.ciiReducerMidpoints as number[]).filter((id) => points.has(String(id)));
  }
  if (Array.isArray(data.ciiBends)) {
    data.ciiBends = (data.ciiBends as { chords: number[] }[]).filter((b) => b.chords.every((id) => runs.has(String(id))));
  }
  if (Array.isArray(data.nodeLinks)) {
    data.nodeLinks = (data.nodeLinks as { a: number; b: number }[]).filter((l) => points.has(String(l.a)) && points.has(String(l.b)));
  }
}

// An intact record from an older engine may have clipped 3 to 2. Check the
// declaration before pruning. The live compiler also checks actual acceptance.
function checkBendDeclarations(net: PipingNetwork, saved: unknown) {
  const sections = net.stressData?.sections;
  let edges: Map<number, PipingNetwork["edges"][number]> | undefined;
  function check(id: string, count: unknown, override: boolean) {
    const field = override ? "flangedBendEnds" : "section bendFlangedEnds";
    if (count !== 0 && count !== 1 && count !== 2)
      throw Error(`E${id}: ${field} must be 0, 1 or 2.`);
    if (!override && count === 0) return;
    edges ??= new Map(net.edges.map(edge => [edge.id, edge]));
    const edge = edges.get(Number(id));
    const section = sections?.[id];
    const chord = section?.bendArc != null;
    if (!edge || edge.kind.kind !== "pipe" || (!chord && !(Number(edge.kind.bendRadiusM) > 0)))
      throw Error(`E${id}: ${field} requires a modeled bend on this edge.`);
    const declared = section?.bendFlangedEnds ?? 0;
    if (override && (chord || declared > 0) && count !== declared)
      throw Error(`E${id}: flangedBendEnds ${count} conflicts with section bendFlangedEnds ${declared}.`);
  }
  if (sections) for (const [id, section] of Object.entries(sections)) {
    if (section?.bendFlangedEnds !== undefined) check(id, section.bendFlangedEnds, false);
    if (section?.bendArc != null) {
      edges ??= new Map(net.edges.map(edge => [edge.id, edge]));
      const kind = edges.get(Number(id))?.kind;
      if (kind?.kind === "pipe" && (kind.bendRadiusM ?? 0) > 0)
        throw Error(`E${id} declares both a bendArc chord and a positive bend_radius_m. Keep only one bend geometry.`);
    }
  }
  // A CII BEND contains one count, even when split into many physical edges.
  const bends = net.stressData?.ciiBends;
  if (edges && Array.isArray(bends)) for (const bend of bends) {
    if (!Array.isArray(bend?.chords)) continue;
    let first: { id: number; count: number } | undefined;
    for (const id of bend.chords) {
      const section = sections?.[id];
      if (!edges.has(id) || section?.bendArc == null) continue;
      const count = section.bendFlangedEnds ?? 0;
      first ??= { id, count };
      if (first.count !== count)
        throw Error(`CII bend chords E${first.id} and E${id} have conflicting bendFlangedEnds (${first.count} and ${count}).`);
    }
  }
  if (saved !== undefined) for (const [id, count] of Object.entries(numericKeys(saved as Keyed, "flangedBendEnds")))
    check(id, count, true);
}

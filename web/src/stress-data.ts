import type { PipingNetwork, StressSectionData } from "./types";

// Edits of the model's stress data when runs are split, joined or removed. Its entries are keyed
// by run and point id: a piece without them would fall back to the catalogue wall, no allowance
// and the line's temperature, and a later run given a freed id would take what was left there.

type Keyed = Record<string, unknown>;

const pointRecords = ["branches", "pendingBranchSifs", "joints", "snubbers", "guideStops",
  "lineStopStiffnessKnM", "bilinearStops", "fixedDofs", "oneWayDofs"];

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

const withoutBend = (s: StressSectionData): StressSectionData => {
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

/** Drops the stress data of runs and points that are no longer in the model. */
export function pruneStressData(net: PipingNetwork): void {
  const data = net.stressData;
  if (!data) return;
  const runs = new Set(net.edges.map((e) => String(e.id)));
  const points = new Set(net.nodes.map((n) => String(n.id)));
  const prune = (map: unknown, keep: Set<string>) => {
    if (map && typeof map === "object") for (const key of Object.keys(map)) if (!keep.has(key)) delete (map as Keyed)[key];
  };
  for (const name of ["sections", "miterBends", "pumps", "inlineComponents"]) prune(data[name], runs);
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

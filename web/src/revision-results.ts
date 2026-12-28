import type { PipingBundle, PipingNetwork } from "./types.ts";

export const revisionMetrics = {
  ratio: "Stress ratio · %",
  sustained: "Sustained stress · MPa",
  expansion: "Expansion stress · MPa",
  movement: "OPE displacement |u| · mm",
  force: "OPE reaction |F| · kN",
  moment: "OPE reaction |M| · kN·m",
  flow: "Flow · m³/h",
  velocity: "Velocity · m/s",
  pressure: "Pressure · bar",
  head: "Total head · m",
};

export type RevisionMetric = keyof typeof revisionMetrics;
export type RevisionTarget = { kind: "edge" | "node"; id: number };
export interface RevisionRow {
  item: string;
  name?: string;
  target?: RevisionTarget;
  before?: number;
  after?: number;
  delta?: number;
  reason?: "Baseline only" | "Current only" | "Run changed" | "No finite pair";
}

export function hydraulicMetric(metric: RevisionMetric) {
  return ["flow", "velocity", "pressure", "head"].includes(metric);
}

export function commonConditions(before: PipingNetwork, after: PipingNetwork) {
  const ids = (net: PipingNetwork) => {
    const list = net.conditions.map(c => c.id);
    if (list.some(id => !id.trim()) || new Set(list).size !== list.length)
      throw new Error("A revision has missing or duplicate condition IDs.");
    return new Set(list);
  };
  const baseline = ids(before);
  return [...ids(after)].filter(id => baseline.has(id));
}

function conditionRows<T extends { conditionId: string }>(list: T[] | undefined, id: string): T {
  const matches = list?.filter(c => c.conditionId === id);
  if (matches?.length !== 1) throw new Error("Missing or ambiguous results for condition " + id + ".");
  return matches[0];
}

export type RevisionComponent = "norm" | "x" | "y" | "z" | "distance";
interface Reading { id: number; value: number; station?: string; vector?: number[] }

function readings(bundle: PipingBundle, metric: RevisionMetric, id: string, component: RevisionComponent): Reading[] {
  function vector(raw: number[], scale = 1) {
    const vector = raw.map(v => v * scale);
    const axis = ["x", "y", "z"].indexOf(component);
    const value = vector.length !== 3 || !vector.every(Number.isFinite) ? NaN
      : axis < 0 ? Math.hypot(...vector) : vector[axis];
    return { vector, value };
  }
  const { stress, hydraulics } = bundle.evaluation;
  if (hydraulicMetric(metric)) {
    // The coupled solve exposes one hydraulic state, using the first condition as fluid reference.
    if (bundle.network.conditions[0]?.id !== id)
      throw new Error("Hydraulic results require the same first operating condition ID in both revisions.");
    if (!hydraulics.converged) throw new Error("Hydraulics did not converge in both revisions.");
    if (metric === "pressure" || metric === "head") {
      return hydraulics.nodes.map(n => ({ id: n.nodeId, value: metric === "head" ? n.totalHeadM : n.pressurePa / 1e5 }));
    }
    return hydraulics.edges.map(e => ({ id: e.edgeId, value: metric === "flow" ? e.flowM3S * 3600 : e.velocityMS }));
  }

  if (!stress.converged) throw new Error("Stress did not converge in both revisions.");
  const multi = bundle.network.conditions.length > 1;
  if (!multi && stress.conditionId !== undefined && stress.conditionId !== id)
    throw new Error("Stress result belongs to a different operating condition.");
  if (metric === "movement") {
    const points = multi ? conditionRows(stress.conditionDisplacements, id).displacements : stress.displacements;
    return (points ?? []).map(p => ({
      id: p.nodeId, station: p.bendPoint, ...vector(p.ope.translationM, 1000),
    }));
  }
  if (metric === "force" || metric === "moment") {
    const supports = multi ? conditionRows(stress.conditionReactions, id).reactions : stress.reactions;
    return supports.map(r => ({
      id: r.nodeId, ...vector(metric === "force" ? r.opeForceKn : r.opeMomentKnm),
    }));
  }
  // Never substitute the envelope or a governing case for absent per-condition results.
  const runs = multi ? conditionRows(stress.conditionStresses, id).edges : stress.elements;
  return runs.map(e => ({
    id: e.edgeId,
    value: metric === "ratio" ? e.governingRatio * 100 : (metric === "sustained" ? e.slMpa : e.seMpa) ?? NaN,
  }));
}

export function compareResults(
  baseline: PipingBundle, current: PipingBundle, metric: RevisionMetric, condition: string,
  component: RevisionComponent = "norm",
): RevisionRow[] {
  const shared = commonConditions(baseline.network, current.network);
  // Hydraulic metrics always use the first condition. Their selector is hidden.
  if (!hydraulicMetric(metric) && !shared.includes(condition))
    throw new Error("Choose an operating condition ID shared by both revisions.");
  const edge = ["ratio", "sustained", "expansion", "flow", "velocity"].includes(metric);
  function index(bundle: PipingBundle) {
    const { nodes, edges } = bundle.network;
    const items = edge ? edges : nodes;
    const entities = new Map(items.map(item => [item.id, item]));
    if (entities.size !== items.length) throw new Error("Duplicate entity ID in revision.");
    const values = new Map<string, Reading>();
    for (const point of readings(bundle, metric, condition, component)) {
      const key = (edge ? "E" : "N") + point.id + (point.station ? " " + point.station : "");
      if (!entities.has(point.id) || values.has(key))
        throw new Error("Unknown or repeated result ID " + key + ".");
      values.set(key, point);
    }
    return { entities, values };
  }
  const a = index(baseline), b = index(current);
  const rows: RevisionRow[] = [];
  for (const item of new Set([...a.values.keys(), ...b.values.keys()])) {
    const left = a.values.get(item), right = b.values.get(item);
    const id = (right ?? left)!.id;
    const old = a.entities.get(id), now = b.entities.get(id);
    const before = Number.isFinite(left?.value) ? left!.value : undefined;
    const after = Number.isFinite(right?.value) ? right!.value : undefined;
    const row: RevisionRow = {
      item, name: now?.name ?? old?.name, before, after,
      target: now && { kind: edge ? "edge" : "node", id },
    };
    if (!left) row.reason = "Current only";
    else if (!right) row.reason = "Baseline only";
    else if (old && now && "from" in old && "from" in now &&
      (old.from !== now.from || old.to !== now.to || old.kind.kind !== now.kind.kind)) row.reason = "Run changed";
    else if (before === undefined || after === undefined || !Number.isFinite(after - before)) row.reason = "No finite pair";
    else if (component === "distance" && left.vector && right.vector) {
      const delta = Math.hypot(...right.vector.map((v, axis) => v - left.vector![axis]));
      if (Number.isFinite(delta)) row.delta = delta;
      else row.reason = "No finite pair";
    } else row.delta = after - before;
    rows.push(row);
  }
  const magnitude = (r: RevisionRow) => r.delta === undefined ? -1 : Math.abs(r.delta);
  return rows.sort((a, b) => magnitude(b) - magnitude(a) || a.item.localeCompare(b.item, "en", { numeric: true }));
}

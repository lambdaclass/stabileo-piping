import type { PipingEdge, PipingNetwork, PipingNode, Vec3 } from "./types.ts";

// The CII importer splits a reducer into two analysis runs. Only their
// shared midpoint is synthetic. Both end faces are real attachment points.
type Reducer = { from: number; mid: number; to: number };

export function importedReducers(net: PipingNetwork, points?: ReadonlyMap<number, PipingNode>) {
  const midpoints = new Map<number, string>();
  const ends = new Map<number, string>();
  const halves = new Map<number, string>();
  const incident = new Map<number, Reducer[]>();
  const mids = new Set(Array.isArray(net.stressData?.ciiReducerMidpoints) ? net.stressData.ciiReducerMidpoints : []);
  const byId = points ?? (mids.size ? new Map(net.nodes.map(n => [n.id, n])) : undefined);
  const pairs = new Map<number, PipingEdge[]>();
  if (mids.size) for (const e of net.edges) {
    for (const id of [e.from, e.to]) if (mids.has(id)) {
      const list = pairs.get(id) ?? [];
      list.push(e);
      pairs.set(id, list);
    }
  }
  for (const [mid, pair] of pairs) {
    if (pair.length !== 2 || pair.some(e => e.kind.kind !== "pipe")) continue;
    const left = pair.find(e => e.to === mid), right = pair.find(e => e.from === mid);
    if (!left || !right || left.from === right.to) continue;
    const reducer = { from: left.from, mid, to: right.to };
    const { from, to } = reducer;
    const a = byId?.get(from), b = byId?.get(to), m = byId?.get(mid);
    // Leave pre-existing unsupported layouts editable, including removal
    // of an existing load or support to recover a valid midpoint.
    if (!a || !b || !m || !centered(a.position, m.position, b.position) ||
        m.support.kind !== "free" || m.externalLoadKn || m.imposedDisplacementM ||
        net.stressData?.snubbers?.[mid]?.length) continue;
    const name = `imported reducer N${from}–N${mid}–N${to}`;
    midpoints.set(mid, `Keep the midpoint of the ${name} free of attachments for CII export`);
    for (const id of [from, to]) ends.set(id, `is an end of the ${name}. Removing it would split the reducer into two pipes on CII export.`);
    for (const e of pair) halves.set(e.id, `E${e.id} is part of the ${name}. Splitting it would lose the CII reducer.`);
    for (const id of [from, mid, to]) {
      const list = incident.get(id) ?? [];
      list.push(reducer);
      incident.set(id, list);
    }
  }

  // Evaluate the complete draft before accepting any individual edit.
  function moveIssue(id: number, position: Vec3, changes?: ReadonlyMap<number, PipingNode>) {
    const at = (n: number) => n === id ? position : (changes?.get(n) ?? byId!.get(n))!.position;
    for (const { from, mid, to } of incident.get(id) ?? []) {
      if (!centered(at(from), at(mid), at(to)))
        return `Imported reducer N${from}–N${mid}–N${to} would export as two pipes. Keep N${mid} halfway between the two faces in the same edit.`;
    }
  }
  return { midpoints, ends, halves, moveIssue };
}

// Same three-dimensional midpoint tolerance as cii_export/geometry.rs.
function centered(a: Vec3, m: Vec3, b: Vec3) {
  const [x, y, z] = m.map((v, j) => v - (a[j] + b[j]) / 2);
  return Math.sqrt(x * x + y * y + z * z) <= 2e-6;
}

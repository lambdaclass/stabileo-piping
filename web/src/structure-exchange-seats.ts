import type { Exchange } from "./structure-exchange.ts";
import type { bareFrame } from "./structure-exchange-frame.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

type Frame = ReturnType<typeof bareFrame>;
type Attachment = { pipeNode: number; rackNode: number; offsetM?: Vec3 };
type Station = { pipeNode: number; rackNode: number; memberId: number; stationM: number; fraction: number };
const xyz = (n: Frame["nodes"][number]): Vec3 => [n.x, n.y, n.z];
const delta = (a: Vec3, b: Vec3) => a.map((x, i) => x - b[i]) as Vec3;
const close = (x: number, y: number) => Math.abs(x - y) <= 1e-8;
const next = (id: number) => {
  if (id >= 0xffffffff) throw Error("No spare rack IDs for interior seats.");
  return id + 1;
};

// The coupling uses a fresh, unloaded solver frame. Never subdivide a file
// carrying point loads or copy the unsplit member's weight to each segment.
export function splitSeats(frame: Frame, exchange: Exchange, net: PipingNetwork, allowOffsets: boolean) {
  const first = exchange.entries[0];
  if (!first?.supports.length) throw Error("Missing coupled support placement.");
  const layout = (entry: typeof first) =>
    JSON.stringify([
      entry.placement,
      entry.toleranceM,
      entry.supports.map(({ pipe, target }) => ({ pipe, target })).sort((a, b) => a.pipe - b.pipe),
    ]);
  const original = layout(first);
  if (!exchange.entries.every((e) => layout(e) === original))
    throw Error("Support placement differs across case pairs.");
  const { originM = [0, 0, 0], rotationZDeg = 0, translationM = [0, 0, 0] } = first.placement;
  const angle = ((rotationZDeg % 360) * Math.PI) / 180,
    c = Math.cos(angle),
    s = Math.sin(angle);
  const stations: Station[] = [],
    attachments: Attachment[] = [];
  const byMember = new Map<number, Station[]>();
  let nodeId = Object.values(frame.nodes).reduce((n, v) => Math.max(n, v.id), 0);
  let memberId = Object.values(frame.elements).reduce((n, v) => Math.max(n, v.id), 0);
  const pipe = new Map(net.nodes.map((n) => [n.id, n.position]));
  for (const { pipe: pipeNode, target: t } of [...first.supports].sort((a, b) => a.pipe - b.pipe)) {
    const problem = Error(
      "Check rack placement at N" +
        pipeNode +
        ". Select a distinct node or a unique point inside a straight member.",
    );
    const position = pipe.get(pipeNode);
    if (!position || !(t.kind === "node" || t.kind === "member")) throw problem;
    const [x, y, z] = delta(position, originM);
    const p: Vec3 = [c * x - s * y + translationM[0], s * x + c * y + translationM[1], z + translationM[2]];
    let rackNode: number, foot: Vec3;
    if (t.kind === "node") {
      rackNode = t.modelNodeId;
      if (!frame.nodes[rackNode]) throw problem;
      foot = xyz(frame.nodes[rackNode]);
    } else {
      const member = frame.elements[t.memberId];
      if (!member || member.nodeI !== t.nodeI || member.nodeJ !== t.nodeJ) throw problem;
      const a = xyz(frame.nodes[t.nodeI]),
        v = delta(xyz(frame.nodes[t.nodeJ]), a);
      const length = Math.hypot(...v),
        relative = delta(p, a);
      const stationM = v.reduce((sum, d, i) => sum + d * relative[i], 0) / length;
      const fraction = stationM / length;
      if (
        !(
          stationM > 1e-6 &&
          length - stationM > 1e-6 &&
          close(t.aM, stationM) &&
          close(t.lengthM, length) &&
          close(t.fraction, fraction)
        )
      )
        throw problem;
      foot = a.map((d, i) => d + v[i] * fraction) as Vec3;
      // Reject ambiguous intersections rather than silently choosing one beam.
      for (const other of Object.values(frame.elements)) {
        if (other.id === member.id) continue;
        const b = xyz(frame.nodes[other.nodeI]),
          u = delta(xyz(frame.nodes[other.nodeJ]), b),
          r = delta(p, b);
        const k = u.reduce((sum, d, i) => sum + d * r[i], 0) / Math.hypot(...u) ** 2;
        if (k > 0 && k < 1 && Math.hypot(...r.map((d, i) => d - k * u[i])) <= first.toleranceM) throw problem;
      }
      rackNode = nodeId = next(nodeId);
      const seat = { pipeNode, rackNode, memberId: t.memberId, stationM, fraction };
      const group = byMember.get(t.memberId) ?? [];
      group.push(seat);
      byMember.set(t.memberId, group);
      stations.push(seat);
    }
    const offsetM = delta(p, foot),
      distance = Math.hypot(...offsetM);
    if (!close(distance, t.distanceM) || !(distance <= first.toleranceM + 1e-9)) throw problem;
    if (distance > 1e-6 && !allowOffsets)
      throw Error("N" + pipeNode + " needs a coincident seat or an explicit rigid offset.");
    attachments.push({ pipeNode, rackNode, ...(distance > 1e-6 ? { offsetM } : {}) });
  }
  if (
    new Set(attachments.map((a) => a.rackNode)).size !== attachments.length ||
    new Set(attachments.map((a) => a.pipeNode)).size !== attachments.length
  )
    throw Error("Coupling needs distinct pipe and rack seats.");
  const segments = [];
  for (const [id, group] of byMember) {
    const m = frame.elements[id];
    const a = xyz(frame.nodes[m.nodeI]),
      v = delta(xyz(frame.nodes[m.nodeJ]), a);
    let left = m.nodeI,
      span = id,
      previous = 0;
    const ids = [id];
    for (const seat of group.sort((a, b) => a.stationM - b.stationM)) {
      if (seat.stationM - previous < 1e-6) throw Error("Use distinct seat stations on M" + id + ".");
      const [x, y, z] = a.map((q, i) => q + seat.fraction * v[i]);
      frame.nodes[seat.rackNode] = { id: seat.rackNode, x, y, z };
      frame.elements[span] = { ...m, id: span, nodeI: left, nodeJ: seat.rackNode };
      previous = seat.stationM;
      left = seat.rackNode;
      span = memberId = next(memberId);
      ids.push(span);
    }
    frame.elements[span] = { ...m, id: span, nodeI: left };
    segments.push({ memberId: id, nodeI: m.nodeI, nodeJ: m.nodeJ, segmentIds: ids });
  }
  return { attachments, stations, segments };
}

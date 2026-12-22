import { equipmentSpec } from "./plant-equipment.ts";
import type { PipingNetwork, PipingNode } from "./types.ts";
import type { RouteRack } from "./bypass-rack.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { sha256Hex } from "./offline/snapshot.ts";

// This is a vertical geometry search on the placed reference. It never binds
// nodes to steel or changes the attachment tolerance used by the exporter.
const maxDropM = 0.25;
export const pathBasis =
  "Raw pipe loads. Beam search up to 250 mm directly below each node. Stabileo export defaults to 5 mm. Candidates do not create attachments. Negative gaps indicate overlap.";
export const pathColumns = [
  "Load path",
  "Candidate",
  "Axis drop mm",
  "Bare gap mm",
  "Insulated gap mm",
  "Review",
];
const mm = (m: number) => Number((m * 1000).toFixed(3));

export function pathReview(net: PipingNetwork, points: PipingNode[], rack?: RouteRack) {
  const source = rack
    ? rack.name + " · placed geometry SHA-256 " + sha256Hex(new TextEncoder().encode(JSON.stringify(rack)))
    : "No visible steel reference";
  const basis = [source, pathBasis, rack?.omitted ? rack.omitted + " profiles missing or skipped." : ""]
    .filter(Boolean)
    .join(" ");
  const nozzles = (net.plantEquipment ?? []).map(equipmentSpec);
  const incident = new Map<number, PipingNetwork["edges"]>();
  for (const e of net.edges)
    for (const id of [e.from, e.to]) {
      if (!incident.has(id)) incident.set(id, []);
      incident.get(id)!.push(e);
    }
  const rows = points.map((node) => {
    const [x, y, z] = node.position;
    const edges = incident.get(node.id) ?? [];
    const equipment = nozzles.filter((e) => e.nodeId === node.id).map((e) => e.tag + " / " + e.nozzle);
    for (const e of edges)
      if (e.kind.kind === "pump")
        equipment.push((e.name || "E" + e.id) + (e.from === node.id ? " suction" : " discharge"));
    const beams = (rack?.beams ?? []).filter(({ a, b }) => {
      const dx = b[0] - a[0],
        dy = b[1] - a[1];
      const fraction = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy);
      return (
        fraction >= 0 &&
        fraction <= 1 &&
        Math.hypot(x - a[0] - fraction * dx, y - a[1] - fraction * dy) <= 1e-6 &&
        z >= a[2] &&
        z - a[2] <= maxDropM + 1e-9
      );
    });
    const candidates = [...equipment, ...beams.map((b) => "M" + b.id)];
    const none = ["", "", ""];
    if (candidates.length > 1)
      return ["Ambiguous", candidates.join(", "), ...none, "Confirm which connection carries the load"];
    if (equipment.length) return ["Equipment", equipment[0], ...none, "Check nozzle and foundation"];
    if (!beams.length)
      return [
        "Unassigned",
        "",
        ...none,
        rack ? "Check steel, pedestal or foundation" : "Show a steel reference to check beams",
      ];
    const beam = beams[0],
      drop = mm(z - beam.a[2]);
    const pipes = edges.flatMap((e) => {
      if (e.kind.kind !== "pipe") return [];
      const section = net.stressData?.sections?.[e.id];
      const od = section?.odM ?? exactPipeOdM(e.kind.dn);
      const insulation = section?.insulationThicknessM ?? e.kind.insulationThicknessM ?? 0;
      return [{ r: (od ?? NaN) / 2, insulation }];
    });
    const fields = ["Beam candidate", candidates[0], drop];
    if (
      !pipes.length ||
      pipes.some((p) => !(p.r > 0 && p.insulation >= 0 && Number.isFinite(p.r + p.insulation)))
    )
      return [...fields, "", "", "Check pipe dimensions"];
    const space = z - beam.top;
    const bare = mm(space - Math.max(...pipes.map((p) => p.r)));
    const insulated = mm(space - Math.max(...pipes.map((p) => p.r + p.insulation)));
    return [
      ...fields,
      bare,
      insulated,
      bare < 0 ? "Pipe overlaps steel" : insulated < 0 ? "Check insulation at shoe" : "Confirm seat detail",
    ];
  });
  return { basis, rows };
}

import { Box3, Vector3 } from "three";
import { nearestBox } from "./bypass-clearance.ts";
import { clearanceSpans } from "./move-clearance.ts";
import { segments } from "./spatial.ts";
import { strainerFrame, type Strainer } from "./strainer.ts";
import type { PipingEdge, PipingNetwork } from "./types.ts";

/** Screen the cap's removal path against installed geometry. Capsule distances
 * bound round parts conservatively at their ends. No extra design gap is assumed. */
export function strainerClearance(net: PipingNetwork, edge: PipingEdge, d: Strainer) {
  const frame = strainerFrame(net, edge, d);
  const cap = new Vector3(...frame.cap), tip = new Vector3(...frame.tip);
  const axis = new Vector3(...frame.branch);
  // Keep tangential contacts in the result even after coordinate subtraction.
  const roundoff = Number.EPSILON * Math.max(cap.length(), tip.length());
  const radius = d.branchDiaMm / 2000 + roundoff;
  const travel = d.pullMm / 1000;
  const bounds = new Box3().setFromPoints([cap, tip]).expandByScalar(radius);
  const conflicts = new Set<string>(), omissions = new Set<string>();

  // Reject objects wholly behind the cap or beyond the final pull plane.
  const station = (point: Vector3) => point.clone().sub(cap).dot(axis);
  function touches(a: Vector3, b: Vector3, pad: number) {
    const s = station(a), t = station(b);
    if (Math.max(s, t) < -pad - roundoff || Math.min(s, t) > travel + pad + roundoff) return false;
    return segments(cap, tip, a, b).distance <= radius + pad;
  }

  for (const box of net.obstacles) {
    const label = "Obstacle " + (box.name || box.id);
    const margin = box.marginM ?? 0;
    if (!Number.isFinite(margin) || margin < 0 || ![0, 1, 2].every(i =>
      Number.isFinite(box.min?.[i]) && Number.isFinite(box.max?.[i]) && box.min[i] <= box.max[i])) {
      omissions.add(label + " has invalid bounds or margin.");
      continue;
    }
    const b = new Box3(new Vector3(...box.min), new Vector3(...box.max)).expandByScalar(margin);
    if (!b.intersectsBox(bounds)) continue;
    const mid = station(b.getCenter(new Vector3()));
    const half = b.getSize(new Vector3()).dot(new Vector3(Math.abs(axis.x), Math.abs(axis.y), Math.abs(axis.z))) / 2;
    if (mid + half < -roundoff || mid - half > travel + roundoff) continue;
    const distance = nearestBox(frame.cap, frame.tip, { min: b.min.toArray(), max: b.max.toArray() }).distance;
    if (distance <= radius) conflicts.add(label);
  }

  try {
    // Include the adjoining bend even when its first half belongs to the host.
    for (const span of clearanceSpans(net, net.edges, 0, omissions)) {
      if (span.edge.id === edge.id && span.bendNode == null) continue;
      if (!bounds.intersectsBox(span.bounds)) continue;
      for (let i = 1; i < span.points.length; i++) {
        if (touches(span.points[i - 1], span.points[i], span.pad)) {
          conflicts.add("Pipe E" + span.edge.id);
          break;
        }
      }
    }
  } catch (error) {
    omissions.add("Pipe check incomplete. " + (error instanceof Error ? error.message : "Check the model geometry."));
  }

  for (const other of net.edges) {
    if (other.id === edge.id || other.strainer === undefined) continue;
    const label = "Strainer E" + other.id;
    try {
      const spec = other.strainer;
      const f = strainerFrame(net, other, spec);
      // The empty pull space of another strainer is not an installed part.
      if (touches(new Vector3(...f.inlet), new Vector3(...f.outlet), spec.bodyDiaMm / 2000) ||
          touches(new Vector3(...f.center), new Vector3(...f.cap), spec.branchDiaMm / 2000))
        conflicts.add(label);
    } catch {
      omissions.add(label + " has invalid geometry.");
    }
  }
  if (new Set(net.edges.map(e => e.id)).size !== net.edges.length)
    omissions.add("Duplicate run IDs. Verify the reported runs.");
  if (net.nodes.some(n => n.support?.kind && n.support.kind !== "free"))
    omissions.add("Check support hardware separately.");
  if (net.plantEquipment?.length || net.nodes.some(n => n.hydraulic?.kind === "tank"))
    omissions.add("Check equipment shells separately.");
  if (net.edges.some(e => e.hydraulicData?.fittings?.length || net.stressData?.inlineComponents?.[e.id]) ||
      net.stressData?.ciiReducerMidpoints?.length || Object.keys(net.stressData?.joints ?? {}).length ||
      Object.keys(net.stressData?.branches ?? {}).length)
    omissions.add("Fitting and joint bodies excluded.");
  return { conflicts: [...conflicts], omissions: [...omissions] };
}

import { longRadiusM } from "./elbow-radius.ts";
import { editNumber } from "./edit-number.ts";
import { importedReducers } from "./imported-reducer.ts";
import type { PipingNetwork, PipingEdge, Vec3 } from "./types.ts";

export const offsetIds = ["add-dx", "add-dy", "add-dz"] as const;

export function readOffsets(values: string[]) {
  const delta: Vec3 = [0, 0, 0];
  for (const [i, id] of offsetIds.entries()) {
    const v = editNumber(values[i] ?? "");
    if (v === undefined) return { field: id, error: `Enter Δ${"XYZ"[i]} in metres. Use 0 for no change.` };
    delta[i] = v;
  }
  const length = Math.hypot(...delta);
  if (!Number.isFinite(length) || length < 0.05)
    return { field: "add-dx", error: "Enter a finite length of at least 0.05 m." };
  return { delta, length };
}

/** Preview and submit both plan the leg on the current inputs. Nothing is changed here. */
export function planLeg(net: PipingNetwork, from: string, values: string[], autoElbow: boolean) {
  const fromId = Number(from);
  const fromNode = net.nodes.find(n => n.id === fromId);
  if (!from || !fromNode) return { field: "add-from-node", error: "Choose the starting node for this element." };
  const midpoint = importedReducers(net).midpoints.get(fromId);
  if (midpoint) return { field: "add-from-node", error: midpoint + "." };
  const offsets = readOffsets(values);
  if (!offsets.delta) return offsets;
  const { delta, length } = offsets;
  const [dx, dy, dz] = delta;
  const position: Vec3 = [...fromNode.position];
  for (const [i, id] of offsetIds.entries()) {
    position[i] += delta[i];
    if (!Number.isFinite(position[i]) || (delta[i] !== 0 && position[i] === fromNode.position[i]))
      return { field: id, error: `Δ${"XYZ"[i]} cannot be represented at N${fromId}. Check the coordinates.` };
  }

  const nextNodeId = net.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
  const nextEdgeId = net.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
  let bend: { edge: PipingEdge; radius: number } | undefined;
  let warning: string | undefined;
  // Turning at a free point where a single pipe arrives: give that pipe a long-radius elbow
  // at its end (the bend radius belongs to the edge entering the corner).
  const incident = net.edges.filter((e) => e.from === fromId || e.to === fromId);
  const arriving = incident.length === 1 && incident[0].to === fromId ? incident[0] : undefined;
  if (autoElbow && arriving?.kind.kind === "pipe" && !(arriving.kind.bendRadiusM! > 0)
      && fromNode.support.kind === "free") {
    const start = net.nodes.find((n) => n.id === arriving.from);
    if (start) {
      const a = fromNode.position.map((v, k) => v - start.position[k]);
      const cos = (a[0] * dx + a[1] * dy + a[2] * dz) / (Math.hypot(...a) * length);
      const radius = longRadiusM(arriving.kind.dn);
      if (cos < 0.9999 && cos > -0.9999 && radius > 0) {
        // The elbow takes R·tan(θ/2) of straight pipe from both legs; the solver drops an elbow
        // that leaves no straight pipe (2 % margin), so say it now instead of after the solve.
        const tangent = radius * Math.tan(Math.acos(cos) / 2);
        const before = net.edges.find((e) => e.to === arriving.from && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0);
        const beforeStart = before && net.nodes.find((n) => n.id === before.from);
        let beforeTrim = 0;
        if (before?.kind.kind === "pipe" && beforeStart) {
          const b = start.position.map((v, k) => v - beforeStart.position[k]);
          const c = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b))));
          if (c < 0.9999) beforeTrim = before.kind.bendRadiusM! * Math.tan(Math.acos(c) / 2);
        }
        if (tangent + beforeTrim < 0.98 * Math.hypot(...a) && tangent < 0.98 * length) {
          bend = { edge: arriving, radius };
        } else {
          warning = `No room for a DN${arriving.kind.dn} elbow at N${fromId}. Each leg needs ${tangent.toFixed(3)} m of tangent. The corner stays sharp.`;
        }
      }
    }
  }

  if (incident.length >= 2 && incident.some(e => e.to === fromId && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0))
    warning = `N${fromId} is an elbow. A branch here ignores its radius. Split a straight run to make a standard tee.`;

  const like = incident.find(e => e.kind.kind === "pipe");
  const pipe = like?.kind.kind === "pipe" ? like.kind : undefined;
  const source = like ?? incident[0];
  const material = source?.material ?? Object.keys(net.materials)[0] ?? "a106";
  const properties = {
    roughnessM: pipe?.roughnessM ?? 4.5e-5, minorLossK: 0.3,
    ...(pipe?.insulationThicknessM ? {
      insulationThicknessM: pipe.insulationThicknessM, insulationDensityKgM3: pipe.insulationDensityKgM3,
    } : {}),
  };
  const outlet = arriving && fromNode.hydraulic.kind === "junction" && fromNode.hydraulic.demandM3S !== 0
    ? fromNode.hydraulic : undefined;
  return { fromNode, nextNodeId, nextEdgeId, position, length, bend, warning, outlet,
    source: source?.id, fromPipe: !!pipe, material, properties };
}

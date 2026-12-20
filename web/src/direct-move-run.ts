import { previewGroupTransform } from "./group-transform.ts";
import { isArcPiece } from "./stress-data.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";

type Runs = number | ReadonlySet<number>;

// A direct drag has no step for reassigning boundary conditions. Keep these
// stations fixed even when a group translation would carry them along.
export function runMoveLock(net: PipingNetwork, runs: Runs): string | undefined {
  const ids = typeof runs === "number" ? new Set([runs]) : runs;
  const selected = net.edges.filter(e=>ids.has(e.id));
  if (!ids.size || selected.length!==ids.size || selected.some(e=>e.kind.kind!=="pipe" || isArcPiece(net,e.id)))
    return "Select existing straight pipes.";
  const points = new Set(selected.flatMap(e=>[e.from,e.to]));
  const nodes = new Map(net.nodes.map(n=>[n.id,n]));
  for (const point of points) {
    const node = nodes.get(point);
    if (!node) return `Missing point N${point}.`;
    const {support, hydraulic, imposedDisplacementM, externalLoadKn} = node;
    if (support.kind !== "free") return `N${point} has a support (${support.kind}). Keep it fixed.`;
    if (hydraulic.kind !== "junction" || hydraulic.demandM3S !== 0)
      return `Keep the hydraulic boundary at N${point} fixed.`;
    if (imposedDisplacementM?.some(v => v !== 0) || externalLoadKn?.some(v => v !== 0))
      return `Keep the imposed movement or load at N${point} fixed.`;
  }
  for (const e of net.edges) {
    if (!points.has(e.from) && !points.has(e.to)) continue;
    if (e.kind.kind!=="pipe" || isArcPiece(net,e.id)) {
      const point=points.has(e.from) ? e.from : e.to;
      return `N${point} connects to ${e.kind.kind === "pipe" ? "an imported bend" : e.kind.kind} E${e.id}.`;
    }
  }
}

export function previewRunMove(net: PipingNetwork, runs: Runs, offset: Vec3): PipingNetwork {
  const lock = runMoveLock(net, runs);
  if (lock) throw Error(lock);
  const ids = typeof runs === "number" ? new Set([runs]) : runs;
  return previewGroupTransform(net, ids, {kind: "translate", offset}).network;
}

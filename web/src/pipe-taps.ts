import { Vector3 } from "three";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { VisualCatalog } from "./catalog.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { pipeSpans } from "./bypass-pipe-clearance.ts";

export type Tap = { edge: number; at: number };
export type TapSite = {
  edge: number;
  from: number;
  length: number;
  min: number;
  max: number;
  middle: number;
  position: (at: number) => Vec3;
};

// Distances are measured from the original node, never from a bend tangent.
// Reserve the straight stub and respect the compiler's 98% trim limit.
export function tapSites(net: PipingNetwork, catalog?: VisualCatalog) {
  const locked = new Set([...(catalog?.lines ?? []), ...(catalog?.reducers ?? [])].map((x) => x.edge));
  for (const e of catalog?.envelopes ?? []) if (e.anchor === "edge") locked.add(e.id);
  const nodes = new Map(net.nodes.map((n) => [n.id, new Vector3(...n.position)]));
  const spans = pipeSpans(net, [], 0, () => 0);
  const bent = new Set(spans.map((s) => s.bendNode));
  const sites = new Map<number, TapSite>();
  for (const { edge, points, bendNode } of spans) {
    const k = edge.kind;
    if (
      bendNode != null ||
      k.kind !== "pipe" ||
      edge.strainer || locked.has(edge.id) || net.stressData?.inlineComponents?.[edge.id] ||
      edge.hydraulicData?.fittings?.length ||
      edge.hydraulicData?.pumpCurve
    )
      continue;
    const od = exactPipeOdM(k.dn);
    if (!od || (k.bendRadiusM && !bent.has(edge.to))) continue;
    const a = nodes.get(edge.from)!,
      b = nodes.get(edge.to)!;
    const delta = b.clone().sub(a),
      length = delta.length();
    if (delta.toArray().filter((v) => v !== 0).length !== 1) continue;
    const stub = Math.max(0.15, od / 2 + (k.insulationThicknessM ?? 0));
    const setback = (trim: number) => Math.max(trim + stub, trim / 0.98 + 1e-6);
    const min = Math.ceil(setback(a.distanceTo(points[0])) * 1000 - 1e-8) / 1000;
    const max = Math.floor((length - setback(b.distanceTo(points[1]))) * 1000 + 1e-8) / 1000;
    if (min > max) continue;
    const middle = Math.round((min + max) * 500) / 1000;
    const position = (at: number): Vec3 =>
      a
        .clone()
        .addScaledVector(delta, at / length)
        .toArray();
    sites.set(edge.id, { edge: edge.id, from: edge.from, min, max, middle, length, position });
  }
  return sites;
}

export function stageTaps(source: PipingNetwork, sites: Map<number, TapSite>, taps: (Tap | undefined)[]) {
  const net = { ...source, nodes: [...source.nodes], edges: [...source.edges] };
  let nextNode = source.nodes.reduce((m, n) => Math.max(m, n.id), 0);
  let nextEdge = source.edges.reduce((m, e) => Math.max(m, e.id), 0);
  const used = new Set<number>();
  const ids = taps.map((tap) => {
    if (!tap) return;
    if (used.has(tap.edge)) throw Error("Choose two different pipes for the tie-ins.");
    used.add(tap.edge);
    const site = sites.get(tap.edge);
    const index = net.edges.findIndex((e) => e.id === tap.edge);
    const edge = net.edges[index];
    if (!site || edge?.kind.kind !== "pipe" || edge.strainer || edge.hydraulicData?.fittings?.length || edge.hydraulicData?.pumpCurve) throw Error("No safe tie-in on E" + tap.edge + ".");
    if (!Number.isFinite(tap.at) || tap.at < site.min || tap.at > site.max)
      throw Error("E" + tap.edge + " needs " + site.min + " to " + site.max + " m from N" + site.from + ".");
    const position = site.position(tap.at);
    if (net.nodes.some((n) => new Vector3(...n.position).distanceTo(new Vector3(...position)) < 1e-7))
      throw Error("Tie-in overlaps an existing point. Pick its node instead.");
    if (++nextNode > 0xffffffff || ++nextEdge > 0xffffffff) throw Error("No free model ID.");
    net.nodes.push({
      id: nextNode,
      position,
      support: { kind: "free" },
      hydraulic: { kind: "junction", demandM3S: 0 },
    });
    const near = { ...edge.kind },
      far = { ...edge.kind };
    delete near.bendRadiusM;
    if (edge.kind.minorLossK != null) {
      near.minorLossK = (edge.kind.minorLossK * tap.at) / site.length;
      far.minorLossK = edge.kind.minorLossK - near.minorLossK;
    }
    let name = edge.name;
    if (name) {
      let suffix = 2;
      while (net.edges.some((e) => e.name === name)) name = edge.name + "." + suffix++;
    }
    net.edges.splice(
      index,
      1,
      { ...structuredClone(edge), to: nextNode, kind: near },
      { ...structuredClone(edge), id: nextEdge, from: nextNode, kind: far, name },
    );
    return nextNode;
  });
  return { net, ids };
}

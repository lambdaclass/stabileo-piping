import type { PipingEdge, PipingNetwork } from "./types.ts";

/** Project metadata only. Confirm the flange faces again at review time. */
export interface PumpDeclaration {
  family: "OH3" | "OH6";
  mounting: "anchored" | "unanchored";
  steelCasing: true;
}

export function pumpDeclaration(value: unknown): PumpDeclaration {
  const d = value as Partial<PumpDeclaration> | null;
  if (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).length !== 3 ||
    (d.family !== "OH3" && d.family !== "OH6") ||
    (d.mounting !== "anchored" && d.mounting !== "unanchored") || d.steelCasing !== true)
    throw Error("Invalid vertical pump declaration. Check family, mounting and casing.");
  return {family: d.family, mounting: d.mounting, steelCasing: true};
}

export function pumpDrawing(value: unknown, vertical: unknown): "doubleSuction" {
  if (value !== "doubleSuction" || vertical !== undefined)
    throw Error("Use the double-suction drawing only on a horizontal pump without a vertical declaration.");
  return value;
}

// The solver sees only geometry and nozzle sizes. Keep the unstripped
// source for restoring the declaration to the same two oriented ports.
export function calculationNetwork(source: unknown) {
  const net = source as Partial<PipingNetwork> | undefined;
  const edges = net?.edges;
  if (!Array.isArray(edges) || !edges.some(e => e?.verticalPump !== undefined || e?.pumpDrawing !== undefined || e?.strainer !== undefined)) return source;
  return {...net, edges: edges.map(edge => {
    if (edge?.verticalPump === undefined && edge?.pumpDrawing === undefined && edge?.strainer === undefined) return edge;
    const {verticalPump: _, pumpDrawing: _drawing, strainer: _strainer, ...rest} = edge;
    return rest;
  })};
}

export function restorePumpDeclarations(edges: PipingEdge[], target: PipingNetwork) {
  const declared = edges.filter(e => e?.verticalPump !== undefined || e?.pumpDrawing !== undefined);
  if (!declared.length) return;
  const byId = new Map(target.edges.map(e => [e.id, e]));
  if (new Set(edges.map(e => e.id)).size !== edges.length || byId.size !== target.edges.length)
    throw Error("Cannot assign pump declarations with duplicate run IDs.");
  for (const source of declared) {
    const edge = byId.get(source.id);
    if (source.kind?.kind !== "pump" || edge?.kind.kind !== "pump" ||
        source.from !== edge.from || source.to !== edge.to || edge.from === edge.to)
      throw Error("Cannot match the pump and its oriented flange nodes at E" + source.id + ".");
    if (source.pumpDrawing !== undefined) edge.pumpDrawing = pumpDrawing(source.pumpDrawing, source.verticalPump);
    if (source.verticalPump !== undefined) edge.verticalPump = pumpDeclaration(source.verticalPump);
  }
}

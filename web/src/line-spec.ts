import { restoreStrainers } from "./strainer.ts";
import { restorePumpDeclarations } from "./pump-declaration.ts";
import { readPlans } from "./line-plan.ts";
import { pipingClassRules } from "./piping-class.ts";
import type { PipingNetwork } from "./types.ts";

/** Workbench drawing references. These labels do not select solver properties. */
export type LineSpec = { number: string; service: string; pipingClass: string };
export type LineChanges = Map<number, LineSpec | null>;

export function lineSpec(value: unknown): LineSpec {
  const spec = value as Partial<LineSpec> | null;
  const field = (v: unknown, name: string, max: number) => {
    if (typeof v !== "string" || /[\u0000-\u001f\u007f]/.test(v) || v.trim().length > max)
      throw Error(name + " must be a single line of up to " + max + " characters.");
    return v.trim();
  };
  const number = field(spec?.number, "Line number", 64);
  if (!number) throw Error("Enter a line number.");
  return {
    number,
    service: field(spec?.service ?? "", "Service", 100),
    pipingClass: field(spec?.pipingClass ?? "", "Piping class", 64),
  };
}

function same(a?: LineSpec, b?: LineSpec) {
  return a?.number === b?.number && a?.service === b?.service && a?.pipingClass === b?.pipingClass;
}

export function lineDirectory(network: PipingNetwork) {
  const lines = new Map<string, LineSpec>();
  for (const e of network.edges) {
    if (!e.lineSpec) continue;
    const spec = e.lineSpec,
      previous = lines.get(spec.number);
    if (previous && !same(spec, previous))
      throw Error("Select every run of " + spec.number + " to change its service or piping class.");
    lines.set(spec.number, spec);
  }
  return lines;
}

export function drawingRegisters(source: unknown) {
  const saved = source as Partial<PipingNetwork> | null;
  const result: Pick<PipingNetwork, "pipingClasses" | "plantEquipment" | "linePlans"> = {};
  for (const key of ["pipingClasses", "plantEquipment"] as const) {
    const rows = saved?.[key];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
      throw Error("Invalid " + key + " register in project.");
    if (rows.length) result[key] = key === "pipingClasses" ? pipingClassRules(rows) : structuredClone(rows);
  }
  const plans=readPlans(saved?.linePlans);
  if(plans.length)result.linePlans=plans;
  return result;
}

// The Rust solver omits drawing metadata. Only restore it to the same run,
// including its orientation. Never infer assignments from array positions.
export function restoreLineSpecs(source: unknown, target: PipingNetwork) {
  Object.assign(target, drawingRegisters(source));
  const input = (source as Partial<PipingNetwork> | null)?.edges;
  if (!Array.isArray(input)) return;
  restorePumpDeclarations(input, target);
  restoreStrainers(input, target);
  if (!input.some((e) => e?.lineSpec != null)) return;
  const byId = new Map(input.map((e) => [e.id, e]));
  if (byId.size !== input.length) throw Error("Duplicate run IDs in the line list.");
  for (const edge of target.edges) {
    const e = byId.get(edge.id);
    if (e?.lineSpec != null && e.from === edge.from && e.to === edge.to) edge.lineSpec = lineSpec(e.lineSpec);
  }
  lineDirectory(target);
}

export function withLineChanges(net: PipingNetwork, changes: LineChanges): PipingNetwork {
  if (!changes.size) return net;
  const edges = net.edges.map((e) => {
    const next = changes.get(e.id);
    if (next === undefined) return e;
    const updated = { ...e };
    if (next === null) delete updated.lineSpec;
    else updated.lineSpec = { ...next };
    return updated;
  });
  const result = { ...net, edges };
  lineDirectory(result);
  return result;
}

export function assignLine(net: PipingNetwork, draft: LineChanges, selected: Set<number>, value: LineSpec | null) {
  if (!selected.size) throw Error("Select runs for this line first.");
  const spec = value === null ? undefined : lineSpec(value);
  const next = new Map(draft);
  let count = 0;
  for (const e of net.edges) {
    if (!selected.has(e.id)) continue;
    count++;
    if (same(e.lineSpec, spec)) next.delete(e.id);
    else next.set(e.id, spec ?? null);
  }
  if (count !== selected.size) throw Error("Selection changed. Reopen the worksheet.");
  withLineChanges(net, next);
  return next;
}

// Loop sizing replaces one run by a directed five-leg chain. Transfer a
// line only when every replacement leg links the original endpoints.
export function restoreLoopLine(source: PipingNetwork, target: PipingNetwork, edgeId: number) {
  const original = source.edges.find((e) => e.id === edgeId);
  if (!original?.lineSpec) return;
  const ids = new Set(source.edges.map((e) => e.id));
  const legs = target.edges.filter((e) => e.id === edgeId || !ids.has(e.id));
  if (legs.length === 1 && legs[0].lineSpec) return;
  const byStart = new Map(legs.map((e) => [e.from, e]));
  const invalid = Error("Cannot trace the line number through the replacement loop.");
  if (legs.length !== 5 || byStart.size !== legs.length) throw invalid;
  let at = original.from;
  for (let i = 0; i < legs.length; i++) {
    const leg = byStart.get(at);
    if (!leg || leg.kind.kind !== "pipe" || (i === 0 && leg.id !== edgeId)) throw invalid;
    byStart.delete(at);
    at = leg.to;
  }
  if (at !== original.to) throw invalid;
  for (const leg of legs) leg.lineSpec = { ...original.lineSpec };
}

// Support placement keeps the run ID on its first piece. Trace only fresh
// interior nodes, never through an existing junction or a second branch.
export function restoreSupportLines(source: PipingNetwork, target: PipingNetwork) {
  restoreLineSpecs(source, target);
  if (!source.edges.some((e) => e.lineSpec)) return;
  const originals = new Set(source.edges.map((e) => e.id));
  const oldNodes = new Set(source.nodes.map((n) => n.id));
  const byId = new Map(target.edges.map((e) => [e.id, e]));
  const next = new Map<number, (typeof target.edges)[number]>();
  const ambiguous = new Set<number>(),
    incoming = new Set<number>();
  for (const e of target.edges) {
    if (incoming.has(e.to)) ambiguous.add(e.to);
    if (next.has(e.from)) ambiguous.add(e.from);
    incoming.add(e.to);
    next.set(e.from, e);
  }
  const labels = new Map<(typeof target.edges)[number], LineSpec>();
  for (const run of source.edges) {
    if (!run.lineSpec) continue;
    let piece = byId.get(run.id);
    if (piece?.from === run.from && piece.to === run.to) continue;
    const invalid = Error("Cannot trace the line number through support placement on E" + run.id + ".");
    if (run.kind.kind !== "pipe" || piece?.from !== run.from) throw invalid;
    while (true) {
      if (!piece || piece.kind.kind !== "pipe" || labels.has(piece)) throw invalid;
      labels.set(piece, run.lineSpec);
      if (piece.to === run.to) break;
      if (oldNodes.has(piece.to) || ambiguous.has(piece.to)) throw invalid;
      piece = next.get(piece.to);
      if (piece && originals.has(piece.id)) throw invalid;
    }
  }
  for (const [piece, spec] of labels) piece.lineSpec = { ...spec };
  lineDirectory(target);
}

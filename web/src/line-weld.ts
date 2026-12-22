import type { PipingNetwork } from "./types.ts";
import type { LineSchedule } from "./line-schedule.ts";
import type { PlannedSpool } from "./line-spools.ts";

/** A weld entered by a reviewer. Model nodes, joints and planning splits never create one. */
export type LineWeld = { id: string; node: number; place: "shop" | "field"; detail: string; source: string };

export const weldPlace = { shop: "Shop", field: "Field" } as const;
export const WELD_HEADER = [
  "Weld ID",
  "Node",
  "Tag",
  "Shop / field",
  "Detail",
  "Source",
  "Connected runs",
  "Spools",
  "Review",
];

const note = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.trim().length <= max && !/[\x00-\x1f\x7f]/.test(value);

/** Validates saved or entered data and returns independent, trimmed records in entry order. */
export function readWelds(value: unknown, line: string): LineWeld[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("Invalid weld register for " + line + ".");
  const ids = new Set<string>();
  return value.map((w) => {
    const id = typeof w?.id === "string" ? w.id.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/.test(id))
      throw Error("Enter a weld ID of up to 20 letters, digits, dots, dashes or slashes on " + line + ".");
    // W-1 and w-1 would be the same mark on a drawing.
    if (ids.has(id.toUpperCase())) throw Error("Duplicate weld ID " + id + " on " + line + ".");
    ids.add(id.toUpperCase());
    if (!Number.isSafeInteger(w.node)) throw Error("Choose a node for weld " + id + ".");
    if (w.place !== "shop" && w.place !== "field") throw Error("Choose shop or field for weld " + id + ".");
    if (!note(w.detail, 160) || !note(w.source, 160))
      throw Error("Enter the joint detail and its source for weld " + id + ", up to 160 characters each.");
    return { id, node: w.node, place: w.place, detail: w.detail.trim(), source: w.source.trim() };
  });
}

/** Nodes at the ends of the runs in this scope. */
export function weldNodes(scope: LineSchedule) {
  const nodes = new Map(scope.rows.flatMap((r) => [r.from, r.to]).map((n) => [n.id, n]));
  return [...nodes.values()].sort((a, b) => a.id - b.id);
}

export function checkWelds(line: LineSchedule, welds: LineWeld[]) {
  const nodes = new Set(weldNodes(line).map((n) => n.id));
  const bad = welds.find((w) => !nodes.has(w.node));
  if (bad) throw Error("Weld " + bad.id + " is at N" + bad.node + ", which is not on this line.");
}

/**
 * Register rows for a full line or one spool. A weld at a shared boundary appears
 * in each adjoining spool, so the full-line register is the one to count.
 */
export function weldTable(
  net: PipingNetwork,
  scope: LineSchedule,
  welds: LineWeld[],
  spools: PlannedSpool[],
  breaks: number[],
  line = scope,
): string[][] {
  const nodes = new Map(weldNodes(scope).map((n) => [n.id, n]));
  const inLine = new Set(line.rows.map((r) => r.id));
  const shared = new Map<number, string[]>();
  for (const plan of net.linePlans ?? []) {
    if (plan.line === line.rows[0]?.lineSpec?.number) continue;
    for (const w of plan.welds ?? []) {
      const entries = shared.get(w.node) ?? [];
      entries.push(plan.line + " / " + w.id);
      shared.set(w.node, entries);
    }
  }
  return [
    WELD_HEADER,
    ...welds
      .filter((w) => nodes.has(w.node))
      .map((w) => [
        w.id,
        "N" + w.node,
        nodes.get(w.node)!.tag,
        weldPlace[w.place],
        w.detail,
        w.source,
        net.edges
          .filter((e) => e.from === w.node || e.to === w.node)
          .map((e) => "E" + e.id + (inLine.has(e.id) ? "" : " (outside line)"))
          .join(", "),
        spools
          .filter((s) => s.line.rows.some((r) => r.from.id === w.node || r.to.id === w.node))
          .map((s) => s.id)
          .join(", ") || "—",
        [
          w.place === "shop" && breaks.includes(w.node) ? "Shop weld at a manual split, confirm" : "Confirm detail",
          ...(shared.has(w.node) ? ["Check for duplicate welds at this node on " + shared.get(w.node)!.join(", ")] : []),
        ].join(". "),
      ]),
  ];
}

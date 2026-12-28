import { readProjectBundle, type PipingNetwork } from "./types.ts";
import type { InputChange as Change } from "./revision-report.ts";

export function compare(before: PipingNetwork, after: PipingNetwork): Change[] {
  const changes: Change[] = [];
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  function visit(item: string, field: string, a: unknown, b: unknown) {
    if (a === b) return;
    if (object(a) && object(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        visit(
          item,
          field ? field + "." + key : key,
          Object.hasOwn(a, key) ? a[key] : undefined,
          Object.hasOwn(b, key) ? b[key] : undefined,
        );
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].some(object)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) visit(item, field + "[" + i + "]", a[i], b[i]);
      return;
    }
    const left = JSON.stringify(a),
      right = JSON.stringify(b);
    if (left === right) return;
    changes.push({
      item,
      field: field || "Entire item",
      state: a === undefined ? "Added" : b === undefined ? "Removed" : "Changed",
      before: left ?? "—",
      after: right ?? "—",
    });
  }
  function index(list: { id: string | number }[]) {
    const map = new Map(list.map((item) => [String(item.id), item]));
    if (map.size !== list.length) throw new Error("Duplicate ID in revision. Cannot match items reliably.");
    return map;
  }
  const groups = { nodes: "N", edges: "E", conditions: "Condition ", obstacles: "Obstacle " };
  for (const key of Object.keys(groups) as (keyof typeof groups)[]) {
    const a = index(before[key]),
      b = index(after[key]);
    for (const id of new Set([...a.keys(), ...b.keys()])) visit(groups[key] + id, "", a.get(id), b.get(id));
  }
  for (const key of ["name", "version", "fluid", "materials", "installTemperatureC", "stressData"] as const) {
    visit("Project", key, before[key], after[key]);
  }
  return changes;
}

export function readBaseline(text: string) {
  const data = JSON.parse(text);
  const net = data?.network ?? data;
  if (
    !net ||
    !net.fluid ||
    !net.materials ||
    !Array.isArray(net.conditions) ||
    !Array.isArray(net.nodes) ||
    !Array.isArray(net.edges) ||
    !net.nodes.every(
      (n: PipingNetwork["nodes"][number]) => Number.isInteger(n?.id) && Array.isArray(n.position),
    ) ||
    !net.edges.every((e: PipingNetwork["edges"][number]) => Number.isInteger(e?.id) && e.kind) ||
    !net.conditions.every((c: PipingNetwork["conditions"][number]) => typeof c?.id === "string")
  ) {
    throw new Error("Choose a saved Piping network JSON file.");
  }
  return { network: readProjectBundle({ network: net }).network, wire: net };
}

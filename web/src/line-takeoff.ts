import type { PipingEdge, PipingNetwork } from "./types.ts";
import type { LineSchedule, ScheduleRow } from "./line-schedule.ts";

export { fittingRegister, FITTINGS_HEADER } from "./line-fittings.ts";

/**
 * Per-line material takeoff and candidate joint register, as plain display text.
 *
 * Both tables list only the runs of the given `LineSchedule` (which may be one numbered
 * line of the network). `materials` groups pipe stock by DN, schedule and material with
 * the same length base as the line schedule and the BOM: the node-to-node distance of
 * `Pipe` and `Bend chord` rows. Valves, pumps, flange and inline spans and rigid links
 * are listed separately as components, never inside the pipe stock. `joints` keys every
 * candidate joint by node and the connected run IDs. It never guesses a weld at an
 * intermediate node, a support, a bend or a flange: only recorded data (pipe joints,
 * branch types, reducer entries, inline components, miter joints) or an explicit
 * connection to equipment produces a row, and the basis column says which. Runs that
 * share a node but are outside the given schedule are referenced as external IDs.
 *
 * Nothing here is a fabrication claim: unknown values stay blank or are named, and a
 * quantity that rests on an incomplete length is marked as such.
 */

export const TAKEOFF_MATERIALS_HEADER = [
  "Section",
  "Item",
  "Tag",
  "DN",
  "Schedule",
  "Material",
  "Quantity",
  "Length (m)",
  "Run IDs",
];
export const TAKEOFF_JOINTS_HEADER = ["Node", "Tag", "Candidate joint", "Basis", "Connected runs"];

const runId = (id: number) => "E" + id;
const nodeId = (id: number) => "N" + id;

const words = (key: string) => {
  const text = key.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
};

// Same rendering as the line schedule: fixed digits, no exponent, no trailing zeros.
const fmtM = (value: number) => (Number(value.toFixed(6)) + 0).toFixed(6).replace(/\.?0+$/, "");

const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpNum = (a: number, b: number) => a - b;

interface StockGroup {
  dn: number;
  schedule: string;
  /** Material ID as recorded on the edges, so unrelated IDs never merge. */
  materialId: string;
  material: string;
  item: string;
  rows: ScheduleRow[];
}

function materialRows(network: PipingNetwork, line: LineSchedule): string[][] {
  const edgeById = new Map<number, PipingEdge>(network.edges.map((e) => [e.id, e]));
  const stock = new Map<string, StockGroup>();
  const components: ScheduleRow[] = [];
  for (const row of line.rows) {
    if (row.kind !== "Pipe" && row.kind !== "Bend chord") {
      components.push(row);
      continue;
    }
    const materialId = edgeById.get(row.id)?.material ?? row.material;
    const key = JSON.stringify([row.dn, row.schedule, materialId, row.kind]);
    const group = stock.get(key);
    if (group) group.rows.push(row);
    else
      stock.set(key, {
        dn: row.dn,
        schedule: row.schedule,
        materialId,
        material: row.material,
        item: row.kind,
        rows: [row],
      });
  }
  const lines: string[][] = [TAKEOFF_MATERIALS_HEADER];
  const groups = [...stock.values()].sort(
    (a, b) =>
      cmpNum(a.dn, b.dn) ||
      cmpText(a.schedule, b.schedule) ||
      cmpText(a.material, b.material) ||
      cmpText(a.item, b.item),
  );
  for (const group of groups) {
    const ids = group.rows.map((r) => r.id).sort(cmpNum);
    const known = group.rows.filter((r) => r.lengthM !== undefined);
    const sum = known.reduce((total, r) => total + r.lengthM!, 0);
    const unknown = group.rows
      .filter((r) => r.lengthM === undefined)
      .map((r) => r.id)
      .sort(cmpNum);
    const length = unknown.length
      ? fmtM(sum) + " (+" + unknown.map(runId).join(" ") + " length unknown)"
      : fmtM(sum);
    lines.push([
      "Pipe stock",
      group.item,
      "",
      String(group.dn),
      group.schedule,
      group.material,
      String(group.rows.length),
      length,
      ids.map(runId).join(" "),
    ]);
  }
  for (const row of components)
    lines.push([
      "Component",
      row.kind,
      row.tag,
      String(row.dn),
      row.schedule,
      row.material,
      "1",
      "",
      runId(row.id),
    ]);
  return lines;
}

interface Candidate {
  joint: string;
  basis: string;
}

// Classify one node from the whole network, so connections to runs outside the given
// schedule are seen. Returns undefined where no joint is implied or recorded.
function classify(network: PipingNetwork, id: number, edges: PipingEdge[]): Candidate | undefined {
  const data = network.stressData;
  const joint = data?.joints?.[id];
  if (joint) return { joint: words(joint), basis: "recorded joint" };
  if (edges.length > 2) {
    const type = data?.branches?.[id];
    return type
      ? { joint: words(type) + " branch connection", basis: "recorded branch" }
      : { joint: "Branch connection, type not recorded", basis: "uncertain" };
  }
  const pipes = edges.filter((e) => e.kind.kind === "pipe");
  if (edges.length === 2 && pipes.length === 2 && pipes[0].kind.dn !== pipes[1].kind.dn) {
    const label = "Size change DN" + pipes[0].kind.dn + " / DN" + pipes[1].kind.dn;
    if (data?.ciiReducerMidpoints?.includes(id))
      return { joint: label + " (reducer recorded)", basis: "reducer recorded" };
    if (edges.some((e) => e.hydraulicData?.fittings?.some((f) => f.kind === "transition")))
      return { joint: label, basis: "hydraulic transition on adjoining run, confirm fitting and location" };
    return { joint: label + " (no reducer entry)", basis: "no reducer entry" };
  }
  const equipment = edges.find((e) => e.kind.kind === "valve" || e.kind.kind === "pump");
  if (equipment) {
    const tag = equipment.name?.trim() ? " " + equipment.name : "";
    return {
      joint: "Connection to " + equipment.kind.kind + tag + " (" + runId(equipment.id) + ")",
      basis: "joint type not recorded",
    };
  }
  const span = edges.find(
    (e) => data?.inlineComponents?.[e.id] !== undefined || data?.sections?.[e.id]?.rigidMassKg != null,
  );
  if (span) {
    const component = data?.inlineComponents?.[span.id];
    const item = component ? (component.kind === "flange" ? "Flange pair" : "Inline component") : "Rigid link";
    return { joint: item + " on " + runId(span.id) + ", not a weld", basis: "recorded component" };
  }
  // A bend corner carries the bend in its run; the only recorded exception is a miter.
  const carrier = edges.find(
    (e) =>
      e.to === id && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0 && !data?.sections?.[e.id]?.bendArc,
  );
  if (carrier) {
    const miterJoints = data?.miterBends?.[carrier.id]?.joints;
    if (miterJoints)
      return {
        joint:
          "Miter bend, " + miterJoints + (miterJoints === 1 ? " joint" : " joints") + " on " + runId(carrier.id),
        basis: "recorded",
      };
    return undefined;
  }
  // An imported bend chord ends at the arc tangents: still a bend, no guessed weld.
  if (edges.some((e) => data?.sections?.[e.id]?.bendArc)) return undefined;
  // Intermediate node, support-only node or line end: no candidate joint.
  return undefined;
}

function jointRows(network: PipingNetwork, line: LineSchedule): string[][] {
  const scoped = new Map<number, Set<number>>();
  for (const row of line.rows) {
    for (const id of new Set([row.from.id, row.to.id])) {
      const set = scoped.get(id);
      if (set) set.add(row.id);
      else scoped.set(id, new Set([row.id]));
    }
  }
  const incident = new Map<number, PipingEdge[]>();
  for (const edge of network.edges)
    for (const id of [edge.from, edge.to]) {
      const list = incident.get(id);
      if (list) list.push(edge);
      else incident.set(id, [edge]);
    }
  const nodeById = new Map(network.nodes.map((n) => [n.id, n]));
  const rows: string[][] = [TAKEOFF_JOINTS_HEADER];
  for (const id of [...scoped.keys()].sort(cmpNum)) {
    const edges = incident.get(id) ?? [];
    const inScope = scoped.get(id)!;
    const connected = edges
      .map((e) => e.id)
      .sort(cmpNum)
      .map((eid) => (inScope.has(eid) ? runId(eid) : runId(eid) + " (outside line)"));
    const candidate = classify(network, id, edges);
    if (candidate)
      rows.push([nodeId(id), nodeById.get(id)?.name ?? "", candidate.joint, candidate.basis, connected.join(", ")]);
  }
  return rows;
}

export function lineTakeoff(
  network: PipingNetwork,
  line: LineSchedule,
): { materials: string[][]; joints: string[][] } {
  return { materials: materialRows(network, line), joints: jointRows(network, line) };
}

import { lineGroups, type LineSchedule, type ScheduleRow } from "./line-schedule.ts";
import type { PipingNetwork } from "./types.ts";

export interface PlannedSpool {
  id: string;
  line: LineSchedule;
  terminals: number[];
}

/**
 * Connected groups for planning drawings. Breaks identify model nodes,
 * not welds, cuts or actual fitting faces. A loop with one break remains
 * connected via the other side and lists that terminal only once.
 */
export function planSpools(network: PipingNetwork, line: LineSchedule, breaks: number[]): PlannedSpool[] {
  const edges = new Map(network.edges.map((e) => [e.id, e]));
  const nodes = new Set(network.nodes.map((n) => n.id));
  const seen = new Set<number>();
  const degree = new Map<number, number>();
  for (const e of network.edges) {
    for (const n of [e.from, e.to]) degree.set(n, (degree.get(n) ?? 0) + 1);
  }
  const incident = new Map<number, ScheduleRow[]>();
  const pipe: ScheduleRow[] = [];
  for (const row of line.rows) {
    const edge = edges.get(row.id);
    if (!edge || edge.from !== row.from.id || edge.to !== row.to.id || seen.has(row.id))
      throw Error("Refresh the line schedule before planning E" + row.id + ".");
    seen.add(row.id);
    if (row.kind !== "Pipe" && row.kind !== "Bend chord") continue;
    pipe.push(row);
    for (const n of [row.from.id, row.to.id]) {
      if (!nodes.has(n)) throw Error("Missing node N" + n + " on E" + row.id + ".");
      const list = incident.get(n);
      if (list) list.push(row);
      else incident.set(n, [row]);
    }
  }

  // A connection to a run outside the drawing is still a boundary, even
  // when the visible portion looks like a continuous two-leg pipe.
  const data = network.stressData;
  const boundary = new Set(data?.ciiReducerMidpoints);
  for (const [n, rows] of incident) {
    if (
      degree.get(n) !== 2 ||
      rows.length !== 2 ||
      data?.joints?.[n] ||
      data?.branches?.[n] ||
      rows[0].lineSpec?.number !== rows[1].lineSpec?.number
    )
      boundary.add(n);
  }
  const requested = new Set<number>();
  for (const n of breaks) {
    if (!Number.isSafeInteger(n) || !incident.has(n))
      throw Error("Choose a break node on this line. N" + n + " is not on its pipe runs.");
    if (requested.has(n)) throw Error("Duplicate spool break at N" + n + ".");
    if (boundary.has(n)) throw Error("N" + n + " is already a spool boundary.");
    requested.add(n);
    boundary.add(n);
  }

  const owner = new Map<number, number>();
  const groups: { rows: ScheduleRow[]; terminals: Set<number>; first: number }[] = [];
  for (const seed of pipe) {
    if (owner.has(seed.id)) continue;
    const index = groups.length;
    const group = { rows: [] as ScheduleRow[], terminals: new Set<number>(), first: seed.id };
    groups.push(group);
    const stack = [seed];
    while (stack.length) {
      const row = stack.pop()!;
      if (owner.has(row.id)) continue;
      owner.set(row.id, index);
      group.first = Math.min(group.first, row.id);
      for (const n of [row.from.id, row.to.id]) {
        if (boundary.has(n)) group.terminals.add(n);
        else for (const other of incident.get(n)!) if (!owner.has(other.id)) stack.push(other);
      }
    }
  }
  // Preserve schedule route order, gaps and tangent lengths from the full
  // installation. Rebuilding a sub-network would drop the far-side fittings.
  for (const row of pipe) groups[owner.get(row.id)!].rows.push(row);
  return groups
    .sort((a, b) => a.first - b.first)
    .map(({ rows, terminals }, i) => {
      const id = "SP-" + String(i + 1).padStart(2, "0");
      const scoped = lineGroups({ ...line, rows })[0].schedule;
      return {
        id,
        line: { ...scoped, name: line.name + " · " + id },
        terminals: [...terminals].sort((a, b) => a - b),
      };
    });
}

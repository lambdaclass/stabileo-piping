import type { PipingNetwork } from "./types.ts";
import type { LineSchedule, ScheduleRow } from "./line-schedule.ts";

/**
 * Per-run straight length and end preparation review on an already planned
 * LineSchedule. Pure and deterministic: same inputs, same strings.
 *
 * Length base and bend tangents mirror line-schedule.ts exactly:
 * - centreline is the node-to-node distance of the run (the BOM base), in mm;
 * - each end deducts the tangent R tan(theta/2) of the bend corner recorded at
 *   that node, whether or not this run carries the radius;
 * - tangent-to-tangent is centreline less both tangents; it stays "unknown"
 *   when the length is missing, a corner is unresolved, or the tangents
 *   overlap (the schedule records a gap in those cases).
 *
 * User end deductions are echoed only for a run of this line whose allowance
 * entry supplies both deductions and a source. Entries for runs outside this
 * line are ignored; invalid entries for runs of this line throw. Nothing here
 * is a cut length and nothing implies fabrication approval: tees, reducers,
 * flanges and weld gaps are not deducted.
 */

export interface SpoolAllowance {
  run: number;
  fromMm: number;
  toMm: number;
  source: string;
}

export const spoolLengthColumns = [
  "Run",
  "Tag",
  "Type",
  "Route",
  "Nodes",
  "DN",
  "Schedule",
  "Material",
  "Centreline (mm)",
  "Tangent deduction at from (mm)",
  "Tangent deduction at to (mm)",
  "Tangent-to-tangent (mm)",
  "User end deduction at from (mm)",
  "User end deduction at to (mm)",
  "Deduction source",
  "Net after user end deductions (mm) - review only, not a fabrication cut length",
  "Notes",
];

const UNKNOWN = "unknown";
const NA = "n/a";
// Same rounding as the mm() helper of line-schedule.ts, without the unit suffix:
// the column headers carry the unit.
const mm = (value: number) => String(+(value * 1000).toFixed(2));
const mmIn = (valueMm: number) => String(+valueMm.toFixed(2));

/** Allowance entries that name a run of this line, validated. Others are ignored. */
function activeAllowances(line: LineSchedule, allowances: SpoolAllowance[]): Map<number, SpoolAllowance> {
  if (!Array.isArray(allowances)) throw Error("allowances must be an array of {run, fromMm, toMm, source}.");
  const rows = new Map<number, ScheduleRow>();
  for (const row of line.rows) {
    if (rows.has(row.id)) throw Error("Resolve duplicate run ID E" + row.id + " in the line schedule.");
    rows.set(row.id, row);
  }
  const active = new Map<number, SpoolAllowance>();
  for (const entry of allowances) {
    if (typeof entry !== "object" || entry === null) continue;
    const run = (entry as SpoolAllowance).run;
    if (!Number.isSafeInteger(run) || !rows.has(run)) continue;
    if (active.has(run)) throw Error("Duplicate allowance entry for E" + run + ".");
    const { fromMm, toMm, source } = entry as SpoolAllowance;
    if (
      typeof fromMm !== "number" ||
      !Number.isFinite(fromMm) ||
      fromMm < 0 ||
      typeof toMm !== "number" ||
      !Number.isFinite(toMm) ||
      toMm < 0
    )
      throw Error("Invalid allowance for E" + run + ": fromMm and toMm must be finite, non-negative millimetres.");
    if (typeof source !== "string" || !source.trim())
      throw Error("Invalid allowance for E" + run + ": source must be a non-empty string.");
    active.set(run, { run, fromMm, toMm, source });
  }
  return active;
}

/** One header row, then one row per run of the line, in schedule order. */
export function spoolLengths(network: PipingNetwork, line: LineSchedule, allowances: SpoolAllowance[]): string[][] {
  const edges = new Map(network.edges.map((e) => [e.id, e]));
  if (edges.size !== network.edges.length) throw Error("Resolve duplicate run IDs before reviewing spool lengths.");
  const nodes = new Map(network.nodes.map((n) => [n.id, n.position]));
  if (nodes.size !== network.nodes.length)
    throw Error("Resolve duplicate node IDs before reviewing spool lengths.");
  const active = activeAllowances(line, allowances);
  const rows: string[][] = [spoolLengthColumns.slice()];
  for (const row of line.rows) {
    const edge = edges.get(row.id);
    if (
      !edge ||
      edge.from !== row.from.id ||
      edge.to !== row.to.id ||
      [row.from, row.to].some((n) => JSON.stringify(n.position) !== JSON.stringify(nodes.get(n.id)))
    )
      throw Error("Refresh the line schedule before reviewing E" + row.id + ".");

    const isPipe = row.kind === "Pipe";
    const centreline = row.lengthM !== undefined ? mm(row.lengthM) : UNKNOWN;
    // The full schedule resolves bends before partitioning at line or spool boundaries.
    const dim = (length?: number) => (!isPipe ? NA : length === undefined ? UNKNOWN : mm(length));
    const straightM = row.straightM;
    const fromTangent = dim(row.tangentFromM),
      toTangent = dim(row.tangentToM),
      tangentToTangent = dim(straightM);
    const allowance = active.get(row.id);
    const fromDeduction = allowance ? mmIn(allowance.fromMm) : NA;
    const toDeduction = allowance ? mmIn(allowance.toMm) : NA;
    const source = allowance ? allowance.source : "";
    const net = !allowance
      ? NA
      : !isPipe
        ? NA
        : straightM !== undefined
          ? mm(straightM - (allowance.fromMm + allowance.toMm) / 1000)
          : UNKNOWN;

    const notes: string[] = [];
    if (row.kind === "Bend chord" && row.bend)
      notes.push(
        "recorded bend arc chord, radius " +
          mm(row.bend.radiusM) +
          " mm" +
          (row.bend.angleDeg !== undefined ? ", angle " + +row.bend.angleDeg.toFixed(3) + " deg" : ""),
      );
    else if (row.kind === "Bend chord") notes.push("recorded bend arc chord, radius not recorded");
    else if (!isPipe) notes.push("not straight pipe - no tangent deductions");
    if (row.bend?.joints !== undefined) notes.push("miter bend, " + row.bend.joints + " joints at To");
    if (row.against) notes.push("walked against the route direction");
    if (allowance) notes.push("end deductions per " + allowance.source);
    if (net !== NA && net !== UNKNOWN && Number(net) < 0) notes.push("net is negative - check the allowances");
    notes.push(...row.gaps);

    rows.push([
      "E" + row.id,
      row.tag,
      row.kind,
      String(row.route),
      "N" + row.from.id + "-N" + row.to.id,
      String(row.dn),
      row.schedule,
      row.material,
      centreline,
      fromTangent,
      toTangent,
      tangentToTangent,
      fromDeduction,
      toDeduction,
      source,
      net,
      notes.join("; "),
    ]);
  }
  return rows;
}

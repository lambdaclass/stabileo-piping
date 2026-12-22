import { pathColumns, pathReview } from "./line-load-path.ts";
import type { RouteRack } from "./bypass-rack.ts";
import type { PipingNetwork, SupportLoadSheet, SupportSheetRow } from "./types.ts";
import type { LineSchedule } from "./line-schedule.ts";
import { supportText } from "./line-schedule.ts";
import { verifySheetRates } from "./line-stop-input.ts";
import { seatChange } from "./support-seats.ts";

export const supportBasis =
  "Pipe on support · global Z up · raw SUS and OPE totals. The editor shows adjusted support reactions on the pipe. It scales the change from held SUS and may use different coupled inputs. Count a shared node only once.";
const factorTitle = "OPE factor (unapplied)";
const cases = ["SUS", "OPE"] as const;
const vectorLabels = ["FX kN", "FY kN", "FZ kN", "MX kN·m", "MY kN·m", "MZ kN·m"];
const fmt = (v?: number) => (v == null ? "—" : String(Number(v.toPrecision(7))));
const mm = (v?: number) => (v == null ? "—" : fmt(1000 * v));
const good = (v: number[] | undefined, n: number) => v?.length === n && v.every(Number.isFinite);

function referencePair(sheet: SupportLoadSheet, points: PipingNetwork["nodes"]) {
  if (
    sheet.schema !== "piping-support-loads/2" ||
    !sheet.converged ||
    sheet.initialStiffnessOnly !== false ||
    sheet.axes.verticalAxis !== "Z" ||
    sheet.units.force !== "kN" ||
    sheet.units.moment !== "kN·m" ||
    sheet.units.length !== "m"
  )
    throw Error("Unsupported or incomplete support sheet for " + sheet.conditionId);
  const indices = cases.map((id) => {
    const columns = sheet.cases.map((c) => c.id);
    const index = columns.indexOf(id);
    if (index < 0 || index !== columns.lastIndexOf(id) || !sheet.cases[index].reference)
      throw Error("Missing or ambiguous " + id + " total for " + sheet.conditionId);
    return index;
  });
  const rows = new Map(sheet.supports.map((s) => [s.nodeId, s]));
  if (rows.size !== sheet.supports.length) throw Error("Duplicate support on " + sheet.conditionId);
  return points.map((node) => {
    const row = rows.get(node.id);
    if (
      !row ||
      row.supportType !== node.support.kind ||
      !good(row.positionM, 3) ||
      row.positionM.some((v, i) => Math.abs(v - node.position[i]) > 1e-9) ||
      !Number.isFinite(row.operatingReactionFactor) ||
      row.loads.length !== sheet.cases.length ||
      indices.some((i) => !good(row.loads[i], 6))
    )
      throw Error("Missing or inconsistent support N" + node.id + " on " + sheet.conditionId);
    return { row, loads: indices.map((i) => row.loads[i]) };
  });
}

function seatInfo(seat: SupportSheetRow["verticalSeat"]) {
  if (!seat) return { change: "—", openings: ["—", "—"], states: ["—", "—"] };
  const states = [seat.sustained, seat.operating];
  const gap = [seat.sustainedOpeningM, seat.operatingOpeningM];
  if (
    !states.every((s) => ["open", "closed", "unknown"].includes(s)) ||
    gap.some((v) => v !== undefined && !Number.isFinite(v))
  )
    throw Error("Invalid vertical seat data.");
  return { change: seatChange(seat), openings: gap.map(mm), states };
}

export function lineSupports(
  net: PipingNetwork,
  scope: LineSchedule,
  sheets: SupportLoadSheet[],
  rack?: RouteRack,
) {
  const ends = new Set(scope.rows.flatMap((r) => [r.from.id, r.to.id]));
  const included = new Set(sheets.flatMap((s) => s.supports.map((r) => r.nodeId)));
  const points = net.nodes
    .filter((n) => ends.has(n.id) && (n.support.kind !== "free" || included.has(n.id)))
    .sort((a, b) => a.id - b.id);
  const conditions = net.conditions.length ? net.conditions.map((c) => c.id) : ["DEFAULT"];
  if (
    new Set(conditions).size !== conditions.length ||
    conditions.length !== sheets.length ||
    sheets.some((s, i) => s.networkName !== net.name || s.conditionId !== conditions[i])
  )
    throw Error("Missing or mismatched support conditions.");
  const lines = new Map<number, Set<string>>();
  for (const e of net.edges)
    for (const id of [e.from, e.to]) {
      if (!lines.has(id)) lines.set(id, new Set());
      lines.get(id)!.add(e.lineSpec?.number || "Unassigned");
    }
  const locations = [["Node", "Tag", "Restraint", "X m", "Y m", "Z m", "Connected lines"]];
  for (const n of points) {
    const rate = net.stressData?.lineStopStiffnessKnM?.[n.id];
    const axial =
      n.support.kind === "lineStop" ? " · axial " + (rate === undefined ? "automatic" : rate + " kN/m") : "";
    locations.push([
      "N" + n.id,
      n.name || "",
      (supportText(n.support) || "Other restraint") + axial,
      ...n.position.map(fmt),
      [...lines.get(n.id)!].join(", "),
    ]);
  }
  const actions = [["Node", "Condition", "Case", "Seat", "Opening mm", ...vectorLabels, factorTitle]];
  const rows = [
    [
      "Node",
      "Tag",
      "Type",
      "Condition",
      "SUS FZ kN",
      "OPE FZ kN",
      "Vertical seat",
      "SUS gap mm",
      "OPE gap mm",
      "Connected lines",
    ],
  ];
  const paths = pathReview(net, points, rack);
  const pathRows = [["Node", "Condition", "SUS FZ kN", "OPE FZ kN", ...pathColumns]];
  const warnings = [["Condition", "Support sheet warning"]];
  const method = [["Condition", "Solver note"]];
  const csv: (number | string)[][] = [
    [
      ...locations[0],
      ...actions[0].slice(1, -1),
      "Vertical seat change",
      "Load basis",
      "Solver warnings",
      ...pathColumns,
      "Path basis",
      "operatingReactionFactor",
      "Solver notes",
    ],
  ];
  for (const sheet of sheets) {
    verifySheetRates(net, sheet);
    for (const note of sheet.notes) method.push([sheet.conditionId, note]);
    const notes = [...sheet.warnings, ...(sheet.transferIssue ? [sheet.transferIssue] : [])];
    for (const note of notes) warnings.push([sheet.conditionId, note]);
    for (const [i, { row, loads }] of referencePair(sheet, points).entries()) {
      const [node, tag, , , , , connected] = locations[i + 1];
      const { change, openings, states } = seatInfo(row.verticalSeat);
      pathRows.push([
        node,
        sheet.conditionId,
        ...loads.map((l) => fmt(l[2])),
        ...paths.rows[i].map((v) => (v === "" ? "—" : String(v))),
      ]);
      rows.push([
        node,
        tag,
        row.supportType,
        sheet.conditionId,
        ...loads.map((l) => fmt(l[2])),
        change,
        ...openings,
        connected,
      ]);
      cases.forEach((c, j) => {
        const action = [sheet.conditionId, c, states[j], openings[j], ...loads[j].map(fmt)];
        actions.push([node, ...action, fmt(row.operatingReactionFactor)]);
        const opening = c === "SUS" ? row.verticalSeat?.sustainedOpeningM : row.verticalSeat?.operatingOpeningM;
        csv.push([
          node,
          tag,
          locations[i + 1][2],
          ...row.positionM,
          connected,
          sheet.conditionId,
          c,
          states[j],
          opening == null ? "" : 1000 * opening,
          ...loads[j],
          change,
          supportBasis,
          notes.join(" | "),
          ...paths.rows[i],
          paths.basis,
          row.operatingReactionFactor,
          sheet.notes.join(" | "),
        ]);
      });
    }
  }
  return { locations, rows, actions, warnings, method, csv, pathRows, pathBasis: paths.basis };
}

export type SupportReview = ReturnType<typeof lineSupports>;

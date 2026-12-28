import { transferBasis, totalsBasis } from "./support-transfer.ts";
import { spoolDetailSheets } from "./spool-detail.ts";
import { supportBasis, type SupportReview } from "./line-supports.ts";
import type { PipingNetwork } from "./types.ts";
import type { LineSchedule } from "./line-schedule.ts";
import type { PlannedSpool } from "./line-spools.ts";
import { lineDrawing, rowsPerSheet, type SheetInfo } from "./line-drawing.ts";
import { linePackage } from "./line-package.ts";
import { fittingRegister, lineTakeoff } from "./line-takeoff.ts";
import { spoolLengths } from "./spool-lengths.ts";
import { loadAxes, type PlacedEquipment } from "./plant-equipment.ts";
import type { EquipmentLoadRow } from "./plant-equipment-loads.ts";
import { componentCells, componentColumns, unmatchedDatasheets } from "./class-component.ts";
import { wallCells, wallColumns } from "./class-wall.ts";
import { statusNames, type ClassRow } from "./piping-class.ts";
import type { EndAllowance } from "./line-plan.ts";
import { checkWelds, weldTable, type LineWeld } from "./line-weld.ts";

export function reviewFor(
  scope: LineSchedule,
  classes: Map<number, ClassRow>,
  equipment: PlacedEquipment[],
  base: SheetInfo,
) {
  const ids = new Set(scope.rows.map((r) => r.id));
  const ports = equipment.filter((p) => ids.has(p.edgeId));
  const results = scope.rows.map((r) => classes.get(r.id)!);
  const deviations = results.filter((c) => c.status === "deviation").length;
  const unresolved = results.filter((c) => c.status !== "within").length - deviations;
  const design = results.filter((c) => c.design?.status === "deviation").length;
  const missing = results.filter((c) => c.design?.status !== "within").length - design;
  const check = deviations + " deviations · " + unresolved + " unresolved";
  const designCheck = results.some((c) => c.design)
    ? design + " deviations · " + missing + " unresolved"
    : "No scenarios";
  const info = {
    ...base,
    check,
    designCheck,
    nozzles: ports.map((p) => "N" + p.nodeId + "  " + p.tag + " / " + p.nozzle),
  };
  return { info, ports, ids, results };
}

export function spoolTable(plan: PlannedSpool[]) {
  return [
    ["Spool", "Pipe runs", "Pipe length (m)", "Boundary nodes", "Run IDs", "Data gaps"],
    ...plan.map((p) => [
      p.id,
      String(p.line.pipeRuns),
      p.line.pipeLengthM.toFixed(3),
      p.terminals.map((n) => "N" + n).join(", ") || "Closed loop",
      p.line.rows.map((r) => "E" + r.id).join(", "),
      String(p.line.gaps),
    ]),
  ];
}

export function takeoff(net: PipingNetwork, scope: LineSchedule, ports: PlacedEquipment[]) {
  const data = lineTakeoff(net, scope);
  for (const p of ports)
    data.joints.push([
      "N" + p.nodeId,
      p.tag,
      "Nozzle " + p.nozzle,
      "Equipment register, joint type not recorded",
      "E" + p.edgeId,
    ]);
  return data;
}

// Keep the full CSV columns, but fit the dimensions and sources on a single landscape sheet.
export function compactLengths(data: string[][]) {
  return [
    [
      "Run",
      "Nodes",
      "DN",
      "C–C",
      "Bend from",
      "Bend to",
      "Straight",
      "End from",
      "End to",
      "Net mm",
      "Source",
      "Notes",
    ],
    ...data.slice(1).map((row) => [0, 4, 5, 8, 9, 10, 11, 12, 13, 15, 14, 16].map((i) => row[i])),
  ];
}

export function buildLineReview(
  net: PipingNetwork,
  line: LineSchedule,
  plan: PlannedSpool[],
  base: SheetInfo,
  flip: boolean,
  classes: Map<number, ClassRow>,
  equipment: PlacedEquipment[],
  loads: EquipmentLoadRow[],
  allowances: EndAllowance[],
  welds: LineWeld[] = [],
  supports?: SupportReview | string,
) {
  checkWelds(line, welds);
  base = { ...base, welds };
  const { info, results, ids, ports } = reviewFor(line, classes, equipment, base);
  const { materials, joints } = takeoff(net, line, ports);
  const drawings: { title: string; svg: string }[] = [];
  const draw = (scope: LineSchedule, header: SheetInfo) => {
    for (let i = 0; i < Math.ceil(scope.rows.length / rowsPerSheet); i++) {
      const title = [header.title, header.spool, "Sheet " + (i + 1)].filter(Boolean).join(" · ");
      drawings.push({ title, svg: lineDrawing(scope, header, i, flip) });
    }
  };
  draw(line, info);
  for (const p of plan) {
    const header = reviewFor(p.line, classes, equipment, { ...base, spool: p.id }).info;
    if (plan.length !== 1 || p.line.rows.length !== line.rows.length) draw(p.line, header);
    for (const [i, svg] of spoolDetailSheets(net, p.line, header, allowances).entries()) {
      drawings.push({ title: header.title + " · " + p.id + " · Spool detail " + (i + 1), svg });
    }
  }
  const tables = [
    { title: "Spool plan · centreline lengths", rows: spoolTable(plan) },
    {
      title: "Dimensions in mm · review only, no fabrication release",
      rows: compactLengths(spoolLengths(net, line, allowances)),
    },
    { title: "Materials", rows: materials },
    { title: "Connection details to review", rows: joints },
    {
      title: "Fittings · exclude blank quantities. Flanges also listed in Materials require manual reconciliation.",
      rows: fittingRegister(net, line),
    },
    ...(welds.length
      ? [
          {
            title: "Weld register · entered records only, no fabrication approval",
            rows: weldTable(net, line, welds, plan, base.breaks ?? []),
          },
        ]
      : []),
    {
      title: "Project rules · operating and design checks",
      rows: [
        ["Run", "Class", "Operating", "Operating findings", "Design", "Scenarios and sources"],
        ...results.map((c) => [
          "E" + c.id,
          c.pipingClass,
          statusNames[c.status],
          c.findings
            .filter((f) => f.status !== "within")
            .map((f) => f.text)
            .join(" · ") || statusNames[c.status],
          c.design ? statusNames[c.design.status] : "Not checked",
          [
            c.design?.findings.map((f) => f.text).join(" · "),
            c.rule?.designScenarios
              ?.filter((s) => s.line === c.line)
              .map((s) => s.source)
              .join(", "),
          ]
            .filter(Boolean)
            .join(" · ") || "—",
        ]),
      ],
    },
  ];
  if (typeof supports === "string") {
    tables.push({ title: "Support loads withheld", rows: [["Reason"], [supports]] });
  } else if (supports && supports.locations.length > 1) {
    tables.push(
      { title: "Support locations · plant coordinates", rows: supports.locations },
      { title: supportBasis, rows: supports.actions },
      { title: "Support calculation notes", rows: supports.method },
      { title: "Load paths · " + supports.pathBasis, rows: supports.pathRows },
      { title: "Path totals · " + totalsBasis, rows: supports.totals },
    );
    if (supports.beamRows.length > 1)
      tables.push({ title: "Beam actions · " + transferBasis, rows: supports.beamRows });
    if (supports.warnings.length > 1)
      tables.push({ title: "Support warnings · full network", rows: supports.warnings });
  }
  const components = results.filter((c) => c.component);
  if (components.length)
    tables.push({
      title: "Valve and flange records · changed records require confirmation",
      rows: [
        ["Run", ...componentColumns],
        ...components.map((c) => ["E" + c.id, ...componentCells(c.component, statusNames)]),
      ],
    });
  const rules = [...new Set(results.flatMap((c) => (c.rule ? [c.rule] : [])))];
  const unmatched = unmatchedDatasheets(net, rules);
  if (unmatched.length)
    tables.push({
      title: "Unmatched records across the classes used on this line",
      rows: [
        ["Class", "Run", "Tag", "Reason"],
        ...unmatched.map((c) => [c.pipingClass, "E" + c.run, c.tag, c.reason]),
      ],
    });
  const walls = results.filter((c) => c.wall);
  if (walls.length)
    tables.push({
      title: "Wall and corrosion allowances · project rules",
      rows: [
        ["Run", ...wallColumns, "Rule source"],
        ...walls.map((c) => ["E" + c.id, ...wallCells(c.wall), c.rule?.source || "Source missing"]),
      ],
    });
  const actions = loads.filter((r) => ids.has(r.port.edgeId));
  if (actions.length)
    tables.push({
      title: "Pipe on equipment · global axes · individual limits only",
      rows: [
        [
          "Nozzle",
          "Case",
          "FX kN",
          "FY kN",
          "FZ kN",
          "MX kN·m",
          "MY kN·m",
          "MZ kN·m",
          "Comparison",
          "Absolute limits and source",
        ],
        ...actions.map((r) => [
          r.port.tag + " / " + r.port.nozzle,
          [r.condition, r.label, r.friction].join(" · "),
          ...loadAxes.map((k) => (r.load ? String(+r.load[k].toFixed(6)) : "—")),
          r.note ||
            (!r.port.limits
              ? "No limits"
              : (r.exceeded.length ? "Over " + r.exceeded.join(", ").toUpperCase() : "Within entered limits") +
                " · " +
                Object.keys(r.ratios).length +
                "/6"),
          r.port.limits
            ? [
                ...loadAxes
                  .filter((k) => r.port.limits?.[k] != null)
                  .map((k) => k.toUpperCase() + " " + r.port.limits?.[k]),
                r.port.limits.source,
              ].join(" · ")
            : "—",
        ]),
      ],
    });
  return linePackage({
    project: info.project,
    line: info.title,
    revision: info.revision ?? "",
    sha: info.networkSha256,
    warningCount: info.warningCount,
    check: "Operating · " + info.check + "   /   Design · " + info.designCheck,
    drawings,
    tables,
  });
}

/**
 * CAESAR-style output reports as plain table models, rendered to HTML, CSV or a printable page.
 * Every value comes from the engine result or the input network; units convert display only.
 */
import { nozzleSchedule } from "./nozzle-schedule.ts";
import { caseGoverning, type LoadCase, type LoadCaseSet } from "./load-cases.ts";
import type { PipingBundle, PipingNode, StabileoExport, StabileoTarget, SupportKind, SupportLoadEnvelope, SupportLoadSheet } from "./types.ts";
import type { Units } from "./units.ts";
import { seatChange, seatOpening, type SeatState } from "./support-seats.ts";

export type ReportId = "summary" | "elements" | "restraints" | "supportLoads" | "nozzles" | "pressureRanges" | "displacements" | "hangers" | "input";

export const REPORTS: { id: ReportId; label: string; perCase: boolean }[] = [
  { id: "summary", label: "Stress summary", perCase: false },
  { id: "pressureRanges", label: "Pressure changes", perCase: false },
  { id: "elements", label: "Element stresses", perCase: true },
  { id: "restraints", label: "Restraint summary", perCase: true },
  { id: "supportLoads", label: "Support load sheet", perCase: false },
  { id: "nozzles", label: "Nozzle load schedule", perCase: false },
  { id: "displacements", label: "Displacements", perCase: true },
  { id: "hangers", label: "Hanger table", perCase: false },
  { id: "input", label: "Input echo", perCase: false },
];

export interface Cell {
  text: string;
  /** Ratio in [0, ∞) to tint the cell. */
  ratio?: number;
  tone?: "fail" | "warn" | "muted";
  supportTarget?: { nodeId: number; conditionId: string; reference: "SUS" | "OPE" };
  seatState?: SeatState;
  nozzleNode?: number;
  pressureEdge?: number;
}

export interface ReportTable {
  title: string;
  caption?: string;
  columns: string[];
  /** Column indexes that hold numbers (right-aligned). */
  numeric: number[];
  rows: Cell[][];
  empty?: string;
}

const c = (text: string | number, extra: Partial<Cell> = {}): Cell => ({ text: String(text), ...extra });
/** A failed check takes precedence over an open SIF review, never the reverse. */
export function stressVerdict(passed: boolean, pending: readonly number[], verified = true): "FAIL" | "INCOMPLETE" | "PASS" {
  return !passed ? "FAIL" : !verified || pending.length ? "INCOMPLETE" : "PASS";
}

export function sifReview(nodes: readonly number[]): string {
  return nodes.length ? `Unverified SIFs at ${nodes.map(id => `N${id}`).join(", ")}.` : "";
}

const pct = (ratio: number) => `${(ratio * 100).toFixed(1)}`;

export function supportTypeLabel(s: SupportKind): string {
  switch (s.kind) {
    case "free": return "Free";
    case "anchor": return "ANC";
    case "rest": return "+Z (rest)";
    case "guide": return "GUI";
    case "lineStop": return "LIM (line stop)";
    case "spring": return "Spring hanger";
    case "flexible": return "Flexible (6-DOF springs)";
  }
}

function nodeName(node: PipingNode | undefined, id: number): string {
  return node?.name ? `${id} ${node.name}` : String(id);
}

function pointLabel(bendPoint: string | undefined): string {
  return bendPoint ? `bend ${bendPoint}` : "";
}

/** Support load sheets of every operating condition, or why there are none yet. */
export interface SupportSheets {
  sheets: SupportLoadSheet[];
  status?: string;
  /** Envelope over the conditions, when there is more than one. */
  envelope?: SupportLoadEnvelope;
  envelopeStatus?: string;
  /** Stabileo export of each sheet (same order), when a placement or a structural model is set. */
  exports?: StabileoExport[];
  exportStatus?: string;
}

const SUPPORT_TYPE_LABEL: Record<string, string> = {
  anchor: "ANC", rest: "+Z (rest)", guide: "GUI", lineStop: "LIM (line stop)", spring: "Spring hanger", flexible: "Flexible",
};

type SheetRow = SupportLoadSheet["supports"][number];

const supportLabel = (r: SheetRow) => r.tag === `N${r.nodeId}` ? String(r.nodeId) : `${r.nodeId} ${r.tag}`;
const supportCell = (r: SheetRow, conditionId: string, reference: "SUS" | "OPE" = "OPE") =>
  c(supportLabel(r), { supportTarget: { nodeId: r.nodeId, conditionId, reference } });

function seatCell(state: SeatState): Cell {
  return c(state === "open" ? "Open" : state === "closed" ? "Closed" : "Unknown", { seatState: state });
}

/** Pair only the two independent totals of the same bearing and condition. */
function verticalSeatTable(sheets: SupportLoadSheet[], u: Units): ReportTable[] {
  const rows: Cell[][] = [];
  let lifted = 0, seated = 0, unknown = 0;
  for (const sheet of sheets) {
    for (const r of sheet.supports) {
      if (!r.verticalSeat) continue;
      const { sustained, operating, sustainedOpeningM, operatingOpeningM } = r.verticalSeat;
      const change = seatChange(r.verticalSeat);
      if (change === "Lift-off") lifted++;
      if (change === "Seats") seated++;
      if (change === "Unknown") unknown++;
      rows.push([
        c(sheet.conditionId), supportCell(r, sheet.conditionId), c(SUPPORT_TYPE_LABEL[r.supportType] ?? r.supportType),
        seatCell(sustained), seatCell(operating), c(change, change === "Lift-off" ? { tone: "warn" } : {}),
        c(seatOpening(u, sustainedOpeningM)), c(seatOpening(u, operatingOpeningM)),
      ]);
    }
  }
  if (!rows.length) return [];
  return [{
    title: "Vertical seats — SUS to OPE",
    caption: `${lifted} lifting · ${seated} seating · ${unknown} unknown. Installed SUS and operating OPE are separate solves per condition. `
      + "Opening is measured from the support base. Unknown means the solve did not establish the seat state.",
    columns: ["Condition", "Support", "Type", "SUS", "OPE", "Change", u.head("SUS opening", "displacement"), u.head("OPE opening", "displacement")],
    numeric: [6, 7],
    rows,
  }];
}

function supportSheetTables(sheet: SupportLoadSheet, u: Units): ReportTable[] {
  const cond = sheet.conditionName || sheet.conditionId;
  const typeOf = (r: SheetRow) =>
    (SUPPORT_TYPE_LABEL[r.supportType] ?? r.supportType) + (r.frictionCoefficient ? ` μ=${r.frictionCoefficient}` : "");
  const superposition = sheet.superposable
    ? "Linear model: the categories superpose exactly."
    : "One-way or friction supports: the categories are not strictly superposable (see Closure residual).";
  const loads: ReportTable = {
    title: `Support load sheet — ${cond}`,
    caption: `${sheet.signConvention} Global axes, ${sheet.axes.verticalAxis} up. Raw reactions (no §319.5.1 scaling). `
      + `${superposition} OPE and SUS are reference totals. Only these totals report vertical seat contact where applicable.`,
    columns: ["Support", "Type", "Case", u.head("FX", "force"), u.head("FY", "force"), u.head("FZ", "force"),
      u.head("MX", "moment"), u.head("MY", "moment"), u.head("MZ", "moment"), "Vertical seat"],
    numeric: [3, 4, 5, 6, 7, 8],
    rows: sheet.supports.flatMap((r) => sheet.cases.map((lc, i) => {
      const tone = lc.reference ? { tone: "muted" as const } : {};
      const ref = lc.reference && (lc.id === "OPE" || lc.id === "SUS") ? lc.id : undefined;
      const seat = ref === "OPE" ? r.verticalSeat?.operating : ref === "SUS" ? r.verticalSeat?.sustained : undefined;
      return [
        ref ? supportCell(r, sheet.conditionId, ref) : c(supportLabel(r)), c(typeOf(r)), c(lc.id, tone),
        ...r.loads[i].slice(0, 3).map((v) => c(u.fmt("force", v), tone)),
        ...r.loads[i].slice(3).map((v) => c(u.fmt("moment", v), tone)),
        seat ? seatCell(seat) : c("—", { tone: "muted" }),
      ];
    })),
    empty: "No supports.",
  };
  const points: ReportTable = {
    title: `Support points — ${cond}`,
    caption: "Plant coordinates of each support, to match it to a beam point of the structural model. "
      + "The §319.5.1 factor (1 − 2C/3)·Em/Ea is listed but not applied. Closure residual: largest component of "
      + "Do + So + Af + Ff − OPE; nonzero where a support lifts off or seats between installation and operation.",
    columns: ["Support", "Type", u.head("X", "length"), u.head("Y", "length"), u.head("Z", "length"),
      "§319.5.1 factor", "Closure residual (kN, kN·m)"],
    numeric: [2, 3, 4, 5, 6],
    rows: sheet.supports.map((r) => [
      c(supportLabel(r)), c(typeOf(r)), ...r.positionM.map((v) => c(u.fmt("length", v))),
      c(r.operatingReactionFactor.toFixed(4)),
      c(r.closureResidual.toFixed(3), r.closureResidual > 1e-3 ? { tone: "warn" } : {}),
    ]),
    empty: "No supports.",
  };
  const cases: ReportTable = {
    title: `Support load cases — ${cond}`,
    caption: [...sheet.notes, ...sheet.warnings.map((w) => `Warning: ${w}`)].join(" "),
    columns: ["Case", "Name", "Computed as", "Stabileo category"],
    numeric: [],
    rows: sheet.cases.map((lc) => [c(lc.id), c(lc.name), c(lc.method), c(lc.actionCategory ?? "reference", lc.reference ? { tone: "muted" } : {})]),
  };
  const fmtVec = (v: number[]) => `(${v.map((x) => (Math.abs(x) < 1e-12 ? 0 : x).toFixed(2)).join(", ")})`;
  const gapRows = sheet.supports.flatMap((r) => (r.gaps ?? []).map((g) => [
    c(supportLabel(r)), c(fmtVec(g.normal)), c(g.frictionCoefficient ?? "—"),
    c(g.operating.status, g.operating.unsettled ? { tone: "warn" } : {}),
    c(u.fmt("force", g.operating.normalKn)), c(u.fmt("force", Math.hypot(...g.operating.frictionKn))),
    c(g.sustained.status, g.sustained.unsettled ? { tone: "warn" } : {}),
    c(u.fmt("force", g.sustained.normalKn)), c(u.fmt("force", Math.hypot(...g.sustained.frictionKn))),
  ]));
  const gaps: ReportTable = {
    title: `Support contact forces — ${cond}`,
    caption: "One-way restraints (gaps) of rests, guides and line stops: normal force (compression positive) and "
      + "friction resultant, in the operating solve with friction (OPE) and the installed sustained solve (SUS).",
    columns: ["Support", "Gap normal", "μ", "OPE status", u.head("OPE normal", "force"), u.head("OPE friction", "force"),
      "SUS status", u.head("SUS normal", "force"), u.head("SUS friction", "force")],
    numeric: [4, 5, 7, 8],
    rows: gapRows,
    empty: "No one-way supports.",
  };
  return [loads, points, cases, gaps];
}

function supportEnvelopeTable(env: SupportLoadEnvelope, u: Units): ReportTable {
  const label = (r: SupportLoadEnvelope["supports"][number]) => (r.tag === `N${r.nodeId}` ? String(r.nodeId) : `${r.nodeId} ${r.tag}`);
  const cond = (i: number) => env.conditions[i] ?? String(i);
  return {
    title: "Support load envelope — all conditions",
    caption: `Largest and smallest value of each case and component over the conditions `
      + `(${env.conditions.map((id, i) => `${id} = ${env.conditionNames[i] || id}`).join(", ")}). `
      + `Governing: the condition of each component, FX to MZ. ${env.notes.join(" ")}`,
    columns: ["Support", "Type", "Case", "Bound", u.head("FX", "force"), u.head("FY", "force"), u.head("FZ", "force"),
      u.head("MX", "moment"), u.head("MY", "moment"), u.head("MZ", "moment"), "Governing"],
    numeric: [4, 5, 6, 7, 8, 9],
    rows: env.supports.flatMap((r) => env.cases.flatMap((lc, k) => {
      const tone = lc.reference ? { tone: "muted" as const } : {};
      const row = (bound: "max" | "min") => {
        const v = bound === "max" ? r.max[k] : r.min[k];
        const at = bound === "max" ? r.maxCondition[k] : r.minCondition[k];
        return [
          c(label(r)), c(SUPPORT_TYPE_LABEL[r.supportType] ?? r.supportType), c(lc.id, tone), c(bound, tone),
          ...v.slice(0, 3).map((x) => c(u.fmt("force", x), tone)),
          ...v.slice(3).map((x) => c(u.fmt("moment", x), tone)),
          c(at.map(cond).join(" "), tone),
        ];
      };
      return [row("max"), row("min")];
    })),
    empty: "No supports.",
  };
}

function stabileoTargetText(t: StabileoTarget): string {
  switch (t.kind) {
    case "free": return "own node (no structural model)";
    case "node": return `node ${t.modelNodeId}`;
    case "member": return `member ${t.memberId} (${t.nodeI}→${t.nodeJ}) at a = ${t.aM.toFixed(3)} m, ${(t.fraction * 100).toFixed(1)} %`;
    case "unmatched": return "unmatched: loose node";
  }
}

function stabileoTargetDistance(t: StabileoTarget): string {
  switch (t.kind) {
    case "node": case "member": return (t.distanceM * 1e3).toFixed(1);
    case "unmatched": return t.nearestM === undefined ? "—" : `> tol (nearest ${(t.nearestM * 1e3).toFixed(0)})`;
    default: return "—";
  }
}

function stabileoExportTable(sheet: SupportLoadSheet, e: StabileoExport): ReportTable {
  const p = e.placement;
  const t = p.translationM ?? [0, 0, 0];
  const placement = `Placement: rotation ${p.rotationZDeg ?? 0}° about Z, then translation (${t.join(", ")}) m.`;
  return {
    title: `Stabileo export — ${sheet.conditionName || sheet.conditionId}`,
    caption: [placement, `Tolerance ${(e.toleranceM * 1e3).toFixed(1)} mm.`, ...e.notes, ...e.warnings.map((w) => `Warning: ${w}`)].join(" "),
    columns: ["Support", "Type", "X' (m)", "Y' (m)", "Z' (m)", "Attached to", "Distance (mm)"],
    numeric: [2, 3, 4],
    rows: e.supports.map((s) => {
      const tone = s.target.kind === "unmatched" ? { tone: "warn" as const } : {};
      return [
        c(s.tag === `N${s.nodeId}` ? String(s.nodeId) : `${s.nodeId} ${s.tag}`), c(SUPPORT_TYPE_LABEL[s.supportType] ?? s.supportType),
        ...s.positionM.map((v) => c(v.toFixed(4))),
        c(stabileoTargetText(s.target), tone), c(stabileoTargetDistance(s.target), tone),
      ];
    }),
    empty: "No supports.",
  };
}

export function buildReport(
  id: ReportId,
  bundle: PipingBundle,
  set: LoadCaseSet,
  u: Units,
  caseKeys: readonly string[],
  supportSheets?: SupportSheets,
  vessels: ReadonlyMap<number, string> = new Map(),
): ReportTable[] {
  const { network } = bundle;
  const pending = bundle.evaluation.stress.unverifiedSifNodes;
  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const edges = new Map(network.edges.map((e) => [e.id, e]));
  const cases = set.cases.filter((lc) => caseKeys.includes(lc.key));
  const caseTitle = (lc: LoadCase, combo = lc.combo) => `${lc.name} (${lc.type}) ${combo}`;

  switch (id) {
    case "pressureRanges": {
      const pressure = (pa: number) => c(Number(u.value("pressure", pa).toPrecision(8)));
      const deltaUnit = u.label("pressure").replace(/ g$/, "");
      return (bundle.evaluation.stress.conditionRanges ?? []).flatMap(pair => {
        const rows = pair.edges.flatMap(edge => {
          const p = edge.pressureChange;
          if (!p) return [];
          const shared = p.sharedHydraulicPa;
          return [[c(`E${edge.edgeId}`, { pressureEdge: edge.edgeId }),
            c(shared === undefined ? "Applied" : "Masked", { tone: "warn" }),
            pressure(p.fromPa), pressure(p.toPa), pressure(p.toPa - p.fromPa),
            shared === undefined ? c("—") : pressure(shared)]];
        });
        if (!rows.length) return [];
        return [{
          title: `Pressure changes · ${pair.fromCondition} → ${pair.toCondition}`,
          caption: `${rows.length} of ${pair.edges.length} runs changed. Review the entire range, including unchanged runs. ` +
            "Applied shows the pressures used in the stress calculation. Masked shows the inputs where both conditions used one shared hydraulic pressure.",
          columns: ["Run", "Basis", u.head("From", "pressure"), u.head("To", "pressure"), `ΔP (${deltaUnit})`, u.head("Shared", "pressure")],
          numeric: [2, 3, 4, 5],
          rows,
        }];
      });
    }
    case "nozzles": return [nozzleSchedule(bundle, u, vessels)];
    case "summary": {
      const rows = set.cases.map((lc) => {
        const g = caseGoverning(lc);
        const edge = g ? edges.get(g.edgeId) : undefined;
        const verdict = g && stressVerdict(g.ratio <= 1, pending, lc.verified);
        return [
          c(lc.name), c(lc.combo), c(lc.type), c(lc.codeCheck),
          g ? c(u.fmt("stress", g.stressMpa)) : c("n/a", { tone: "muted" }),
          g ? c(u.fmt("stress", g.allowableMpa)) : c("—", { tone: "muted" }),
          g ? c(pct(g.ratio), { ratio: g.ratio }) : c("—", { tone: "muted" }),
          g ? c(edge ? `${edge.from}–${edge.to}` : `E${g.edgeId}`) : c("—", { tone: "muted" }),
          verdict ? c(verdict, { tone: verdict === "FAIL" ? "fail" : verdict === "INCOMPLETE" ? "warn" : undefined })
            : c(lc.stressStatus ?? "not available", { tone: "muted" }),
        ];
      });
      return [{
        title: "Stress summary",
        caption: `Highest code stress of each load case. Element stresses are the larger end of each element. ${sifReview(pending)}`.trim(),
        columns: ["Case", "Load combination", "Type", "Code check", u.head("Max code stress", "stress"),
          u.head("Allowable", "stress"), "Ratio %", "Element (from–to)", "Status"],
        numeric: [4, 5, 6],
        rows,
        empty: "No load cases.",
      }];
    }
    case "elements":
      return cases.map((lc) => {
        const list = lc.stresses ?? [];
        return {
          title: `Element stresses — ${caseTitle(lc)}`,
          caption: lc.stresses ? lc.codeCheck : lc.stressNA,
          columns: ["Element", "From", "To", u.head("Code stress", "stress"), u.head("Allowable", "stress"),
            "Ratio %", "SIF in", "SIF out", "Note"],
          numeric: [3, 4, 5, 6, 7],
          rows: list.map((s) => {
            const edge = edges.get(s.edgeId);
            return [
              c(edge?.name ? `E${s.edgeId} ${edge.name}` : `E${s.edgeId}`),
              c(edge ? nodeName(nodes.get(edge.from), edge.from) : "—"),
              c(edge ? nodeName(nodes.get(edge.to), edge.to) : "—"),
              c(u.fmt("stress", s.stressMpa)), c(u.fmt("stress", s.allowableMpa)),
              c(pct(s.ratio), { ratio: s.ratio }),
              c(s.sifIn !== undefined ? s.sifIn.toFixed(2) : "—"), c(s.sifOut !== undefined ? s.sifOut.toFixed(2) : "—"),
              c([s.note, edge && sifReview([edge.from, edge.to].filter(id => pending.includes(id)))].filter(Boolean).join(" · ")),
            ];
          }),
          empty: lc.stressNA ?? "No element stresses.",
        };
      });
    case "restraints": {
      // One table per case, CAESAR "restraint summary" style.
      return cases.map((lc) => ({
        title: `Restraint loads — ${caseTitle(lc)}`,
        caption: lc.reactions
          ? (lc.verified === false ? "Unverified load case. Review the solver warnings before using these reactions. " : "")
            + "Global axes, Z up. Load exerted by the support on the pipe."
            + (lc.type === "OPE" ? " Operating reactions per §319.5.1 (Em/Ea, cold spring) as the engine reports them." : "")
          : lc.reactionsNA,
        columns: ["Node", "Type", u.head("FX", "force"), u.head("FY", "force"), u.head("FZ", "force"),
          u.head("MX", "moment"), u.head("MY", "moment"), u.head("MZ", "moment")],
        numeric: [2, 3, 4, 5, 6, 7],
        rows: (lc.reactions ?? []).map((r) => {
          const node = nodes.get(r.nodeId);
          return [
            c(nodeName(node, r.nodeId)), c(node ? supportTypeLabel(node.support) : "—"),
            ...r.forceKn.map((v) => c(u.fmt("force", v))), ...r.momentKnm.map((v) => c(u.fmt("moment", v))),
          ];
        }),
        empty: lc.reactionsNA ?? "No restraints.",
      }));
    }
    case "supportLoads": {
      const sheets = supportSheets?.sheets ?? [];
      if (!sheets.length) {
        return [{
          title: "Support load sheet",
          columns: ["Support", "Type", "Case", "FX", "FY", "FZ", "MX", "MY", "MZ"],
          numeric: [],
          rows: [],
          empty: supportSheets?.status ?? "Not computed yet: open this report to compute it.",
        }];
      }
      const envelope: ReportTable[] = supportSheets?.envelope
        ? [supportEnvelopeTable(supportSheets.envelope, u)]
        : supportSheets?.envelopeStatus
          ? [{ title: "Support load envelope", columns: ["Status"], numeric: [], rows: [], empty: supportSheets.envelopeStatus }]
          : [];
      return verticalSeatTable(sheets, u).concat(envelope, sheets.flatMap((sheet, i) => {
        const tables = supportSheetTables(sheet, u);
        const e = supportSheets?.exports?.[i];
        if (e) tables.push(stabileoExportTable(sheet, e));
        else if (supportSheets?.exportStatus) {
          tables.push({ title: "Stabileo export", columns: ["Status"], numeric: [], rows: [], empty: supportSheets.exportStatus });
        }
        return tables;
      }));
    }
    case "displacements":
      return cases.map((lc) => ({
        title: `Displacements — ${caseTitle(lc, lc.displacementCombo)}`,
        caption: lc.displacements
          ? "Global axes, Z up. Bends are reported at their near, mid and far points."
          : lc.displacementsNA,
        columns: ["Node", "Point", u.head("DX", "displacement"), u.head("DY", "displacement"), u.head("DZ", "displacement"),
          u.head("RX", "rotation"), u.head("RY", "rotation"), u.head("RZ", "rotation")],
        numeric: [2, 3, 4, 5, 6, 7],
        rows: (lc.displacements ?? []).map((d) => [
          c(nodeName(nodes.get(d.nodeId), d.nodeId)), c(pointLabel(d.bendPoint)),
          ...d.disp.translationM.map((v) => c(u.fmt("displacement", v))),
          ...d.disp.rotationRad.map((v) => c(u.fmt("rotation", v))),
        ]),
        empty: lc.displacementsNA ?? "No displacements.",
      }));
    case "hangers": {
      const springs = network.nodes.filter((n) => n.support.kind === "spring");
      const rows: Cell[][] = [];
      for (const node of springs) {
        if (node.support.kind !== "spring") continue;
        const spring = node.support;
        for (const ope of set.cases.filter((lc) => lc.type === "OPE" && lc.conditionId)) {
          const sus = set.cases.find((lc) => lc.key === `sus:${ope.conditionId}`);
          const fz = (lc?: LoadCase) => lc?.reactions?.find((r) => r.nodeId === node.id)?.forceKn[2];
          const dz = (lc?: LoadCase) => lc?.displacements?.find((d) => d.nodeId === node.id && !d.bendPoint)?.disp.translationM[2];
          const hot = fz(ope);
          const travel = dz(ope);
          const susDz = dz(sus);
          rows.push([
            c(nodeName(node, node.id)), c(ope.name),
            c(u.fmt("stiffness", spring.rateKnM)),
            c(u.fmt("force", spring.coldLoadKn)),
            c(u.fmt("force", fz(sus))),
            c(u.fmt("force", hot)),
            c(u.fmt("displacement", travel)),
            c(u.fmt("displacement", travel !== undefined && susDz !== undefined ? travel - susDz : undefined)),
          ]);
        }
      }
      return [{
        title: "Hanger table",
        caption: "Variable spring hangers as modelled (rate and preset are inputs). Loads are the vertical support reactions; "
          + "travel is the vertical displacement from the installed geometry. Run Optimize › Design Spring Hangers to size them.",
        columns: ["Node", "OPE case", u.head("Spring rate", "stiffness"), u.head("Preset (cold) load", "force"),
          u.head("SUS FZ", "force"), u.head("OPE (hot) FZ", "force"), u.head("OPE travel DZ", "displacement"),
          u.head("EXP DZ", "displacement")],
        numeric: [2, 3, 4, 5, 6, 7],
        rows,
        empty: "No spring hangers in this model.",
      }];
    }
    case "input": {
      const conds = network.conditions;
      const general: ReportTable = {
        title: "Input echo — general",
        columns: ["Item", "Value"],
        numeric: [],
        rows: [
          [c("Line"), c(network.name)],
          [c("Piping code"), c("ASME B31.3")],
          [c("Installation temperature"), c(`${u.fmt("temperature", network.installTemperatureC)} ${u.label("temperature")}`)],
          [c("Fluid"), c(`${network.fluid.name}, ${network.fluid.densityKgM3.toFixed(1)} kg/m³`)],
          [c("Nodes / elements"), c(`${network.nodes.length} / ${network.edges.length}`)],
        ],
      };
      const conditions: ReportTable = {
        title: "Input echo — operating conditions",
        columns: ["Condition", "Name", u.head("Temperature", "temperature"), u.head("Pressure", "pressure"), "Cycles"],
        numeric: [2, 3, 4],
        rows: conds.map((cd, i) => [c(`T${i + 1} / P${i + 1}`), c(cd.name || cd.id), c(u.fmt("temperature", cd.temperatureC)),
          c(u.fmt("pressure", cd.pressurePa)), c(cd.cycles?.toLocaleString("en-US") ?? "—")]),
        empty: "No operating conditions (evaluated at installation temperature, zero pressure).",
      };
      const materials: ReportTable = {
        title: "Input echo — materials",
        columns: ["Key", "Material", u.head("E ambient", "stress"), "ν", "α (1/°C)", u.head("Sc", "stress"),
          u.head("Sh", "stress"), u.head("Sy", "stress"), "Density (kg/m³)"],
        numeric: [2, 3, 4, 5, 6, 7, 8],
        rows: Object.entries(network.materials).map(([key, m]) => [
          c(key), c(`${m.name ?? m.grade ?? key}${m.productForm ? ` (${m.productForm})` : ""}`), c(u.fmt("stress", m.eAmbientMpa, 0)), c(m.nu?.toFixed(2) ?? "—"),
          c(m.alphaPerC !== undefined ? m.alphaPerC.toExponential(3) : "—"),
          c(u.fmt("stress", m.scMpa)), c(u.fmt("stress", m.shMpa)), c(u.fmt("stress", m.syMpa)),
          c(m.densityKgM3?.toFixed(0) ?? "—"),
        ]),
        caption: "Sh and Sc listed here are the material's reference values; the code check uses Table A-1M at each condition's temperature.",
      };
      const pipes: ReportTable = {
        title: "Input echo — elements",
        columns: ["Element", "From", "To", u.head("Length", "length"), "Kind", "DN", "Schedule", "Material",
          u.head("Bend radius", "diameter"), u.head("Insulation", "diameter")],
        numeric: [3, 5, 8, 9],
        rows: network.edges.map((e) => {
          const a = nodes.get(e.from);
          const b = nodes.get(e.to);
          const len = a && b ? Math.hypot(...b.position.map((v, i) => v - a.position[i])) : undefined;
          const k = e.kind;
          return [
            c(e.name ? `E${e.id} ${e.name}` : `E${e.id}`), c(e.from), c(e.to), c(u.fmt("length", len)), c(k.kind),
            c(k.dn), c(k.schedule), c(e.material),
            c(k.kind === "pipe" && k.bendRadiusM ? u.fmt("diameter", k.bendRadiusM) : "—"),
            c(k.kind === "pipe" && k.insulationThicknessM ? u.fmt("diameter", k.insulationThicknessM) : "—"),
          ];
        }),
      };
      const supports: ReportTable = {
        title: "Input echo — restraints",
        columns: ["Node", "Type", "Parameters", u.head("X", "length"), u.head("Y", "length"), u.head("Z", "length")],
        numeric: [3, 4, 5],
        rows: network.nodes.filter((n) => n.support.kind !== "free").map((n) => {
          const s = n.support;
          const params: string[] = [];
          if ("friction" in s && s.friction) params.push(`μ = ${s.friction}`);
          if ("clearanceM" in s && s.clearanceM) params.push(`gap ${u.fmt("displacement", s.clearanceM)} ${u.label("displacement")}`);
          if (s.kind === "spring") {
            params.push(`k = ${u.fmt("stiffness", s.rateKnM)} ${u.label("stiffness")}`);
            if (s.coldLoadKn !== undefined) params.push(`preset ${u.fmt("force", s.coldLoadKn)} ${u.label("force")}`);
          }
          if (s.kind === "flexible") {
            params.push(`kT = ${s.kTransKnM.map((v) => u.fmt("stiffness", v)).join(", ")} ${u.label("stiffness")}`);
            params.push(`kR = ${s.kRotKnmRad.map((v) => v.toFixed(0)).join(", ")} kN·m/rad`);
          }
          if (n.imposedDisplacementM?.some((v) => v !== 0)) {
            params.push(`D1 = ${n.imposedDisplacementM.map((v) => u.fmt("displacement", v)).join(", ")} ${u.label("displacement")}`);
          }
          return [c(nodeName(n, n.id)), c(supportTypeLabel(s)), c(params.join("; ") || "—"),
            ...n.position.map((v) => c(u.fmt("length", v)))];
        }),
        empty: "No restraints.",
      };
      return [general, conditions, materials, pipes, supports];
    }
  }
}

function csvEscape(text: string): string {
  if (/^\s*[=+@-]/.test(text) && !Number.isFinite(Number(text))) text = "'" + text;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function tablesToCsv(tables: ReportTable[]): string {
  const out: string[] = [];
  for (const t of tables) {
    out.push(csvEscape(t.title));
    if (t.caption) out.push(csvEscape(t.caption));
    out.push(t.columns.map(csvEscape).join(","));
    for (const row of t.rows) out.push(row.map((cell) => csvEscape(cell.text)).join(","));
    out.push("");
  }
  return out.join("\n");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function tableToHtml(t: ReportTable, ratioColor: (r: number) => string, headingTag = "h3"): string {
  const head = t.columns.map((col, i) => `<th scope="col"${t.numeric.includes(i) ? ' class="num"' : ""}>${escapeHtml(col)}</th>`).join("");
  const body = t.rows.length
    ? t.rows.map((row) => `<tr>${row.map((cell, i) => {
        const cls = [t.numeric.includes(i) ? "num" : "", cell.tone ? `tone-${cell.tone}` : ""].filter(Boolean).join(" ");
        let content = cell.ratio !== undefined
          ? `<span class="ratio-value"><span class="swatch" style="background:${ratioColor(cell.ratio)}"></span>${escapeHtml(cell.text)}</span>`
          : escapeHtml(cell.text);
        if (headingTag === "h3" && cell.pressureEdge !== undefined) {
          content = `<button type="button" class="seat-target" data-pressure-edge="${cell.pressureEdge}" title="Locate E${cell.pressureEdge} in 3D">${content}</button>`;
        } else if (headingTag === "h3" && cell.nozzleNode !== undefined) {
          content = `<button type="button" class="seat-target" data-nozzle-node="${cell.nozzleNode}" title="Locate N${cell.nozzleNode} in 3D">${content}</button>`;
        } else if (headingTag === "h3" && cell.supportTarget) {
          const { nodeId, conditionId, reference } = cell.supportTarget;
          content = `<button type="button" class="seat-target" data-support-node="${nodeId}" data-support-condition="${escapeHtml(conditionId)}" data-support-reference="${reference}" title="Locate N${nodeId} in 3D">${content}</button>`;
        } else if (cell.seatState) {
          content = `<span class="seat-state" data-state="${escapeHtml(cell.seatState)}">${content}</span>`;
        }
        return `<td${cls ? ` class="${cls}"` : ""}>${content}</td>`;
      }).join("")}</tr>`).join("")
    : `<tr><td colspan="${t.columns.length}" class="empty-hint">${escapeHtml(t.empty ?? "No rows.")}</td></tr>`;
  return `<section class="report-block">
    <${headingTag} class="report-title">${escapeHtml(t.title)}</${headingTag}>
    ${t.caption ? `<p class="report-caption">${escapeHtml(t.caption)}</p>` : ""}
    <div class="table-wrap"><table class="data-table report-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
  </section>`;
}

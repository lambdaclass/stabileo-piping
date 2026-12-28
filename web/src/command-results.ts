import { meshEvidence, meshSummary } from "./surge-mesh.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { diagnosticColumns, diagnosticValues, modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import { recordingNote } from "./surge-recording.ts";
import { nozzleBendNote } from "./nozzle-schedule.ts";
import { ignoredBendEvidence, type PipingNetwork } from "./types.ts";
import { modalCoverage, modalVerdict, type ModalBasis } from "./modal-coverage.ts";
import { projectionWarning, type DamperMotion, type DamperSetting } from "./surge-dampers.ts";
import { massColumns, massSummary, massValues } from "./surge-mass.ts";
import { stressIssues, stressVerified, traceColumns, traceValues, type SurgeRun, type SurgeTrace } from "./surge-trace.ts";
import { spreadsheetText } from "./revision-quantities.ts";
import { supportRecords } from "./surge-support.ts";
import { renderTimeline } from "./surge-timeline-view.ts";
import type { NetworkCommand } from "./engine.ts";

export const COMMAND_TITLES: Record<NetworkCommand, string> = {
  renderIsometricSvg: "Isometric SVG",
  generateBom: "Bill of Materials",
  exportPcf: "Export PCF",
  exportCii: "Export CAESAR II (.cii)",
  solveModal: "Modal Analysis",
  solveResponseSpectrum: "Response Spectrum",
  solveSeismicAsce7: "ASCE 7 Seismic",
  solveWindAsce7: "ASCE 7 Wind",
  solveCirsocSeismic: "CIRSOC Seismic",
  solveCirsocWind: "CIRSOC Wind",
  solveCirsocResponseSpectrum: "CIRSOC Response Spectrum",
  solveSlugOccasional: "Liquid Slug Impact",
  solveThermal: "Thermal Analysis",
  auditStress: "Stress Audit",
  screenFlexibilityEq16: "Flexibility Screen, Eq. (16)",
  checkFlangeLeakage: "Flange Leakage",
  checkFlangeDesign: "Bolted Flange Design",
  evaluateExpansionJoints: "Expansion Joints",
  checkBranchTee: "Branch Tee Factors",
  checkVesselNozzles: "Vessel Nozzle Shell Check (VIII-2)",
  designSpringHangers: "Design Spring Hangers",
  relievePumpNozzles: "Relieve Pump Nozzles",
  sizeExpansionLoop: "Size Expansion Loop",
  analyzeMultiphase: "Two-Phase Flow (Beggs & Brill)",
};

export interface CommandDownload {
  label: string;
  extension: string;
  mime: string;
  text: string;
}

interface ResultActions {
  download?: CommandDownload;
  updatedNetwork?: unknown;
}

type RecordData = Record<string, unknown>;

function record(data: unknown): RecordData {
  return data && typeof data === "object" && !Array.isArray(data) ? data as RecordData : {};
}

function field(data: RecordData, key: string): unknown {
  const snakeCase = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  return data[key] ?? data[snakeCase];
}

function rows(data: unknown): RecordData[] {
  return Array.isArray(data) ? data.map(record) : [];
}

function contentText(data: unknown, key: string): string {
  const text = typeof data === "string" ? data : field(record(data), key);
  if (typeof text !== "string" || !text.trim()) throw new Error(`Solver response is missing ${key.toUpperCase()} content.`);
  return text;
}

function cell(value: unknown, decimals = 2, scale = 1): string {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return (value * scale).toFixed(decimals);
  return "—";
}

function setText(parent: HTMLElement, tag: string, text: string, className?: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function resultTable(out: HTMLElement, headers: string[], data: string[][], numeric: number[]): void {
  if (!data.length) {
    setText(out, "p", "No rows returned by the solver.", "empty-hint");
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "table-wrap tall";
  const table = document.createElement("table");
  table.className = "data-table";
  const header = table.createTHead().insertRow();
  for (const [index, text] of headers.entries()) {
    const th = setText(header, "th", text, numeric.includes(index) ? "num" : undefined);
    th.setAttribute("scope", "col");
  }
  const body = table.createTBody();
  for (const values of data) {
    const row = body.insertRow();
    for (const [index, text] of values.entries()) setText(row, "td", text, numeric.includes(index) ? "num" : undefined);
  }
  wrap.append(table);
  out.append(wrap);
}

function verdict(value: unknown): string {
  return value === true ? "Pass" : value === false ? "Fail" : "Unevaluated";
}

function occasionalVerified(data: RecordData): boolean {
  return data.verified === true && [data.unverifiedSifNodes, data.ignoredBendNodes].every(
    ids => ids === undefined || (Array.isArray(ids) && ids.length === 0));
}

/** Verdict of a B31.3 occasional case; one within its allowable but not verified is neither. */
function occasionalVerdict(data: RecordData, ratio = field(data, "governingRatio"), passed = data.passed): string {
  if (Number(ratio) > 1) return "Fail";
  return occasionalVerified(data) ? verdict(passed) : "Unverified";
}

function resultSummary(out: HTMLElement, status: string, text: string): void {
  const summary = document.createElement("div");
  summary.className = "audit-summary";
  setText(summary, "strong", status, `verdict-badge ${status === "Pass" ? "pass" : status === "Fail" ? "fail" : "incomplete"}`);
  setText(summary, "p", text);
  out.append(summary);
}

function renderWarnings(out: HTMLElement, warnings: unknown): void {
  if (!Array.isArray(warnings)) return;
  for (const warning of warnings) {
    if (typeof warning === "string") setText(out, "p", warning, "issue-row warn");
  }
}

function renderMultiphase(out: HTMLElement, data: RecordData): void {
  const inputs = rows(data.inputSegments);
  const path = Array.isArray(data.path) ? (data.path as number[]) : [];
  labeledValues(out, [
    ["Pressure drop (bar)", cell(field(data, "pressureDropPa"), 3, 1e-5)],
    ["Outlet pressure (bar a)", cell(field(data, "outletPressurePa"), 3, 1e-5)],
  ]);
  const warned = new Set<string>();
  resultTable(
    out,
    ["Edge", "L (m)", "Angle (°)", "Pattern", "Holdup", "ρm (kg/m³)", "f", "Elev (kPa/m)", "Fric (kPa/m)", "Outlet (bar a)"],
    rows(data.segments).map((seg, i) => {
      const inlet = record(field(seg, "inlet"));
      const grad = record(field(seg, "meanGradient"));
      for (const w of Array.isArray(field(seg, "warnings")) ? (field(seg, "warnings") as unknown[]) : []) warned.add(String(w));
      return [
        path[i] !== undefined ? String(path[i]) : String(i + 1),
        cell(field(inputs[i] ?? {}, "lengthM"), 2),
        cell(Number(field(inputs[i] ?? {}, "inclinationRad")) * 180 / Math.PI, 1),
        String(field(inlet, "flowPattern") ?? "—"),
        cell(field(inlet, "liquidHoldup"), 3),
        cell(field(inlet, "mixtureDensityKgM3"), 1),
        cell(field(inlet, "frictionFactor"), 4),
        cell(field(grad, "elevationPaM"), 3, 1e-3),
        cell(field(grad, "frictionPaM"), 3, 1e-3),
        cell(field(record(field(seg, "outlet")), "pressurePa"), 3, 1e-5),
      ];
    }),
    [1, 2, 4, 5, 6, 7, 8, 9],
  );
  const labels: Record<string, string> = {
    diameterOutsideBeggsBrillData: "Diameter outside the 1–1.5 in. Beggs & Brill test data (extrapolated).",
    pressureOutsideBeggsBrillData: "Pressure outside the 35–95 psia test range (extrapolated).",
    liquidRateOutsideBeggsBrillData: "Liquid rate above the 30 US gal/min of the tests (extrapolated).",
  };
  for (const w of warned) setText(out, "p", labels[w] ?? w, "issue-row warn");
}

function labeledValues(out: HTMLElement, values: [label: string, value: string][]): void {
  const grid = document.createElement("div");
  grid.className = "kv-grid";
  for (const [label, value] of values) {
    if (value === "—") continue;
    const item = document.createElement("div");
    item.className = "kv-item";
    setText(item, "span", label);
    setText(item, "strong", value);
    grid.append(item);
  }
  out.append(grid);
}

function spacedLabel(value: unknown): string {
  const label = cell(value).replace(/([a-z])([A-Z])/g, "$1 $2");
  return label[0].toUpperCase() + label.slice(1);
}

function renderBom(out: HTMLElement, data: RecordData): void {
  const bom = record(data.bom);
  const totals = [
    ["totalPipeLengthM", "m pipe"],
    ["totalSteelMassKg", "kg steel"],
    ["totalInsulationMassKg", "kg insulation"],
  ].flatMap(([key, unit]) => {
    const value = field(bom, key);
    return typeof value === "number" ? [`${cell(value)} ${unit}`] : [];
  });
  if (totals.length) setText(out, "p", totals.join(" · "), "result-summary");

  const mass = (row: RecordData) => cell(field(row, "totalMassKg"));
  const schedule = (row: RecordData) => cell(row.schedule);
  const material = (row: RecordData) => cell(field(row, "materialName"));
  const fittingSize = (row: RecordData) => {
    const primary = cell(field(row, "primaryDn"), 0);
    const secondary = cell(field(row, "secondaryDn"), 0);
    return secondary === "—" || secondary === primary ? primary : `${primary} / ${secondary}`;
  };
  const dataRows = [
    ...rows(field(bom, "pipeItems")).map((row) => [
      "Pipe", "Straight run", cell(row.dn, 0), schedule(row), material(row), cell(field(row, "totalLengthM")), "m", mass(row),
    ]),
    ...rows(bom.fittings).map((row) => [
      "Fitting", cell(row.description), fittingSize(row),
      schedule(row), material(row), cell(row.count, 0), "ea", mass(row),
    ]),
    ...rows(field(bom, "valvesAndPumps")).map((row) => [
      "Equipment", spacedLabel(row.kind), cell(row.dn, 0), schedule(row), "—", cell(row.count, 0), "ea", mass(row),
    ]),
    ...rows(bom.supports).map((row) => [
      "Support", spacedLabel(row.category), "—", "—", "—", cell(row.count, 0), "ea", "—",
    ]),
    ...rows(bom.insulation).map((row) => [
      "Insulation", `${cell(field(row, "thicknessMm"), 0)} mm · ${cell(field(row, "densityKgM3"), 0)} kg/m³`,
      "—", "—", "—", cell(field(row, "totalLengthM")), "m", mass(row),
    ]),
  ];
  resultTable(out, ["Section", "Item", "DN", "Schedule", "Material", "Quantity", "Unit", "Mass (kg)"], dataRows, [2, 5, 7]);
}

function renderModalAnalysis(out: HTMLElement, result: RecordData): void {
  const axes = ["X", "Y", "Z"];
  const cumulative = axes.map((axis) => {
    const value = field(result, `cumulativeMassRatio${axis}`);
    return [`Cumulative effective mass ${axis} (%)`, cell(value, 2, 100)] as [string, string];
  });
  labeledValues(out, [
    ["Fundamental frequency (Hz)", cell(field(result, "fundamentalFrequencyHz"), 3)],
    ["Total participating mass (kg)", cell(field(result, "totalMassKg"))],
    ...cumulative,
  ]);
  const dataRows = rows(result.modes).map((row) => [
    cell(field(row, "modeNumber"), 0),
    cell(field(row, "frequencyHz"), 3),
    cell(field(row, "periodS"), 4),
    ...axes.map((axis) => cell(field(row, `massRatio${axis}`), 2, 100)),
    ...axes.map((axis) => cell(field(row, `participation${axis}`), 3)),
  ]);
  resultTable(out, ["Mode", "Frequency (Hz)", "Period (s)", "Mass X (%)", "Mass Y (%)", "Mass Z (%)", "Γ X", "Γ Y", "Γ Z"], dataRows, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  renderWarnings(out, result.warnings);
}

function renderAudit(out: HTMLElement, data: RecordData): void {
  const audit = record(data.audit);
  resultSummary(out, spacedLabel(audit.verdict), cell(audit.summary));
  const failures: string[] = [];
  const review: string[] = [];
  for (const issue of rows(audit.issues)) {
    if (typeof issue.message !== "string") continue;
    const group = issue.kind === "temperatureOutOfRange" || issue.kind === "pressureThicknessFailed" || issue.kind === "api610Failed"
      ? failures : review;
    group.push(issue.message);
  }
  for (const edge of rows(record(data.stress).edges)) {
    const ratio = field(edge, "governingRatio");
    if (typeof ratio === "number" && ratio > 1) {
      failures.push(`Edge #${cell(field(edge, "edgeId"), 0)} exceeds the allowable stress (ratio ${cell(ratio, 3)}).`);
    }
  }
  if (!failures.length && !review.length) {
    setText(out, "p", "No findings returned by the solver.", "empty-hint");
    return;
  }
  for (const [label, severity, messages] of [["Failed checks", "fail", failures], ["Needs review", "warn", review]] as const) {
    if (!messages.length) continue;
    const section = document.createElement("section");
    setText(section, "h3", label, "surge-subtitle");
    const list = document.createElement("ul");
    list.className = "audit-findings";
    for (const message of messages) setText(list, "li", message, `issue-row ${severity}`);
    section.append(list);
    out.append(section);
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

/** Surge head or flow history, with each initial value drawn as a dashed line. */
export function surgeChart(out: HTMLElement, times: number[], series: { label: string; values: number[] }[], unit = "H (m)") {
  const usable = series.filter((s) => s.values.length === times.length && times.length > 1);
  if (!usable.length) return;
  const width = 640;
  const height = 220;
  const pad = { left: 52, right: 12, top: 28, bottom: 30 };
  const all = usable.flatMap((s) => s.values).filter(Number.isFinite);
  let lo = all.reduce((a,b) => Math.min(a,b), Infinity);
  let hi = all.reduce((a,b) => Math.max(a,b), -Infinity);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const t1 = times[times.length - 1] || 1;
  const x = (t: number) => pad.left + (t / t1) * (width - pad.left - pad.right);
  const y = (h: number) => pad.top + (1 - (h - lo) / (hi - lo)) * (height - pad.top - pad.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "surge-chart", role: "img" });
  svg.setAttribute("aria-label", usable.map(s => s.label).join(", ") + " · " + unit);
  for (let k = 0; k <= 4; k++) {
    const h = lo + ((hi - lo) * k) / 4;
    svg.append(svgEl("line", { x1: pad.left, x2: width - pad.right, y1: y(h), y2: y(h), class: "grid" }));
    const label = svgEl("text", { x: pad.left - 6, y: y(h) + 4, "text-anchor": "end", class: "tick" });
    label.textContent = Number(h.toPrecision(3)).toString();
    svg.append(label);
  }
  for (let k = 0; k <= 4; k++) {
    const t = (t1 * k) / 4;
    const label = svgEl("text", { x: x(t), y: height - 10, "text-anchor": k === 4 ? "end" : "middle", class: "tick" });
    label.textContent = `${t.toFixed(t1 < 2 ? 2 : 1)} s`;
    svg.append(label);
  }
  const axis = svgEl("text", { x: pad.left - 6, y: 13, "text-anchor": "end", class: "tick" });
  axis.textContent = unit;
  svg.append(axis);
  usable.forEach((s, index) => {
    // Preserve both extrema of narrow impulses when decimating for display.
    const indices: number[] = [];
    const stride = Math.ceil(times.length / width);
    for (let i = 0; i < times.length; i += stride) {
      let low = i, high = i;
      for (let k = i + 1; k < Math.min(i + stride, times.length); k++) {
        if (s.values[k] < s.values[low]) low = k;
        if (s.values[k] > s.values[high]) high = k;
      }
      indices.push(Math.min(low,high));
      if (low !== high) indices.push(Math.max(low,high));
    }
    const d = indices.map((i, j) => `${j ? "L" : "M"}${x(times[i]).toFixed(1)},${y(s.values[i]).toFixed(1)}`).join("");
    svg.append(svgEl("path", { d, class: `series s${index}` }));
    svg.append(svgEl("line", { x1: pad.left, x2: width - pad.right, y1: y(s.values[0]), y2: y(s.values[0]), class: `steady s${index}` }));
  });
  const legend = document.createElement("p");
  legend.className = "surge-legend";
  usable.forEach((s, index) => {
    const key = document.createElement("span");
    key.className = `key s${index}`;
    key.textContent = s.label;
    legend.append(key);
  });
  out.append(svg, legend);
  return {
    // Mark only samples from the original series, including extrema retained
    // during display decimation. Time coordinates use the actual saved grid.
    mark(series: number, index: number, kind: "arrival" | "extreme", title: string) {
      const px = x(times[index]), py = y(usable[series].values[index]);
      if (kind === "arrival") {
        svg.append(svgEl("line", {x1:px, x2:px, y1:pad.top, y2:height-pad.bottom, class:`wave-arrival s${series}`}));
        const tag = svgEl("text", {x:px, y:17, "text-anchor":"middle", class:`wave-tag tag${series}`});
        const other = svg.querySelector(".wave-tag");
        if (other) {
          const first = Number(other.getAttribute("x"));
          if (Math.abs(first - px) < 14) {
            const shift = Math.max(pad.left+7, Math.min(width-pad.right-7, (first + px)/2));
            const direction = px < first ? -1 : 1;
            other.setAttribute("x", String(shift - direction*7));
            tag.setAttribute("x", String(shift + direction*7));
          }
        }
        tag.textContent = series ? "B" : "A";
        svg.append(tag);
      }
      const point = svgEl("circle", {cx:px, cy:py, r:kind === "arrival" ? 4.5 : 3.2, class:`wave-${kind}-dot s${series}`});
      const hint = svgEl("title", {});
      hint.textContent = title;
      point.append(hint);
      svg.append(point);
    },
    cursor(seek: (index: number) => void) {
      svg.style.cursor = "crosshair";
      svg.addEventListener("click", event => {
        const matrix = svg.getScreenCTM();
        if (!matrix) return;
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        const target = (point.x - pad.left) / (width - pad.left - pad.right) * t1;
        // The last saved time may lie less than a full stride after its predecessor.
        let i = 0, j = times.length - 1;
        while (i < j) {
          const mid = Math.floor((i + j) / 2);
          if (times[mid] < target) i = mid + 1;
          else j = mid;
        }
        seek(i > 0 && target - times[i-1] < times[i] - target ? i - 1 : i);
      });
      const marker = svgEl("line", { y1: pad.top, y2: height - pad.bottom, class: "wave-cursor" });
      const dots = usable.map((_, i) => svgEl("circle", { r: 4, class: `wave-cursor s${i}` }));
      svg.append(marker, ...dots);
      return (index: number) => {
        const px = String(x(times[index]));
        marker.setAttribute("x1", px);
        marker.setAttribute("x2", px);
        dots.forEach((dot, i) => {
          dot.setAttribute("cx", px);
          dot.setAttribute("cy", String(y(usable[i].values[index])));
        });
      };
    },
  };
}

type DownloadText = (name: string, content: string, mime: string) => void;

// Repeat scope on every exported row so subsets retain the same diagnostics.
const reviewColumns = traceColumns + ",export_rows,network_peak_stress_ratio,stress_verified,stress_issues,load_mode_check," + massColumns + "," + diagnosticColumns;
function peakRatio(h: RecordData): number | null {
  const ratios = h.governingRatio;
  return Array.isArray(ratios) && ratios.length && ratios.every(r => Number.isFinite(r) && r >= 0)
    ? ratios.reduce((a, b) => Math.max(a, b)) : null;
}
function reviewValues(h: RecordData, check: unknown, trace: SurgeTrace, count: number): string {
  const comparison = check === "review" || check === "withinThreshold" || check === "notCompared" ? check : "unknown";
  return [traceValues(trace), count, peakRatio(h), stressVerified(h), stressIssues(h), comparison, massValues(h.modalMass), diagnosticValues(h.modalDiagnostics)].join(",");
}

// The receiver can keep this small record separately from the CSVs. No model
// geometry, input files, raw warning text or project paths are included.
function runRecord(data: RecordData, h: RecordData, trace: SurgeTrace, run: SurgeRun) {
  const comparisons = reactionDifferences(h);
  const devices = (h.damperSummaries ?? []) as DeviceSummary[];
  const sep = record(data.columnSeparation);
  return {
    format: "piping-load-review/v1", modal_mass_columns: true, modal_diagnostics_columns: true, run_id: trace.run, network_sha256: trace.revision,
    condition_id: spreadsheetText(trace.condition), event: trace.event, event_edge_id: trace.edge,
    stress_verified: stressVerified(h), stress_issues: stressIssues(h), network_peak_stress_ratio: peakRatio(h),
    structural_warning_count: Array.isArray(h.warnings) ? h.warnings.length : 0,
    load_rows: { supports: comparisons.length, dampers: damperRows(devices) },
    ...(comparisons.length ? {support_differences_sha256: reactionDigest(comparisons)} : {}),
    timeline_samples: (h.timesS as number[]).length,
    ...run,
    ...(data.liquidBasis ? { liquid_basis: data.liquidBasis } : {}),
    ...(data.frozenLiquid ? { frozen_liquid: data.frozenLiquid } : {}),
    ...supportRecords(data,h,run.requested_supports),
    hydraulics: {
      pass: data.pass === true,
      warnings: Array.isArray(data.warnings) ? data.warnings.length : 0,
      violations: Array.isArray(data.violations) ? data.violations.length : 0,
      column_separation: Object.keys(sep).length > 0, separation_time_s: sep.timeS ?? null,
    },
  };
}

/** Water hammer result: verdict, key numbers, findings, head history and pipe envelopes. */
export function renderSurge(out: HTMLElement, payload: unknown, nodeName: (id: number) => string,
  trace: SurgeTrace | undefined, download?: DownloadText, run?: SurgeRun): void {
  out.replaceChildren();
  const data = record(payload);
  const pass = data.pass === true;
  const summary = document.createElement("div");
  summary.className = "audit-summary";
  setText(summary, "strong", pass ? "Hydraulics · Pass" : "Hydraulics · Fail", `verdict-badge ${pass ? "pass" : "fail"}`);
  const bar = (pa: unknown) => (typeof pa === "number" ? `${(pa / 1e5).toFixed(2)} bar g` : "—");
  const parts = [`Peak ${bar(field(data, "maxPressurePa"))}`, `minimum ${bar(field(data, "minPressurePa"))}`];
  const util = field(data, "maxUtilization");
  if (typeof util === "number") parts.push(`${(util * 100).toFixed(0)}% of 1.33 × rating`);
  setText(summary, "p", parts.join(" · "));
  out.append(summary);
  if (data.liquidBasis) {
    const basis = record(data.liquidBasis);
    const liquid = record(data.frozenLiquid);
    const format = (value: unknown, divisor = 1) => Number((Number(value) / divisor).toPrecision(6));
    const origin = data.frozenLiquid
      ? `Fixed at ${format(liquid.temperatureC)} °C and ${format(liquid.pressureAbsPa, 1e5)} bar abs`
      : "Project constants";
    const wave = basis.waveSpeedMS == null
      ? `Bulk modulus ${format(basis.fluidBulkModulusPa, 1e9)} GPa`
      : `Wave speed input ${format(basis.waveSpeedMS)} m/s`;
    setText(out, "p", [origin, `Density ${format(basis.densityKgM3)} kg/m³`,
      `Viscosity ${format(basis.dynamicViscosityPaS)} Pa·s`,
      `Vapor pressure ${format(basis.vaporPressurePa, 1000)} kPa abs`, wave].join(" · "), "surge-liquid");
  }

  const history = record(data.structuralHistory);
  if (Array.isArray(history.timesS) && !stressVerified(history)) {
    const causes: Record<string, string> = {
      bilinearInitialStiffness: "Bilinear stops use initial stiffness only. Verify post-yield movement",
      sustainedContactFallback: "Sustained support contact could not be verified",
      spanMeshLimit: "The modal mesh reached its refinement limit",
      ignoredBend: "Bend radii ignored" + (Array.isArray(history.ignoredBendNodes)
        ? " at " + history.ignoredBendNodes.map(id => "N" + id).join(", ") : "") + ". Check the straight corners.",
      unverifiedSif: "Verify stress intensification factors" + (Array.isArray(history.unverifiedSifNodes)
        ? " at " + history.unverifiedSifNodes.map(id => "N" + id).join(", ") : ""),
      modeNotCompared: "Stress could not be compared with fewer modes. Request more modes",
      modeSensitive: "Peak stress is sensitive to the number of modes",
      coarseTimeStep: "The time step is too large for the retained modes",
    };
    const issues = Array.isArray(history.verificationIssues) ? history.verificationIssues : [];
    const reason = history.verified === false || issues.length
      ? issues.map(key => causes[String(key)] ?? String(key)).join(". ") || "Review the solver warnings"
      : "Verification data missing. Recalculate with the current engine";
    resultSummary(out, "Unverified", "Structural history · " + reason + ".");
  }
  if (rows(history.supportPeaks).length) {
    const comparisons = rows(history.supportSensitivity);
    const forces = comparisons.filter(s => s.forceSensitive === true).length;
    const moments = comparisons.filter(s => s.momentSensitive === true).length;
    const vectors = reactionDifferences(history);
    const extra = vectors.filter(r => r.d.sensitive && !r.peakSensitive).length;
    if (forces || moments || extra) {
      resultSummary(out, "Review support loads",
        `Peaks sensitive to mode count · Force at ${forces} of ${comparisons.length} supports · Moment at ${moments} of ${comparisons.length}.` +
        (extra ? ` Same-time vectors flag ${extra} additional load checks. Review signed components below.` : " Check both peak times below."));
    } else if (!comparisons.length) {
      resultSummary(out, "Support loads not compared", "Run again with more modes to check peak forces and moments.");
    }
  }

  const deviceChecks = rows(history.damperSummaries);
  const projectionIssues = deviceChecks.flatMap((d, i) => {
    const message = projectionWarning(d);
    return message ? [`Damper ${i+1} at N${record(d.device).nodeId} · ${message}`] : [];
  });
  if (projectionIssues.length) resultSummary(out, "Review damper axes",
    projectionIssues.join(". ") + ". Check constraints, device axes and retained modes. Zero force alone cannot establish device performance.");
  const flagged = deviceChecks.filter(d => d.forceSensitive === true || record(d.forceDifference).sensitive === true).length;
  if (flagged) resultSummary(out, "Review damper loads",
    `Peak or simultaneous force sensitive to mode count on ${flagged} of ${deviceChecks.length} devices. Compare the signed forces below.`);

  const j = record(field(data, "joukowsky"));
  if (Object.keys(j).length) {
    const crit = field(j, "criticalTimeS");
    setText(
      out,
      "p",
      `Joukowsky a·Δv/g = ${cell(field(j, "headChangeM"), 1)} m (${bar(field(j, "pressureChangePa"))}) at a = ${cell(field(j, "waveSpeedMS"), 0)} m/s · ` +
        `critical time 2L/a = ${typeof crit === "number" ? `${crit.toFixed(3)} s` : "—"} · ${j.rapid === true ? "rapid event" : "slow event"}`,
      "result-summary",
    );
  }
  const rundown = record(field(data, "pumpRundown"));
  if (Object.keys(rundown).length) {
    const closed = field(rundown, "checkValveClosedAtS");
    setText(
      out,
      "p",
      `Pump run-down: rated torque ${cell(field(rundown, "ratedTorqueNm"), 0)} N·m · ` +
        (typeof closed === "number"
          ? `check valve closes at ${closed.toFixed(2)} s at ${cell(Number(field(rundown, "speedRatioAtClosure")) * 100, 0)} % speed · `
          : "check valve stays open · ") +
        `${cell(Number(field(rundown, "finalSpeedRatio")) * 100, 0)} % speed at the end`,
      "result-summary",
    );
  }
  const sep = record(field(data, "columnSeparation"));
  const findings: [string, string][] = [
    ...(Array.isArray(data.violations) ? data.violations : []).map((v): [string, string] => ["fail", String(v)]),
    ...(Array.isArray(data.warnings) ? data.warnings : []).map((w): [string, string] => ["warn", String(w)]),
  ];
  if (findings.length) {
    const list = document.createElement("div");
    for (const [severity, message] of findings) setText(list, "p", message, `issue-row ${severity}`);
    out.append(list);
  }

  if (Array.isArray(history.timesS)) {
    if (Array.isArray(history.warnings) && history.warnings.length) {
      const details = setText(out, "details", "", "surge-structural-warnings");
      setText(details, "summary", `Structural warnings and assumptions (${history.warnings.length})`);
      renderWarnings(details, history.warnings);
    }
    if (trace) {
      const label = setText(out, "div", "", "surge-trace");
      const info = setText(label, "div", "");
      setText(info, "strong", `Run ${trace.run.slice(0,12)} · Revision ${trace.revision.slice(0,12)} · ${trace.condition} · E${trace.edge}`);
      if (run) {
        const { settings: {event, options, stress}, requested_supports: ids, resolved: clock } = run;
        const ms = (s: number) => Number((s * 1000).toPrecision(7)) + " ms";
        const eventLabel = event.kind === "valveClosure" ? "Valve closure in " + ms(event.closureTimeS) :
          event.inertia ? "Pump trip at " + event.inertia.speedRpm + " rpm" : "Pump trip";
        const duration = options.durationS === undefined ? "Automatic duration" : ms(clock.durationS) + " requested";
        const supports = ids.length ? " · Loads at " + ids.map(id => "N" + id).join(", ") : "";
        const damping = typeof stress.damping === "number" ? " · " + Number((stress.damping*100).toPrecision(6)) + "% damping" : "";
        setText(info, "p", eventLabel + " · " + duration + damping + supports);
        for (const omission of clock.recordingOmissions ?? []) {
          const informational = omission.reason === "noReaction" && !ids.includes(omission.nodeId);
          setText(info, "p", recordingNote(omission,ids),
            informational ? "recording-note" : "recording-note trace-warning");
        }
        setText(info, "p", clock.steps + " steps of " + ms(clock.timeStepS) + " · Last sample " +
          ms(clock.lastSampleS) + " · " + clock.retainedModes + " of " + stress.modes + " modes retained");
      }
      const mesh = meshSummary(meshEvidence(history).meshRefinement);
      setText(info, "p", "Modal mesh · " + mesh.text, mesh.limited ? "trace-warning surge-mesh" : "surge-mesh");
      const diagnostics = modalDiagnosticsSummary(history.modalDiagnostics);
      setText(info, "p", "Modal basis · " + diagnostics.text, diagnostics.warning ? "trace-warning" : "surge-diagnostics");
      const mass = massSummary(history.modalMass);
      setText(info, "p", "Cumulative modal mass · " + mass.text, "surge-mass");
      const flags = [
        mass.warning,
        projectionIssues.length ? "Review damper axes" : "",
        deviceChecks.length && history.damperModeCheck !== "withinThreshold"
          ? history.damperModeCheck === "review" ? "Review damper forces" : "Damper forces not compared" : "",
        pass ? "" : "Hydraulic checks failed",
        Object.keys(sep).length ? "Column separation" : "",
        stressVerified(history) ? "" : "Stress unverified",
        history.supportModeCheck === "review" ? "Review retained modes" :
          history.supportModeCheck === "withinThreshold" ? "" : "Modes not compared",
      ].filter(Boolean);
      setText(info, "p", ["Dynamic loads for review only", ...flags].join(" · "), flags.length ? "trace-warning" : "");
      label.title = `Run ${trace.run} · Network SHA-256 ${trace.revision}`;
      if (download && run) {
        const button = setText(label, "button", "Export run record JSON", "btn btn-xs") as HTMLButtonElement;
        button.type = "button";
        button.title = "Keep separately to check the expected run, CSV row counts and hydraulic flags.";
        button.onclick = () => download("run-" + trace.run.slice(0, 12) + ".json",
          JSON.stringify(runRecord(data, history, trace, run), null, 2) + "\n", "application/json");
      }
    }
    renderTimeline(out, data, history, nodeName, stressVerified(history), stressIssues(history), trace, download);
  }
  const times = Array.isArray(field(data, "historyTimesS")) ? (field(data, "historyTimesS") as number[]) : [];
  const series = rows(data.history).map((h) => ({
    label: nodeName(Number(field(h, "nodeId"))),
    values: Array.isArray(field(h, "headM")) ? (field(h, "headM") as number[]) : [],
  }));
  surgeChart(out, times, series);
  const valve = field(data, "valveFlowHistoryM3S");
  if (Array.isArray(valve) && times.length > 1 && valve.length === times.length && valve.every(Number.isFinite)) {
    const edge = Number(field(record(data.event), "edgeId"));
    setText(out, "h4", `Valve flow · E${edge}`, "surge-subtitle");
    setText(out, "p", "Positive flow follows the edge from its start node to its end node. The dashed line shows the initial flow.");
    surgeChart(out, times, [{ label: `Valve E${edge} · simulated flow`, values: valve.map(q => q * 1000) }], "L/s");
    if (download) {
      const button = setText(out, "button", "Export valve flow CSV", "btn btn-xs") as HTMLButtonElement;
      button.type = "button";
      button.onclick = () => {
        const csv = ["time_s,edge_id,flow_m3_s", ...times.map((t,i) => [t, edge, valve[i]].join(","))];
        download(`valve-E${edge}-flow.csv`, csv.join("\r\n") + "\r\n", "text/csv;charset=utf-8");
      };
    }
  }
  if (Object.keys(sep).length) {
    const cav = record(field(data, "cavities"));
    const peak = record(field(cav, "maxCavity"));
    const volume = field(peak, "volumeM3");
    const text = typeof volume === "number"
      ? `Column separation at t = ${cell(field(sep, "timeS"), 3)} s · largest vapour cavity ${(volume * 1e3).toFixed(3)} L at t = ${cell(field(peak, "timeS"), 3)} s · ${cell(field(cav, "collapses"), 0)} collapse(s) (DVCM: review the peaks after collapses).`
      : `Column separation at t = ${cell(field(sep, "timeS"), 3)} s: no cavity model, the curves after it are not physical.`;
    setText(out, "p", text, "empty-hint");
  }

  const pipes = rows(data.pipes)
    .sort((a, b) => Number(field(b, "maxPressurePa")) - Number(field(a, "maxPressurePa")))
    .map((p) => [
      cell(field(p, "edgeId"), 0),
      cell(field(p, "lengthM"), 1),
      cell(field(p, "waveSpeedMS"), 0),
      cell(field(p, "initialMaxPressurePa"), 2, 1e-5),
      cell(field(p, "maxPressurePa"), 2, 1e-5),
      cell(field(p, "minPressurePa"), 2, 1e-5),
      cell(field(p, "ratedPressurePa"), 1, 1e-5),
      cell(field(p, "utilization"), 0, 100),
    ]);
  resultTable(
    out,
    ["Edge", "L (m)", "a (m/s)", "Steady (bar g)", "Max (bar g)", "Min (bar g)", "Rating (bar g)", "Use (%)"],
    pipes,
    [0, 1, 2, 3, 4, 5, 6, 7],
  );
  surgeProtections(out, data, nodeName);
  if (Array.isArray(history.timesS)) renderStructuralHistory(out, history, nodeName, trace, download);
  surgeLoads(out, data, nodeName);
  const assumptions = Array.isArray(data.assumptions) ? data.assumptions : [];
  if (assumptions.length) {
    const details = document.createElement("details");
    setText(details, "summary", "Method and assumptions");
    const list = document.createElement("ul");
    for (const a of assumptions) setText(list, "li", String(a));
    details.append(list);
    out.append(details);
  }
}

function pipelineVerdict(row: RecordData, ratio: unknown, blocked = false): string {
  if (typeof ratio === "number" && ratio > 1) return "Fail";
  if (blocked || !Number.isFinite(ratio) || row.verified !== true) return "Incomplete";
  return verdict(row.passed);
}

/** ASME B31.4 / B31.8 pipeline code check: verdict, governing checks per edge, provenance. */
export function renderPipelineCode(out: HTMLElement, payload: unknown): void {
  out.replaceChildren();
  const data = record(payload), occasional = rows(data.occasional);
  const cases = [data, ...occasional];
  const bends = new Set(cases.flatMap(c => numbers(c.ignoredBendNodes)));
  const sifs = new Set(cases.flatMap(c => numbers(c.unverifiedSifNodes)));
  const usesSif = cases.some(c => c.sifCheckApplies !== false);
  const geometryHold = bends.size > 0 || (usesSif && sifs.size > 0);
  const prov = record(field(data, "provenance"));
  const ratio = field(data, "maxRatio");
  const status = pipelineVerdict(data, ratio, data.converged !== true || geometryHold);
  resultSummary(out, status,
    `${String(field(data, "code") ?? "")}-${String(field(prov, "edition") ?? field(data, "edition") ?? "")} · ` +
    `${String(field(data, "restraint") ?? "")} · design factor ${cell(field(data, "designFactor"), 2)} · max ratio ${cell(ratio, 3)}`);
  const nodes = (ids: Set<number>) => [...ids].map(id => "N" + id).join(", ");
  if (bends.size) setText(out, "p",
    "Ignored bend radii at " + nodes(bends) + ". All beam actions use the straight-corner model. Check the adjoining runs and recalculate.",
    "issue-row warn pipeline-bends");
  if (sifs.size) setText(out, "p", "Unverified junction SIFs at " + nodes(sifs) + ". " +
    (usesSif ? "Verify the factors for the bending checks."
      : "The restrained B31.4 limits use unscaled bending for steady and occasional loads. The expansion range is informational."),
    "issue-row warn pipeline-sif");
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  if (warnings.length) {
    const list = document.createElement("div");
    for (const w of warnings) setText(list, "p", String(w), "issue-row warn");
    out.append(list);
  }
  const solverWarnings = Array.isArray(data.solverWarnings) ? data.solverWarnings : [];
  const edges = rows(data.edges).sort((a, b) => Number(field(b, "governingRatio")) - Number(field(a, "governingRatio")));
  setText(out, "h4", "Steady checks by edge", "surge-subtitle");
  const table = edges.map((e) => {
    const checks = rows(field(e, "checks"));
    const worst = checks.reduce<RecordData>(
      (m, c) => (Number(field(c, "ratio")) > Number(field(m, "ratio") ?? -1) ? c : m),
      {},
    );
    const governing = field(e, "governingRatio");
    return [
      cell(field(e, "edgeId"), 0),
      String(field(worst, "name") ?? "—"),
      cell(field(worst, "stressMpa"), 1),
      cell(field(worst, "allowableMpa"), 1),
      cell(governing, 3),
      pipelineVerdict(e, governing, data.converged !== true || bends.size > 0),
    ];
  });
  resultTable(out, ["Edge", "Governing check", "S (MPa)", "Allow (MPa)", "Ratio", "Edge verdict"], table, [0, 2, 3, 4]);

  // The pressure wall and uniform restrained thermal stress do not use
  // the modeled corner radii or junction factors. Retain their own ratios.
  const independent = edges.flatMap(e => rows(e.checks).flatMap(c => {
    const hoop = c.name === "Hoop stress";
    if (!hoop && c.name !== "Restrained thermal expansion stress") return [];
    return [[
      cell(field(e, "edgeId"), 0), String(c.name),
      hoop ? cell(field(e, "designPressurePa"), 1, 1e-5) : "—",
      hoop ? cell(field(e, "requiredWallM"), 2, 1e3) : "—",
      cell(field(c, "stressMpa"), 1), cell(field(c, "allowableMpa"), 1), cell(c.ratio, 3),
    ]];
  }));
  if (independent.length) {
    const thermal = independent.some(row => row[1] === "Restrained thermal expansion stress");
    setText(out, "h4", thermal ? "Pressure, wall and uniform thermal stress" : "Pressure and wall", "surge-subtitle");
    setText(out, "p", "These ratios are independent of bend radii and junction factors. Code scope limits still apply.", "empty-hint");
    resultTable(out, ["Edge", "Check", "P design (bar g)", "t req (mm)", "S (MPa)", "Allow (MPa)", "Ratio"],
      independent, [0, 2, 3, 4, 5, 6]);
  }
  if (occasional.length) {
    setText(out, "h4", "Occasional load cases", "surge-subtitle");
    resultTable(
      out,
      ["Case", "Governing edge", "Check", "S (MPa)", "Allow (MPa)", "Max ratio", "Verdict"],
      occasional.map((c) => {
        const worst = rows(field(c, "edges")).reduce<Record<string, unknown>>(
          (m, e) => (Number(field(e, "governingRatio")) > Number(field(m, "governingRatio") ?? -1) ? e : m),
          {},
        );
        const check = rows(field(worst, "checks")).reduce<Record<string, unknown>>(
          (m, k) => (Number(field(k, "ratio")) > Number(field(m, "ratio") ?? -1) ? k : m),
          {},
        );
        return [
          String(field(c, "caseName") ?? ""),
          cell(field(worst, "edgeId"), 0),
          String(field(check, "clause") ?? "—"),
          cell(field(check, "stressMpa"), 1),
          cell(field(check, "allowableMpa"), 1),
          cell(field(c, "maxRatio"), 3),
          pipelineVerdict(c, field(c, "maxRatio"), geometryHold),
        ];
      }),
      [1, 3, 4, 5],
    );
    const occWarnings = occasional.flatMap((c) => (Array.isArray(field(c, "warnings")) ? (field(c, "warnings") as unknown[]) : []));
    for (const w of [...new Set(occWarnings.map(String))].filter((w) => w.includes("lift off"))) {
      setText(out, "p", w, "issue-row warn");
    }
    const notes = occasional.flatMap((c) => (Array.isArray(field(c, "notes")) ? (field(c, "notes") as unknown[]) : []));
    for (const n of [...new Set(notes.map(String))]) setText(out, "p", n, "empty-hint");
  }
  const exclusions = Array.isArray(field(prov, "exclusions")) ? (field(prov, "exclusions") as unknown[]) : [];
  if (Object.keys(prov).length) {
    const details = document.createElement("details");
    setText(details, "summary", `Scope: ${String(field(prov, "clause") ?? "")}`);
    setText(details, "p", String(field(prov, "scope") ?? ""));
    const list = document.createElement("ul");
    for (const x of exclusions) setText(list, "li", String(x));
    details.append(list);
    out.append(details);
  }
  if (solverWarnings.length) {
    const details = document.createElement("details");
    setText(details, "summary", `FEA notes (${solverWarnings.length})`);
    const list = document.createElement("ul");
    for (const w of solverWarnings) setText(list, "li", String(w));
    details.append(list);
    out.append(details);
  }
}

/** Peak unbalanced leg forces and, when it ran, their ASME B31.3 occasional stress check. */
function surgeProtections(out: HTMLElement, data: Record<string, unknown>, nodeName: (id: number) => string): void {
  const tanks = rows(data.surgeTanks);
  const valves = rows(data.airValves);
  const sized = rows(data.sizedAirValves);
  if (!tanks.length && !valves.length && !sized.length && !rows(data.airVessels).length) return;
  setText(out, "h4", "Surge protection", "surge-subtitle");
  if (tanks.length) {
    resultTable(
      out,
      ["Surge tank", "Area (m²)", "Steady level (m)", "Max level (m)", "t max (s)", "Min level (m)", "t min (s)"],
      tanks.map((t) => [
        nodeName(Number(field(t, "nodeId"))),
        cell(field(t, "areaM2"), 2),
        cell(field(t, "initialLevelM"), 2),
        cell(field(t, "maxLevelM"), 2),
        cell(field(t, "timeOfMaxS"), 1),
        cell(field(t, "minLevelM"), 2),
        cell(field(t, "timeOfMinS"), 1),
      ]),
      [1, 2, 3, 4, 5, 6],
    );
  }
  const vessels = rows(data.airVessels);
  if (vessels.length) {
    resultTable(
      out,
      ["Air vessel", "Gas V0 (m³)", "Min V (m³)", "Max V (m³)", "Max p (bar g)", "Min p (bar g)"],
      vessels.map((v) => [
        nodeName(Number(field(v, "nodeId"))),
        cell(field(v, "initialGasVolumeM3"), 3),
        cell(field(v, "minGasVolumeM3"), 3),
        cell(field(v, "maxGasVolumeM3"), 3),
        cell(field(v, "maxGasPressurePa"), 2, 1e-5),
        cell(field(v, "minGasPressurePa"), 2, 1e-5),
      ]),
      [1, 2, 3, 4, 5],
    );
  }
  if (valves.length) {
    resultTable(
      out,
      ["Air valve", "Max air (L)", "t (s)", "Air expelled (times)"],
      valves.map((v) => [
        nodeName(Number(field(v, "nodeId"))),
        cell(field(v, "maxAirVolumeM3"), 2, 1e3),
        cell(field(v, "timeOfMaxS"), 3),
        cell(field(v, "closures"), 0),
      ]),
      [1, 2, 3],
    );
  }
  if (sized.length) {
    resultTable(
      out,
      ["Air valve (orifices)", "Max air (L)", "t (s)", "Max air (g)", "Pocket min (bar g)", "Pocket max (bar g)", "Pocket emptied"],
      sized.map((v) => [
        nodeName(Number(field(v, "nodeId"))),
        cell(field(v, "maxAirVolumeM3"), 2, 1e3),
        cell(field(v, "timeOfMaxS"), 3),
        cell(field(v, "maxAirMassKg"), 1, 1e3),
        cell(field(v, "minPocketPressurePa"), 3, 1e-5),
        cell(field(v, "maxPocketPressurePa"), 3, 1e-5),
        cell(field(v, "closures"), 0),
      ]),
      [1, 2, 3, 4, 5, 6],
    );
  }
}

interface DeviceLoad {
  peakForceN: number;
  peakTimeS: number;
  dissipatedEnergyJ: number;
}

interface DeviceSummary extends Partial<Omit<DamperMotion, "nodeId">> {
  device: DamperSetting;
  full: DeviceLoad;
  reduced: DeviceLoad | null;
  forceSensitive: boolean | null;
  forceDifference?: {timeS: number; reducedN: number; fullN: number; magnitudeN: number; sensitive: boolean} | null;
}

function damperRows(devices: DeviceSummary[]): number {
  return devices.length + devices.filter(d => d.reduced).length;
}

function showDamperLoads(out: HTMLElement, devices: DeviceSummary[], h: RecordData,
  trace: SurgeTrace | undefined, download?: DownloadText): void {
  const modes = (h.frequenciesHz as number[]).length, reduced = Number(h.reducedModes);
  setText(out, "h4", "Viscous dampers · force on pipe", "surge-subtitle");
  setText(out, "p", "Compare peak magnitudes and signed forces at the same instant. Review changes above both 5% of the full peak and 0.001 N. Energy covers the full event. This comparison does not verify device capacity.");
  setText(out, "p", "Motion refers to projection onto the damper axis. A device can have modal motion and still remain inside the velocity deadband. Keep the run record with the force CSV.");
  const energy = (x: number) => x > 0 && x < 0.001 ? x.toExponential(3) : cell(x, 4);
  const check = (v: DeviceSummary) => v.forceSensitive || v.forceDifference?.sensitive ? "Review"
    : v.forceSensitive === false && v.forceDifference?.sensitive === false ? "Within threshold" : "Not compared";
  resultTable(out,
    ["Device", "Node", "Mode check", "Reduced peak (N)", "Full peak (N)", "Full peak (s)", "Energy (J)", "Max |ΔF| (N)", "Δ at (s)", "Reduced at Δ (N)", "Full at Δ (N)"],
    devices.map((v, i) => [
      String(i+1), "N" + v.device.nodeId, projectionWarning(v) ? "Review · " + projectionWarning(v) : check(v), cell(v.reduced?.peakForceN, 3),
      cell(v.full.peakForceN, 3), cell(v.full.peakTimeS, 6), energy(v.full.dissipatedEnergyJ),
      cell(v.forceDifference?.magnitudeN, 4), cell(v.forceDifference?.timeS, 6),
      cell(v.forceDifference?.reducedN, 4), cell(v.forceDifference?.fullN, 4),
    ]), [3,4,5,6,7,8,9,10]);
  if (!download || !trace) return;
  const button = setText(out, "button", "Export damper loads CSV", "btn btn-xs") as HTMLButtonElement;
  button.type = "button";
  button.onclick = () => {
    const lines = ["device,node_id,axis_x,axis_y,axis_z,damping_Ns_m,deadband_m_s,mode_check,basis,modes,peak_force_on_pipe_N,peak_time_s,dissipated_energy_J,difference_time_s,reduced_N,full_N,difference_N,same_time_review,peak_review," + reviewColumns];
    const review = reviewValues(h, h.damperModeCheck, trace, damperRows(devices));
    devices.forEach((v, i) => {
      const d = v.device;
      const delta = v.forceDifference;
      for (const [basis, count, load] of [["full", modes, v.full], ["reduced", reduced, v.reduced]] as const) {
        if (load) lines.push([i+1, d.nodeId, ...d.axis, d.dampingNsM, d.deadbandMS, check(v),
          basis, count, load.peakForceN, load.peakTimeS, load.dissipatedEnergyJ,
          delta?.timeS, delta?.reducedN, delta?.fullN, delta?.magnitudeN, delta?.sensitive, v.forceSensitive, review].join(","));
      }
    });
    download("damper-loads.csv", lines.join("\r\n") + "\r\n", "text/csv;charset=utf-8");
  };
}

interface ReactionDifference {
  timeS: number;
  reduced: number[];
  full: number[];
  magnitude: number;
  sensitive: boolean;
}

function reactionDifferences(h: RecordData) {
  const byNode = new Map(rows(h.supportSensitivity).map(row => [row.nodeId, row]));
  return ([
    ["Force", "kN", h.supportPeaks, "forceKn", "forceDifference", "forceSensitive"],
    ["Moment", "kN·m", h.supportMomentPeaks, "momentKnm", "momentDifference", "momentSensitive"],
  ] as const).flatMap(([name, unit, peaks, vector, key, flag]) => rows(peaks).flatMap(s => {
    const comparison = byNode.get(s.nodeId);
    const d = comparison?.[key] as ReactionDifference | undefined;
    if (!d) return [];
    const peak = Math.hypot(...s[vector] as number[]);
    const smaller = record(comparison?.[name === "Force" ? "reducedForcePeak" : "reducedMomentPeak"])[vector];
    const reducedPeak = Array.isArray(smaller) && smaller.length === 3 && smaller.every(Number.isFinite)
      ? Math.hypot(...smaller) : undefined;
    const peakSensitive = typeof comparison?.[flag] === "boolean" ? comparison[flag] : undefined;
    return [{id:Number(s.nodeId), name, unit, peak, reducedPeak, d, peakSensitive}];
  }));
}

// Bind the signed vectors and cited midpoints, independently of CSV quoting
// and table sorting. Keep in step with support_digest in check_loads.py.
function reactionDigest(entries: ReturnType<typeof reactionDifferences>): string {
  const bytes = new Uint8Array(entries.length * 14 * 8);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  const kind = (name: string) => Number(name === "Moment");
  for (const {id,name,d,peak,reducedPeak,peakSensitive} of [...entries].sort((a,b) => a.id-b.id || kind(a.name)-kind(b.name))) {
    const fields = [id, kind(name), d.timeS, ...d.reduced, ...d.full, d.magnitude, peak, reducedPeak,
      Number(d.sensitive), Number(peakSensitive)];
    if (!Number.isSafeInteger(id) || id < 0 || d.reduced.length !== 3 || d.full.length !== 3 ||
        typeof d.sensitive !== "boolean" || typeof peakSensitive !== "boolean" || !fields.every(Number.isFinite)) {
      throw new Error("Incomplete support comparison for N" + id);
    }
    for (const value of fields) {
      view.setFloat64(offset, value || 0, true); // CSV serializes negative zero as 0.
      offset += 8;
    }
  }
  return sha256Hex(bytes);
}

function showReactionDifferences(out: HTMLElement, h: RecordData, nodeName: (id: number) => string,
  trace: SurgeTrace | undefined, download?: DownloadText): void {
  const entries = reactionDifferences(h);
  if (!entries.length) return;
  const modes = (h.frequenciesHz as number[]).length;
  const reduced = Number(h.reducedModes);
  const ratio = (r: typeof entries[number]) => r.d.magnitude / Math.max(r.peak * 0.05, 1e-6);
  entries.sort((a,b) => ratio(b) - ratio(a));
  const section = setText(out, "section", "", "reaction-differences");
  const heading = setText(section, "div", "", "reaction-heading");
  setText(heading, "h4", "Largest same-time differences", "surge-subtitle");
  const check = (d: ReactionDifference) => d.sensitive === true ? "Review" : d.sensitive === false ? "Within threshold" : "Not compared";
  if (download && trace) {
    const button = setText(heading, "button", "Export reaction differences CSV", "btn btn-xs") as HTMLButtonElement;
    button.type = "button";
    button.onclick = () => {
      const lines = ["node_id,quantity,unit,reduced_modes,full_modes,time_s,reduced_x,reduced_y,reduced_z,full_x,full_y,full_z,difference_norm,full_peak_norm,vector_review,peak_review,reduced_peak_norm," + reviewColumns];
      const review = reviewValues(h, h.supportModeCheck, trace, entries.length);
      for (const {id,name,unit,d,peak,peakSensitive,reducedPeak} of entries) {
        lines.push([id,name,unit,reduced,modes,d.timeS,...d.reduced,...d.full,d.magnitude,peak,d.sensitive,peakSensitive,reducedPeak,review].join(","));
      }
      download("reaction-differences.csv", lines.join("\r\n") + "\r\n", "text/csv;charset=utf-8");
    };
  }
  setText(section, "p", `Comparing ${reduced} and ${modes} modes at every midpoint. Review when the vector difference exceeds both 5% of the full peak and 10⁻⁶ in the row units. Percentages are omitted for peaks below 10⁻⁶.`);
  const fmt = (x: number) => x === 0 ? "0" : Math.abs(x) < 0.0001 ? x.toExponential(2) : cell(x, 5);
  const vectors = (v: number[]) => v.map(fmt).join("  /  ");
  resultTable(section,
    ["Node","Load","Vector check","t (s)","|Δ|","% of peak",`${reduced} modes · X / Y / Z`,`${modes} modes · X / Y / Z`],
    entries.map(({id,name,unit,peak,d}) => [
      nodeName(id), name+" · "+unit, check(d), cell(d.timeS,6), fmt(d.magnitude),
      peak >= 1e-6 ? cell(d.magnitude/peak,2,100)+"%" : "—", vectors(d.reduced), vectors(d.full),
    ]), [3,4,5,6,7]);
  section.querySelectorAll("tbody tr").forEach((row,i) => row.classList.toggle("sensitive", entries[i].d.sensitive));
}

function renderStructuralHistory(out: HTMLElement, h: RecordData, nodeName: (id: number) => string,
  trace: SurgeTrace | undefined, download?: DownloadText): void {
  const times = h.timesS as number[];
  const displacement = (h.maxDisplacementM as number[]).map(x => x * 1000);
  const ratios = (h.governingRatio as number[]).map(x => x * 100);
  const peak = (a: number[]) => a.reduce((i,v,j) => Math.abs(v) > Math.abs(a[i]) ? j : i, 0);
  const u = peak(displacement), r = peak(ratios);
  setText(out, "h4", "Structural time history · modal estimate", "surge-subtitle");
  if (ratios[r] > 100) setText(out, "p", "Combined stress exceeds the occasional limit.", "issue-row fail");
  labeledValues(out, [
    ["Retained modes", String((h.frequenciesHz as number[]).length)],
    ["Peak motion", `${cell(displacement[u], 3)} mm at ${cell(times[u], 5)} s`],
    ["Peak SUS + transient use", `${cell(ratios[r], 2)}% at ${cell(times[r], 5)} s`],
    typeof h.reducedPeakRatio === "number" ? [`Peak use with ${h.reducedModes} modes`, cell(h.reducedPeakRatio, 2, 100) + "%"]
      : ["Stress comparison", "No smaller modal basis"],
  ]);
  renderWarnings(out, h.warnings);
  surgeChart(out, times, [{ label: "Largest nodal displacement", values: displacement }], "mm");
  surgeChart(out, times, [{ label: "Governing stress utilization", values: ratios }], "%");
  const devices = (h.damperSummaries ?? []) as DeviceSummary[];
  if (devices.length) showDamperLoads(out, devices, h, trace, download);
  const mid = times.slice(1).map((t,i) => (times[i] + t) / 2);
  (h.damperForcesN as number[][]).forEach((forces,i) => {
    const j = peak(forces);
    const node = devices[i] ? " · N" + devices[i].device.nodeId : "";
    surgeChart(out, mid, [{ label: `Damper ${i+1}${node} · ${cell(forces[j], 2)} N at ${cell(mid[j], 5)} s`, values: forces }], "N");
  });
  const basis = modalDiagnosticsSummary(h.modalDiagnostics);
  if (basis.warning) setText(out, "p", basis.warning, "issue-row warn");
  setText(out, "h4", "Peak combined stress by edge", "surge-subtitle");
  resultTable(out, ["Edge","t (s)","SUS (MPa)","Transient (MPa)","Total (MPa)","Limit (MPa)","Use (%)","Check"],
    rows(h.edgePeaks).sort((a,b) => Number(b.ratio)-Number(a.ratio)).map(e => [
      cell(e.edgeId,0),cell(e.timeS,5),cell(e.slMpa),cell(e.sOccMpa),cell(e.totalStressMpa),cell(e.allowableMpa),cell(e.ratio,2,100),
      Number(e.ratio) > 1 ? "Over limit" : stressVerified(h) && e.passed === true ? (basis.warning ? "Review modal basis" : "Within limit") : "Unverified"
    ]), [1,2,3,4,5,6]);
  const comparisons = new Map(rows(h.supportSensitivity).map(row => [row.nodeId, row]));
  setText(out, "h4", "Dynamic support reactions · excludes SUS", "surge-subtitle");
  setText(out, "p", "Each row shows simultaneous components at the indicated peak. Force and moment can peak at different times.");
  setText(out, "p", comparisons.size
    ? `Peak magnitudes with ${h.reducedModes} and ${(h.frequenciesHz as number[]).length} modes. Review changes above both 5% of the full peak and 10⁻⁶ kN or kN·m. This check is separate from stress verification.`
    : "No reduced-mode comparison available. Check support loads independently.");
  showReactionDifferences(out, h, nodeName, trace, download);
  for (const [name, peaks, vector, reduced, flag, unit] of [
    ["force", h.supportPeaks, "forceKn", "reducedForcePeak", "forceSensitive", "kN"],
    ["moment", h.supportMomentPeaks, "momentKnm", "reducedMomentPeak", "momentSensitive", "kN·m"],
  ] as const) {
    if (!Array.isArray(peaks)) continue;
    const format = (x: number) => Math.abs(x) < 1e-10 ? "0" : Math.abs(x) < 0.001 ? x.toExponential(3) : cell(x, 4);
    const norm = (v: unknown) => Array.isArray(v) ? format(Math.hypot(...v)) : "—";
    setText(out, "h4", `At peak ${name}`, "surge-subtitle");
    resultTable(out, ["Node", "Mode check", `Reduced (${unit})`, `Full (${unit})`, "t (s)", "Fx (kN)", "Fy (kN)", "Fz (kN)", "Mx (kN·m)", "My (kN·m)", "Mz (kN·m)"],
      rows(peaks).map(s => {
        const comparison = comparisons.get(s.nodeId);
        const sensitive = comparison?.[flag];
        return [nodeName(Number(s.nodeId)), sensitive === true ? "Review" : sensitive === false ? "Below threshold" : "Not compared",
          norm(record(comparison?.[reduced])[vector]), norm(s[vector]), cell(s.timeS, 5),
          ...[...s.forceKn as number[], ...s.momentKnm as number[]].map(format)];
      }), [2,3,4,5,6,7,8,9,10]);
  }
}

function showCoverage(out: HTMLElement, kind: ModalBasis, basis: RecordData): boolean {
  const { review, text } = modalCoverage(kind, basis);
  setText(out, "p", text, "modal-coverage " + (review ? "issue-row warn" : "result-summary"));
  return review;
}

function surgeLoads(out: HTMLElement, data: Record<string, unknown>, nodeName: (id: number) => string): void {
  const legs = rows(data.legs);
  if (!legs.length) return;
  setText(out, "h4", "Unbalanced forces on straight legs", "surge-subtitle");
  const occ = record(field(data, "occasionalStress"));
  const factors = field(data, "dynamicLoadFactors");
  const dlfInfo = record(factors);
  const computed = factors !== undefined || String(occ.caseName).includes("computed DLF");
  const review = computed && showCoverage(out, "DLF", dlfInfo);
  if (Object.keys(occ).length) {
    const ratio = field(occ, "governingRatio");
    const status = modalVerdict(occasionalVerdict(occ), review);
    const line = document.createElement("p");
    line.className = "result-summary";
    setText(line, "strong", status, `verdict-badge ${status === "Pass" ? "pass" : status === "Fail" ? "fail" : "incomplete"}`);
    line.append(
      ` ${computed ? "Per-leg DLF" : "Static DLF"} · B31.3 occasional (SUS + surge ≤ ${cell(field(occ, "kFactor"), 2)}·Sh): governing ratio ${cell(ratio, 2)} · ` +
        `${String(field(occ, "caseName") ?? "")} · all leg peaks applied together.`,
    );
    out.append(line);
    showGeometryReview(out, [occ]);
    if (occ.verified !== true) renderWarnings(out, occ.warnings);
  }
  // Per-leg factors from the modal frequencies (computeDlf), keyed by the leg's end nodes.
  const dlfByLeg = new Map<string, number>();
  for (const l of rows(dlfInfo.legs)) {
    dlfByLeg.set(`${field(l, "startNode")}:${field(l, "endNode")}`, Number(field(l, "dynamicLoadFactor")));
  }
  if (dlfByLeg.size) {
    renderWarnings(out, dlfInfo.warnings);
    const freqs = Array.isArray(dlfInfo.frequenciesHz) ? (dlfInfo.frequenciesHz as number[]) : [];
    const note = document.createElement("p");
    note.className = "empty-hint";
    note.textContent =
      `DLF per leg: peak response of a ${cell(Number(dlfInfo.damping) * 100, 1)} % damped oscillator to the leg's force history, ` +
      `enveloped over ${freqs.length} piping modes (${cell(freqs[0], 2)}–${cell(freqs[freqs.length - 1], 2)} Hz), at least 1. ` +
      `Above 2 means the surge oscillation is near a piping natural frequency.`;
    out.append(note);
  }
  const withDlf = dlfByLeg.size > 0;
  const table = legs
    .sort((a, b) => Math.abs(Number(field(b, "peakForceN"))) - Math.abs(Number(field(a, "peakForceN"))))
    .slice(0, 12)
    .map((l) => [
      `${nodeName(Number(field(l, "startNode")))} → ${nodeName(Number(field(l, "endNode")))}`,
      (Array.isArray(field(l, "edges")) ? (field(l, "edges") as number[]) : []).join(", "),
      cell(Math.abs(Number(field(l, "peakForceN"))), 2, 1e-3),
      cell(field(l, "timeOfPeakS"), 3),
      cell(field(l, "startPressureChangePa"), 2, 1e-5),
      cell(field(l, "endPressureChangePa"), 2, 1e-5),
      ...(withDlf ? [cell(dlfByLeg.get(`${field(l, "startNode")}:${field(l, "endNode")}`), 2)] : []),
    ]);
  resultTable(
    out,
    ["Leg", "Edges", "|F| (kN)", "t (s)", "Δp start (bar)", "Δp end (bar)", ...(withDlf ? ["DLF"] : [])],
    table,
    withDlf ? [2, 3, 4, 5, 6] : [2, 3, 4, 5],
  );
}

function showGeometryReview(out: HTMLElement, cases: RecordData[]): void {
  const bends = new Set(cases.flatMap(c => numbers(c.ignoredBendNodes)));
  if (bends.size) setText(out, "p", "Bend radii ignored at " +
    [...bends].map(id => "N" + id).join(", ") + ". Check the straight corners.", "issue-row warn occasional-bends");
  const ids = new Set(cases.flatMap(c => numbers(c.unverifiedSifNodes)));
  if (ids.size) setText(out, "p", "Verify stress intensification factors at " +
    [...ids].map(id => "N" + id).join(", ") + ".", "issue-row warn occasional-sif");
}

function renderOccasional(out: HTMLElement, data: RecordData, review = false): void {
  resultSummary(out, modalVerdict(occasionalVerdict(data), review), cell(field(data, "caseName")));
  showGeometryReview(out, [data]);
  labeledValues(out, [
    ["Governing ratio (%)", cell(field(data, "governingRatio"), 1, 100)],
    ["Peak combined displacement (mm)", cell(field(data, "maxDisplacementM"), 2, 1000)],
    ["Peak occasional displacement (mm)", cell(field(data, "maxOccDisplacementM"), 2, 1000)],
  ]);
  const edges = rows(data.edges).sort((a, b) => Number(b.ratio) - Number(a.ratio));
  resultTable(out, ["Edge", "Sustained (MPa)", "Occasional (MPa)", "Combined (MPa)", "Allowable (MPa)", "Use (%)", "Check"],
    edges.map((edge) => [cell(field(edge, "edgeId"), 0), cell(field(edge, "slMpa")), cell(field(edge, "sOccMpa")),
      cell(field(edge, "totalStressMpa")), cell(field(edge, "allowableMpa")), cell(edge.ratio, 1, 100),
      modalVerdict(occasionalVerdict(data, edge.ratio, edge.passed), review)]), [0, 1, 2, 3, 4, 5]);
  const moves = rows(data.displacements)
    .map((d) => ({ d, size: Math.hypot(...(numbers(field(record(d.combined), "translationM")))) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 10);
  if (moves.length) {
    setText(out, "h4", "Largest combined displacements");
    resultTable(out, ["Node", "Point", "DX (mm)", "DY (mm)", "DZ (mm)", "Total (mm)", "Occasional (mm)"],
      moves.map(({ d, size }) => {
        const t = numbers(field(record(d.combined), "translationM"));
        const occ = Math.hypot(...numbers(field(record(d.occ), "translationM")));
        return [cell(field(d, "nodeId"), 0), cell(field(d, "bendPoint") ?? "node"), ...t.map((v) => cell(v, 2, 1000)),
          cell(size, 2, 1000), cell(occ, 2, 1000)];
      }), [2, 3, 4, 5, 6]);
  }
  renderWarnings(out, data.warnings);
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.map(Number) : [];
}

function renderEq16(out: HTMLElement, data: RecordData): void {
  setText(out, "p", "ASME B31.3 §319.4.1(c): D·y/(L − U)² ≤ 208 000·S_A/E_a. The screen only tells whether the exemption would apply; the formal analysis is still run.", "result-summary");
  for (const c of rows(data.conditions)) {
    const reasons = field(c, "notApplicable");
    const notApplicable = Array.isArray(reasons) ? reasons : [];
    const status = c.pass === true ? "PASS" : c.pass === false ? "FAIL" : "N/A";
    resultSummary(out, status, `Condition ${cell(field(c, "conditionId"))}`);
    if (notApplicable.length) {
      const list = document.createElement("ul");
      for (const why of notApplicable) setText(list, "li", cell(why));
      out.append(list);
      continue;
    }
    labeledValues(out, [
      ["D (mm)", cell(field(c, "dMm"), 1)],
      ["y (mm)", cell(field(c, "yMm"), 2)],
      ["L, developed length (m)", cell(field(c, "developedLengthM"), 3)],
      ["U, anchor distance (m)", cell(field(c, "anchorDistanceM"), 3)],
      ["S_A (MPa)", cell(field(c, "saMpa"), 1)],
      ["E_a (MPa)", cell(field(c, "eaMpa"), 0)],
      ["D·y/(L − U)², (mm/m)²", cell(field(c, "lhs"), 2)],
      ["K1 = 208 000·S_A/E_a, (mm/m)²", cell(field(c, "k1"), 2)],
    ]);
    renderWarnings(out, field(c, "cautions"));
  }
}

function renderSpectrum(out: HTMLElement, data: RecordData, showMass = true): void {
  if (showMass) showCoverage(out, "Spectrum", record(data.modal));
  labeledValues(out, [
    ["Combination", String(field(data, "combinationRule") ?? "—").toUpperCase()],
    ["Resultant base shear (kN)", cell(field(data, "totalBaseShearKn"))],
    ["Peak displacement (mm)", cell(field(data, "maxDisplacementM"), 2, 1000)],
  ]);
  resultTable(out, ["Node", "X (mm)", "Y (mm)", "Z (mm)", "Resultant (mm)"],
    rows(field(data, "nodeResponses")).map((node) => [cell(field(node, "nodeId"), 0),
      ...["uxM", "uyM", "uzM", "resultantDispM"].map((key) => cell(field(node, key), 3, 1000))]), [0, 1, 2, 3, 4]);
  const modal = document.createElement("details");
  setText(modal, "summary", "Modes and mass participation");
  renderModalAnalysis(modal, record(data.modal));
  out.append(modal);
  renderWarnings(out, data.warnings);
}

function renderSlug(out: HTMLElement, data: RecordData): void {
  const bends = rows(field(data, "bendForces"));
  if (!bends.length) {
    setText(out, "p", "No pipe bends produced a slug load for these inputs.", "empty-hint");
    return;
  }
  const cases = rows(field(data, "bendCases"));
  const unverified = cases.length !== bends.length || cases.some(item => !occasionalVerified(item));
  resultSummary(out, occasionalVerdict({ ...data, verified: !unverified }), `Governing bend at node #${cell(field(data, "governingBendNode"), 0)} · ${cell(field(data, "governingRatio"), 1, 100)}% utilization`);
  showGeometryReview(out, cases);
  resultTable(out, ["Bend node", "Incoming edge", "Outgoing edge", "Speed (m/s)", "Force (kN)", "Stress use (%)"],
    bends.map((bend, index) => [cell(field(bend, "nodeId"), 0), cell(field(bend, "incomingEdgeId"), 0),
      cell(field(bend, "outgoingEdgeId"), 0), cell(field(bend, "velocityMS")), cell(field(bend, "forceMagnitudeN"), 3, 1e-3),
      cell(field(cases[index] ?? {}, "governingRatio"), 1, 100)]), [0, 1, 2, 3, 4, 5]);
  renderWarnings(out, [...new Set(cases.flatMap((item) => Array.isArray(item.warnings) ? item.warnings : []))]);
}

function renderThermal(out: HTMLElement, data: RecordData): void {
  const thermal = record(data.thermal);
  labeledValues(out, [
    ["Total heat loss (kW)", cell(field(thermal, "totalHeatLossKw"))],
    ["Peak touch temperature (°C)", cell(field(thermal, "maxSurfaceTempC"), 1)],
    ["Solution", thermal.converged === true ? "Converged" : "Unconverged"],
    ["Energy balance", record(thermal.certificate).certified === true ? "Certified" : "Uncertified"],
  ]);
  resultTable(out, ["Edge", "Inlet (°C)", "Outlet (°C)", "Mean (°C)", "Surface (°C)", "Heat loss (W)", "Touch check"],
    rows(thermal.edges).map((edge) => [cell(field(edge, "edgeId"), 0),
      ...["tInC", "tOutC", "tMeanC", "outerSurfaceTempC", "heatLossW"].map((key) => cell(field(edge, key), 1)),
      verdict(field(edge, "touchSafe"))]), [0, 1, 2, 3, 4, 5]);
  renderWarnings(out, thermal.warnings);
}

function renderFlange(out: HTMLElement, data: RecordData): void {
  resultSummary(out, verdict(data.passed), "ASME B16.5 · Kellogg equivalent pressure check");
  labeledValues(out, [
    ["Design pressure (bar g)", cell(field(data, "designPressureKpa"), 2, 0.01)],
    ["Equivalent pressure from external loads (bar)", cell(field(data, "externalEquivalentPressureKpa"), 2, 0.01)],
    ["Total equivalent pressure (bar g)", cell(field(data, "totalEquivalentPressureKpa"), 2, 0.01)],
    ["Flange pressure rating (bar g)", cell(field(data, "b165RatingBar"))],
    ["Utilization (%)", cell(field(data, "utilizationRatio"), 1, 100)],
  ]);
}

function renderFlangeDesign(out: HTMLElement, data: RecordData): void {
  const value = (source: RecordData, key: string, decimals = 2) => cell(field(source, key), decimals);
  const limitPair = (source: RecordData, key: string, decimals = 2) => {
    const limit = record(field(source, key));
    return `${value(limit, "value", decimals)} / ${value(limit, "limit", decimals)}${limit.passed === false ? " ✕" : ""}`;
  };
  resultSummary(out, verdict(data.appendix2Passed), "ASME BPVC VIII-1 (2015) · Appendix 2 checks");
  const geometry: [string, string][] = [
    ["Gasket m", value(data, "m")],
    ["Gasket y (MPa)", value(data, "yMpa")],
    ["Basic / effective gasket width (mm)", `${value(data, "basicGasketWidthMm")} / ${value(data, "effectiveGasketWidthMm")}`],
    ["Gasket reaction diameter G (mm)", value(data, "gasketReactionDiameterMm")],
    ["Minimum seating load Wm2 (kN)", value(data, "wm2Kn")],
    ["Bolt area actual / required (mm²)", limitPair(data, "boltAreaMm2")],
  ];
  if (data.boltSpacingMm) {
    geometry.push(["Bolt spacing actual / limit (mm)", limitPair(data, "boltSpacingMm")],
      ["Bolt spacing stress multiplier", value(data, "boltSpacingStressFactor", 3)]);
  }
  labeledValues(out, geometry);

  const loadNames: Record<string, string> = { design: "Design pressure", sustained: "SUS",
    sustainedInstalled: "SUS (installed supports)", operating: "OPE" };
  const checks = (source: RecordData) => [
    value(source, "momentKnm"), value(source, "stressMomentKnm"),
    ...["shMpa", "srMpa", "stMpa", "shSrMpa", "shStMpa"].map((key) => limitPair(source, key)),
    limitPair(source, "rigidityJ", 3),
  ];
  const caseRows = rows(data.operatingCases).map((row) => {
    const stress = record(row.checks);
    const name = loadNames[String(row.loadState)] ?? String(row.loadState);
    const label = row.conditionId ? `${cell(row.conditionId)} · ${name}${row.frictionless ? " · frictionless" : ""}` : name;
    return [label, value(row, "pressureMpa", 3), value(row, "externalAxialKn"),
      value(row, "externalBendingKnm"), value(row, "externalPressureMpa", 3), value(row, "equivalentPressureMpa", 3),
      value(row, "wKn"), ...checks(stress), verdict(stress.passed === true && record(row.boltAreaMm2).passed === true)];
  });
  const seating = record(data.seating);
  caseRows.push(["Gasket seating", "—", "—", "—", "—", "—", value(data, "seatingWKn"), ...checks(seating), verdict(seating.passed)]);
  resultTable(out, ["Case", "P (MPa g)", "Axial (kN)", "Bending (kN·m)", "Kellogg ΔP (MPa)", "P eq (MPa g)",
    "Design W (Wm1 in operation) (kN)", "Moment (kN·m)", "Stress moment (kN·m)", "SH / limit (MPa)", "SR / limit (MPa)",
    "ST / limit (MPa)", "(SH+SR)/2 / limit (MPa)", "(SH+ST)/2 / limit (MPa)", "J / limit", "Check"],
  caseRows, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);

  if (data.pcc1) {
    const pcc = record(data.pcc1);
    resultSummary(out, verdict(pcc.passed), "ASME PCC-1 (2010) · Appendix O assembly");
    labeledValues(out, [
      ["Target from gasket (MPa)", value(pcc, "targetFromGasketMpa")],
      ["Selected bolt stress (MPa)", value(pcc, "selectedStressMpa")],
      ["Total assembly bolt load (kN)", value(pcc, "assemblyLoadKn")],
      ["Torque per bolt (N·m)", value(pcc, "torquePerBoltNm")],
      ["Feasible minimum / maximum (MPa)", `${value(pcc, "feasibleMinMpa")} / ${value(pcc, "feasibleMaxMpa")}`],
    ]);
    resultTable(out, ["Assembly check", "Selected stress (MPa)", "Required bound (MPa)", "Check"], [
      ["boltMin", "Bolt minimum", "≥"], ["boltMax", "Bolt maximum", "≤"], ["flangeLimit", "Flange limit", "≤"],
      ["gasketSeating", "Gasket seating", "≥"], ["gasketOperating", "Operating gasket", "≥"],
      ["gasketMax", "Maximum gasket stress", "≤"], ["flangeRotation", "Flange rotation", "≤"],
    ].map(([key, label, operator]) => {
      const check = record(field(pcc, key));
      return [label, value(check, "value"), `${operator} ${value(check, "limit")}`, verdict(check.passed)];
    }), [1, 2]);
  }
}

function renderJoints(out: HTMLElement, data: RecordData): void {
  setText(out, "h3", "Bellows pressure thrust", "surge-subtitle");
  resultTable(out, ["Joint", "Pressure (bar g)", "Area (cm²)", "Thrust (kN)", "Thrust restraint assumed"],
    rows(field(data, "pressureThrusts")).map((joint) => [cell(field(joint, "jointId"), 0), cell(field(joint, "pressurePa"), 2, 1e-5),
      cell(field(joint, "effectiveAreaM2"), 2, 1e4), cell(field(joint, "thrustKn")),
      field(joint, "restrainedByTieRods") === true ? "Yes" : "No"]), [0, 1, 2, 3]);
  const movements = rows(data.movements);
  if (!movements.length && !rows(field(data, "rodForces")).length)
    setText(out, "p", "Movement and tie-rod loads were not evaluated. Restraint depends on the selected joint type.", "issue-row warn");
  if (movements.length) {
    setText(out, "h3", "Bellows movements", "surge-subtitle");
    resultTable(out, ["Joint", "Case", "Axial (mm)", "Lateral (mm)", "Angular (mrad)", "Use (%)", "Check"],
      movements.map((joint) => [cell(field(joint, "typeId"), 0), cell(field(joint, "caseId")), cell(field(joint, "axialM"), 2, 1000),
        cell(field(joint, "lateralM"), 2, 1000), cell(field(joint, "angularRad"), 2, 1000),
        cell(field(joint, "movementUtilization"), 1, 100), verdict(joint.passed)]), [0, 2, 3, 4, 5]);
  }
  const rods = rows(field(data, "rodForces"));
  if (rods.length) {
    setText(out, "h3", "Tie-rod loads", "surge-subtitle");
    resultTable(out, ["Joint", "Case", "Force (kN)", "Allowable (kN)", "Use (%)", "Check"],
      rods.map((rod) => [cell(field(rod, "typeId"), 0), cell(field(rod, "caseId")), cell(field(rod, "forceKn")),
        cell(field(rod, "allowableKn")), cell(rod.utilization, 1, 100), verdict(rod.passed)]), [0, 2, 3, 4]);
  }
  renderWarnings(out, data.warnings);
}

function renderBranchTee(out: HTMLElement, data: RecordData): void {
  if (field(data, "inRange") === false) {
    setText(out, "p", cell(field(data, "limitDescription")), "issue-row warn");
    return;
  }
  const factors = record(data.factors);
  resultTable(out, ["Leg", "k in-plane", "k out-of-plane", "k torsion", "i in-plane", "i out-of-plane", "i torsion"],
    ["run", "branch"].map((leg) => [spacedLabel(leg),
      ...["kIn", "kOut", "kT", "iIn", "iOut", "iT"].map((key) => cell(field(record(factors[leg]), key), 3))]), [1, 2, 3, 4, 5, 6]);
}

function renderVesselNozzles(out: HTMLElement, data: RecordData): void {
  const passed = data.passed;
  const status = passed === true ? "Pass" : passed === false ? "Fail" : "Incomplete";
  resultSummary(out, status, typeof field(data, "maxRatio") === "number"
    ? `Largest ratio ${cell(field(data, "maxRatio"), 1, 100)} % of the VIII-2 Part 5 limit.`
    : "No nozzle could be checked.");
  renderWarnings(out, data.warnings);
  const category = (value: unknown) => value === "PL" ? "PL ≤ 1.5 S" : value === "PL+Pb+Q" ? "PL+Pb+Q ≤ 3 S" : cell(value);
  for (const nozzle of rows(data.nozzles)) {
    const title = `${cell(nozzle.name)} · node #${cell(field(nozzle, "nodeId"), 0)}`;
    setText(out, "h4", title, "surge-subtitle");
    const error = field(nozzle, "error");
    if (typeof error === "string") {
      setText(out, "p", `Not checked: ${error}.`, "issue-row warn");
      continue;
    }
    resultTable(out, ["Case", "Category", "P (MPa)", "Membrane (MPa)", "Memb.+bending (MPa)", "Limit (MPa)", "Use (%)", "Check"],
      rows(nozzle.cases).map((c) => [cell(c.label), category(c.category), cell(field(c, "pressureMpa"), 2),
        cell(field(c, "membraneMpa"), 1), cell(field(c, "membraneBendingMpa"), 1), cell(field(c, "limitMpa"), 1),
        cell(c.ratio, 1, 100), verdict(c.passed)]), [2, 3, 4, 5, 6]);
    const k = record(nozzle.stiffness);
    setText(out, "h4", "Shell stiffness at the nozzle (nozzle frame)", "surge-subtitle");
    resultTable(out, ["Radial (kN/mm)", "Long. shear (kN/mm)", "Circ. shear (kN/mm)", "Torsion (kN·m/rad)",
      "Long. moment (kN·m/rad)", "Circ. moment (kN·m/rad)"], [[cell(k.radial, 1, 1e-3),
      cell(field(k, "longitudinalShear"), 1, 1e-3), cell(field(k, "circumferentialShear"), 1, 1e-3), cell(k.torsion, 0),
      cell(field(k, "longitudinalMoment"), 0), cell(field(k, "circumferentialMoment"), 0)]], [0, 1, 2, 3, 4, 5]);
    if (field(nozzle, "flexibilityApplied") === true) setText(out, "p", "The shell stiffness replaced the node’s support in the stress solve.", "empty-hint result-summary");
    for (const n of Array.isArray(nozzle.notes) ? nozzle.notes : []) setText(out, "p", cell(n), "empty-hint");
  }
}

function renderHangers(out: HTMLElement, data: RecordData): void {
  const hangers = rows(data.hangers);
  if (hangers.length) {
    resultTable(out, ["Node", "Recommendation", "Catalog size", "Hot (kN)", "Cold (kN)", "Travel (mm)", "Rate (kN/m)", "Variability (%)", "Check"],
      hangers.map((hanger) => {
        const row = record(hanger.row);
        const size = record(record(field(hanger, "selectedSpring")).size);
        const catalog = [size.figure, size.name].filter((value) => typeof value === "string").join(" · ");
        return [cell(field(hanger, "nodeId"), 0), spacedLabel(field(hanger, "recommendedKind")), catalog || "—",
          cell(field(row, "hotLoadKn"), 3), cell(field(row, "coldLoadKn"), 3), cell(field(row, "travelM"), 2, 1000),
          cell(field(row, "rateKnM"), 2), cell(row.variability, 1, 100), verdict(field(row, "withinLimit"))];
      }), [0, 3, 4, 5, 6, 7]);
  } else setText(out, "p", "No spring hangers were sized. Select a candidate node or add a spring support.", "empty-hint");
  const unsolved = field(data, "unsolvedNodes");
  if (Array.isArray(unsolved) && unsolved.length) setText(out, "p", `Unsolved nodes: ${unsolved.join(", ")}`, "issue-row warn");
  renderWarnings(out, [...new Set([...(Array.isArray(data.warnings) ? data.warnings : []),
    ...hangers.flatMap((hanger) => {
      const warnings = record(hanger.row).warnings;
      return Array.isArray(warnings) ? warnings : [];
    })])]);
}

function renderNozzleRelief(out: HTMLElement, data: RecordData): unknown {
  const evaluation = record(data.evaluation);
  const stress = record(evaluation.stress);
  const network = data.network as PipingNetwork | undefined;
  // Command responses bypass normalizeBundle. Use the same evidence from
  // the raw network, including compiler warnings from older engines.
  const warnings = stress.warnings ?? [];
  const issues = evaluation.issues ?? [];
  const raw = Object.hasOwn(stress, "ignoredBendNodes") ? stress.ignoredBendNodes : stress.ignored_bend_nodes;
  const bends = network && Array.isArray(network.nodes) && network.nodes.length &&
    network.nodes.every(n => n && Number.isSafeInteger(n.id)) &&
    Array.isArray(warnings) && warnings.every(w => typeof w === "string") &&
    Array.isArray(issues) && issues.every(i => i && typeof i === "object")
    ? ignoredBendEvidence(network, raw, warnings, issues)
    : { nodes: [], damaged: true };
  const review = nozzleBendNote(bends.nodes) ||
    (bends.damaged ? "Invalid bend evidence. Recalculate before using nozzle loads." : "");
  if (review) setText(out, "p", review + " No changes can be applied.", "issue-row warn");
  const rests = Array.isArray(field(data, "addedRests")) ? field(data, "addedRests") as number[] : [];
  setText(out, "p", rests.length ? `Trial rest supports at nodes ${rests.map((node) => `#${node}`).join(", ")}.`
    : "The search added no rest supports.", "result-summary");
  const pumps = rows(field(stress, "pumpChecks"));
  function check(p: RecordData) {
    if (p.passed === false || (typeof p.ratio === "number" && p.ratio > 1) ||
        rows(p.cases).some(c => c.passed === false)) return "Fail";
    if (p.passed !== true || !Number.isFinite(p.ratio)) return "Unevaluated";
    const approval = field(p, "requiresPurchaserApproval") === true;
    if (review) return approval ? "Incomplete · Purchaser approval required" : "Incomplete";
    return approval ? "Purchaser approval required" : "Pass";
  }
  if (pumps.length) {
    resultTable(out, ["Pump", "API 610 basis", "Use (%)", "Check"], pumps.map((pump) => [cell(pump.label),
      pump.basis === "annexF" ? "Annex F" : pump.basis === "table5" ? "Table 5" : spacedLabel(pump.basis),
      cell(pump.ratio, 1, 100), check(pump)]), [2]);
    renderWarnings(out, [...new Set(pumps.flatMap((pump) => Array.isArray(pump.diagnostics) ? pump.diagnostics : []))]);
  } else setText(out, "p", "The network returned no pump nozzle checks.", "empty-hint");
  return !review && pumps.length && rests.length ? network : undefined;
}

function renderProvenance(out: HTMLElement, provenance: unknown): void {
  const source = record(provenance);
  if (typeof source.scope !== "string") return;
  const details = document.createElement("details");
  setText(details, "summary", [source.standard, source.edition, source.clause].filter(Boolean).join(" · "));
  setText(details, "p", source.scope);
  if (Array.isArray(source.exclusions) && source.exclusions.length) {
    const list = document.createElement("ul");
    for (const exclusion of source.exclusions) setText(list, "li", cell(exclusion));
    details.append(list);
  }
  out.append(details);
}

export function renderCommandResult(command: NetworkCommand, payload: unknown, out: HTMLElement, omittedBoxes:string[]=[], hasLineSpecs=false): ResultActions {
  out.replaceChildren();
  if (hasLineSpecs && (command === "exportPcf" || command === "exportCii")) {
    renderWarnings(out, ["Line numbers, services and piping classes, project rules, equipment register entries and spool plans are omitted. Keep the project JSON and line list CSV."]);
  }
  if (omittedBoxes.length && (command==="exportPcf" || command==="exportCii")) {
    const ids=omittedBoxes.slice(0,5).join(", ")+(omittedBoxes.length>5?" …":"");
    renderWarnings(out,["Obstacle boxes omitted ("+omittedBoxes.length+") · "+ids+
      ". Keep the project JSON for maintenance space and clearance checks."]);
  }
  const data = record(payload);
  let updatedNetwork: unknown;
  switch (command) {
    case "renderIsometricSvg": {
      renderWarnings(out, data.warnings);
      const text = contentText(payload, "svg");
      const mime = "image/svg+xml";
      const img = document.createElement("img");
      img.className = "isometric-preview";
      img.alt = "Isometric piping drawing";
      const url = URL.createObjectURL(new Blob([text], { type: mime }));
      const release = () => URL.revokeObjectURL(url);
      img.addEventListener("load", release, { once: true });
      img.addEventListener("error", release, { once: true });
      img.src = url;
      out.append(img);
      return { download: { label: "Download SVG", extension: "svg", mime, text } };
    }
    case "generateBom":
      renderBom(out, data);
      return { download: { label: "Download CSV", extension: "csv", mime: "text/csv;charset=utf-8", text: contentText(payload, "csv") } };
    case "exportPcf":
      renderWarnings(out, data.warnings);
      renderWarnings(out,["Geometry exchange only. Keep the project JSON for nodal and case loads, movements, snubbers, linked restraints and nonlinear stops."]);
      if (/COMPONENT-ATTRIBUTE1 STABILEO-PUMP-V[12] /.test(contentText(payload,"pcf")))
        renderWarnings(out, ["This PCF includes readable pump tags, curves and flow direction, plus any centre and shaft, in private Stabileo attributes. Check before sharing. Other readers may skip MISC-COMPONENT pumps."]);
      labeledValues(out, [["Lines", cell(field(data, "lineCount"), 0)], ["Size (bytes)", cell(field(data, "byteLength"), 0)]]);
      return { download: { label: "Download PCF", extension: "pcf", mime: "text/plain;charset=utf-8", text: contentText(payload, "pcf") } };
    case "exportCii":
      labeledValues(out, [["Lines", cell(field(data, "lineCount"), 0)], ["Size (bytes)", cell(field(data, "byteLength"), 0)]]);
      renderWarnings(out, data.warnings);
      return { download: { label: "Download CII", extension: "cii", mime: "text/plain;charset=us-ascii", text: contentText(payload, "cii") } };
    case "solveModal":
      showCoverage(out, "Modal", data);
      renderModalAnalysis(out, data);
      break;
    case "auditStress":
      renderAudit(out, data);
      break;
    case "screenFlexibilityEq16":
      renderEq16(out, data);
      break;
    case "solveWindAsce7":
    case "solveSeismicAsce7":
    case "solveCirsocWind":
    case "solveCirsocSeismic":
      renderOccasional(out, data);
      break;
    case "solveResponseSpectrum":
      renderSpectrum(out, data);
      break;
    case "solveCirsocResponseSpectrum": {
      const response = record(data.response);
      if (response.occasional) {
        const review = showCoverage(out, "Spectrum", record(record(response.spectrum).modal));
        renderOccasional(out, record(response.occasional), review);
        const spectrum = document.createElement("details");
        setText(spectrum, "summary", "Spectrum response");
        renderSpectrum(spectrum, record(response.spectrum), false);
        out.append(spectrum);
      } else {
        renderSpectrum(out, data);
      }
      break;
    }
    case "solveSlugOccasional":
      renderSlug(out, data);
      break;
    case "analyzeMultiphase":
      renderMultiphase(out, data);
      break;
    case "solveThermal":
      renderThermal(out, data);
      break;
    case "checkFlangeDesign":
      renderFlangeDesign(out, data);
      break;
    case "checkFlangeLeakage":
      renderFlange(out, data);
      break;
    case "evaluateExpansionJoints":
      renderJoints(out, data);
      break;
    case "checkBranchTee":
      renderBranchTee(out, data);
      break;
    case "checkVesselNozzles":
      renderVesselNozzles(out, data);
      renderProvenance(out, data.provenance);
      return { download: { label: "Download report (MD)", extension: "md", mime: "text/markdown;charset=utf-8", text: contentText(payload, "markdown") } };
    case "designSpringHangers":
      renderHangers(out, data);
      if (rows(data.hangers).some((hanger) => field(hanger, "selectedSpring"))) updatedNetwork = field(data, "updatedNetwork");
      break;
    case "relievePumpNozzles":
      updatedNetwork = renderNozzleRelief(out, data);
      break;
    case "sizeExpansionLoop":
      setText(out, "p", cell(data.summary), "result-summary");
      if (data.improved === true) updatedNetwork = data.network;
      break;
  }
  renderProvenance(out, data.provenance);
  return { updatedNetwork };
}

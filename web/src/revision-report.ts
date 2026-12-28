import type { PipingBundle } from "./types.ts";
import {
  commonConditions, compareResults, revisionMetrics,
  type RevisionComponent, type RevisionMetric, type RevisionRow,
} from "./revision-results.ts";
import { textCell } from "./revision-quantities.ts";

/**
 * Shareable revision change report built only from `compareResults`.
 *
 * - Δ is always current − baseline and only exists for a paired, finite result. Unpaired IDs, changed
 *   runs and non-finite pairs keep their reason and never receive a delta against zero.
 * - A comparison that cannot be made (unconverged solve, missing per-condition results) is listed as
 *   not compared, never dropped.
 * - The report is a diagnostic. It repeats each revision's own verdict and never issues one.
 */

export type VectorMetric = "movement" | "force" | "moment";
export const vectorMetrics: VectorMetric[] = ["movement", "force", "moment"];
const scalarStress: RevisionMetric[] = ["ratio", "sustained", "expansion"];
const hydraulic: RevisionMetric[] = ["flow", "velocity", "pressure", "head"];
const axes = ["x", "y", "z"] as const;
export type Axis = typeof axes[number];
const vectorComponents: RevisionComponent[] = ["norm", "x", "y", "z", "distance"];

/** Values closer to zero than this, or than 0.1 % of the largest component in the set, carry no sign. */
export const reversalFloor: Record<VectorMetric, number> = { movement: 0.01, force: 0.01, moment: 0.01 };
const RELATIVE_FLOOR = 1e-3;

const units: Record<RevisionMetric, string> = {
  ratio: "%", sustained: "MPa", expansion: "MPa", movement: "mm", force: "kN", moment: "kN·m",
  flow: "m³/h", velocity: "m/s", pressure: "bar", head: "m",
};

export function metricUnit(metric: RevisionMetric) {
  return units[metric];
}

export function deltaUnit(metric: RevisionMetric) {
  return metric === "ratio" ? "pp" : metricUnit(metric);
}

const names: Partial<Record<RevisionMetric, string>> = {
  movement: "OPE displacement", force: "OPE reaction force", moment: "OPE reaction moment",
};

export function metricName(metric: RevisionMetric) {
  return names[metric] ?? revisionMetrics[metric].split("·")[0].trim();
}

export function componentName(component: RevisionComponent) {
  return { norm: "magnitude", x: "global X", y: "global Y", z: "global Z", distance: "|Δ vector|" }[component];
}

export interface Reversal {
  condition: string;
  metric: VectorMetric;
  item: string;
  name?: string;
  axis: Axis;
  before: number;
  after: number;
}

/** Signed global components that cross zero between revisions. Throws like `compareResults`. */
export function signReversals(
  baseline: PipingBundle, current: PipingBundle, metric: VectorMetric, condition: string,
): Reversal[] {
  const perAxis = axes.map(axis => compareResults(baseline, current, metric, condition, axis));
  let peak = 0;
  for (const rows of perAxis) for (const row of rows) {
    if (!row.reason) peak = Math.max(peak, Math.abs(row.before ?? 0), Math.abs(row.after ?? 0));
  }
  const floor = Math.max(reversalFloor[metric], RELATIVE_FLOOR * peak);
  const found: Reversal[] = [];
  perAxis.forEach((rows, k) => {
    for (const r of rows) {
      if (r.reason || r.before === undefined || r.after === undefined) continue;
      if (r.before * r.after < 0 && Math.min(Math.abs(r.before), Math.abs(r.after)) >= floor)
        found.push({ condition, metric, item: r.item, name: r.name, axis: axes[k], before: r.before, after: r.after });
    }
  });
  return found.sort((a, b) => a.item.localeCompare(b.item, "en", { numeric: true }) || a.axis.localeCompare(b.axis));
}

export interface InputChange {
  item: string;
  state: "Added" | "Removed" | "Changed";
  field: string;
  before: string;
  after: string;
}

export interface ReportSection {
  /** Operating condition ID, or the hydraulic reference condition. */
  condition: string;
  scope: "case" | "hydraulic reference";
  metric: RevisionMetric;
  component: RevisionComponent;
  rows: RevisionRow[];
  /** Set when the comparison could not be made. `rows` is then empty. */
  error?: string;
}

export interface RevisionStatus {
  label: string;
  project: string;
  version: number;
  verdict: string;
  stressConverged: boolean;
  hydraulicsConverged: boolean;
  unverifiedSifNodes: number;
  ignoredBendNodes: number[];
  warnings: string[];
  violations: string[];
}

export interface ChangeReport {
  generated: string;
  baseline: RevisionStatus;
  current: RevisionStatus;
  conditions: { shared: string[]; baselineOnly: string[]; currentOnly: string[] };
  /** Input changes on a condition ID present in both revisions: same ID, different assumptions. */
  conditionChanges: InputChange[];
  inputs: { total: number; added: string[]; removed: string[]; changedItems: number };
  sections: ReportSection[];
  reversals: Reversal[];
  /** Reversal checks that could not run, with the reason. */
  reversalErrors: { condition: string; metric: VectorMetric; error: string }[];
}

function status(bundle: PipingBundle, label: string): RevisionStatus {
  const { network, evaluation } = bundle;
  return {
    label, project: network.name, version: network.version,
    verdict: evaluation.designVerdict,
    stressConverged: evaluation.stress.converged,
    hydraulicsConverged: evaluation.hydraulics.converged,
    ignoredBendNodes: [...(evaluation.stress.ignoredBendNodes ?? [])],
    unverifiedSifNodes: evaluation.stress.unverifiedSifNodes?.length ?? 0,
    warnings: [...new Set([...(evaluation.stress.warnings ?? []), ...(evaluation.hydraulics.warnings ?? [])])],
    violations: evaluation.violations ?? [],
  };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function buildChangeReport(
  baseline: PipingBundle, current: PipingBundle, inputs: InputChange[],
  labels: { baseline: string; current: string }, generated = new Date().toISOString(),
): ChangeReport {
  const shared = commonConditions(baseline.network, current.network);
  const ids = (b: PipingBundle) => b.network.conditions.map(c => c.id);
  const sections: ReportSection[] = [];
  const reversals: Reversal[] = [];
  const reversalErrors: ChangeReport["reversalErrors"] = [];
  function section(condition: string, scope: ReportSection["scope"], metric: RevisionMetric, component: RevisionComponent) {
    try {
      sections.push({ condition, scope, metric, component, rows: compareResults(baseline, current, metric, condition, component) });
    } catch (error) {
      sections.push({ condition, scope, metric, component, rows: [], error: message(error) });
    }
  }
  for (const condition of shared) {
    for (const metric of scalarStress) section(condition, "case", metric, "norm");
    for (const metric of vectorMetrics) {
      for (const component of vectorComponents) section(condition, "case", metric, component);
      try {
        reversals.push(...signReversals(baseline, current, metric, condition));
      } catch (error) {
        reversalErrors.push({ condition, metric, error: message(error) });
      }
    }
  }
  const reference = current.network.conditions[0]?.id ?? "";
  for (const metric of hydraulic) section(reference, "hydraulic reference", metric, "norm");

  const entity = /^(N|E)\d+$/;
  const added = inputs.filter(c => c.state === "Added" && c.field === "Entire item" && entity.test(c.item)).map(c => c.item);
  const removed = inputs.filter(c => c.state === "Removed" && c.field === "Entire item" && entity.test(c.item)).map(c => c.item);
  return {
    generated,
    baseline: status(baseline, labels.baseline),
    current: status(current, labels.current),
    conditions: {
      shared,
      baselineOnly: ids(baseline).filter(id => !ids(current).includes(id)),
      currentOnly: ids(current).filter(id => !ids(baseline).includes(id)),
    },
    conditionChanges: inputs.filter(c => shared.some(id => c.item === "Condition " + id)),
    inputs: { total: inputs.length, added, removed, changedItems: new Set(inputs.map(c => c.item)).size },
    sections, reversalErrors,
    // Reactions first: they are what a support or structures reviewer acts on.
    reversals: reversals.sort((x, y) => ["force", "moment", "movement"].indexOf(x.metric) - ["force", "moment", "movement"].indexOf(y.metric)),
  };
}

/** Rows that could not be paired, merged across metrics of one condition. */
export function unpairedRows(report: ChangeReport) {
  const merged = new Map<string, { condition: string; item: string; name?: string; reason: string; metrics: Set<string> }>();
  for (const s of report.sections) {
    for (const r of s.rows) {
      if (!r.reason) continue;
      const key = s.condition + "\u0000" + r.item + "\u0000" + r.reason;
      const entry = merged.get(key) ?? { condition: s.condition, item: r.item, name: r.name, reason: r.reason, metrics: new Set() };
      entry.metrics.add(metricName(s.metric));
      merged.set(key, entry);
    }
  }
  return [...merged.values()].sort((a, b) => a.condition.localeCompare(b.condition) ||
    a.item.localeCompare(b.item, "en", { numeric: true }));
}

const CSV_HEADER = [
  "Condition", "Scope", "Quantity", "Unit", "Component", "Item", "Name",
  "Baseline", "Current", "Delta (current - baseline)", "Delta unit", "Status", "Sign reversal",
];

function num(value?: number) {
  return value === undefined || !Number.isFinite(value) ? "" : String(value);
}

/** Every comparison row, plus one row per comparison that could not be made. */
export function changeReportCsv(report: ChangeReport) {
  const flips = new Map<string, Axis[]>();
  for (const r of report.reversals) {
    const key = r.condition + "\u0000" + r.metric + "\u0000" + r.item;
    flips.set(key, [...flips.get(key) ?? [], r.axis]);
  }
  const lines = [CSV_HEADER.join(",")];
  for (const s of report.sections) {
    const head = [textCell(s.condition), textCell(s.scope), textCell(metricName(s.metric)), textCell(metricUnit(s.metric)),
      textCell(componentName(s.component))];
    const unit = s.component === "distance" ? metricUnit(s.metric) : deltaUnit(s.metric);
    if (s.error) {
      lines.push([...head, "", "", "", "", "", "", textCell("Not compared: " + s.error), ""].join(","));
      continue;
    }
    for (const r of s.rows) {
      const axesFlipped = flips.get(s.condition + "\u0000" + s.metric + "\u0000" + r.item) ?? [];
      const relevant = s.component === "norm" || s.component === "distance" ? axesFlipped
        : axesFlipped.filter(a => a === s.component);
      lines.push([...head, textCell(r.item), textCell(r.name ?? ""), num(r.before), num(r.after), num(r.delta),
        r.delta === undefined ? "" : textCell(unit),
        textCell(r.reason ?? (r.delta === 0 ? "Unchanged" : "Compared")),
        textCell(relevant.map(a => a.toUpperCase()).join(" "))].join(","));
    }
  }
  return lines.join("\n") + "\n";
}

function esc(value: unknown) {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function fmt(value?: number, signed = false) {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const text = Number(value.toPrecision(6)).toString().replace("-", "−");
  return signed && value > 0 ? "+" + text : text;
}

function table(headers: string[], rows: string[][], numeric: number[] = []) {
  if (!rows.length) return "";
  const cell = (tag: string, v: string, i: number) => `<${tag}${numeric.includes(i) ? ' class="num"' : ""}>${v}</${tag}>`;
  return `<table><thead><tr>${headers.map((h, i) => cell("th", esc(h), i)).join("")}</tr></thead><tbody>` +
    rows.map(r => `<tr>${r.map((v, i) => cell("td", v, i)).join("")}</tr>`).join("") + "</tbody></table>";
}

const STYLE = `
body{font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1f24;margin:24px auto;max-width:1000px;padding:0 20px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 6px;border-bottom:1px solid #d0d4da;padding-bottom:3px}
h3{font-size:13px;margin:14px 0 4px}.meta{color:#57606a}
.notice{border:1px solid #b35900;background:#fff4e5;padding:8px 10px;margin:12px 0;border-radius:4px}
.flag{border-left:4px solid #b35900;padding:2px 10px;margin:6px 0}.ok{color:#57606a}
table{border-collapse:collapse;width:100%;margin:4px 0 10px;font-size:12px}
th,td{border:1px solid #d0d4da;padding:3px 6px;text-align:left;vertical-align:top}th{background:#f3f4f6}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.verdict{font-weight:600}ul{margin:4px 0 8px;padding-left:20px}
@media print{body{margin:0;max-width:none}h2{break-after:avoid}table{break-inside:auto}tr{break-inside:avoid}}`;

export function changeReportHtml(report: ChangeReport, top = 10) {
  const { baseline: a, current: b } = report;
  const parts: string[] = [];
  const unpaired = unpairedRows(report);
  const failed = report.sections.filter(s => s.error);
  const incomplete = [a, b].some(s => s.verdict === "incomplete" || !s.stressConverged || !s.hydraulicsConverged || s.unverifiedSifNodes || s.ignoredBendNodes.length)
    || failed.length > 0 || report.reversalErrors.length > 0;
  const notPassing = [a, b].filter(s => s.verdict !== "pass").map(s => s === a ? "baseline" : "current");

  parts.push(`<h1>Revision change report · ${esc(b.project)}</h1>`,
    `<p class="meta">Baseline: ${esc(a.label)} → Current: ${esc(b.label)}` +
    ` · generated ${esc(report.generated)} · both revisions recalculated locally with the same engine</p>`,
    `<p class="notice"><strong>Diagnostic comparison, not an approval.</strong> Each design verdict belongs to its own ` +
    `fully recalculated network. A smaller value, an unchanged result or a converged solve does not establish acceptance. ` +
    `Two results that change together do not show which input caused either.</p>`);

  parts.push("<h2>Attention</h2>");
  const flags: string[] = [];
  if (report.reversals.length) {
    const count = (m: VectorMetric) => report.reversals.filter(r => r.metric === m).length;
    const split = vectorMetrics.filter(count).map(m => metricName(m).replace("OPE ", "") + " " + count(m)).join(", ");
    flags.push(`${report.reversals.length} signed component${report.reversals.length > 1 ? "s" : ""} reverse direction (${esc(split)}). A reversal can leave the magnitude unchanged.`);
  }
  if (report.conditionChanges.length) flags.push(`Shared case IDs have changed inputs (${[...new Set(report.conditionChanges.map(c => c.item.replace("Condition ", "")))].map(esc).join(", ")}). Same ID, different assumptions.`);
  if (report.conditions.baselineOnly.length || report.conditions.currentOnly.length) flags.push("Some operating cases exist in only one revision and are not compared.");
  if (unpaired.length) flags.push(`${unpaired.length} result ID${unpaired.length > 1 ? "s" : ""} without a counterpart. No delta is computed for them.`);
  if (notPassing.length) flags.push(`The ${notPassing.join(" and ")} design verdict${notPassing.length > 1 ? "s are" : " is"} not pass. This report does not change either verdict.`);
  if (incomplete) flags.push("Results are incomplete or unverified in at least one revision. See Revision status and Not compared.");
  parts.push(flags.length ? flags.map(f => `<p class="flag">${f}</p>`).join("") : '<p class="ok">No reversals, unpaired IDs, changed shared cases or incomplete results were found.</p>');

  parts.push("<h2>Revision status</h2>", table(["", "Baseline", "Current"], [
    ["Design verdict (own network)", `<span class="verdict">${esc(a.verdict)}</span>`, `<span class="verdict">${esc(b.verdict)}</span>`],
    ["Stress solve", a.stressConverged ? "converged" : "<strong>not converged</strong>", b.stressConverged ? "converged" : "<strong>not converged</strong>"],
    ["Hydraulic solve", a.hydraulicsConverged ? "converged" : "<strong>not converged</strong>", b.hydraulicsConverged ? "converged" : "<strong>not converged</strong>"],
    ["Unverified SIF nodes", String(a.unverifiedSifNodes), String(b.unverifiedSifNodes)],
    ["Ignored bend radii", ...[a, b].map(state => esc(state.ignoredBendNodes.map(id => "N"+id).join(", ") || "—"))],
    ["Violations", String(a.violations.length), String(b.violations.length)],
    ["Solver warnings", String(a.warnings.length), String(b.warnings.length)],
  ]));
  const added = b.warnings.filter(w => !a.warnings.includes(w));
  const cleared = a.warnings.filter(w => !b.warnings.includes(w));
  const warningsPart = !added.length && !cleared.length ? "" : "<h2>Warning changes</h2>" +
    (added.length ? `<h3>Only in the current revision (${added.length})</h3><ul>` + added.slice(0, 30).map(w => `<li>${esc(w)}</li>`).join("") +
      (added.length > 30 ? `<li>… ${added.length - 30} more</li>` : "") + "</ul>" : "") +
    (cleared.length ? `<h3>Only in the baseline (${cleared.length})</h3><ul>` + cleared.slice(0, 30).map(w => `<li>${esc(w)}</li>`).join("") +
      (cleared.length > 30 ? `<li>… ${cleared.length - 30} more</li>` : "") + "</ul>" : "");

  const cases: string[] = [];
  cases.push("<h2>Operating cases and inputs</h2>",
    table(["Cases compared", "Baseline only", "Current only"], [[
      esc(report.conditions.shared.join(", ") || "none"),
      esc(report.conditions.baselineOnly.join(", ") || "—"),
      esc(report.conditions.currentOnly.join(", ") || "—"),
    ]]));
  if (report.conditionChanges.length) cases.push("<h3>Changed inputs of shared cases</h3>",
    table(["Case", "Field", "Baseline", "Current"], report.conditionChanges.map(c =>
      [esc(c.item.replace("Condition ", "")), esc(c.field), esc(c.before), esc(c.after)])));
  cases.push(`<p>${report.inputs.total} input difference${report.inputs.total === 1 ? "" : "s"} on ${report.inputs.changedItems} item${report.inputs.changedItems === 1 ? "" : "s"}.` +
    (report.inputs.added.length ? ` Added: ${esc(report.inputs.added.slice(0, 40).join(", "))}${report.inputs.added.length > 40 ? " …" : ""}.` : "") +
    (report.inputs.removed.length ? ` Removed: ${esc(report.inputs.removed.slice(0, 40).join(", "))}${report.inputs.removed.length > 40 ? " …" : ""}.` : "") +
    " Renumbered items appear as one removal and one addition.</p>");

  parts.push("<h2>Sign reversals</h2>");
  parts.push(report.reversals.length
    ? table(["Case", "Quantity", "Item", "Axis", "Baseline", "Current", "Unit"], report.reversals.map(r => [
      esc(r.condition), esc(metricName(r.metric)), esc(r.item + (r.name ? " · " + r.name : "")), r.axis.toUpperCase(),
      fmt(r.before, true), fmt(r.after, true), esc(metricUnit(r.metric))]), [4, 5])
    : '<p class="ok">None above the floor.</p>');
  parts.push(`<p class="meta">Global components whose sign changes, with both values at least 0.01 mm, kN or kN·m and at least 0.1 % of the largest component of that case and quantity. The axes must describe the same plant frame in both revisions.</p>`);

  parts.push("<h2>Results without a counterpart</h2>");
  parts.push(unpaired.length
    ? table(["Case", "Item", "Reason", "Quantities"], unpaired.map(u => [
      esc(u.condition), esc(u.item + (u.name ? " · " + u.name : "")), esc(u.reason), esc([...u.metrics].join(", "))]))
    : '<p class="ok">Every reported result ID is paired.</p>');

  parts.push("<h2>Not compared</h2>");
  const missing = [
    ...failed.map(s => [esc(s.condition), esc(metricName(s.metric) + " · " + componentName(s.component)), esc(s.error!)]),
    ...report.reversalErrors.map(e => [esc(e.condition), esc(metricName(e.metric) + " · sign reversal check"), esc(e.error)]),
  ];
  parts.push(missing.length ? table(["Case", "Quantity", "Reason"], missing) : '<p class="ok">Every quantity was compared.</p>');
  parts.push(...cases);

  parts.push(`<h2>Largest changes</h2><p class="meta">Top ${top} paired results by |Δ| per case and quantity. Δ = current − baseline. Stress ratio Δ is in percentage points. Full rows, including global components, are in the CSV.</p>`);
  for (const s of report.sections) {
    if (s.error || !["norm", "distance"].includes(s.component)) continue;
    if (vectorMetrics.includes(s.metric as VectorMetric) && s.component === "norm") continue;
    const rows = s.rows.filter(r => r.delta !== undefined && r.delta !== 0).slice(0, top);
    const title = metricName(s.metric) + (s.component === "distance" ? " · vector change" : "") +
      ` · ${s.scope === "case" ? "case" : "hydraulic reference"} ${s.condition}`;
    if (!rows.length) {
      parts.push(`<h3>${esc(title)}</h3><p class="ok">No changes.</p>`);
      continue;
    }
    const distance = s.component === "distance";
    const unit = distance ? metricUnit(s.metric) : deltaUnit(s.metric);
    parts.push(`<h3>${esc(title)}</h3>`, table(
      ["Item", distance ? "|Baseline|" : "Baseline", distance ? "|Current|" : "Current", (distance ? "|Δ vector|" : "Δ") + " (" + unit + ")"],
      rows.map(r => [esc(r.item + (r.name ? " · " + r.name : "")), fmt(r.before), fmt(r.after), fmt(r.delta, !distance)]), [1, 2, 3]));
  }
  parts.push(`<p class="meta">Units: ${hydraulic.concat(scalarStress, vectorMetrics).map(m => esc(metricName(m) + " " + metricUnit(m))).join(" · ")}. ` +
    "A dash means no usable value. A displayed zero is a calculated value.</p>", warningsPart);

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Revision change report · ${esc(b.project)}</title>` +
    `<style>${STYLE}</style></head><body>${parts.join("\n")}</body></html>`;
}

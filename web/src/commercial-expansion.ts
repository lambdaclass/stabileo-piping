import { screenLimits } from "./commercial-ends.ts";
import type { Report, Row } from "./commercial-benchmark.ts";

// Descriptive threshold for the historical replay. Independent of the user's
// tolerances, the end screen and all design decisions.
const thresholdMpa = 10;

function metrics() {
  return { ends: 0, above: 0, aboveStressScreen: 0, peakMpa: 0, rmsMpa: 0, newlyAbove: 0, noLongerAbove: 0 };
}
type Metrics = ReturnType<typeof metrics>;

function add(m: Metrics, reference: number, delta: number, before = delta) {
  m.ends++;
  m.peakMpa = Math.max(m.peakMpa, Math.abs(delta));
  m.rmsMpa = Math.hypot(m.rmsMpa, delta);
  const high = Math.abs(delta) > thresholdMpa;
  if (high) m.above++;
  if (Math.abs(delta) > screenLimits.stressMpa + screenLimits.relative * Math.abs(reference)) m.aboveStressScreen++;
  if (high && Math.abs(before) <= thresholdMpa) m.newlyAbove++;
  if (!high && Math.abs(before) > thresholdMpa) m.noLongerAbove++;
}

const id = (name: string, node: number, toward: number | null) => JSON.stringify([name, node, toward]);

function stresses(report: Pick<Report, "cases">) {
  const rows = new Map<string, Row>();
  for (const c of report.cases) for (const r of c.rows) {
    if (r.quantity !== "End S_E") continue;
    const key = id(c.name, r.node, r.to);
    if (r.to === null || rows.has(key) || r.reference.length !== 1 || r.calculated.length !== 1 ||
        !Number.isFinite(r.reference[0]) || !Number.isFinite(r.calculated[0]))
      throw Error("Ambiguous or invalid directed expansion stress.");
    rows.set(key, r);
  }
  return rows;
}

// Never use the reported SIF or the result of the reference-actions replay
// as an input. Keep a separate set of metrics even when the gap gets larger.
export function expansionReview(report: Pick<Report, "cases" | "plainSingleJunction">, base?: Pick<Report, "cases">, plainJunctions = false) {
  const thick = report.cases.flatMap(c => (c.reducerEnds ?? [])
    .filter(e => e.basis === "smallEndSlenderness")
    .map(e => ({ name: c.name, e })));
  const compareJunctions = plainJunctions || !!report.plainSingleJunction;
  if (!compareJunctions && !thick.length) return;
  const rows = stresses(report);
  if (!rows.size) return;
  const old = compareJunctions && base ? stresses(base) : undefined;
  const probes = new Map<string, number>();
  const seen = new Set<string>();
  for (const { name, e } of thick) {
    const key = id(name, e.node, e.toward);
    if (seen.has(key)) throw Error("Ambiguous thick-end sensitivity.");
    seen.add(key);
    const row = rows.get(key);
    if (row && !e.sectionConflict && !e.eccentric && Number.isFinite(e.trialActionsMpa) &&
        Math.abs(e.referenceMpa - row.reference[0]) < 1e-8)
      probes.set(key, e.trialActionsMpa);
  }
  const trial = metrics(), baseline = metrics(), extrapolated = metrics();
  let shared = 0;
  for (const [key, r] of rows) {
    const b = old?.get(key);
    const delta = r.calculated[0] - r.reference[0];
    const previous = b && b.reference[0] === r.reference[0] ? b.calculated[0] - b.reference[0] : undefined;
    if (previous !== undefined) {
      add(baseline, r.reference[0], previous);
      shared++;
    }
    add(trial, r.reference[0], delta, previous);
    add(extrapolated, r.reference[0], (probes.get(key) ?? r.calculated[0]) - r.reference[0], delta);
  }
  const matched = old && shared === rows.size && shared === old.size;

  for (const m of [baseline, trial, extrapolated]) if (m.ends) m.rmsMpa /= Math.sqrt(m.ends);
  return {
    ...(plainJunctions ? { plainJunctions } : {}),
    thresholdMpa, signOff: false, verdict: null,
    stressScreen: { floorMpa: screenLimits.stressMpa, relative: screenLimits.relative },
    baseline: matched ? baseline : undefined,
    trial: matched ? trial : { ...trial, newlyAbove: null, noLongerAbove: null },
    extrapolated: probes.size ? extrapolated : undefined,
    substituted: probes.size,
    withheld: thick.length - probes.size,
  };
}

export type ExpansionReview = NonNullable<ReturnType<typeof expansionReview>>;

export function expansionTable(s: ExpansionReview) {
  const row = (name: string, m: ExpansionReview["trial"], compare: boolean) => [
    name, String(m.ends), String(m.above), compare ? String(m.newlyAbove) : "—",
    String(m.aboveStressScreen), m.peakMpa.toFixed(2), m.rmsMpa.toFixed(2),
  ];
  const screen = "Over " + s.stressScreen.floorMpa + " MPa + " + (100 * s.stressScreen.relative) + "%";
  const rows = [["End S_E · all cases", "Paired", "Over " + s.thresholdMpa + " MPa", "New", screen, "Peak Δ MPa", "RMS Δ MPa"]];
  if (s.baseline) rows.push(row(s.plainJunctions ? "Original junctions" : "Original junction", s.baseline, false));
  rows.push(row(s.baseline ? (s.plainJunctions ? "Plain junctions" : "Plain junction") : "Trial", s.trial, !!s.baseline));
  if (s.extrapolated) rows.push(row("D/t ≤ 5 · extrapolation only", s.extrapolated, true));
  return rows;
}

export function expansionNote(s: ExpansionReview, node?: number) {
  return [
    node && "N" + node + " · single untyped junction modeled as plain. Verify the actual fitting and flexibility.",
    s.plainJunctions && "Undeclared tees modeled as plain. This trial changes flexibility and factors together. Verify the actual fittings.",
    (node || s.plainJunctions) && !s.baseline && "Identical baseline coverage unavailable. Baseline totals withheld.",
    s.substituted && "Separate extrapolation on " + s.substituted + " ends outside the equation range. Excluded from the solver, end screen and design.",
    s.withheld && s.withheld + " thick-end probes withheld. The original values remain in the totals.",
    "New counts show additional errors above " + s.thresholdMpa + " MPa since the row above. The percentage uses the absolute reference stress. Both counts are diagnostic.",
  ].filter(Boolean).join(" ");
}

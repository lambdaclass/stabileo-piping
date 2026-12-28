import type { ComparisonCase, Row } from "./commercial-benchmark.ts";
import {
  screenRule,
  bendingNote,
  probeNotes, probeText, unitNote,
  bendingDifference,
  stressQuantity,
  stressReview,
} from "./commercial-ends.ts";
import { el } from "./station-studies.ts";

const fmt = (v?: number | null) =>
  v == null ? "—" : v !== 0 && Math.abs(v) < 0.0005 ? v.toExponential(2) : v.toFixed(3);
export type StressFilter = "all" | "large" | "focused" | "missing" | "factors" | "screen" | "fittings";
export function showStressReview(
  root: HTMLElement,
  c: ComparisonCase,
  search: string,
  filter: StressFilter,
  change: (f: StressFilter) => void,
  inspect: (row: Row) => void,
) {
  const all = stressReview(c);
  const matches = all.filter((x) => !search || String(x.node) === search || String(x.to) === search);
  const large = matches.filter((x) => !x.reason && x.delta !== null && Math.abs(x.delta) > 10);
  const missing = matches.filter((x) => !!x.reason);
  const groups = {
    all: matches,
    screen: matches
      .filter((x) => x.screen && x.screen.ratio > 1)
      .sort((a, b) => b.screen!.ratio - a.screen!.ratio),
    large,
    focused: large.filter((x) => x.focused),
    fittings: matches.filter((x) => x.fitting || c.pendingBranchSifs?.[x.node]),
    factors: matches.filter((x) => bendingDifference(x.factor)),
    missing,
  };
  const panel = el(root, "section");
  panel.className = "cs-review";
  const tabs = el(panel, "div");
  tabs.className = "cs-tabs";
  const labels = {
    all: "All ends",
    screen: "Above screen",
    large: "|Δ stress| > 10 MPa",
    focused: "Small action differences",
    factors: "Bending mismatch",
    fittings: "Check fittings",
    missing: "Incomplete",
  };
  for (const key of Object.keys(labels) as StressFilter[]) {
    const button = el(tabs, "button");
    button.type = "button";
    button.dataset.stressFilter = key;
    button.setAttribute("aria-pressed", String(key === filter));
    el(button, "span", labels[key]);
    el(button, "strong", String(groups[key].length));
    button.onclick = () => change(key);
  }
  if (filter === "fittings") {
    if (c.reducerLimits?.length)
      el(panel, "p", "Reducer factors outside the B31J range remain unverified. A unit factor is a placeholder.");
    if (c.expansionSectionConflicts?.length)
      el(panel, "p", "Expansion data at the marked end suggest a different section. Verify the wall before relying on the sustained stress.");
    const largeHere = groups.fittings.filter(x => x.delta !== null && Math.abs(x.delta) > 10);
    el(panel, "p", largeHere.length + " of " + groups.fittings.length +
      " marked ends differ by more than 10 MPa. Confirm the fitting and wall even at lightly loaded ends.");
  } else {
    el(
      panel,
      "p",
      "Review filters only. Small action differences require |Δ stress| > 10 MPa, force error < 1 kN and moment error < 1 kN·m at the same end.",
    );
  }
  if (filter === "screen") el(panel, "p", screenRule);
  const primary = c.notes.find((n) => n.startsWith("Heated primary SUS"));
  if (primary) el(panel, "p", primary).className = "cb-rotation-warning";
  const note = c.notes.find((t) => t.startsWith("End S_E uses two signed"));
  if (note) el(panel, "p", note);
  const sustained = stressQuantity(c) === "End S_L";
  const showFactors = !!c.endFactors?.length;
  if (showFactors)
    el(
      panel,
      "p",
      (sustained ? "Sustained indices. " : "Expansion SIFs. ") +
        bendingNote +
        " Mismatch uses three decimal places.",
    );
  const showUnit = c.endFactors?.some(f => f.withUnitFactorsMpa !== undefined);
  if (showUnit) el(panel, "p", unitNote);
  const probes = probeNotes(c);
  for (const note of probes) el(panel, "p", note);
  const chosen = groups[filter];
  if (!chosen.length) {
    el(panel, "p", "No matching ends. Check the node and review filters.");
    return;
  }
  const scroll = el(panel, "div");
  scroll.className = "cs-scroll";
  const t = el(scroll, "table");
  const header = t.createTHead().insertRow();
  for (const s of [
    "End → toward",
    "CAESAR II",
    "Stabileo",
    "Δ " + stressQuantity(c)!.slice(4) + " · MPa",
    "‖ΔF‖ · kN",
    "‖ΔM‖ · kN·m",
    ...(showFactors ? ["Printed i / o", "Applied i / o", "Trial · MPa"] : []),
    ...(showUnit ? ["Unit factors · MPa"] : []),
    ...(probes.length ? ["Diagnostic only"] : []),
    ...(filter === "screen" ? ["Peak ratio"] : []),
    "Review",
  ])
    el(header, "th", s);
  const tbody = t.createTBody();
  const peak = matches.reduce((peak, x) => Math.max(peak, Math.abs(x.delta ?? 0)), 1e-15);
  for (const x of chosen) {
    const tr = tbody.insertRow(),
      cell = el(tr, "td");
    const name = "N" + x.node + " → N" + x.to;
    const row = x.select;
    if (row) {
      const btn = el(cell, "button", name);
      btn.type = "button";
      btn.title = "Inspect both ends";
      btn.onclick = () => inspect(row);
    } else cell.textContent = name;
    if (x.tangent) el(cell, "small", " · Far tangent");
    el(tr, "td", fmt(x.stress?.reference[0]));
    el(tr, "td", fmt(x.stress?.calculated[0]));
    const bar = el(tr, "td", (x.delta !== null && x.delta > 0 ? "+" : "") + fmt(x.delta));
    if (x.delta !== null) {
      bar.className = "cs-bar";
      bar.style.setProperty("--portion", (Math.abs(x.delta) / peak) * 100 + "%");
    }
    el(tr, "td", fmt(x.df));
    el(tr, "td", fmt(x.dm));
    if (showFactors) {
      const f = x.factor;
      const printed = el(tr, "td", f ? f.reported.map(fmt).join(" / ") : "—");
      const applied = el(tr, "td", f ? f.bending.map(fmt).join(" / ") : "—");
      if (f?.rangeBending) {
        const source = f.rangeBending.map(pair => pair.map(fmt).join(" / ")).join(" and ");
        el(applied, "small", " · Bend envelope").title = "Larger value per plane from " + source;
      }
      if (f?.reducer) el(applied, "small", " · Reducer");
      if (bendingDifference(f)) {
        printed.className = "cs-factor";
        applied.className = "cs-factor";
      }
      el(tr, "td", fmt(f?.withReportedBendingMpa));
      if (showUnit) el(tr, "td", fmt(f?.withUnitFactorsMpa));
    }
    if (probes.length) el(tr, "td", probeText(x.factor) || "—");
    if (filter === "screen" && x.screen) {
      const text = x.screen.ratio < 1.001 ? ">1" : fmt(x.screen.ratio);
      const badge = el(tr, "td", text + " · " + x.screen.driver);
      badge.className = "cs-factor";
      badge.title = String(x.screen.ratio);
    }
    const pending = c.pendingBranchSifs?.[x.node];
    const why = el(
      tr,
      "td",
      x.reason || (pending ? "Unverified · " + pending : x.focused ? "Small ΔF and ΔM" : "Paired"),
    );
    if (x.fitting) {
      if (pending || x.reason) el(why, "small", " · " + x.fitting);
      else why.textContent = x.fitting;
    }
    if (x.reason || pending || x.fitting) why.className = "cs-missing";
  }
  el(
    panel,
    "p",
    "Stress in MPa. Δ = Stabileo − CAESAR II. Bars use absolute stress differences. Select an end to inspect its signed components.",
  );
}

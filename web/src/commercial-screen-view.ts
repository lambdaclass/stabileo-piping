import { isEndpoint, type Report } from "./commercial-benchmark.ts";
import type { StressFilter } from "./commercial-stress-review.ts";
import { screenReport } from "./commercial-screen.ts";
import { el } from "./station-studies.ts";

export function showScreen(
  root: HTMLElement,
  report: Report,
  inspect: (index: number, filter: StressFilter) => void,
) {
  const { totals, cases, rule } = screenReport(report);
  if (!cases.length) return;
  const panel = el(root, "details");
  panel.className = "cb-screen";
  const head = el(panel, "summary");
  el(head, "b", "End coverage · SUS / EXP");
  el(head, "span", totals.complete + " / " + totals.ends + " matched");
  el(head, "span", totals.flagged + " above screen").className = "cs-alert";
  el(head, "span", totals.ends - totals.complete + " incomplete");
  const legend = el(panel, "div");
  legend.className = "cb-legend";
  const entries = [
    ["within", "Within screen"],
    ["flagged", "Above screen"],
    ["rigid", "Rigid without stress"],
    ["otherMissing", "Other incomplete"],
  ] as const;
  for (const [key, label] of entries) el(legend, "span", label + " · " + totals[key]).className = key;
  const table = el(el(panel, "div"), "table");
  table.parentElement!.className = "cb-breakdown";
  const headers = table.createTHead().insertRow();
  for (const label of ["Load case", "Distribution", "Compared", "Above screen", "Incomplete", "Peak ratio"])
    el(headers, "th", label);
  const body = table.createTBody();
  for (const { index, counts, peak, basis } of cases) {
    const c = report.cases[index],
      tr = body.insertRow();
    const key = el(tr, "td");
    el(key, "b", c.name);
    if (c.primarySustained) el(key, "small", basis);
    if (counts.pending) el(key, "small", counts.pending + " ends with unverified branches");
    const meter = el(el(tr, "td"), "div");
    meter.className = "cb-meter";
    for (const [field, label] of entries)
      if (counts[field]) {
        const bar = el(meter, "i");
        bar.className = field;
        bar.style.width = (100 * counts[field]) / counts.ends + "%";
        bar.title = label + " · " + counts[field];
      }
    const link = (filter: StressFilter, n: number, label: string) => {
      const cell = el(tr, "td");
      if (!n || !c.rows.some(isEndpoint)) {
        cell.textContent = counts.ends ? label : "—";
        return;
      }
      const btn = el(cell, "button", label);
      btn.type = "button";
      btn.dataset.drill = filter;
      btn.title = "Open " + c.name + " · " + filter;
      btn.onclick = () => {
        panel.open = false;
        inspect(index, filter);
      };
    };
    link("all", counts.ends, counts.complete + " / " + counts.ends);
    link("screen", counts.flagged, String(counts.flagged));
    link("missing", counts.ends - counts.complete, String(counts.ends - counts.complete));
    el(tr, "td", peak === null ? "—" : peak > 1 && peak < 1.005 ? ">1" : peak.toFixed(2));
  }
  el(
    panel,
    "p",
    "Counted once per directed end and case. A match requires force, moment and stress. Cases without end records show a dash. Select a count to inspect the ends.",
  );
  el(panel, "p", rule);
}

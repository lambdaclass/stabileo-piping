import { onFileReselection } from "./file-selection.ts";
import { normalizeBundle, type PipingNetwork } from "./types.ts";
import { snapshotNetwork, type ModelHistory } from "./history.ts";
import { compare, readBaseline } from "./revision-input.ts";
import type { RevisionTarget } from "./revision-results.ts";
import { bomView } from "./revision-bom-view.ts";
import { runRevision } from "./revision-run.ts";
import { quantityView } from "./revision-quantity-view.ts";
import { resultView } from "./revision-results-view.ts";
import { buildChangeReport, changeReportCsv, changeReportHtml, type InputChange } from "./revision-report.ts";

type Change = InputChange;

export { compare } from "./revision-input.ts";

interface ReviewActions {
  download: (filename: string, content: string, mime: string) => void;
  solved: () => boolean;
  locate: (target: RevisionTarget) => void;
}

export function revisionPanel(network: PipingNetwork, history: ModelHistory, actions: ReviewActions) {
  const previous = history.previous(network);
  const panel = document.createElement("div");
  panel.className = "review-panel revision-comparison";
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const view = document.createElement("select");
  view.setAttribute("aria-label", "Revision view");
  view.add(new Option("Network inputs", "inputs"));
  view.add(new Option("Compare results", "results"));
  view.add(new Option("Pipe quantities", "quantities"));
  view.add(new Option("BOM quantities", "bom"));
  const revision = document.createElement("select");
  revision.setAttribute("aria-label", "Baseline revision");
  previous.forEach((entry, i) => revision.add(new Option("−" + (i + 1) + " · " + entry.label, String(i))));
  revision.add(new Option("Saved JSON…", "file"));
  const file = document.createElement("input");
  file.setAttribute("aria-label", "Baseline file");
  file.type = "file";
  file.accept = ".json,application/json";
  const filter = document.createElement("input");
  filter.type = "search";
  filter.placeholder = "Filter by item or field";
  filter.setAttribute("aria-label", filter.placeholder);
  const note = document.createElement("small");
  const summary = document.createElement("strong");
  summary.setAttribute("role", "status");
  const table = document.createElement("table");
  table.className = "data-table revision-table";
  const header = table.createTHead().insertRow();
  for (const title of ["Item", "Change", "Field", "Baseline", "Current"]) {
    const cell = document.createElement("th");
    cell.textContent = title;
    header.append(cell);
  }
  const body = table.createTBody();
  const results = document.createElement("div");
  results.className = "revision-output";
  const resultControls = document.createElement("div");
  resultControls.className = "revision-filters";
  const caption = document.createElement("div");
  caption.className = "review-controls";
  caption.append(summary, note);
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "btn btn-xs";
  stop.textContent = "Stop comparison";
  stop.hidden = true;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "btn btn-xs";
  retry.textContent = "Retry comparison";
  retry.hidden = true;
  retry.onclick = () => void read();
  controls.append(view, revision, file, filter, stop, retry, resultControls);
  panel.append(controls, caption, table, results);
  const current = normalizeBundle({ network }).network;
  let changes: Change[] = [];
  const entry = history.current;
  const snapshot = snapshotNetwork(network);
  let generation = 0;
  let pending: AbortController | undefined;
  function cancel() {
    pending?.abort();
    pending = undefined;
    stop.hidden = true;
  }
  stop.onclick = () => {
    generation++;
    cancel();
    summary.textContent = "Comparison stopped. The model is unchanged.";
    retry.hidden = false;
    retry.focus();
  };
  // A design field may be incomplete before it has changed the network
  // or the solved history entry. Drop even a completed table immediately.
  function invalidate() {
    generation++;
    cancel();
    results.replaceChildren();
    resultControls.replaceChildren();
    body.replaceChildren();
    table.hidden = true;
    changes = [];
    filter.disabled = true;
    note.textContent = "";
    retry.hidden = false;
    summary.textContent = actions.solved()
      ? "Model changed. Reopen Compare revisions."
      : "Solve the current model with the live engine before comparing results.";
  }
  panel.addEventListener("revisioninvalidated", invalidate);
  function render() {
    const query = filter.value.toLowerCase().trim();
    const rows = changes.filter((c) => [c.item, c.state, c.field].some((v) => v.toLowerCase().includes(query)));
    summary.textContent = changes.length
      ? rows.length + " / " + changes.length + " differences"
      : "No network input differences";
    body.replaceChildren();
    for (const change of rows.slice(0, 500)) {
      const row = body.insertRow();
      for (const value of [change.item, change.state, change.field, change.before, change.after])
        row.insertCell().textContent = value;
    }
    if (rows.length > 500) summary.textContent += " · first 500 shown, narrow the filter";
    table.hidden = !rows.length;
  }
  async function read() {
    const token = ++generation;
    cancel();
    retry.hidden = true;
    const mode = view.value;
    const showResults = mode !== "inputs";
    results.replaceChildren();
    resultControls.replaceChildren();
    results.hidden = !showResults;
    filter.hidden = showResults;
    filter.disabled = true;
    table.hidden = true;
    body.replaceChildren();
    changes = [];
    note.textContent = showResults
      ? "Local recalculation · saved outputs ignored · diagnostic comparison only"
      : "Network inputs only · matched by ID · baseline → current · values in model units";
    file.hidden = revision.value !== "file";
    const selected = file.files?.[0];
    if (!file.hidden && !selected) {
      summary.textContent = "Choose a saved project or make an edit to compare with its previous state.";
      return;
    }
    const fromHistory = file.hidden;
    const choice = revision.value;
    function active() {
      if (token !== generation || !panel.isConnected || view.value !== mode || revision.value !== choice ||
          (!fromHistory && file.files?.[0] !== selected)) return false;
      if (entry === history.current && entry?.snapshot === snapshot &&
          snapshotNetwork(network) === snapshot && actions.solved()) return true;
      invalidate();
      return false;
    }
    summary.textContent = "Reading baseline…";
    try {
      const text = fromHistory ? previous[revision.selectedIndex].snapshot : await selected!.text();
      if (generation !== token || (!fromHistory && !panel.isConnected)) return;
      if (!showResults) {
        changes = compare(readBaseline(text).network, current);
        filter.disabled = false;
        render();
        return;
      }
      if (!active() || (mode !== "results" && mode !== "quantities" && mode !== "bom")) return;
      summary.textContent = "Solving baseline and current networks…";
      const controller = pending = new AbortController();
      const observer = new MutationObserver(() => { if (!panel.isConnected) controller.abort(); });
      observer.observe(panel.parentElement!, {childList: true});
      stop.hidden = false;
      const reply = await runRevision({view: mode, fromHistory, text, current}, controller.signal).finally(() => {
        observer.disconnect();
        if (pending === controller) {
          pending = undefined;
          stop.hidden = true;
        }
      });
      if (!reply || !active()) return;
      const download: ReviewActions["download"] = (...args) => { if (active()) actions.download(...args); };
      if (reply.view === "quantities") {
        const totals = quantityView(reply.rows, download);
        resultControls.append(totals.controls);
        results.append(totals.panel);
        summary.textContent = totals.summary;
        note.textContent = "Nodal lengths · bare pipe · excludes rigid links · no fitting take-out · mass from section or exact catalog match · — unavailable";
        return;
      }
      if (reply.view === "bom") {
        const comparison = bomView(reply.rows, download, summary, note);
        resultControls.append(comparison.controls);
        results.append(comparison.panel);
        return;
      }
      const {before, after} = reply;
      const comparison = resultView(before, after, target => {
        if (active()) actions.locate(target);
      });
      const labels = {
        baseline: fromHistory ? previous[revision.selectedIndex].label : "Saved file " + selected!.name,
        current: "Current model",
      };
      const reportButton = (text: string, title: string, save: () => void) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-xs";
        button.textContent = text;
        button.title = title;
        button.onclick = () => {
          if (!active()) return;
          try {
            save();
          } catch (error) {
            summary.textContent = error instanceof Error ? error.message : String(error);
          }
        };
        return button;
      };
      const report = () => buildChangeReport(before, after, reply.changes, labels);
      comparison.controls.append(
        reportButton("Change report", "Every shared case: sign reversals, unpaired IDs, incomplete results and largest changes. Print to PDF from the browser.",
          () => actions.download("revision-change-report.html", changeReportHtml(report()), "text/html;charset=utf-8")),
        reportButton("Report CSV", "Every compared row of every shared case, with signed components and status",
          () => actions.download("revision-change-report.csv", changeReportCsv(report()), "text/csv;charset=utf-8")),
      );
      resultControls.append(comparison.controls);
      results.append(comparison.panel);
      summary.textContent = "Design verdict · " + before.evaluation.designVerdict
        + " → " + after.evaluation.designVerdict;
    } catch (error) {
      if (token === generation && (!showResults || active())) {
        summary.textContent = error instanceof Error ? error.message : String(error);
        retry.hidden = !showResults;
      }
    }
  }
  filter.oninput = render;
  view.onchange = revision.onchange = file.onchange = read;
  onFileReselection(file, read);
  void read();
  return panel;
}

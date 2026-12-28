import { onFileReselection } from "./file-selection.ts";
import { normalizeBundle, readProjectBundle, type PipingNetwork } from "./types.ts";
import type { ModelHistory } from "./history.ts";
import { engine } from "./engine.ts";
import type { RevisionTarget } from "./revision-results.ts";
import { bomView } from "./revision-bom-view.ts";
import { compareBom } from "./revision-bom.ts";
import { quantityView } from "./revision-quantity-view.ts";
import { resultView } from "./revision-results-view.ts";
import { buildChangeReport, changeReportCsv, changeReportHtml, type InputChange } from "./revision-report.ts";

type Change = InputChange;

export function compare(before: PipingNetwork, after: PipingNetwork): Change[] {
  const changes: Change[] = [];
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  function visit(item: string, field: string, a: unknown, b: unknown) {
    if (a === b) return;
    if (object(a) && object(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        visit(
          item,
          field ? field + "." + key : key,
          Object.hasOwn(a, key) ? a[key] : undefined,
          Object.hasOwn(b, key) ? b[key] : undefined,
        );
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].some(object)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) visit(item, field + "[" + i + "]", a[i], b[i]);
      return;
    }
    const left = JSON.stringify(a),
      right = JSON.stringify(b);
    if (left === right) return;
    changes.push({
      item,
      field: field || "Entire item",
      state: a === undefined ? "Added" : b === undefined ? "Removed" : "Changed",
      before: left ?? "—",
      after: right ?? "—",
    });
  }
  function index(list: { id: string | number }[]) {
    const map = new Map(list.map((item) => [String(item.id), item]));
    if (map.size !== list.length) throw new Error("Duplicate ID in revision. Cannot match items reliably.");
    return map;
  }
  const groups = { nodes: "N", edges: "E", conditions: "Condition ", obstacles: "Obstacle " };
  for (const key of Object.keys(groups) as (keyof typeof groups)[]) {
    const a = index(before[key]),
      b = index(after[key]);
    for (const id of new Set([...a.keys(), ...b.keys()])) visit(groups[key] + id, "", a.get(id), b.get(id));
  }
  for (const key of ["name", "version", "fluid", "materials", "installTemperatureC", "stressData"] as const) {
    visit("Project", key, before[key], after[key]);
  }
  return changes;
}

function readBaseline(text: string) {
  const data = JSON.parse(text);
  const net = data?.network ?? data;
  if (
    !net ||
    !net.fluid ||
    !net.materials ||
    !Array.isArray(net.conditions) ||
    !Array.isArray(net.nodes) ||
    !Array.isArray(net.edges) ||
    !net.nodes.every(
      (n: PipingNetwork["nodes"][number]) => Number.isInteger(n?.id) && Array.isArray(n.position),
    ) ||
    !net.edges.every((e: PipingNetwork["edges"][number]) => Number.isInteger(e?.id) && e.kind) ||
    !net.conditions.every((c: PipingNetwork["conditions"][number]) => typeof c?.id === "string")
  ) {
    throw new Error("Choose a saved Piping network JSON file.");
  }
  return { network: readProjectBundle({ network: net }).network, wire: net };
}

interface ReviewActions {
  download: (filename: string, content: string, mime: string) => void;
  solved: () => boolean;
  locate: (target: RevisionTarget) => void;
}

export function revisionPanel(network: PipingNetwork, history: ModelHistory, actions: ReviewActions) {
  const previous = history.previous(network);
  const panel = document.createElement("div");
  panel.className = "review-panel";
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
  controls.append(view, revision, file, filter, resultControls);
  panel.append(controls, caption, table, results);
  const current = normalizeBundle({ network }).network;
  let changes: Change[] = [];
  let generation = 0;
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
    const showResults = view.value !== "inputs";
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
    summary.textContent = "Reading baseline…";
    try {
      const fromHistory = file.hidden;
      const text = fromHistory ? previous[revision.selectedIndex].snapshot : await selected!.text();
      if (generation !== token || (!fromHistory && !panel.isConnected)) return;
      const baseline = readBaseline(text);
      changes = compare(baseline.network, current);
      if (!showResults) {
        filter.disabled = false;
        render();
        return;
      }
      function active() {
        if (generation !== token || !panel.isConnected) return false;
        if (actions.solved()) return true;
        results.replaceChildren();
        resultControls.replaceChildren();
        summary.textContent = "Solve the current model with the live engine before comparing results.";
        return false;
      }
      if (!active()) return;
      summary.textContent = "Solving baseline and current networks…";
      // Saved JSON is in wire format. Submit it to Rust directly so the viewer's
      // normalization defaults cannot silently repair an invalid input for analysis.
      const before = fromHistory ? await engine.evaluate(baseline.network)
        : await engine.evaluateWireNetwork(baseline.wire, {
          hydraulicOptions: { useFluidProperties: !!baseline.network.fluid.propertyModel, includeLossDetails: true },
        });
      if (!active()) return;
      const after = await engine.evaluate(current);
      if (!active()) return;
      if (view.value === "quantities") {
        const totals = quantityView(before.bundle, after.bundle, actions.download);
        resultControls.append(totals.controls);
        results.append(totals.panel);
        summary.textContent = totals.summary;
        note.textContent = "Nodal lengths · bare pipe · excludes rigid links · no fitting take-out · mass from section or exact catalog match · — unavailable";
        return;
      }
      if (view.value === "bom") {
        summary.textContent = "Generating both material lists…";
        const left = before.bundle.network, right = after.bundle.network;
        const oldBom = await engine.runNetworkCommand(left, {command: "generateBom"});
        if (!active()) return;
        const newBom = await engine.runNetworkCommand(right, {command: "generateBom"});
        if (!active()) return;
        const comparison = bomView(compareBom(oldBom, newBom, left, right), actions.download, summary, note);
        resultControls.append(comparison.controls);
        results.append(comparison.panel);
        return;
      }
      const comparison = resultView(before.bundle, after.bundle, target => {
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
      const report = () => buildChangeReport(before.bundle, after.bundle, changes, labels);
      comparison.controls.append(
        reportButton("Change report", "Every shared case: sign reversals, unpaired IDs, incomplete results and largest changes. Print to PDF from the browser.",
          () => actions.download("revision-change-report.html", changeReportHtml(report()), "text/html;charset=utf-8")),
        reportButton("Report CSV", "Every compared row of every shared case, with signed components and status",
          () => actions.download("revision-change-report.csv", changeReportCsv(report()), "text/csv;charset=utf-8")),
      );
      resultControls.append(comparison.controls);
      results.append(comparison.panel);
      summary.textContent = "Design verdict · " + before.bundle.evaluation.designVerdict
        + " → " + after.bundle.evaluation.designVerdict;
    } catch (error) {
      if (token === generation) summary.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  filter.oninput = render;
  view.onchange = revision.onchange = file.onchange = read;
  onFileReselection(file, read);
  void read();
  return panel;
}

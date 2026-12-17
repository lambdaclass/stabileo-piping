import { normalizeBundle, type PipingNetwork } from "./types";
import type { ModelHistory } from "./history.ts";

type Change = {
  item: string;
  state: "Added" | "Removed" | "Changed";
  field: string;
  before: string;
  after: string;
};

function compare(before: PipingNetwork, after: PipingNetwork): Change[] {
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

function readBaseline(text: string): PipingNetwork {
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
  return normalizeBundle({ network: net }).network;
}

export function revisionPanel(network: PipingNetwork, history: ModelHistory) {
  const previous = history.previous(network);
  const panel = document.createElement("div");
  panel.className = "review-panel";
  const controls = document.createElement("div");
  controls.className = "review-controls";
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
  note.textContent = "Network inputs only · matched by ID · baseline → current · values in model units";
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
  controls.append(revision, file, filter);
  panel.append(controls, note, summary, table);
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
    filter.disabled = true;
    table.hidden = true;
    body.replaceChildren();
    file.hidden = revision.value !== "file";
    const selected = file.files?.[0];
    if (!file.hidden && !selected) {
      summary.textContent = "Choose a saved project or make an edit to compare with its previous state.";
      return;
    }
    summary.textContent = "Reading baseline…";
    try {
      const text = file.hidden ? previous[revision.selectedIndex].snapshot : await selected!.text();
      if (generation !== token) return;
      changes = compare(readBaseline(text), current);
      filter.disabled = false;
      render();
    } catch (error) {
      if (token === generation) summary.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  filter.oninput = render;
  revision.onchange = file.onchange = read;
  void read();
  return panel;
}

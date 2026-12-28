import type { ModelHistory, StorageStatus } from "./history.ts";
import "./history.css";

interface Options {
  name: string;
  dirty: boolean;
  storage: StorageStatus;
  step: (direction: -1 | 1) => void;
  download: (filename: string, content: string, mime: string) => void;
}

export function historyPanel(history: ModelHistory, options: Options): HTMLElement {
  const journal = history.journal;
  const panel = document.createElement("div");
  panel.className = "review-panel";
  panel.id = "edit-history";
  const controls = document.createElement("div");
  controls.className = "review-controls";
  const title = document.createElement("strong");
  title.textContent = options.name + " · R" + journal.revision;
  const id = document.createElement("code");
  id.title = journal.modelId;
  id.textContent = "Model " + journal.modelId.slice(0, 8);
  controls.append(title, id);
  function button(text: string, run: () => void, disabled = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = text;
    button.disabled = disabled;
    button.onclick = run;
    controls.append(button);
  }
  const back = history.adjacent(-1), next = history.adjacent(1);
  button(options.dirty ? "Undo unsolved edit" : back ? "Undo to R" + back.revision : "Undo",
    () => options.step(-1), !options.dirty && !back);
  button(next ? "Redo to R" + next.revision : "Redo", () => options.step(1), options.dirty || !next);
  button("Export log", () => options.download("edit-history-" + journal.modelId.slice(0, 8) + ".json",
    JSON.stringify({ model: options.name, ...journal }, null, 2), "application/json"));
  const notice = document.createElement("div");
  const storage = {
    saved: "Saved in this browser",
    limited: "Log saved · undo and redo only in this tab",
    "model-only": "Model saved · history only in this tab",
    unavailable: "History only in this tab",
  }[options.storage];
  notice.textContent = (options.dirty ? "Unsolved edit excluded. " : "") + storage +
    " · Up to 100 actions. Opening a model replaces this log.";
  const table = document.createElement("table");
  table.className = "data-table";
  const row = table.createTHead().insertRow();
  for (const name of ["Local time", "Action", "Revision", "Original edit", "State"]) {
    const th = document.createElement("th");
    th.textContent = name;
    row.append(th);
  }
  const body = table.createTBody();
  const clock = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" });
  for (const e of journal.events.slice().reverse()) {
    const row = body.insertRow();
    const at = row.insertCell();
    at.textContent = clock.format(new Date(e.at));
    at.title = e.at;
    row.insertCell().textContent = e.action;
    row.insertCell().textContent = (e.from ? "R" + e.from + " → " : "") + "R" + e.to;
    row.insertCell().textContent = e.label;
    row.insertCell().textContent = { solved: "Solved", geometry: "Geometry only", preview: "Static preview" }[e.state];
  }
  panel.append(controls, notice, table);
  return panel;
}

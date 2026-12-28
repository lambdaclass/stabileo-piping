import type { LoadCaseSet } from "./load-cases.ts";
import { tablesToCsv, tableToHtml, type Cell, type ReportTable } from "./reports.ts";
import type { BendPoint, PipingBundle } from "./types.ts";
import type { Units } from "./units.ts";

export type Results = { bundle: PipingBundle; set: LoadCaseSet; units: Units; preview: boolean };

export function duplicateKeys(set: LoadCaseSet) {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const c of set.cases) {
    if (seen.has(c.key)) duplicates.add(c.key);
    seen.add(c.key);
  }
  return duplicates;
}

export interface Comparison extends Results {
  active?: string;
  selectedId?: number;
  selectedPoint?: BendPoint;
  current(): boolean;
  locate(id: number, key: string, point?: BendPoint): void;
  download(id: number, csv: string, point?: BendPoint): void;
}

export interface ComparisonTable extends ReportTable {
  highlights?: { label: string; value: string; tone?: Cell["tone"]; keys?: string[] }[];
}

export function comparisonDialog<T extends { id: number; point?: BendPoint }>(
  source: Comparison, kind: "support" | "element" | "station", items: T[], label: (item: T) => string,
  build: (source: Results, item: T) => ComparisonTable,
  search?: (query: string) => (item: T) => boolean,
) {
  const name = kind === "support" ? "Support" : kind === "station" ? "Station" : "Element";
  const title = kind === "support" ? "Support reactions" : kind === "station" ? "Displacements" : "Element stresses";
  const prompt = kind === "station" ? "N2 mid, N4 or tag" : "E3, 3>4 or tag";
  const choice = kind === "element" ? "Choose an element…" : `Choose a ${kind}…`;
  const dialog = document.createElement("dialog");
  dialog.id = kind + "-comparison";
  dialog.className = "modal-card case-comparison";
  dialog.setAttribute("aria-labelledby", dialog.id + "-title");
  dialog.innerHTML = `<div class="modal-head">
    <h2 id="${dialog.id}-title">${title} · All cases</h2>
    <button type="button" class="icon-close" aria-label="Close comparison">×</button>
  </div>
  <div class="modal-body">
    <div class="comparison-tools">
      ${search ? `<label>Find <input type="search" placeholder="${prompt}" autofocus></label>` : ""}
      <label>${name} <select class="select-compact" ${search ? "" : "autofocus"}></select></label>
      <button type="button" class="btn btn-xs" disabled>Download CSV</button>
    </div>
    ${kind === "station" ? `<div class="comparison-bend" role="group" aria-label="Bend point" hidden>
      <span></span>${["near", "mid", "far"].map(point =>
        `<button type="button" class="btn btn-xs" data-point="${point}">${point}</button>`).join("")}
    </div>` : ""}
    <div class="comparison-result"></div>
    <p>Select a case to locate this ${kind}. A single-case report will switch to that case.</p>
  </div>`;
  const select = dialog.querySelector("select")!;
  const output = dialog.querySelector<HTMLElement>(".comparison-result")!;
  const save = dialog.querySelector<HTMLButtonElement>(".comparison-tools button")!;
  const input = dialog.querySelector("input");
  const bend = dialog.querySelector<HTMLElement>(".comparison-bend");
  let matches = items;
  function populate(query: string, point?: string) {
    matches = query && search ? items.filter(search(query)) : items;
    const text = !items.length ? `No ${kind}s in this model` : query ? `${matches.length} matches · ${choice}` : choice;
    select.replaceChildren(new Option(text, ""), ...matches.map(item => new Option(label(item),
      item.point ? item.id + ":" + item.point : String(item.id))));
    select.disabled = !matches.length;
    if (point) select.selectedIndex = matches.findIndex(n => n.point === point) + 1;
    else if (query && matches.length === 1) select.selectedIndex = 1;
    else if (!query && source.selectedId !== undefined) {
      const same = (n: T) => n.id === source.selectedId && n.point === source.selectedPoint;
      select.selectedIndex = matches.findIndex(same) + 1;
    }
    draw();
  }
  function draw() {
    const item = matches[select.selectedIndex - 1];
    if (bend && input) {
      // A corner number alone asks the user to choose a physical station.
      const id = item?.id ?? (input.value.trim() ? matches[0]?.id : source.selectedId);
      const oneBend = id !== undefined && (item || !input.value.trim() || matches.every(n => n.id === id))
        && items.some(n => n.id === id && n.point);
      bend.hidden = !oneBend;
      if (oneBend) {
        bend.querySelector("span")!.textContent = "N" + id + " · Bend point";
        for (const b of bend.querySelectorAll("button")) {
          b.setAttribute("aria-pressed", String(item?.point === b.dataset.point));
          b.onclick = () => {
            input.value = "N" + id;
            populate(input.value, b.dataset.point);
          };
        }
      }
    }
    save.disabled = !item;
    save.onclick = null;
    output.replaceChildren();
    if (!item) return;
    const table = build(source, item);
    output.innerHTML = tableToHtml(table, () => "");
    for (const cell of output.querySelectorAll<HTMLTableCellElement>("td.num")) {
      cell.dataset.component = table.columns[cell.cellIndex];
    }
    for (const button of output.querySelectorAll<HTMLButtonElement>("button[data-locate-case]")) {
      const key = button.dataset.locateCase!;
      if (key === source.active) button.setAttribute("aria-current", "true");
      button.onclick = () => {
        if (!dialog.open || !source.current()) return;
        dialog.close();
        source.locate(item.id, key, item.point);
      };
    }
    if (table.highlights) {
      const caption = output.querySelector(".report-caption")!;
      const summary = document.createElement("div");
      summary.className = "comparison-summary";
      for (const part of table.highlights) {
        const line = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = part.label;
        line.append(name);
        if (part.tone) line.className = "tone-" + part.tone;
        const keys = part.keys;
        if (keys?.length) {
          const jump = document.createElement("button");
          jump.className = "seat-target";
          jump.textContent = part.value;
          jump.title = keys.length > 1 ? "Step through tied cases" : "Go to this row";
          let i = 0;
          jump.onclick = () => {
            const key = keys[i++ % keys.length];
            const button = [...output.querySelectorAll<HTMLButtonElement>("tbody button[data-locate-case]")]
              .find(b => b.dataset.locateCase === key);
            button?.focus();
          };
          line.append(jump);
        } else line.append(part.value);
        summary.append(line);
      }
      caption.before(summary);
    }
    if (dialog.open) revealActive();
    save.onclick = () => {
      if (!dialog.open || !source.current() || save.disabled) return;
      const caption = [...(table.highlights ?? []).map(p => p.label + " " + p.value), table.caption].filter(Boolean).join(" · ");
      source.download(item.id, tablesToCsv([{ ...table, caption }]), item.point);
    };
  }
  function revealActive() {
    const wrap = output.querySelector(".table-wrap");
    const row = output.querySelector("[aria-current]")?.closest("tr");
    if (row && wrap) {
      const rect = row.getBoundingClientRect();
      wrap.scrollTop += rect.top - wrap.getBoundingClientRect().top - (wrap.clientHeight - rect.height) / 2;
    }
  }
  select.onchange = draw;
  dialog.querySelector<HTMLButtonElement>(".icon-close")!.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  if (input) {
    input.oninput = () => populate(input.value.trim());
    input.onkeydown = event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        const current = output.querySelector<HTMLButtonElement>("[aria-current]")
          ?? output.querySelector<HTMLButtonElement>("button[data-locate-case]");
        if (select.value && current) current.focus();
        else if (!select.disabled) select.focus();
      }
    };
  }
  populate("");
  document.body.append(dialog);
  dialog.showModal();
  revealActive();
}

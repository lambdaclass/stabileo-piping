import { groupNames, warningGroup, warningGroups, type ImportWarning, type WarningGroup } from "./import-warnings.ts";

export function showImportWarnings(notes: HTMLDetailsElement, current: string[], original: ImportWarning[]) {
  const rows = [
    ...current.map(message => ({ label: "Current model", message, code: "", group: "Current" as const })),
    ...original.map(w => ({
      label: w.line ? "Line " + w.line : "Original import",
      message: w.message, code: w.code, group: warningGroup(w.code),
    })),
  ];
  notes.hidden = !rows.length;
  if (!rows.length) return;
  notes.open = true;
  notes.innerHTML = `<summary>Assumptions and warnings (${rows.length})</summary>
    <div class="ia-filters"><div role="group" aria-label="Filter warnings"></div>
      <input type="search" aria-label="Find warning" placeholder="Line, code or message"></div>
    <div class="ia-hint" aria-live="polite"></div><ul></ul>`;
  const tabs = notes.querySelector('[role="group"]')!;
  const search = notes.querySelector("input")!;
  const hint = notes.querySelector(".ia-hint")!;
  const list = notes.querySelector("ul")!;
  type Filter = "All" | "Current" | WarningGroup;
  const order: Filter[] = ["All", "Current", ...groupNames];
  rows.sort((a,b) => order.indexOf(a.group) - order.indexOf(b.group));
  let filter: Filter = "All";
  const buttons = new Map<Filter, HTMLButtonElement>();
  for (const group of order) {
    const count = group === "All" ? rows.length : rows.filter(r => r.group === group).length;
    if (!count || (count === rows.length && group !== "All")) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = group + " " + count;
    button.onclick = () => { filter = group; render(); };
    buttons.set(group, button);
    tabs.append(button);
  }
  if (buttons.size === 1) tabs.remove();
  function render() {
    for (const [group,button] of buttons) button.setAttribute("aria-pressed", String(filter === group));
    const term = search.value.trim().toLowerCase();
    const visible = rows.filter(r => (filter === "All" || filter === r.group) &&
      [r.label, r.code, r.message].some(s => s.toLowerCase().includes(term)));
    const action = filter === "All" ? (original.length ? "Source lines refer to the original import." : "Review these issues in the current model.")
      : filter === "Current" ? "Review these issues in the current model." : warningGroups[filter].action;
    hint.textContent = (term ? visible.length + (visible.length === 1 ? " match · " : " matches · ") : "") + action;
    list.replaceChildren();
    for (const row of visible) {
      const li = document.createElement("li");
      const source = document.createElement("strong");
      source.textContent = row.label;
      const detail = document.createElement("span");
      detail.textContent = row.message;
      const code = document.createElement("code");
      code.textContent = row.code;
      li.append(source, detail, code);
      list.append(li);
    }
    list.scrollTop = 0;
    list.hidden = !visible.length;
  }
  search.oninput = render;
  render();
}

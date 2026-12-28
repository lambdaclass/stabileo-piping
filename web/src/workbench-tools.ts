import { available, bindPins, commandId, type WorkbenchAction } from "./pinned-commands.ts";
export type Action = [label: string, run: () => void, hint?: string];

const el = (id: string) => document.getElementById(id)!;

export function openContextMenu(event: MouseEvent, title: string, actions: Action[]) {
  const menu = el("model-actions");
  const heading = document.createElement("strong");
  heading.textContent = title;
  menu.replaceChildren(heading);
  for (const [label, run] of actions) {
    const row = document.createElement("button");
    row.textContent = label;
    row.onclick = () => { menu.hidePopover(); run(); };
    menu.append(row);
  }
  menu.showPopover();
  menu.style.left = Math.max(4, Math.min(event.clientX, innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top = Math.max(4, Math.min(event.clientY, innerHeight - menu.offsetHeight - 6)) + "px";
  menu.querySelector("button")?.focus({preventScroll:true});
  menu.onkeydown = e => {
    if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const rows = Array.from(menu.querySelectorAll("button"));
    const next = rows.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1);
    rows[(next + rows.length) % rows.length].focus();
  };
}

export function bindWorkbenchTools() {
  const theme = el("toggle-theme");
  const setTheme = (dark: boolean) => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    theme.setAttribute("aria-pressed",String(dark));
    theme.title = dark ? "Switch to light theme" : "Switch to dark theme";
  };
  try { setTheme(localStorage.getItem("piping.theme") === "dark"); } catch { setTheme(false); }
  theme.onclick = () => {
    setTheme(document.documentElement.dataset.theme !== "dark");
    try { localStorage.setItem("piping.theme",document.documentElement.dataset.theme!); } catch { /* Session only */ }
  };

  const dialog = el("commands") as HTMLDialogElement;
  const query = el("command-query") as HTMLInputElement;
  const list = el("command-list");
  const control = (id: string) => el(id) as HTMLButtonElement;
  const actions: WorkbenchAction[] = [
    ["Fit piping", control("project-fit"), "Camera"],
    ["Zoom to selection", control("btn-zoom-selection"), "Camera"],
    ["Focus drawing", control("toggle-focus"), "Z"],
    ["Measure distance", control("btn-measure"), "M"],
    ["Isolate selection or filter", control("btn-isolate"), "I"],
    ["Solve model", control("btn-solve"), "F5"],
    ["Pump loads · API 610", control("btn-pump-loads"), "Results"],
    ["Support reactions", control("btn-reactions"), "Results"],
    ["Displacements", control("btn-motion"), "Results"],
    ["Stress envelope", control("btn-envelope"), "Results"],
    ["Pipe stress · From / To, restraints and load cases", control("pipe-stress"), "CAESAR II workflow"],
    ["Review steps · from elements to reactions", control("stress-steps"), "Pipe stress"],
    ["Import review · sections and restraints", control("btn-import-audit"), "CAESAR II / PCF"],
    ["Edit visual catalog", control("project-catalog"), "Model"],
    ["Export view PNG", control("btn-export-png"), "Report"],
    ["Toggle dark theme", control("toggle-theme"), "Appearance"],
  ];
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-preset],[data-mode],[data-finish],[data-render-style]")) {
    const group = button.dataset.preset ? "Camera" : button.dataset.mode ? "Color" : "Appearance";
    actions.push([button.textContent!.trim() || button.title, button,group]);
  }
  let active = 0;
  let visible: WorkbenchAction[] = [];
  const pins = bindPins(actions, target => filter(target));
  const highlight = () => {
    pins.select(visible[active]?.[1]);
    Array.from(list.children).forEach((row,i) => row.setAttribute("aria-selected", String(active===i)));
    if (list.children[active]) {
      query.setAttribute("aria-activedescendant",list.children[active].id);
      list.children[active].scrollIntoView({block:"nearest"});
    } else query.removeAttribute("aria-activedescendant");
  };
  const filter = (keep?: HTMLButtonElement) => {
    list.replaceChildren();
    const tokens = query.value.trim().toLowerCase().split(/\s+/);
    visible = [];
    for (const [label, target, hint] of pins.ordered()) {
      if (!tokens.every(t => (label+" "+hint).toLowerCase().includes(t))) continue;
      const row = document.createElement("button");
      row.dataset.command = commandId(target);
      visible.push([label,target,hint]);
      row.id = "command-option-"+list.children.length;
      row.setAttribute("role","option");
      row.tabIndex = -1;
      row.textContent = label;
      const small = document.createElement("small");
      row.disabled = !available(target);
      small.textContent = row.disabled ? "Unavailable" : hint;
      row.append(small);
      row.onclick = () => { if (available(target)) { dialog.close(); target.click(); } };
      list.append(row);
    }
    if (!list.children.length) list.textContent = "No commands found";
    // Exact labels win over substrings, e.g. Iso before Isolate.
    const match = query.value.trim().toLowerCase();
    active = Math.max(0,visible.findIndex(([label,target])=>keep ? target===keep : label.toLowerCase()===match));
    pins.sync();
    highlight();
  };
  query.oninput = () => { el("pin-status").textContent = ""; filter(); };
  query.onkeydown = event => {
    if (event.key === "Escape") { event.preventDefault(); dialog.close(); return; }
    if (!list.children.length) return;
    if (event.altKey && event.key === "Enter") pins.change(0);
    else if (event.altKey && event.key === "ArrowUp") pins.change(-1);
    else if (event.altKey && event.key === "ArrowDown") pins.change(1);
    else if (event.key === "Enter") (list.children[active] as HTMLButtonElement).click();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + list.children.length) % list.children.length;
      highlight();
    } else return;
    event.preventDefault();
  };
  el("open-commands").onclick = () => {
    dialog.showModal();
    el("pin-status").textContent = "";
    query.value = "";
    query.focus();
    filter();
  };
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
}

import type { LineSpec } from "./catalog.ts";
import type { PipingNetwork, SelectionTarget } from "./types.ts";
import { caseCombination, type LoadCase } from "./load-cases.ts";
import { modelReference } from "./model-reference.ts";

type Target = NonNullable<SelectionTarget> | { kind: "case"; id: string };
type Entry = { edge?: {edgeId:number;from:number;to:number}; symbol?: string; target: Target; code: string; name: string; extra: string };

const icons: Record<string, string> = {
  pipe: "M3 17h7a3 3 0 0 0 3-3V9a4 4 0 0 1 4-4h4M3 13h5a1 1 0 0 0 1-1V9a8 8 0 0 1 8-8h4M3 11v8M21 1v6",
  equipment: "M2 7l10 5L2 17ZM22 7l-10 5 10 5ZM12 12V4M8 4h8",
  support: "M2 6h20M12 6l-8 12h16ZM3 21h18",
  point: "M12 2v6m0 8v6M2 12h6m8 0h6M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  obstacle: "M2 7l10-5 10 5v10l-10 5-10-5ZM2 7l10 5 10-5M12 12v10",
  case: "M3 4h18M6 4v10m-3-3 3 3 3-3M18 4v10m-3-3 3 3 3-3M2 19h20",
};

export class ProjectExplorer {
  private readonly tree = document.getElementById("project-tree")!;
  private readonly filter = document.querySelector<HTMLInputElement>("#project-filter")!;
  private readonly family = document.querySelector<HTMLSelectElement>("#project-line")!;
  private readonly families = new Map<number, string>();

  resetFilters() {
    this.family.value = "";
    this.filter.value = "";
  }

  private matching(term: string) {
    const ref = modelReference(term);
    const text = term.replace(/^"(.*)"$/, "$1");
    return (item: Entry, label: string) => {
      if (this.family.value && (item.target.kind !== "edge" || this.families.get(item.target.id) !== this.family.value)) return false;
      if (ref) {
        if (item.edge) return ref.matches(item.edge);
        return item.target.kind === "node" && item.target.id === ref.node;
      }
      return !text || `${label} ${item.code} ${item.name} ${item.extra}`.toLowerCase().includes(text);
    };
  }

  private groups: [string, string, Entry[], string?][] = [];
  private collapsed = new Set<string>();
  private readonly expanded = new Set(["equipment", "pipe"]);
  private modelRows?: string;
  private selected: SelectionTarget = null;
  private activeCase?: string;
  private group = new Set<number>();

  highlightGroup(ids: Set<number>) {
    this.group = ids;
    for (const row of this.tree.querySelectorAll<HTMLButtonElement>("[data-edge]")) {
      row.classList.toggle("group-picked", ids.has(Number(row.dataset.edge)));
    }
  }
  private ratios = new Map<number, number>();
  private readonly rows = new Map<string, HTMLButtonElement[]>();
  private readonly revealers = new Map<string, () => void>();

  setRatios(ratios: Map<number, number>) {
    this.ratios = ratios;
    for (const row of this.tree.querySelectorAll<HTMLButtonElement>("[data-edge]")) this.paintRatio(row);
  }

  private paintRatio(row: HTMLButtonElement) {
    const ratio = this.ratios.get(Number(row.dataset.edge));
    const value = row.querySelector("small")!;
    value.hidden = ratio === undefined;
    const label = ratio === undefined ? "" : `${(ratio * 100).toFixed(1)}%`;
    if (value.textContent !== label) value.textContent = label;
    value.classList.toggle("over", ratio !== undefined && ratio > 1);
  }

  constructor(private activate: (target: Target) => void, private zoom: () => void) {
    this.family.onchange = () => this.draw();
    this.filter.oninput = () => this.draw();
    const browse = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
      const fromFilter = event.target === this.filter;
      const term = this.filter.value.trim().toLowerCase();
      const ref = modelReference(term);
      if (event.key === "Escape" && (fromFilter || ref)) {
        event.stopPropagation();
        event.preventDefault();
        this.filter.value = "";
        this.draw();
        this.filter.focus();
        return;
      }
      if (!fromFilter && !(event.target instanceof HTMLButtonElement)) return;
      if (fromFilter && event.key === "Enter") {
        event.preventDefault();
        const buttons = Array.from(this.tree.querySelectorAll("button"));
        if (ref?.pair && buttons.length > 1) {
          const first = buttons[0];
          this.revealers.get(first.dataset.target!)?.();
          first.focus();
          return;
        }
        const exact = buttons.find(row => row.firstElementChild?.textContent?.toLowerCase() === term);
        const point = ref?.node === undefined ? null : this.tree.querySelector<HTMLButtonElement>(`[data-target="node:${ref.node}"]`);
        // A line filter can hide the node while leaving its incident edges.
        const choice = ref?.node !== undefined ? point : (exact ?? buttons[0]);
        if (choice) choice.click();
        else if (buttons.length) buttons[0].focus();
        return;
      }
      if (!ref || !["ArrowUp","ArrowDown"].includes(event.key)) return;
      const buttons = Array.from(this.tree.querySelectorAll("button")).filter(row => row.offsetHeight);
      if (!buttons.length) return;
      event.preventDefault();
      const i = buttons.indexOf(event.target as HTMLButtonElement);
      const next = i + (event.key === "ArrowDown" ? 1 : -1);
      (i < 0 && event.key === "ArrowUp" ? buttons.at(-1)! : buttons[next] ?? this.filter).focus();
    };
    this.filter.onkeydown = browse;
    this.tree.onkeydown = browse;
  }

  /** Runs (pipes and equipment) matching the filter box, or null when it is empty. */
  filteredEdgeIds(): number[] | null {
    const query = this.filter.value.trim().toLowerCase();
    if (!query && !this.family.value) return null;
    const match = this.matching(query);
    return this.groups.filter(([key]) => key === "pipe" || key === "equipment" || key.startsWith("line:"))
      .flatMap(([, label, items]) => items.filter(i => match(i, label)))
      .map((i) => Number((i.target as { id: number }).id));
  }

  update(network: PipingNetwork, cases: LoadCase[], supportName: (s: PipingNetwork["nodes"][number]["support"]) => string, assignments: readonly LineSpec[] = []) {
    const lines = new Map(assignments.map(l => [l.edge, l]));
    const systems = new Map<string, Map<string, Entry[]>>();
    const pipes: Entry[] = [], equipment: Entry[] = [], supports: Entry[] = [], points: Entry[] = [];
    const selectedFamily = this.family.value;
    this.families.clear();
    for (const e of network.edges) {
      // Group by actual tag tokens, never infer an engineering line ID from connectivity.
      const token = e.name?.trim().match(/^([^_./ -]+)[_./ -]/)?.[1]?.toUpperCase();
      const line = lines.get(e.id);
      const path = line ? line.system + " / " + line.line : "#";
      this.families.set(e.id, lines.size ? path : token || "#");
      const pipe = e.kind.kind === "pipe";
      let rows = pipe ? pipes : equipment;
      if (line) {
        const branches = systems.get(line.system) ?? new Map<string, Entry[]>();
        rows = branches.get(line.line) ?? [];
        branches.set(line.line, rows);
        systems.set(line.system, branches);
      }
      rows.push({
        edge: { edgeId:e.id, from:e.from, to:e.to },
        symbol: e.kind.kind, target: { kind: "edge", id: e.id }, code: `E${e.id}`,
        name: e.name || (pipe ? `N${e.from} → N${e.to}` : e.kind.kind),
        extra: `${line ? path + " " : ""}DN${e.kind.dn} ${e.kind.kind} N${e.from} N${e.to}`,
      });
    }
    const families = [...new Set(this.families.values())].sort();
    this.family.setAttribute("aria-label", lines.size ? "Filter by system and line" : "Filter by tag family");
    this.family.title=lines.size ? "Systems and lines declared in the visual catalog" : "Tag prefixes before a separator";
    this.family.replaceChildren(new Option(lines.size ? "All systems / lines" : "All tag families", ""),
      ...families.map(name => new Option(name === "#" ? "Unassigned" : name, name)));
    this.family.value = families.includes(selectedFamily) ? selectedFamily : "";
    for (const n of network.nodes) {
      const target = { kind: "node" as const, id: n.id };
      const code = `N${n.id}`;
      points.push({ target, code, name: n.name || n.hydraulic.kind, extra: n.position.join(" ") });
      if (n.support.kind !== "free") supports.push({ target, code,
        name: [supportName(n.support), n.name].filter(Boolean).join(" · "), extra: n.support.kind });
    }
    this.groups = [
      ["case", "Load cases", cases.map(c => ({target:{kind:"case", id:c.key},code:c.name,name:`${c.type} · ${caseCombination(c)}`,extra:c.description}))],
      ...Array.from(systems, ([system, branches]) => Array.from(branches, ([line, rows]): [string,string,Entry[],string] =>
        ["line:" + JSON.stringify([system,line]), line, rows, system])).flat(),
      ["equipment", lines.size ? "Other equipment" : "Pumps & valves", equipment],
      ["pipe", lines.size ? "Other pipe runs" : "Pipe runs", pipes],
      ["support", "Supports", supports], ["point", "Nodes", points],
      ["obstacle", "Obstacles", network.obstacles.map(o => ({target:{kind:"obstacle",id:o.id},code:o.id,name:o.name,extra:""}))],
    ];
    // Solving withdraws cases, then publishes new ones. Keep unchanged model
    // rows mounted, including the user’s expanded branches and scroll position.
    const modelRows = network.edges.length >= 200 && !this.filter.value && !this.family.value
      ? JSON.stringify(this.groups.slice(1)) : undefined;
    const casesOnly = modelRows !== undefined && modelRows === this.modelRows;
    this.draw(casesOnly);
    this.modelRows = modelRows;
  }

  private draw(casesOnly = false) {
    const query = this.filter.value.trim().toLowerCase();
    this.modelRows = undefined; // Includes direct redraws from filter controls.
    const scroll = casesOnly ? 0 : this.tree.scrollTop;
    if (casesOnly) {
      this.tree.querySelector("[data-case-group]")?.remove();
      for (const key of this.revealers.keys()) {
        if (!key.startsWith("case:")) continue;
        this.revealers.delete(key);
        this.rows.delete(key);
      }
    } else {
      this.tree.replaceChildren();
      this.revealers.clear();
      this.rows.clear();
    }
    const systems = new Map<string, HTMLDetailsElement>();
    const filtering = !!this.family.value || !!query;
    const match = this.matching(query);
    const ref = modelReference(query);
    const makeGroup = (key: string, label: string, icon: string, open: boolean) => {
      const details = document.createElement("details");
      details.open = filtering || open;
      details.innerHTML = `<summary><svg viewBox="0 0 24 24" class="ui-icon"><path d="${icons[icon]}"/></svg><span></span><small></small></summary>`;
      details.querySelector("span")!.textContent = label;
      details.querySelector("summary")!.title = label;
      details.addEventListener("toggle", () => {
        if (filtering || !details.isConnected) return;
        if (details.open) this.collapsed.delete(key);
        else this.collapsed.add(key);
      });
      return details;
    };
    for (const [key, label, items, system] of this.groups) {
      if (casesOnly && key !== "case") continue;
      const matches = items.filter(i => match(i, label));
      if (!matches.length) continue;
      let parent = this.tree;
      if (system !== undefined) {
        let root = systems.get(system);
        if (!root) {
          const systemKey = "system:" + system;
          root = makeGroup(systemKey, system, "pipe", !this.collapsed.has(systemKey));
          root.dataset.system = system;
          systems.set(system, root);
          this.tree.append(root);
        }
        parent = root;
        const count = root.querySelector("small")!;
        count.textContent = String(Number(count.textContent) + matches.length);
      }
      const group = makeGroup(key, label, system ? "pipe" : key, system ? !this.collapsed.has(key) : this.expanded.has(key));
      group.querySelector("small")!.textContent = String(matches.length);
      const populate = () => {
        if (group.childElementCount > 1) return;
        for (const entry of matches) {
          const row = document.createElement("button");
          row.type = "button";
          row.dataset.target = `${entry.target.kind}:${entry.target.id}`;
          const peers = this.rows.get(row.dataset.target) ?? [];
          peers.push(row);
          this.rows.set(row.dataset.target, peers);
          row.title = `${entry.code} · ${entry.name} · ${entry.extra}`;
          const code = document.createElement("span");
          code.textContent = entry.code;
          const label = document.createElement("span");
          label.textContent = entry.name;
          if (ref && entry.edge) {
            const direction = `N${entry.edge.from} → N${entry.edge.to}`;
            if (direction !== entry.name) {
              const path = document.createElement("span");
              path.className = "model-direction";
              path.textContent = direction;
              label.prepend(path);
            }
          }
          if (entry.symbol) {
            const icon = entry.symbol === "pump" ? "pump" : entry.symbol === "pipe" ? "pipe" : "valve";
            code.innerHTML = `<svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24">${icon === "valve" ? '<path d="'+icons.equipment+'"/>' : '<use href="#icon-'+icon+'"/>'}</svg>`;
            code.append(entry.code);
            row.dataset.symbol = icon;
          }
          row.append(code, label);
          if (entry.target.kind === "edge") {
            row.dataset.edge = String(entry.target.id);
            row.classList.toggle("group-picked", this.group.has(entry.target.id));
            row.append(document.createElement("small"));
            this.paintRatio(row);
          }
          row.onclick = () => this.activate(entry.target);
          if (entry.target.kind !== "case") row.ondblclick = this.zoom;
          row.setAttribute("aria-pressed", "false");
          group.append(row);
        }
      };
      const reveal = () => {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        group.open = true;
        populate();
      };
      for (const {target} of matches) {
        const id = `${target.kind}:${target.id}`;
        this.revealers.set(id, reveal);
      }
      if (group.open) populate();
      group.ontoggle = () => {
        if (!group.isConnected) return;
        if (!filtering && !system) {
          if (group.open) this.expanded.add(key);
          else this.expanded.delete(key);
        }
        if (group.open) {
          populate();
          this.sync(this.selected, this.activeCase);
        }
      };
      if (key === "case") {
        group.dataset.caseGroup = "";
        parent.prepend(group);
      } else parent.append(group);
    }
    const help = document.getElementById("project-search-help")!;
    help.classList.toggle("show-reference", !!ref);
    const edges = ref ? this.tree.querySelectorAll("button[data-edge]").length : 0;
    if (ref?.pair && edges > 1) {
      help.textContent = `${edges} matching elements · ↑ ↓ to choose · Enter to select`;
    } else if (ref && !this.tree.childElementCount) {
      help.textContent = this.family.value ? "Check the line filter and current model IDs." :
        ref.pair && /[>→]/.test(query) ? "Check model IDs. Use a dash to search both directions." :
          "Check current model IDs or put a tag in quotes.";
    } else {
      help.textContent = ref ? "Model IDs · ↑ ↓ to browse · Enter to select · Esc to clear" :
        "Model IDs · 10>20 From → To · 10-20 either way · N10 or E2";
    }
    if (!this.tree.childElementCount) this.tree.textContent = "No matching items";
    this.sync(this.selected, this.activeCase);
    if (!casesOnly && scroll) this.tree.scrollTop = query ? 0 : scroll;
  }

  sync(selection: SelectionTarget, activeCase?: string, reveal = false) {
    const mark = (id: string, current: boolean) => {
      for (const row of this.rows.get(id) ?? []) {
        row.classList.toggle("current", current);
        row.setAttribute("aria-pressed", String(current));
      }
    };
    if (this.selected) mark(`${this.selected.kind}:${this.selected.id}`, false);
    if (this.activeCase) mark(`case:${this.activeCase}`, false);
    this.selected = selection;
    this.activeCase = activeCase;
    if (activeCase) mark(`case:${activeCase}`, true);
    if (!selection) return;
    const id = `${selection.kind}:${selection.id}`;
    const visible = () => this.rows.get(id)?.find(row => row.offsetHeight);
    if (reveal && !visible()) this.revealers.get(id)?.();
    mark(id, true);
    if (reveal) visible()?.scrollIntoView({ block: "nearest" });
  }
}

import type { RouteRack,RackSeat } from "./bypass-rack.ts";
import { openBypass } from "./bypass-view.ts";
import { openPipeStudy } from "./pipe-study-view.ts";
import type { ImportNotes } from "./history.ts";
import { engine } from "./engine.ts";
import { openGroupTransform } from "./group-transform.ts";
import type { PipingEdge, PipingNetwork } from "./types.ts";
import "./run-selection.css";
import "./group-transform.css";

function editable(net: PipingNetwork, edge: PipingEdge) {
  return edge.kind.kind === "pipe" && !Object.hasOwn(net.stressData?.sections ?? {}, edge.id);
}

// Count all incident edges, even equipment. Walk either way through degree-two
// junctions only; the visited set also bounds the walk on closed loops.
function extend(net: PipingNetwork, selected: PipingEdge[]) {
  const incident = new Map<number, PipingEdge[]>();
  for (const node of net.nodes) {
    if (node.hydraulic.kind === "junction" && !net.stressData?.branches?.[node.id]) incident.set(node.id, []);
  }
  for (const edge of net.edges) {
    incident.get(edge.from)?.push(edge);
    incident.get(edge.to)?.push(edge);
  }
  const ids = new Set(selected.map(e => e.id));
  const queue = selected.filter(e => editable(net, e));
  for (const edge of queue) {
    for (const end of [edge.from, edge.to]) {
      const pair = incident.get(end);
      if (pair?.length !== 2) continue;
      const next = pair[0] === edge ? pair[1] : pair[0];
      if (ids.has(next.id) || !editable(net, next)) continue;
      ids.add(next.id);
      queue.push(next);
    }
  }
  return ids;
}

export class RunSelection {
  private network!: PipingNetwork;
  private closeStudy?: () => void;
  private ids = new Set<number>();
  private catalog?: ReturnType<typeof engine.materialCatalog>;

  constructor(
    private host: HTMLElement,
    private onSelection: (ids: Set<number>) => void,
    private onApply: (network: PipingNetwork,seats?:RackSeat[]) => void,
    private currentNetwork: () => PipingNetwork | undefined,
    private notes: () => ImportNotes,
    private download: (name: string, content: string, mime: string) => void,
    private rack: () => RouteRack | undefined,
    private profileSource?: import("./bypass-profile-view.ts").SourceRack,
  ) {
    host.hidden = true;
  }

  get active() { return this.ids.size > 0; }
  get selectedIds() { return new Set(this.ids); }
  has(edgeId: number) { return this.ids.has(edgeId); }

  setNetwork(network: PipingNetwork) {
    this.network = network;
    this.clear();
  }

  clear() {
    if (!this.active) return;
    this.ids.clear();
    this.update();
  }

  select(ids: number[]) {
    this.ids = new Set(ids);
    this.update();
  }

  toggle(edgeId: number) {
    if (!this.network?.edges.some(e => e.id === edgeId && e.kind.kind === "pipe")) return;
    if (!this.ids.delete(edgeId)) this.ids.add(edgeId);
    this.update();
  }

  compareSizes(route = false) {
    const open = route ? openBypass : openPipeStudy;
    this.closeStudy = open(this.network, [...this.ids], this.notes(), this.currentNetwork, (network:PipingNetwork,seats?:RackSeat[]) => {
      this.clear();
      this.onApply(network,seats);
    }, this.download,this.rack,this.profileSource);
  }

  private update() {
    this.closeStudy?.();
    this.closeStudy = undefined;
    this.host.hidden = !this.active;
    this.host.replaceChildren();
    if (this.active) this.render(this.network);
    this.onSelection(new Set(this.ids));
  }

  private render(net: PipingNetwork) {
    const selected = net.edges.filter(e => this.ids.has(e.id));
    const pipes = selected.filter(e => editable(net, e));
    const extended = extend(net, selected);
    const added = extended.size - selected.length;
    this.host.innerHTML = `
      <div class="run-heading"><strong>${selected.length} pipe${selected.length === 1 ? "" : "s"} selected</strong>
        <button type="button" class="btn btn-xs" id="run-clear">Clear</button></div>
      <p>Ctrl or ⌘ + click a pipe to add or remove it.</p>
      <div class="run-list"></div>
      <button type="button" class="btn full-width" id="run-extend">Extend to tee or equipment${added ? ` (+${added})` : ""}</button>
      <button type="button" class="btn full-width" id="run-line" aria-haspopup="dialog">Assign line number…</button>
      <button type="button" class="btn full-width" id="run-move">Move group in 3D</button>
      <button type="button" class="btn full-width" id="run-transform" aria-haspopup="dialog">Transform or copy…</button>
      <button type="button" class="btn full-width" id="run-bypass" aria-haspopup="dialog">Reroute around obstacles…</button>
      <button type="button" class="btn full-width" id="run-study" aria-haspopup="dialog">Compare pipe sizes…</button>
      <dl></dl>
      <label class="field"><span>New material</span><select id="run-material"><option value="">Choose material…</option></select></label>
      <p id="run-preview" role="status"></p>
      <button type="button" class="btn btn-primary full-width" id="run-apply" disabled>Apply</button>`;
    const button = (id: string) => this.host.querySelector<HTMLButtonElement>(`#run-${id}`)!;
    button("clear").onclick = () => this.clear();
    button("extend").disabled = !added;
    button("extend").onclick = () => { this.ids = extended; this.update(); };
    button("line").onclick = () => document.getElementById("btn-sheet")!.click();
    button("move").onclick = () => document.getElementById("btn-move-node")!.click();
    button("bypass").onclick = () => this.compareSizes(true);
    button("study").onclick = () => this.compareSizes();
    button("transform").onclick = () => openGroupTransform(this.host, net, selected, this.currentNetwork, network => {
      this.clear();
      this.onApply(network);
    });
    const list = this.host.querySelector(".run-list")!;
    for (const edge of selected) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = `E${edge.id}${editable(net, edge) ? "" : " (locked)"} ×`;
      chip.title = `Remove E${edge.id} · ${edge.name || `N${edge.from} → N${edge.to}`}`;
      chip.onclick = () => this.toggle(edge.id);
      list.append(chip);
    }

    const summary = this.host.querySelector("dl")!;
    const property = (label: string, values: string[], display = (value: string) => value) => {
      const unique = [...new Set(values)];
      const dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = unique.length === 1 ? display(unique[0]) : `Mixed (${unique.length})`;
      dd.title = unique.map(display).join(", ");
      summary.append(dt, dd);
    };
    property("Line number", selected.map(e => e.lineSpec?.number ?? "Unassigned"));
    property("Diameter", selected.map(e => `DN${e.kind.dn}`));
    property("Schedule", selected.map(e => e.kind.schedule));
    property("Material", selected.map(e => e.material), key => net.materials[key]?.name ?? key);

    const select = this.host.querySelector("select")!;
    const preview = this.host.querySelector<HTMLElement>("#run-preview")!;
    const apply = button("apply");
    const locked = selected.length - pipes.length;
    const note = locked ? ` ${locked} imported section${locked === 1 ? "" : "s"} locked.` : "";
    select.disabled = pipes.length === 0;
    const choices = new Map(Object.entries(net.materials));
    for (const [key, spec] of choices) select.add(new Option(spec.name, key));
    this.catalog ??= engine.materialCatalog().catch(() => []);
    void this.catalog.then(entries => {
      if (!this.host.contains(select)) return;
      const names = new Set([...choices.values()].map(spec => spec.name));
      for (const { key, spec } of entries) {
        // A project can reuse a catalog key for a different material. Never overwrite it.
        if (choices.has(key) || names.has(spec.name)) continue;
        choices.set(key, spec);
        select.add(new Option(spec.name, key));
      }
    });

    const changes = () => pipes.filter(e => e.material !== select.value && editable(net, e));
    const refresh = () => {
      const spec = choices.get(select.value);
      const affected = spec ? changes() : [];
      apply.disabled = !affected.length;
      const ids = affected.slice(0, 8).map(e => `E${e.id}`).join(", ");
      preview.textContent = (spec && affected.length
        ? `${affected.length} of ${selected.length} → ${spec.name}. Material only: ${ids}${affected.length > 8 ? "…" : "."}`
        : "No changes.") + note;
    };
    select.onchange = refresh;
    refresh();
    apply.onclick = () => {
      const key = select.value;
      const spec = choices.get(key);
      const changed = new Set(changes().map(e => e.id));
      if (!spec || !changed.size) return;
      const copy = structuredClone(net);
      if (!Object.hasOwn(copy.materials, key)) copy.materials[key] = structuredClone(spec);
      for (const edge of copy.edges) {
        if (changed.has(edge.id) && editable(copy, edge)) edge.material = key;
      }
      this.clear();
      this.onApply(copy);
    };
  }
}

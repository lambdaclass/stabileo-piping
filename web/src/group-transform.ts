import type { PipingEdge, PipingNetwork, PipingNode, Vec3 } from "./types.ts";

type Axis = 0 | 1 | 2;
export type GroupTransform =
  | { kind: "translate"; offset: Vec3 }
  | { kind: "rotate"; axis: Axis; pivot: number; degrees: number }
  | { kind: "mirror"; axis: Axis; plane: number }
  | { kind: "copy"; source: number; destination: number };

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
const validPoint = (p: Vec3) => p.length === 3 && p.every(Number.isFinite);
const minLength = 1e-6; // piping-ir validation, metres

function movePoint(point: Vec3, op: GroupTransform, origin: Vec3, target: Vec3): Vec3 {
  const out: Vec3 = [...point];
  if (op.kind === "translate" || op.kind === "copy") {
    for (let i = 0; i < 3; i++) {
      out[i] = op.kind === "translate" ? point[i] + op.offset[i] : target[i] + (point[i] - origin[i]);
    }
  } else if (op.kind === "mirror") {
    out[op.axis] = op.plane + (op.plane - point[op.axis]);
  } else {
    const i = (op.axis + 1) % 3, j = (op.axis + 2) % 3;
    const x = point[i] - origin[i], y = point[j] - origin[j];
    const angle = (op.degrees % 360) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    out[i] = origin[i] + x*cos - y*sin;
    out[j] = origin[j] + x*sin + y*cos;
  }
  if (!validPoint(out)) throw Error("Enter finite coordinates and angles.");
  return distance(point, out) < 1e-10 ? point : out;
}

// A second detached network cannot be solved. The only shared point of a copy
// is the explicitly chosen attachment. Never weld nodes based on proximity.
function checkConnected(edges: PipingEdge[], source: number, size: number) {
  const neighbours = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (!neighbours.has(a)) neighbours.set(a, []);
    neighbours.get(a)!.push(b);
  };
  for (const {from, to} of edges) { link(from, to); link(to, from); }
  const visited = new Set([source]);
  for (const id of visited) for (const other of neighbours.get(id) ?? []) visited.add(other);
  if (visited.size !== size) throw Error("Copy one connected group at a time.");
}

function nextId(items: {id: number}[], count: number) {
  const next = items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
  if (next + count - 1 > 0xffff_ffff) throw Error("No IDs available for this copy.");
  return next;
}

type NodeChange = { before: PipingNode; after: PipingNode };
type RunChange = { before: PipingEdge; after: PipingEdge; adjacent: boolean };
type Preview = { network: PipingNetwork; nodes: NodeChange[]; runs: RunChange[] };

// Distinct endpoints alone do not exclude folding one leg back onto another.
// Only check pairs incident on the same node where at least one leg changes.
function checkJunctions(edges: PipingEdge[], nodes: Map<number, PipingNode>, runs: RunChange[]) {
  const affected = new Set(runs.map(r => r.after.id));
  const incident = new Map<number, {id: number; direction: Vec3}[]>();
  function add(id: number, from: number, to: number) {
    const a = nodes.get(from)!.position, b = nodes.get(to)!.position;
    const length = distance(a, b);
    const direction = b.map((v,i) => (v - a[i]) / length) as Vec3;
    const others = incident.get(from) ?? [];
    for (const other of others) {
      if ((affected.has(id) || affected.has(other.id)) && distance(direction, other.direction) < 1e-9) {
        throw Error(`E${id} would overlap E${other.id} at N${from}.`);
      }
    }
    others.push({id, direction});
    incident.set(from, others);
  }
  for (const {id,from,to} of edges) { add(id, from, to); add(id, to, from); }
}

// Index the final positions, including copied stations, only for this preview.
// The distance test and the order of both diagnostics stay the same.
function clashFinder(points: PipingNode[], moved: number) {
  const clashes = (a: PipingNode, b: PipingNode) =>
    a.id !== b.id && distance(a.position, b.position) <= minLength;
  const scan = (after: PipingNode) => points.find(n => clashes(n, after));
  // For small selections an index costs more than a handful of scans.
  if (moved < 32 || points.length < 128) return scan;

  // The power-of-two scale is exact for finite coordinates in the indexed
  // range. The cell side exceeds twice the tolerance, so the nearest vertex
  // and its eight incident cells cover every possible clash.
  const scale = 2 ** Math.floor(Math.log2(0.5 / minLength));
  const cells = new Map<string, number[]>();
  for (const [i, {position}] of points.entries()) {
    const [x, y, z] = position.map(v => Math.floor(v * scale));
    if (![x, y, z].every(Number.isSafeInteger)) return scan;
    const key = x + "," + y + "," + z;
    const bucket = cells.get(key);
    if (bucket) bucket.push(i);
    else cells.set(key, [i]);
  }
  return (after: PipingNode) => {
    const [x, y, z] = after.position.map(v => Math.round(v * scale));
    let first = points.length;
    for (const i of [x - 1, x]) for (const j of [y - 1, y]) for (const k of [z - 1, z]) {
      const bucket = cells.get(i + "," + j + "," + k);
      if (!bucket) continue;
      for (const index of bucket) {
        if (index >= first) break;
        if (clashes(points[index], after)) { first = index; break; }
      }
    }
    return points[first];
  };
}

/** A candidate edit, independent of both the live network and solver results. */
export function previewGroupTransform(net: PipingNetwork, ids: ReadonlySet<number>, op: GroupTransform): Preview {
  const selected = net.edges.filter(e => ids.has(e.id));
  if (!ids.size || selected.length !== ids.size || selected.some(e => e.kind.kind !== "pipe")) {
    throw Error("Select existing pipes only.");
  }
  if ((op.kind === "rotate" || op.kind === "mirror") && selected.some(e => e.strainer))
    throw Error("Remove the strainer before rotating or mirroring its extraction direction.");
  const points = new Set(selected.flatMap(e => [e.from, e.to]));
  const byId = new Map(net.nodes.map(n => [n.id, n]));
  for (const id of points) {
    const node = byId.get(id);
    if (!node || !validPoint(node.position)) throw Error(`Missing or invalid point N${id}.`);
  }
  // Imported sections, links, case maps and directional restraints can depend
  // on IDs and orientation. Never infer a remapping for unknown extensions.
  for (const [field, data] of Object.entries(net.stressData ?? {})) {
    if (field === "corrosionAllowanceM" || field === "pumps" || data == null) continue;
    if (typeof data === "object" && !Object.keys(data).length) continue;
    throw Error(`Group editing is locked for models with stress data (${field}).`);
  }
  if ((op.kind === "rotate" || op.kind === "mirror") && ![0,1,2].includes(op.axis)) throw Error("Choose a global axis.");
  if (op.kind === "translate" && !validPoint(op.offset)) throw Error("Enter finite offsets in metres.");

  const copy = op.kind === "copy";
  const pivot = copy ? op.source : op.kind === "rotate" ? op.pivot : selected[0].from;
  if (!points.has(pivot)) throw Error("Choose a reference point on a selected run.");
  const origin = byId.get(pivot)!;
  const target = copy ? byId.get(op.destination) : origin;
  if (!target || !validPoint(target.position)) throw Error("Choose an existing attachment point.");
  const connections = new Map<number, PipingEdge>();
  for (const edge of net.edges) if (edge.kind.kind !== "pipe") {
    connections.set(edge.from, edge);
    connections.set(edge.to, edge);
  }
  if (copy) {
    if (pivot === target.id) throw Error("Choose a different attachment point.");
    checkConnected(selected, pivot, points.size);
    const equipment = connections.get(target.id);
    if (equipment) throw Error(`Cannot attach a copy to ${equipment.kind.kind} E${equipment.id} at N${target.id}.`);
  }

  const network = structuredClone(net);
  const updated = new Map(network.nodes.map(n => [n.id, n]));
  const nodeMap = new Map<number, number>();
  const nodes: NodeChange[] = [];
  let nodeId = copy ? nextId(net.nodes, points.size - 1) : 0;
  for (const id of points) {
    const before = byId.get(id)!;
    let after = updated.get(id)!;
    if (copy && id === pivot) {
      after = updated.get(target.id)!;
    } else {
      if (copy) {
        after = structuredClone(before);
        after.id = nodeId++;
        if (after.name) after.name += ` (N${after.id})`;
        network.nodes.push(after);
        updated.set(after.id, after);
      }
      after.position = [...movePoint(before.position, op, origin.position, target.position)];
    }
    nodeMap.set(id, after.id);
    nodes.push({before, after});
  }
  const changed = new Set(nodes.filter(({before,after}) => copy ? after.id !== target.id :
    distance(before.position, after.position) > 0).map(({after}) => after.id));
  if (!changed.size) throw Error("No change. Adjust the transformation.");
  const findClash = clashFinder(network.nodes, changed.size);
  for (const {after} of nodes) {
    if (!changed.has(after.id)) continue;
    const clash = findClash(after);
    if (clash) throw Error(`N${after.id} would coincide with N${clash.id}. Choose a different position.`);
  }

  const runs: RunChange[] = [];
  let edgeId = copy ? nextId(net.edges, selected.length) : 0;
  for (const [index, before] of net.edges.entries()) {
    const adjacent = !ids.has(before.id);
    if (adjacent && (copy || (!changed.has(before.from) && !changed.has(before.to)))) continue;
    if (before.kind.kind !== "pipe") throw Error(`Moving this group would alter ${before.kind.kind} E${before.id}. Keep its connections fixed.`);
    let after = network.edges[index];
    if (copy) {
      after = structuredClone(before);
      after.id = edgeId++;
      if (after.name) after.name += ` (E${after.id})`;
      after.from = nodeMap.get(before.from)!;
      after.to = nodeMap.get(before.to)!;
      network.edges.push(after);
    }
    const length = distance(updated.get(after.from)!.position, updated.get(after.to)!.position);
    const original = distance(byId.get(before.from)!.position, byId.get(before.to)!.position);
    if (!Number.isFinite(length) || length <= minLength) throw Error(`Invalid length for E${after.id}.`);
    if (!adjacent && Math.abs(length - original) > 1e-9 * Math.max(1, original)) {
      throw Error("Coordinate precision would change a selected pipe length.");
    }
    // A fixed nozzle can still change its inferred face when the pipe pivots
    // about it. Include unselected neighbours whose other end moved.
    const equipment = connections.get(before.from) ?? connections.get(before.to);
    if (!copy && equipment) {
      const direction = (points: Map<number, PipingNode>, len: number) => {
        const start = points.get(before.from)!.position;
        return points.get(before.to)!.position.map((v,i) => (v - start[i]) / len) as Vec3;
      };
      if (distance(direction(byId, original), direction(updated, length)) > 1e-10)
        throw Error(`E${before.id} would change the connection direction at ${equipment.kind.kind} E${equipment.id}.`);
    }
    runs.push({before, after, adjacent});
  }
  checkJunctions(network.edges, updated, runs);
  return {network, nodes, runs};
}

const format = (p: Vec3) => p.map(x => +x.toPrecision(9)).join(", ");

function drawPreview(svg: SVGSVGElement, net: PipingNetwork, preview: Preview, view: string) {
  const project = ({position: [x,y,z]}: PipingNode) => {
    if (view === "XY") return [x,-y];
    if (view === "XZ") return [x,-z];
    if (view === "YZ") return [y,-z];
    return [(x-y)*Math.sqrt(3)/2, (x+y)/2-z];
  };
  const old = new Map(net.nodes.map(n => [n.id, project(n)]));
  const next = new Map(preview.network.nodes.map(n => [n.id, project(n)]));
  const segment = (coords: Map<number, number[]>, edge: PipingEdge) => [coords.get(edge.from)!, coords.get(edge.to)!];
  const before = preview.runs.map(e => segment(old, e.before));
  const after = preview.runs.map(e => segment(next, e.after));
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const line of [...before, ...after]) for (const [x,y] of line) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  const scale = Math.min(370 / Math.max(right-left, minLength), 146 / Math.max(bottom-top, minLength));
  const point = ([x,y]: number[]) => `${200+(x-(left+right)/2)*scale} ${88+(y-(top+bottom)/2)*scale}`;
  svg.replaceChildren();
  function path(lines: number[][][], name: string) {
    const item = document.createElementNS("http://www.w3.org/2000/svg", "path");
    item.setAttribute("class", name);
    item.setAttribute("d", lines.map(([a,b]) => `M${point(a)} L${point(b)}`).join(" "));
    svg.append(item);
  }
  path(before, "gt-before");
  path(after.filter((_,i) => preview.runs[i].adjacent), "gt-adjacent");
  path(after.filter((_,i) => !preview.runs[i].adjacent), "gt-after");
}

export function openGroupTransform(host: HTMLElement, net: PipingNetwork, selected: PipingEdge[],
  currentNetwork: () => PipingNetwork | undefined, apply: (network: PipingNetwork) => void) {
  const dialog = document.createElement("dialog");
  dialog.id = "group-transform";
  dialog.className = "modal-card";
  dialog.setAttribute("aria-labelledby", "gt-title");
  // Only fixed labels enter the template. Project data is rendered as text.
  dialog.innerHTML = `
    <header class="modal-head"><h2 id="gt-title">Transform pipe group</h2><span id="gt-count"></span></header>
    <div class="modal-body">
      <div class="gt-grid">
        <div class="gt-fields">
          <label class="field"><span>Operation</span>
            <select id="gt-kind"><option value="translate">Translate</option><option value="rotate">Rotate</option>
            <option value="mirror">Mirror</option><option value="copy">Copy to node</option></select>
          </label>
          <div class="gt-vector" data-mode="translate">
            ${["X","Y","Z"].map(a => `<label class="field"><span>Δ${a} (m)</span><input id="gt-${a}" type="number" step="any" value="0"></label>`).join("")}
          </div>
          <label class="field" data-mode="rotate mirror"><span id="gt-direction">Global axis</span>
            <select id="gt-axis"><option value="0">X</option><option value="1">Y</option><option value="2" selected>Z</option></select>
          </label>
          <label class="field" data-mode="mirror"><span>Plane coordinate (m)</span><input id="gt-plane" type="number" step="any" value="0"></label>
          <label class="field" data-mode="rotate copy"><span id="gt-reference">Pivot</span><select id="gt-source"></select></label>
          <label class="field" data-mode="rotate"><span>Angle (°, right-hand rule)</span><input id="gt-angle" type="number" step="any" value="90"></label>
          <label class="field" data-mode="copy"><span>Attach to existing node</span><select id="gt-target"></select></label>
          <small data-mode="copy">The attachment keeps its own properties. Other nodes, including demands, supports and loads, are duplicated. Session catalog entries stay on the originals.</small>
          <small data-mode="translate rotate mirror">Supports and hydraulic conditions stay on their nodes. Loads, imposed movements and stiffness components keep their global directions.</small>
        </div>
        <div class="gt-drawing">
          <div><strong>Preview</strong><select aria-label="Preview projection" id="gt-view">
            <option>Iso</option><option>XY</option><option>XZ</option><option>YZ</option></select></div>
          <svg viewBox="0 0 400 176" role="img" aria-label="Centreline preview"></svg>
          <div class="gt-legend"><span class="gt-before">Before</span><span class="gt-after">After</span><span class="gt-adjacent">Adjacent</span></div>
        </div>
      </div>
      <div id="gt-status" role="status"></div>
      <div id="gt-changes" hidden>
        <table><thead><tr><th>Node</th><th>Before · X, Y, Z (m)</th><th>After · X, Y, Z (m)</th></tr></thead><tbody></tbody></table>
      </div>
      <label id="gt-consent" hidden><input type="checkbox"> Include the changes to adjacent pipes</label>
    </div>
    <footer class="modal-foot"><button class="btn" id="gt-cancel">Cancel</button>
      <button class="btn btn-primary" id="gt-apply" disabled>Apply &amp; solve</button></footer>`;
  host.append(dialog);
  dialog.onclose = () => dialog.remove();
  const el = <T extends HTMLElement = HTMLElement>(id: string) => dialog.querySelector<T>("#gt-" + id)!;
  const select = (id: string) => el<HTMLSelectElement>(id);
  const number = (id: string) => el<HTMLInputElement>(id).valueAsNumber;
  const ids = new Set(selected.map(e => e.id));
  const points = new Set(selected.flatMap(e => [e.from, e.to]));
  const snapshot = JSON.stringify(net);
  for (const n of net.nodes) {
    const label = "N" + n.id + (n.name ? " · " + n.name : "");
    if (points.has(n.id)) select("source").add(new Option(label, String(n.id)));
    select("target").add(new Option(label, String(n.id)));
  }
  select("target").selectedIndex = -1;
  el("count").textContent = `${ids.size} selected · ${points.size} nodes`;
  const kind = select("kind"), view = select("view");
  const svg = dialog.querySelector("svg")!, tbody = dialog.querySelector("tbody")!;
  const status = el("status"), submit = el<HTMLButtonElement>("apply");
  const consent = el("consent"), confirmed = consent.querySelector("input")!;
  const operation = (): GroupTransform => {
    const axis = Number(select("axis").value) as Axis;
    const source = Number(select("source").value);
    switch (kind.value) {
      case "rotate": return {kind: "rotate", axis, pivot: source, degrees: number("angle")};
      case "mirror": return {kind: "mirror", axis, plane: number("plane")};
      case "copy": return {kind: "copy", source, destination: parseInt(select("target").value, 10)};
      default: return {kind: "translate", offset: [number("X"), number("Y"), number("Z")]};
    }
  };
  let preview: Preview | undefined;
  // Keep rows and scroll position across valid edits. Use a plain array
  // so that looking up a row never walks a live table collection.
  const rows: Text[][] = [];
  function renderChanges(nodes: Preview["nodes"]) {
    if (nodes.length !== rows.length) {
      tbody.replaceChildren();
      rows.length = 0;
      const fragment = document.createDocumentFragment();
      for (const _ of nodes) {
        const row = document.createElement("tr");
        rows.push([0, 1, 2].map(() => row.insertCell().appendChild(document.createTextNode(""))));
        fragment.append(row);
      }
      tbody.append(fragment);
    }
    nodes.forEach(({before, after}, i) => {
      const label = "N" + before.id + (before.id === after.id ? "" : " → N" + after.id);
      const values = [label, format(before.position), format(after.position)];
      rows[i].forEach((cell, j) => { if (cell.data !== values[j]) cell.data = values[j]; });
    });
  }
  function refresh() {
    for (const row of dialog.querySelectorAll<HTMLElement>("[data-mode]")) {
      row.hidden = !row.dataset.mode!.split(" ").includes(kind.value);
    }
    el("direction").textContent = kind.value === "mirror" ? "Plane normal" : "Global axis";
    el("reference").textContent = kind.value === "copy" ? "Copy from node" : "Pivot";
    preview = undefined;
    submit.disabled = true;
    consent.hidden = true;
    confirmed.checked = false;
    svg.replaceChildren();
    try {
      if (net !== currentNetwork() || JSON.stringify(net) !== snapshot) throw Error("Model changed. Select the pipes again.");
      const draft = previewGroupTransform(net, ids, operation());
      drawPreview(svg, net, draft, view.value);
      const neighbours = draft.runs.filter(e => e.adjacent).map(e => "E" + e.after.id);
      const runs = draft.runs.filter(e => !e.adjacent).map(({before, after}) =>
        before.id === after.id ? "E" + before.id : "E" + before.id + " → E" + after.id);
      status.textContent = runs.join(", ") + (neighbours.length ? " · Adjacent pipes will change: " + neighbours.join(", ") : "");
      status.className = neighbours.length ? "gt-adjacent" : "";
      consent.hidden = neighbours.length === 0;
      renderChanges(draft.nodes);
      el("changes").hidden = false;
      preview = draft;
      submit.disabled = !consent.hidden;
    } catch (error) {
      el("changes").hidden = true;
      renderChanges([]);
      status.className = "gt-error";
      status.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  dialog.oninput = event => {
    if (event.target === confirmed) submit.disabled = !preview || !confirmed.checked;
    else if (event.target === view) { if (preview) drawPreview(svg, net, preview, view.value); }
    else refresh();
  };
  el("cancel").onclick = () => dialog.close();
  submit.onclick = () => {
    if (!dialog.open || !dialog.isConnected || !preview || submit.disabled) return;
    if (currentNetwork() !== net || JSON.stringify(net) !== snapshot) { refresh(); return; }
    dialog.close();
    apply(preview.network);
  };
  refresh();
  dialog.showModal();
}

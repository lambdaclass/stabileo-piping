/**
 * Offline review viewer. Bundled with three.js into one classic script and inlined in the
 * exported HTML. Reads the frozen snapshot and never calls the engine or the network.
 * Every model string reaches the page through textContent.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bendReview, fingerprint, SNAPSHOT_FORMAT, type ReviewSnapshot, type SnapshotReaction } from "./snapshot.ts";
import { STYLE } from "./viewer-style.ts";
import {
  MAX_COMMENTS, MAX_COMMENT_BYTES, anchorLabel, anchorOf, checkComments, commentFile, newCommentId, parseCommentFile, type ReviewComment,
} from "./comments.ts";

type Node = ReviewSnapshot["nodes"][number];
type Edge = ReviewSnapshot["edges"][number];
type Item = { kind: "node" | "edge"; id: number };
type Selection = Item | null;

const SUPPORT_COLORS: Record<string, number> = {
  anchor: 0xd9534f, rest: 0x3fb27f, guide: 0x3b8fd9, lineStop: 0xe0a526, spring: 0x9b6bd6, flexible: 0x8a96a3,
};
const SUPPORT_NAMES: Record<string, string> = {
  anchor: "Anchor", rest: "Rest", guide: "Guide", lineStop: "Line stop", spring: "Spring", flexible: "Flexible",
};
const KIND_COLORS: Record<string, number> = { pipe: 0xb8c7d6, pump: 0x2bb3a3, valve: 0xe58a3a };
const MAX_LABELS = 250;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(cls: string, text: string, title?: string) {
  const b = el("button", cls, text);
  b.type = "button";
  if (title) b.title = title;
  return b;
}

function reviewEvidence(data: ReviewSnapshot) {
  const v = data.verification;
  const box = el("section", "card evidence");
  box.append(el("h2", "", "Numerical evidence"));
  const facts = el("dl", "facts");
  const row = (name: string, value: string, cls = "") => facts.append(el("dt", "", name), el("dd", cls, value));
  const check = (name: string, value: boolean | null | undefined, yes: string, no: string, negative = "fail") => {
    if (value === true) row(name, yes);
    else if (value === false) row(name, no, negative);
    else row(name, "not reported", "warn");
  };
  check("Stress solve", v.stressConverged, "converged", "did not converge");
  check("Hydraulic solve", v.hydraulicsConverged, "converged", "did not converge");
  check("Hydraulic balance", v.hydraulicsCertified, "certified", "certificate failed");
  const scope = v.usedNonlinearContact === true ? "Final contact state"
    : v.usedNonlinearContact === false ? "Linear stress solve" : "Stress solve certificate";
  check(scope, v.stressCertified, "certified", "uncertified", "warn");
  const bound = v.maxRatioUpperBound;
  if (v.stressConverged === true && v.stressCertified === true && typeof bound === "number"
      && v.maxStressRatio != null && bound >= v.maxStressRatio) {
    // Display the bound in the same units as the ratio and round it outward.
    row("Certified ratio bound", "≤ " + (Math.ceil(bound * 1e6) / 1e4).toFixed(4) + " %");
  } else row("Certified ratio bound", "unavailable", "warn");
  box.append(facts, el("p", "muted", "The ratio bound covers solver round-off only. Modeling assumptions require engineering review."));
  return box;
}

function rangeReview(data: ReviewSnapshot) {
  const ranges = data.verification.ranges;
  const count = data.conditions.length;
  if (count < 2 && !ranges?.invalid) return null;
  const expected = count * (count - 1) / 2;
  if (!ranges || ranges.expected !== expected) return el("p", "warn", "Operating ranges · verification not reported");
  const incomplete = ranges.invalid || ranges.verified !== expected;
  const review = el("div", "range-review");
  review.append(el("p", incomplete ? "warn" : "muted", "Operating ranges · " + ranges.verified + " of " + expected + " verified"));
  if (ranges.missing) review.append(el("p", "warn", "Missing pairs · " + ranges.missing));
  if (ranges.invalid) review.append(el("p", "warn", "Unexpected range records · " + ranges.invalid));
  if (ranges.gaps.length) {
    const list = el("ul", "notes");
    for (const gap of ranges.gaps) {
      const pair = data.conditions[gap.from].id + " → " + data.conditions[gap.to].id;
      list.append(el("li", "warn", pair + " · " + gap.reason));
    }
    review.append(list);
  }
  return review;
}

function signed(value: number, digits?: number) {
  const abs = Math.abs(value);
  const d = digits ?? (abs >= 100 ? 1 : abs >= 1 ? 2 : 3);
  const text = abs.toFixed(d);
  if (Number(text) === 0) return "0";
  return (value > 0 ? "+" : "−") + text;
}

function hex(color: number) {
  return "#" + color.toString(16).padStart(6, "0");
}

// Check before parsing or drawing any verdict. This catches accidental edits
// in a self-contained file. The checksum cannot establish who exported it.
async function openReview() {
  const blocks = document.querySelectorAll("#review-data");
  const checks = document.querySelectorAll<HTMLMetaElement>('meta[name="review-data-sha256"]');
  const raw = blocks[0]?.textContent;
  if (blocks.length !== 1 || !raw || checks.length !== 1 || checks[0].content !== await fingerprint(raw)) {
    throw new Error("The snapshot is missing its checksum or the data has changed. Request a fresh export from the solved project.");
  }
  const data = JSON.parse(raw) as ReviewSnapshot;
  if (data?.format !== SNAPSHOT_FORMAT) throw new Error("Missing review snapshot.");
  document.getElementById("review-status")?.remove();
  main(data);
}

function main(data: ReviewSnapshot) {
  const style = el("style");
  style.textContent = STYLE;
  document.head.append(style);

  const nodes = new Map(data.nodes.map(n => [n.id, n]));
  const edges = new Map(data.edges.map(e => [e.id, e]));
  const supports = data.nodes.filter(n => n.support.kind !== "free");
  const bends = data.edges.filter(e => e.bendRadiusM !== null);
  const bendAt = new Map<number, Edge>();
  for (const e of bends) bendAt.set(e.to, e);
  let condition = data.conditions[0]?.id ?? "";
  let selection: Selection = null;
  let isolated: Set<string> | null = null;
  let measuring = false;
  let measure: number[] = [];

  const supportLabel = (n: Node) => SUPPORT_NAMES[n.support.kind] ?? (n.support.kind === "free" ? "Node" : n.support.kind);
  const itemKey = (i: Item) => i.kind + i.id;
  const itemName = (i: Item) => {
    if (i.kind === "node") {
      const n = nodes.get(i.id)!;
      return "N" + n.id + (n.name ? " · " + n.name : "");
    }
    const e = edges.get(i.id)!;
    return "E" + e.id + (e.name ? " · " + e.name : "");
  };

  // ---------- Layout ----------
  const app = el("div", "app");
  const header = el("header", "top");
  const brand = el("div", "brand");
  brand.append(el("span", "logo", "SP"), el("span", "", "Stabileo Piping · offline review"));
  const title = el("div", "title");
  title.append(el("h1", "", data.project.name));
  const meta = el("div", "meta");
  const tb = data.project.titleBlock;
  meta.textContent = (tb.revision ? "Rev " + tb.revision + " · " : "") + data.revision.label + " · fingerprint "
    + data.revision.fingerprint.slice(0, 12) + " · exported " + data.generated.replace("T", " ").replace(/\.\d+Z$/, " UTC");
  meta.title = "SHA-256 of the solved network: " + data.revision.fingerprint;
  title.append(meta);
  header.append(brand, title, el("div", "readonly", "Read-only snapshot · no recalculation · no editing"));

  const stage = el("main", "stage");
  const canvasWrap = el("div", "viewport");
  const toolbar = el("div", "toolbar");
  const legend = el("div", "legend");
  const hint = el("div", "hint");
  hint.hidden = true;
  const tip = el("div", "tip");
  tip.hidden = true;
  const labelLayer = el("div", "labels");
  canvasWrap.append(labelLayer, toolbar, hint, legend, tip);
  const side = el("aside", "side");
  stage.append(canvasWrap, side);
  app.append(header, stage);
  document.body.append(app);

  // ---------- Scene ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  canvasWrap.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x16202b);
  const camera = new THREE.PerspectiveCamera(24, 1, 0.01, 10000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, -4, 6);
  scene.add(sun);

  const box = new THREE.Box3();
  for (const n of data.nodes) box.expandByPoint(new THREE.Vector3(...n.position));
  const size = box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z, 1);
  const center = box.getCenter(new THREE.Vector3());
  const known = data.edges.map(e => e.odM).filter((v): v is number => v !== null && v > 0);
  const typicalOd = known.length ? known.reduce((a, b) => a + b) / known.length : span / 150;

  const grid = new THREE.GridHelper(span * 1.6, 16, 0x2f3f50, 0x223140);
  grid.rotation.x = Math.PI / 2;
  grid.position.set(center.x, center.y, box.min.z - typicalOd * 2);
  scene.add(grid);
  const axes = new THREE.AxesHelper(span * 0.08);
  axes.position.set(box.min.x - span * 0.05, box.min.y - span * 0.05, box.min.z - typicalOd * 2);
  scene.add(axes);

  const pickables: THREE.Mesh[] = [];
  const meshesOf = new Map<string, THREE.Mesh[]>();
  function solid(color: number) {
    return new THREE.MeshStandardMaterial({ color, metalness: 0.25, roughness: 0.55 });
  }
  function register(mesh: THREE.Mesh, item: Item) {
    mesh.userData = item;
    pickables.push(mesh);
    const key = itemKey(item);
    meshesOf.set(key, [...meshesOf.get(key) ?? [], mesh]);
    scene.add(mesh);
  }

  const up = new THREE.Vector3(0, 1, 0);
  const unknownOd: number[] = [];
  for (const e of data.edges) {
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) continue;
    const p = new THREE.Vector3(...a.position), q = new THREE.Vector3(...b.position);
    const length = p.distanceTo(q);
    if (!(length > 1e-9)) continue;
    if (e.odM === null) unknownOd.push(e.id);
    const radius = (e.odM ?? typicalOd) / 2;
    const mid = p.clone().add(q).multiplyScalar(0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(up, q.clone().sub(p).normalize());
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 20), solid(KIND_COLORS[e.kind] ?? 0xb8c7d6));
    pipe.position.copy(mid);
    pipe.quaternion.copy(quat);
    register(pipe, { kind: "edge", id: e.id });
    if (e.kind !== "pipe") {
      const body = e.kind === "pump"
        ? new THREE.BoxGeometry(radius * 4, Math.min(length * 0.6, radius * 6), radius * 4)
        : new THREE.CylinderGeometry(radius * 1.7, radius * 1.7, Math.min(length * 0.5, radius * 3), 6);
      const part = new THREE.Mesh(body, solid(KIND_COLORS[e.kind]));
      part.position.copy(mid);
      part.quaternion.copy(quat);
      register(part, { kind: "edge", id: e.id });
    }
  }
  const jointRadius = new Map<number, number>();
  for (const e of data.edges) for (const id of [e.from, e.to])
    jointRadius.set(id, Math.max(jointRadius.get(id) ?? 0, (e.odM ?? typicalOd) / 2));
  for (const [id, r] of jointRadius) {
    const n = nodes.get(id);
    if (!n) continue;
    // Joints close corner gaps and give free nodes a pick target for measuring.
    const bend = bendAt.has(id);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(r * (bend ? 1.25 : 1.001), 20, 14), solid(bend ? 0x8fc1e3 : 0xb8c7d6));
    ball.position.set(...n.position);
    register(ball, { kind: "node", id });
  }
  for (const n of supports) {
    const r = jointRadius.get(n.id) ?? typicalOd / 2;
    const s = Math.max(r * 2.6, span / 120);
    const kind = n.support.kind;
    const mat = solid(SUPPORT_COLORS[kind] ?? 0x8a96a3);
    let glyph: THREE.Mesh;
    if (kind === "anchor") glyph = new THREE.Mesh(new THREE.BoxGeometry(s * 1.3, s * 1.3, s * 1.3), mat);
    else if (kind === "spring") glyph = new THREE.Mesh(new THREE.CylinderGeometry(s * 0.45, s * 0.45, s * 1.4, 16), mat);
    else {
      glyph = new THREE.Mesh(new THREE.ConeGeometry(s * 0.6, s * 1.2, 4), mat);
      glyph.rotation.x = -Math.PI / 2;
    }
    glyph.position.set(n.position[0], n.position[1], n.position[2] - (kind === "anchor" ? 0 : r + s * 0.6));
    register(glyph, { kind: "node", id: n.id });
  }

  // Measurement line, drawn on top.
  const measureGroup = new THREE.Group();
  measureGroup.renderOrder = 10;
  scene.add(measureGroup);

  // ---------- Camera ----------
  function view(dir: [number, number, number]) {
    const d = new THREE.Vector3(...dir).normalize();
    const distance = span / (2 * Math.tan((camera.fov * Math.PI) / 360));
    camera.position.copy(center).addScaledVector(d, distance);
    camera.near = distance / 1000;
    camera.far = distance * 20;
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
  }
  function frameBox(b: THREE.Box3) {
    if (b.isEmpty()) return;
    const target = b.getCenter(new THREE.Vector3());
    const radius = Math.max(b.getSize(new THREE.Vector3()).length() / 2, typicalOd * 4);
    const fit = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.35;
    const distance = Math.max(fit, span * 0.12);
    const d = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(d, distance);
    controls.update();
  }
  function boxOf(keys: Iterable<string>) {
    const b = new THREE.Box3();
    for (const key of keys) for (const m of meshesOf.get(key) ?? []) b.expandByObject(m);
    return b;
  }
  /** The item with its connected runs and their end nodes, for context. */
  function neighborhood(item: Item) {
    const keys = new Set([itemKey(item)]);
    const runs = item.kind === "edge" ? [edges.get(item.id)!]
      : data.edges.filter(e => e.from === item.id || e.to === item.id);
    for (const e of runs) {
      keys.add("edge" + e.id);
      keys.add("node" + e.from);
      keys.add("node" + e.to);
    }
    return keys;
  }

  // ---------- Toolbar ----------
  for (const [text, dir, title] of [
    ["Iso", [1, -1, 0.8], "Isometric view"], ["Top", [0.0001, -0.0001, 1], "Plan, looking down Z"],
    ["Front", [0, -1, 0.0001], "Looking along +Y"], ["Side", [1, 0, 0.0001], "Looking along −X"],
  ] as const) {
    const b = button("tool", text, title);
    b.onclick = () => view([...dir] as [number, number, number]);
    toolbar.append(b);
  }
  const fitButton = button("tool", "Fit", "Frame the isolated items, or the whole model");
  fitButton.onclick = () => isolated ? frameBox(boxOf(isolated)) : view([1, -1, 0.8]);
  toolbar.append(fitButton, el("span", "sep"));
  const isolateButton = button("tool", "Isolate", "Show only the selection and its connected runs");
  isolateButton.dataset.action = "isolate";
  const showAllButton = button("tool", "Show all", "Restore every item (Esc)");
  showAllButton.dataset.action = "show-all";
  const measureButton = button("tool", "Measure", "Straight distance between two nodes");
  measureButton.dataset.action = "measure";
  toolbar.append(isolateButton, showAllButton, el("span", "sep"), measureButton);

  // ---------- Legend ----------
  for (const [kind, color] of Object.entries(SUPPORT_COLORS)) {
    if (!supports.some(n => n.support.kind === kind)) continue;
    const item = el("span", "key");
    const dot = el("i");
    dot.style.background = hex(color);
    item.append(dot, SUPPORT_NAMES[kind]);
    legend.append(item);
  }
  if (bends.length) {
    const item = el("span", "key bend-note");
    const dot = el("i", "ring");
    item.append(dot, bends.length + " bend" + (bends.length > 1 ? "s" : "") + " drawn as sharp corners");
    item.title = "Bend radii declared in the model are not drawn. This snapshot does not record whether the analysis used them.";
    legend.append(item);
  }
  legend.append(el("span", "axes-note", "Global axes · Z up · X red · Y green · Z blue"));

  // ---------- Labels ----------
  const labelNodes = new Set(supports.map(n => n.id));
  const chips = new Map<number, { chip: HTMLButtonElement; at: THREE.Vector3; w: number; h: number }>();
  function chipFor(id: number) {
    let entry = chips.get(id);
    if (!entry) {
      const n = nodes.get(id)!;
      const chip = button("chip", "N" + n.id, supportLabel(n) + (n.name ? " · " + n.name : ""));
      chip.dataset.node = String(id);
      chip.onclick = () => choose({ kind: "node", id }, true);
      labelLayer.append(chip);
      entry = { chip, at: new THREE.Vector3(...n.position), w: 0, h: 0 };
      chips.set(id, entry);
    }
    return entry;
  }
  for (const id of labelNodes) chipFor(id);
  const measureLabel = el("div", "measure-label");
  measureLabel.hidden = true;
  labelLayer.append(measureLabel);

  // ---------- Side panel ----------
  const findBox = el("section", "card find");
  findBox.append(el("h2", "", "Find"));
  const search = el("input");
  search.type = "search";
  search.placeholder = "N12, E3 or tag";
  search.setAttribute("aria-label", "Find node, run or tag");
  const results = el("div", "results");
  findBox.append(search, results);

  const caseBox = el("section", "card");
  caseBox.append(el("h2", "", "Operating case"));
  const caseSelect = el("select");
  caseSelect.setAttribute("aria-label", "Operating case");
  for (const c of data.conditions) caseSelect.add(new Option(c.id + (c.name && c.name !== c.id ? " · " + c.name : ""), c.id));
  const caseInfo = el("p", "muted");
  caseBox.append(caseSelect, caseInfo, el("p", "muted scope", "Reactions are shown for this case only. The design verdict and the maximum stress ratio cover all cases."));

  const selBox = el("section", "card selection");
  const measureBox = el("section", "card measure");
  measureBox.hidden = true;

  const v = data.verification;
  const pending = new Set(v.unverifiedSifNodes);
  const { ignored, verdict } = bendReview(data);
  const verdictBox = el("section", "card verdict");
  verdictBox.append(el("h2", "", "Design verdict · whole network, all cases"));
  const ratio = v.stressConverged === true && v.maxStressRatio != null ? (v.maxStressRatio * 100).toFixed(1) + " %" : "unavailable";
  verdictBox.append(el("span", "verdict-value " + verdict.design, verdict.design.toUpperCase()),
    el("span", "ratio", "Max stress ratio · " + ratio),
    el("p", "muted", verdict.design === data.verdict.design ? "Reported by the workbench at export."
      : "Review updated from the bend warnings in this earlier export."));
  function reviewNodes(ids: Set<number>, cls: string, label: string, title: string) {
    if (!ids.size) return;
    const row = el("p", "warn " + cls, label + " · ");
    for (const id of ids) {
      if (!nodes.has(id)) { row.append("N" + id + " "); continue; }
      const select = button("link", "N" + id, title + id);
      select.onclick = () => choose({ kind: "node", id }, true);
      row.append(select);
    }
    verdictBox.append(row);
  }
  reviewNodes(pending, "sif", "Unverified SIFs", "Locate junction N");
  reviewNodes(ignored, "ignored-bend", "Ignored bend radii", "Locate corner N");
  if (ignored.size) verdictBox.append(el("p", "muted",
    "The stress analysis used straight corners at these nodes. Review the geometry and recalculate."));
  const ranges = rangeReview(data);
  if (ranges) verdictBox.append(ranges);

  const diagBox = el("section", "card");
  diagBox.append(el("h2", "", "Diagnostics"));
  const diag = el("dl", "facts");
  const fact = (k: string, val: string, warn = false) => diag.append(el("dt", "", k), el("dd", warn ? "warn" : "", val));
  fact("Violations", String(data.violations.length), data.violations.length > 0);
  fact("Solver warnings", String(data.warnings.length), data.warnings.length > 0);
  if (bends.length) fact("Bends drawn as corners", String(bends.length));
  if (unknownOd.length) fact("Drawn without OD", unknownOd.map(id => "E" + id).join(", "), true);
  diagBox.append(diag, el("p", "muted", "Units · " + Object.entries(data.units).map(([k, u]) => k + " " + u).join(" · ")));

  const supportBox = el("section", "card");
  supportBox.append(el("h2", "", "Supports · " + supports.length));
  const list = el("div", "support-list");
  for (const n of supports) {
    const row = button("support-row", "");
    row.dataset.node = String(n.id);
    const sw = el("i");
    sw.style.background = hex(SUPPORT_COLORS[n.support.kind] ?? 0x8a96a3);
    row.append(sw, el("b", "", "N" + n.id), el("span", "", supportLabel(n) + (n.name ? " · " + n.name : "")));
    row.onclick = () => choose({ kind: "node", id: n.id }, true);
    list.append(row);
  }
  supportBox.append(list);

  const notes = el("section", "card");
  const details = el("details");
  details.append(el("summary", "", "Violations and warnings · " + (data.violations.length + data.warnings.length)));
  const ul = el("ul", "notes");
  for (const text of data.violations) ul.append(el("li", "fail", text));
  for (const text of data.warnings) ul.append(el("li", "", text));
  if (!ul.childElementCount) ul.append(el("li", "muted", "None recorded in the snapshot."));
  details.append(ul);
  notes.append(details);
  const commentBox = el("section", "card comments");
  const privacy = el("section", "card privacy");
  const privacyDetails = el("details");
  privacyDetails.append(el("summary", "", "Privacy · what this file contains"));
  const contains = el("ul", "notes");
  for (const line of [
    "Project name" + (Object.keys(tb).length ? " and title block (" + Object.keys(tb).join(", ") + ")" : ""),
    "Node coordinates, node and run names or tags, pipe sizes and support types",
    "Operating case names, temperatures and pressures",
    "Frozen results including support reactions, verdict, range checks, certificate status, violations and warnings",
    "Revision label and SHA-256 fingerprint of the solved network",
  ]) contains.append(el("li", "", line));
  privacyDetails.append(contains, el("p", "muted",
    "Anyone holding this file can read all of it. Share it only with people allowed to see the project. The file loads nothing from the network. Comments you add stay in this tab until you export them, and the export contains your text, the name you enter, the item, the case and the camera."));
  privacy.append(privacyDetails);
  side.append(findBox, caseBox, verdictBox, reviewEvidence(data), selBox, measureBox, commentBox, diagBox, supportBox, notes, privacy);

  // ---------- Search ----------
  function matches(query: string): Item[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const exact: Item[] = [], partial: Item[] = [];
    const id = /^([ne])?\s*(\d+)$/.exec(q);
    if (id) {
      const n = Number(id[2]);
      if (id[1] !== "e" && nodes.has(n)) exact.push({ kind: "node", id: n });
      if (id[1] !== "n" && edges.has(n)) exact.push({ kind: "edge", id: n });
    }
    const has = (text: string) => text.toLowerCase().includes(q);
    for (const n of data.nodes)
      if (!exact.some(x => x.kind === "node" && x.id === n.id) && (has(n.name) || (n.support.kind !== "free" && has(supportLabel(n)))))
        partial.push({ kind: "node", id: n.id });
    for (const e of data.edges)
      if (!exact.some(x => x.kind === "edge" && x.id === e.id) && (has(e.name) || has(e.kind)))
        partial.push({ kind: "edge", id: e.id });
    return [...exact, ...partial];
  }
  function renderResults() {
    results.replaceChildren();
    const found = matches(search.value);
    if (!search.value.trim()) return;
    if (!found.length) {
      results.append(el("p", "muted", "No node, run or tag matches."));
      return;
    }
    for (const item of found.slice(0, 40)) {
      const extra = item.kind === "node" ? supportLabel(nodes.get(item.id)!) : edges.get(item.id)!.kind;
      const row = button("result", "");
      row.dataset.item = itemKey(item);
      row.append(el("b", "", item.kind === "node" ? "N" + item.id : "E" + item.id),
        el("span", "", (itemName(item).split(" · ")[1] ?? "") + " · " + extra));
      row.onclick = () => choose(item, true);
      results.append(row);
    }
    if (found.length > 40) results.append(el("p", "muted", found.length - 40 + " more · refine the search"));
  }
  search.oninput = renderResults;
  search.onkeydown = ev => {
    if (ev.key === "Enter") {
      const first = matches(search.value)[0];
      if (first) choose(first, true);
    }
  };

  // ---------- Selection panel ----------
  function reactionTable(r: SnapshotReaction) {
    const table = el("table", "reactions");
    const head = table.createTHead().insertRow();
    for (const h of ["", "X", "Y", "Z"]) head.append(el("th", "", h));
    const body = table.createTBody();
    const rows: [string, [number, number, number] | null, string][] = [
      ["OPE F", r.opeForceKn, "kN"], ["OPE M", r.opeMomentKnm, "kN·m"],
      ["SUS F", r.susForceKn, "kN"], ["SUS M", r.susMomentKnm, "kN·m"],
    ];
    for (const [name, vec, unit] of rows) {
      const tr = body.insertRow();
      tr.append(el("th", "", name + " · " + unit));
      for (let k = 0; k < 3; k++) {
        const td = tr.insertCell();
        td.className = "num";
        if (!vec) { td.textContent = "—"; td.title = "Not reported"; continue; }
        td.textContent = signed(vec[k]);
        td.title = String(vec[k]);
        if (td.textContent !== "0") td.classList.add(vec[k] > 0 ? "pos" : "neg");
      }
    }
    return table;
  }
  function facts(rows: [string, string][]) {
    const dl = el("dl", "facts");
    for (const [k, val] of rows) dl.append(el("dt", "", k), el("dd", "", val));
    return dl;
  }
  function renderSelection() {
    selBox.replaceChildren();
    if (!selection) {
      selBox.append(el("h2", "", "Selection"), el("p", "muted", "Click a support, node or run, use Find, or pick a support from the list."));
      return;
    }
    const head = el("div", "sel-head");
    head.append(el("h2", "", itemName(selection)));
    const clear = button("link", "Clear", "Clear the selection");
    clear.onclick = () => choose(null);
    head.append(clear);
    selBox.append(head);
    const joints = selection.kind === "edge" ? [edges.get(selection.id)!.from, edges.get(selection.id)!.to] : [selection.id];
    for (const id of joints) if (pending.has(id)) {
      selBox.append(el("p", "warn", "Unverified SIF at N" + id + ". Review the junction geometry and stress intensification factors."));
    }
    for (const id of joints) if (ignored.has(id)) {
      selBox.append(el("p", "warn", "Ignored bend radius at N" + id + ". The stress analysis used a straight corner."));
    }
    if (selection.kind === "edge") {
      const e = edges.get(selection.id)!;
      const a = nodes.get(e.from), b = nodes.get(e.to);
      const chord = a && b ? Math.hypot(...a.position.map((x, k) => b.position[k] - x)) : NaN;
      selBox.append(facts([
        ["Type", e.kind],
        ["From → to", "N" + e.from + " → N" + e.to],
        ["DN · schedule", (e.dn ?? "—") + " · " + (e.schedule || "—")],
        ["OD", e.odM === null ? "not available" : (e.odM * 1000).toFixed(1) + " mm"],
        ["Node-to-node distance", Number.isFinite(chord) ? chord.toFixed(3) + " m (straight)" : "—"],
      ]));
      if (e.bendRadiusM !== null)
        selBox.append(el("p", "note", "Declared bend radius " + (e.bendRadiusM * 1000).toFixed(0) + " mm at N" + e.to + ". Drawn as a sharp corner here." +
          (ignored.has(e.to) ? "" : " This snapshot does not record whether the analysis used this radius.")));
      return;
    }
    const n = nodes.get(selection.id)!;
    selBox.append(el("p", "muted", supportLabel(n) + " · case " + condition + " · reaction of the support on the pipe, global axes"));
    const p = n.position;
    selBox.append(facts([["Position X · Y · Z", p.map(x => x.toFixed(3)).join(" · ") + " m"]]));
    const bend = bendAt.get(n.id);
    if (bend) selBox.append(el("p", "note", "Bend corner of E" + bend.id + ", declared radius " + (bend.bendRadiusM! * 1000).toFixed(0) + " mm, drawn sharp." +
      (ignored.has(n.id) ? "" : " Use by the analysis is not recorded here.")));
    const caseRows = Object.hasOwn(data.reactions, condition) ? data.reactions[condition] : undefined;
    if (n.support.kind === "free") selBox.append(el("p", "muted", "No support at this node."));
    else if (v.stressConverged !== true) selBox.append(el("p", "warn", v.stressConverged === false
      ? "Reactions withheld because the stress solve did not converge."
      : "Reactions withheld because stress convergence was not reported."));
    else if (!caseRows) selBox.append(el("p", "warn", "No per-case reactions were recorded for case " + condition + ". Nothing is shown as zero."));
    else {
      const r = caseRows.find(x => x.nodeId === n.id);
      if (!r) selBox.append(el("p", "warn", "No reaction reported for this support in case " + condition + ". Nothing is shown as zero."));
      else selBox.append(reactionTable(r));
    }
    const related = data.issues.filter(i => i.nodeId === n.id);
    if (related.length) {
      const ulr = el("ul", "notes");
      for (const i of related) ulr.append(el("li", i.severity === "fail" ? "fail" : "", i.message));
      selBox.append(ulr);
    }
  }

  // ---------- Appearance ----------
  const highlight = new THREE.Color(0xffc233);
  function paint() {
    for (const [key, meshes] of meshesOf) {
      const on = !!selection && key === itemKey(selection);
      const measured = key.startsWith("node") && measure.includes(Number(key.slice(4)));
      const ghost = !!isolated && !isolated.has(key);
      for (const m of meshes) {
        const mat = m.material as THREE.MeshStandardMaterial;
        mat.emissive.copy(on ? highlight : measured ? new THREE.Color(0x4fd1e8) : new THREE.Color(0));
        mat.emissiveIntensity = on ? 0.9 : measured ? 0.7 : 0;
        mat.transparent = ghost;
        mat.opacity = ghost ? 0.07 : 1;
        mat.depthWrite = !ghost;
        mat.needsUpdate = true;
      }
    }
    for (const row of list.querySelectorAll<HTMLElement>(".support-row"))
      row.classList.toggle("active", selection?.kind === "node" && row.dataset.node === String(selection.id));
    isolateButton.disabled = !selection;
    showAllButton.disabled = !isolated;
    canvasWrap.dataset.isolated = isolated ? [...isolated].sort().join(" ") : "";
    measureButton.setAttribute("aria-pressed", String(measuring));
    hint.hidden = !measuring;
    hint.textContent = measure.length === 1
      ? "Measuring from N" + measure[0] + " · pick the second node"
      : "Measure · pick two nodes in the model or in Find (Esc to stop)";
  }

  // ---------- Measurement ----------
  function renderMeasure() {
    measureGroup.clear();
    measureBox.replaceChildren();
    measureLabel.hidden = true;
    canvasWrap.dataset.measure = "";
    if (!measure.length && !measuring) { measureBox.hidden = true; return; }
    measureBox.hidden = false;
    const head = el("div", "sel-head");
    head.append(el("h2", "", "Measurement"));
    const clear = button("link", "Clear", "Clear the measurement");
    clear.onclick = () => { measure = []; measuring = false; renderMeasure(); paint(); };
    head.append(clear);
    measureBox.append(head);
    const pts = measure.map(id => new THREE.Vector3(...nodes.get(id)!.position));
    for (const p of pts) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(typicalOd * 0.9, 16, 12), new THREE.MeshBasicMaterial({ color: 0x4fd1e8, depthTest: false }));
      dot.position.copy(p);
      dot.renderOrder = 11;
      measureGroup.add(dot);
    }
    if (pts.length < 2) {
      measureBox.append(el("p", "muted", measure.length ? "From N" + measure[0] + " · pick the second node." : "Pick the first node."));
      return;
    }
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x4fd1e8, depthTest: false }));
    line.renderOrder = 10;
    measureGroup.add(line);
    const d = pts[1].clone().sub(pts[0]);
    const distance = d.length();
    canvasWrap.dataset.measure = distance.toFixed(6);
    measureLabel.textContent = distance.toFixed(3) + " m";
    measureLabel.hidden = false;
    measureBox.append(facts([
      ["From → to", "N" + measure[0] + " → N" + measure[1]],
      ["Straight distance", distance.toFixed(3) + " m"],
      ["ΔX · ΔY · ΔZ", [d.x, d.y, d.z].map(x => signed(x, 3)).join(" · ") + " m"],
    ]), el("p", "note", "Straight line between the two node coordinates in global axes. Not the length along the pipe route, and not reduced by OD or bend radius."));
  }
  function addMeasurePoint(id: number) {
    if (measure.length >= 2) measure = [];
    if (measure[0] === id) return;
    measure.push(id);
    renderMeasure();
    paint();
  }

  // ---------- Actions ----------
  function choose(next: Selection, zoom = false) {
    if (measuring && next) {
      const id = next.kind === "node" ? next.id : edges.get(next.id)!.from;
      addMeasurePoint(id);
      return;
    }
    selection = next;
    paint();
    renderSelection();
    renderComments();
    if (next && zoom) {
      // Leave isolation when the target is hidden by it.
      if (isolated && !isolated.has(itemKey(next))) isolated = null, paint();
      frameBox(boxOf(neighborhood(next)));
    }
  }
  isolateButton.onclick = () => {
    if (!selection) return;
    isolated = neighborhood(selection);
    paint();
    frameBox(boxOf(isolated));
  };
  showAllButton.onclick = () => { isolated = null; paint(); };
  measureButton.onclick = () => {
    measuring = !measuring;
    if (measuring && measure.length >= 2) measure = [];
    renderMeasure();
    paint();
  };
  window.addEventListener("keydown", ev => {
    if (ev.key !== "Escape") return;
    if (measuring) { measuring = false; if (measure.length < 2) measure = []; renderMeasure(); }
    else if (isolated) isolated = null;
    else choose(null);
    paint();
  });
  function updateCase() {
    condition = caseSelect.value;
    const c = data.conditions.find(x => x.id === condition);
    caseInfo.textContent = c
      ? "T " + (c.temperatureC === null ? "—" : c.temperatureC + " °C") + " · P " + (c.pressureBarG === null ? "—" : c.pressureBarG.toFixed(2) + " bar(g)")
        + (Object.hasOwn(data.reactions, condition) ? "" : " · no per-case reactions in snapshot")
      : "";
    renderSelection();
  }
  caseSelect.onchange = () => { updateCase(); renderComments(); };

  // ---------- Comments ----------
  const comments: ReviewComment[] = [];
  let unsaved = false;
  let importNote = "";
  const author = el("input");
  author.type = "text";
  author.placeholder = "Reviewer (optional)";
  author.setAttribute("aria-label", "Reviewer name");
  author.maxLength = 120;
  const text = el("textarea");
  text.rows = 3;
  text.maxLength = 4000;
  text.placeholder = "Observation about the selected item";
  text.setAttribute("aria-label", "Comment");
  const add = button("btn primary", "Add comment", "Store the selection, case, view and text");
  add.dataset.action = "add-comment";
  const exportButton = button("btn", "Export comments", "Download the comments as JSON for the author");
  exportButton.dataset.action = "export-comments";
  const openInput = el("input");
  openInput.type = "file";
  openInput.accept = ".json,application/json";
  openInput.setAttribute("aria-label", "Open comment file");
  openInput.hidden = true;
  const openButton = button("btn", "Open comments…", "Load a comment file for this revision");
  openButton.onclick = () => openInput.click();
  const commentList = el("ol", "comment-list");
  const commentStatus = el("p", "muted");
  commentStatus.setAttribute("role", "status");

  function poseNow() {
    return { eye: camera.position.toArray() as [number, number, number], target: controls.target.toArray() as [number, number, number] };
  }
  function renderComments() {
    commentBox.replaceChildren(el("h2", "", "Comments · " + comments.length));
    const form = el("div", "comment-form");
    if (selection) {
      form.append(el("p", "muted", "On " + itemName(selection) + " · case " + condition + " · current view"), author, text, add);
    } else form.append(el("p", "muted", "Select a node or run to comment on it."));
    add.disabled = !selection;
    commentList.replaceChildren();
    comments.forEach((c, k) => {
      const li = el("li");
      li.dataset.comment = c.id;
      const head = el("div", "comment-head");
      head.append(el("b", "", "#" + (k + 1) + " " + anchorLabel(c.anchor)), el("span", "muted", "case " + c.condition));
      const actions = el("div", "comment-actions");
      const show = button("link", "Show", "Restore the item, case and view of this comment");
      show.dataset.action = "show-comment";
      show.onclick = () => restore(c);
      const remove = button("link", "Delete");
      remove.onclick = () => { comments.splice(k, 1); unsaved = true; renderComments(); };
      actions.append(show, remove);
      head.append(actions);
      li.append(head, el("p", "comment-text", c.text));
      if (c.author) li.append(el("p", "muted", c.author + " · " + c.created.replace("T", " ").replace(/\.\d+Z$/, " UTC")));
      commentList.append(li);
    });
    exportButton.disabled = !comments.length;
    const bar = el("div", "comment-bar");
    bar.append(exportButton, openButton, openInput);
    commentStatus.textContent = importNote || (unsaved ? "Not exported yet. Comments are lost when this tab closes." : "");
    commentBox.append(form, commentList, bar, commentStatus);
  }
  add.onclick = () => {
    if (!selection || !text.value.trim()) { commentStatus.textContent = "Write a comment first."; return; }
    if (comments.length >= MAX_COMMENTS) { commentStatus.textContent = "Comment limit reached."; return; }
    comments.push({
      id: newCommentId(), created: new Date().toISOString(), author: author.value.trim(), text: text.value.trim(),
      anchor: anchorOf(data, selection), condition, camera: poseNow(), isolated: !!isolated,
    });
    text.value = "";
    unsaved = true;
    importNote = "";
    renderComments();
  };
  exportButton.onclick = () => {
    const file = commentFile(data.project.name, data.revision, comments);
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    const a = el("a");
    a.href = url;
    a.download = "review-comments-" + data.revision.fingerprint.slice(0, 12) + ".json";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    unsaved = false;
    importNote = "Exported " + comments.length + " comment" + (comments.length === 1 ? "" : "s") + ".";
    renderComments();
  };
  openInput.onchange = async () => {
    const f = openInput.files?.[0];
    openInput.value = "";
    if (!f) return;
    try {
      if (f.size > MAX_COMMENT_BYTES) throw new Error("Comment file exceeds 32 MiB.");
      const file = parseCommentFile(await f.text());
      const checked = checkComments(file, { ...data, fingerprint: data.revision.fingerprint });
      if (!checked.sameRevision) {
        importNote = "Not loaded: these comments belong to revision " + file.revision.fingerprint.slice(0, 12)
          + ", this file is " + data.revision.fingerprint.slice(0, 12) + ". Nothing was attached to an item.";
      } else {
        const known = new Set(comments.map(c => c.id));
        const usable = checked.comments.filter(c => c.located && !known.has(c.comment.id));
        if (comments.length + usable.length > MAX_COMMENTS) throw new Error("Comment limit reached. Nothing imported.");
        comments.push(...usable.map(c => c.comment));
        const skipped = checked.comments.filter(c => !c.located);
        importNote = "Loaded " + usable.length + " comment" + (usable.length === 1 ? "" : "s") + "."
          + (skipped.length ? " Skipped " + skipped.length + ": " + skipped.map(c => c.reason).join(" ") : "");
      }
    } catch (error) {
      importNote = error instanceof Error ? error.message : String(error);
    }
    renderComments();
  };
  window.addEventListener("beforeunload", ev => { if (unsaved && comments.length) ev.preventDefault(); });

  function restore(c: ReviewComment) {
    const item = { kind: c.anchor.kind, id: c.anchor.id };
    const check = checkComments(commentFile(data.project.name, data.revision, [c]), { ...data, fingerprint: data.revision.fingerprint }).comments[0];
    if (!check.located) { commentStatus.textContent = check.reason ?? "Cannot locate this comment."; return; }
    measuring = false;
    if (check.caseFound) { caseSelect.value = c.condition; updateCase(); }
    selection = item;
    isolated = c.isolated ? neighborhood(item) : null;
    controls.target.set(...c.camera.target);
    camera.position.set(...c.camera.eye);
    camera.zoom = c.camera.orthographic ? 1 : c.camera.zoom ?? 1;
    camera.updateProjectionMatrix();
    controls.update();
    paint();
    renderSelection();
    renderComments();
    canvasWrap.dataset.restored = c.id;
    canvasWrap.dataset.camera = JSON.stringify(poseNow());
    if (!check.caseFound) commentStatus.textContent = check.reason!;
  }

  // ---------- Picking ----------
  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  function pick(ev: PointerEvent): Item | null {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(pointer, camera);
    const visible = isolated ? pickables.filter(m => isolated!.has(itemKey(m.userData as Item))) : pickables;
    const hit = ray.intersectObjects(visible, false)[0];
    if (!hit) return null;
    const item = hit.object.userData as Item;
    if (measuring && item.kind === "edge") {
      // Snap to the nearer end node of the run.
      const e = edges.get(item.id)!;
      const da = hit.point.distanceTo(new THREE.Vector3(...nodes.get(e.from)!.position));
      const db = hit.point.distanceTo(new THREE.Vector3(...nodes.get(e.to)!.position));
      return { kind: "node", id: da <= db ? e.from : e.to };
    }
    return item;
  }
  let down: [number, number] | null = null;
  renderer.domElement.addEventListener("pointerdown", ev => { down = [ev.clientX, ev.clientY]; });
  renderer.domElement.addEventListener("pointerup", ev => {
    if (down && Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) < 4) {
      const hit = pick(ev);
      if (hit || !measuring) choose(hit);
    }
    down = null;
  });
  renderer.domElement.addEventListener("pointermove", ev => {
    const hit = pick(ev);
    if (!hit) { tip.hidden = true; return; }
    tip.textContent = itemName(hit) + " · " + (hit.kind === "node" ? supportLabel(nodes.get(hit.id)!) : edges.get(hit.id)!.kind);
    tip.hidden = false;
    const rect = canvasWrap.getBoundingClientRect();
    tip.style.left = ev.clientX - rect.left + 14 + "px";
    tip.style.top = ev.clientY - rect.top + 12 + "px";
  });

  // ---------- Loop ----------
  function resize() {
    const w = canvasWrap.clientWidth, h = canvasWrap.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvasWrap);
  const projected = new THREE.Vector3();
  const offsets = [[8, -24], [8, 6], [-8, -24], [-8, 6], [12, -44], [12, 26]];
  /** Greedy placement: priority labels first, then nearer ones; a label that cannot fit is hidden. */
  function placeLabels(w: number, h: number) {
    const placed: [number, number, number, number][] = [];
    const priority = new Set<number>([...measure, ...(selection?.kind === "node" ? [selection.id] : [])]);
    for (const id of priority) chipFor(id);
    const entries = [...chips.entries()].map(([id, entry]) => {
      projected.copy(entry.at).project(camera);
      return { id, entry, x: (projected.x + 1) / 2 * w, y: (1 - projected.y) / 2 * h, z: projected.z };
    }).sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)) || a.z - b.z);
    let shown = 0;
    for (const { id, entry, x, y, z } of entries) {
      const { chip } = entry;
      const wanted = labelNodes.has(id) || priority.has(id);
      const hiddenByIsolation = !!isolated && !isolated.has("node" + id);
      chip.classList.toggle("active", priority.has(id));
      if (!wanted || hiddenByIsolation || z >= 1 || x < -20 || y < -20 || x > w + 20 || y > h + 20 || shown >= MAX_LABELS) {
        chip.hidden = true;
        continue;
      }
      chip.hidden = false;
      if (!entry.w) { entry.w = chip.offsetWidth; entry.h = chip.offsetHeight; }
      let spot: [number, number, number, number] | null = null;
      for (const [dx, dy] of offsets) {
        const left = dx < 0 ? x + dx - entry.w : x + dx;
        const rect: [number, number, number, number] = [left, y + dy, left + entry.w, y + dy + entry.h];
        if (placed.every(r => rect[2] + 2 <= r[0] || rect[0] >= r[2] + 2 || rect[3] + 2 <= r[1] || rect[1] >= r[3] + 2)) { spot = rect; break; }
      }
      if (!spot) { chip.hidden = true; chip.dataset.collapsed = "true"; continue; }
      delete chip.dataset.collapsed;
      placed.push(spot);
      shown++;
      chip.style.transform = `translate(${spot[0]}px, ${spot[1]}px)`;
    }
    if (!measureLabel.hidden && measure.length === 2) {
      const a = new THREE.Vector3(...nodes.get(measure[0])!.position), b = new THREE.Vector3(...nodes.get(measure[1])!.position);
      projected.copy(a.add(b).multiplyScalar(0.5)).project(camera);
      measureLabel.style.transform = `translate(${(projected.x + 1) / 2 * w - measureLabel.offsetWidth / 2}px, ${(1 - projected.y) / 2 * h - 30}px)`;
    }
  }
  function frame() {
    controls.update();
    renderer.render(scene, camera);
    placeLabels(canvasWrap.clientWidth, canvasWrap.clientHeight);
    requestAnimationFrame(frame);
  }
  resize();
  view([1, -1, 0.8]);
  updateCase();
  renderSelection();
  renderComments();
  paint();
  document.body.dataset.ready = "true";
  frame();
}

openReview().catch(error => {
  const notice = el("main", "");
  notice.setAttribute("role", "alert");
  notice.style.cssText = "max-width:36rem;margin:10vh auto;padding:2rem;font:16px/1.5 system-ui;color:#203446;border-top:4px solid #a35c16";
  notice.append(el("h1", "", "Offline review unavailable"),
    el("p", "", error instanceof Error ? error.message : "Request a fresh export from the solved project."));
  document.body.replaceChildren(notice);
});

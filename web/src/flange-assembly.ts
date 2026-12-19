import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { jointModel, parts, type Part, type View } from "./flange-model.ts";
import { jointProfile } from "./flange-profile.ts";
import { state, type Reading, type Site } from "./flange-data.ts";

// Local solver axes, +X right in the section preset. Arc follows the right-hand
// rule around [0, My, Mz]. Arrow lengths are symbolic, not a shared load scale.
export function loadSymbols(load: Reading, reach: number, radius: number) {
  const group = new T.Group();
  const axial = new T.MeshBasicMaterial({ color: 0x44f5de, depthTest: false, toneMapped: false });
  const moment = new T.MeshBasicMaterial({ color: 0xffb752, depthTest: false, toneMapped: false });
  function arrow(points: T.Vector3[], mat: T.Material) {
    const end = points.at(-1)!;
    const direction = end.clone().sub(points.at(-2)!).normalize();
    const path = new T.CatmullRomCurve3(points);
    group.add(new T.Mesh(new T.TubeGeometry(path, points.length * 2, 0.015, 10, false), mat));
    const cone = new T.Mesh(new T.ConeGeometry(0.062, 0.15, 24), mat);
    cone.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), direction);
    cone.position.copy(end).addScaledVector(direction, 0.06);
    group.add(cone);
  }
  if (load.axialKn !== 0)
    for (const sign of [-1, 1]) {
      const dist = load.axialKn > 0 ? [0.04, 0.22, 0.4] : [0.52, 0.34, 0.16];
      arrow(
        dist.map((x) => new T.Vector3(sign * (reach + x), 0, 0)),
        axial,
      );
    }
  if (load.bendingKnm && load.localBendingKnm) {
    const axis = new T.Vector3(0, ...load.localBendingKnm).normalize();
    const origin = new T.Vector3(-reach + 0.08, 0, 0);
    const r = radius + 0.21;
    const arc = Array.from({ length: 41 }, (_, i) =>
      new T.Vector3(-r, 0, 0).applyAxisAngle(axis, -1.55 + (3.1 * i) / 40).add(origin),
    );
    arrow(arc, moment);
  }
  for (const obj of group.children) obj.renderOrder = 10;
  return {
    group,
    dispose() {
      for (const child of group.children) if (child instanceof T.Mesh) child.geometry.dispose();
      axial.dispose();
      moment.dispose();
    },
  };
}

export function assembly(host: HTMLElement) {
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-3, 3, 1.65, -1.65, 0.1, 50);
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.025);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.48;
  pmrem.dispose();
  room.dispose();
  const light = new T.DirectionalLight(0xfff4e5, 2.15);
  light.position.set(4, 6, 3);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, { left: -2.6, right: 2.6, top: 2.6, bottom: -2.6, near: 1, far: 15 });
  light.shadow.normalBias = 0.003;
  light.shadow.bias = -0.00015;
  const rim = new T.DirectionalLight(0xb9dfff, 2.5);
  rim.position.set(-2, 2, -4);
  scene.add(light, rim);

  const parent = host.parentElement!;
  const dialog = document.createElement("dialog");
  dialog.className = "fj-modal";
  dialog.setAttribute("aria-label", "Joint inspection");
  parent.append(dialog);
  host.innerHTML = `
    <div class="fj-toolbar">
      <div class="fj-modes" role="group" aria-label="Joint view">
        <button data-joint-view="assembled">Assembled</button>
        <button data-joint-view="exploded">Exploded</button>
        <button data-joint-view="section">Section</button>
      </div>
      <button class="fj-enlarge" aria-label="Expand joint">⛶</button>
    </div>
    <div class="fj-assembly">
      <svg class="fj-axes" viewBox="-56 -56 112 112" aria-label="Local member axes"></svg>
      <svg class="fj-dimensions" aria-label="Reference dimensions"></svg>
      <div class="fj-identity"><b></b><span></span></div>
      <div class="fj-camera"><button title="Zoom out" aria-label="Joint zoom out">−</button><button title="Reset view">Fit</button><button title="Zoom in" aria-label="Joint zoom in">+</button></div>
      <div class="fj-hint">Drag to orbit · Select a part</div>
    </div>
    <div class="fj-inspection">
      <div class="fj-profile"></div>
      <div class="fj-components"></div>
      <div class="fj-readout" aria-live="polite"></div>
      <div class="fj-forces"><button>Peak loads</button><div></div><span>Axial</span><span>Bending</span></div>
      <div class="fj-disclaimer">Illustration only · Bore, welds, gasket and fastener details are schematic. Verify supplier dimensions before use.</div>
    </div>`;
  const get = <E extends Element = HTMLElement>(s: string) => host.querySelector<E>(s)!;
  const stage = get(".fj-assembly");
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-label", "Weld-neck joint illustration. Drag to rotate and click to inspect.");
  stage.append(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minZoom = 0.5;
  controls.maxZoom = 5;
  const axes = get<SVGSVGElement>(".fj-axes");
  function drawAxes() {
    const inverse = camera.quaternion.clone().invert();
    const labels: { x: number; y: number }[] = [];
    // Project the three unit directions with the same rotation as the joint.
    // A dot or cross marks an axis pointing straight toward or away from us.
    axes.innerHTML = ["X", "Y", "Z"]
      .map((name, i) => {
        const v = new T.Vector3().setComponent(i, 1).applyQuaternion(inverse);
        const x = v.x * 29,
          y = -v.y * 29;
        const length = Math.hypot(x, y);
        const endOn = length < 5;
        let tx = endOn ? -15 : x + (15 * x) / length,
          ty = endOn ? 14 : y + (15 * y) / length;
        if (labels.some((l) => Math.abs(l.x - tx) < 18 && Math.abs(l.y - ty) < 13)) {
          if (Math.abs(tx) > Math.abs(ty)) ty += ty > 0 ? 14 : -14;
          else tx += tx > 0 ? 19 : -19;
        }
        labels.push({ x: tx, y: ty });
        const symbol = endOn
          ? '<circle r="5" fill="#102332" stroke="currentColor"/>' +
            (v.z > 0 ? '<circle r="2"/>' : '<path d="M-3 -3L3 3M3 -3L-3 3" stroke="currentColor"/>')
          : `<line x2="${x}" y2="${y}" stroke="currentColor" stroke-width="2"/><circle cx="${x}" cy="${y}" r="3"/>`;
        return `<g color="${["#ff9b91", "#79ecd9", "#99caff"][i]}">${symbol}<text x="${tx}" y="${ty + 4}">+${name}</text></g>`;
      })
      .join("");
  }
  // Coalesce a rebuild, fit and selection into a single frame.
  let frame = 0;
  const render = () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        renderer.render(scene, camera);
        dimensionSection();
        drawAxes();
      });
  };
  let model: ReturnType<typeof jointModel> | undefined;
  let loads: ReturnType<typeof loadSymbols> | undefined;
  let site: Site, reading: Reading | undefined, g: number | undefined;
  let profile = jointProfile(0, "");
  let view: View = "exploded";
  let highlight: Part | undefined;
  let vectors = false;
  // In the front-on section the model origin is at screen centre and its
  // normalized OD is 2. Hide the dimensions as soon as the plane is tilted.
  const dimensions = get<SVGSVGElement>(".fj-dimensions");
  function dimensionSection() {
    dimensions.replaceChildren();
    if (
      !dialog.open ||
      !model ||
      view !== "section" ||
      !profile.reference ||
      vectors ||
      Math.hypot(camera.position.x, camera.position.y) > 0.002 ||
      camera.position.z < 0
    )
      return;
    const cx = stage.clientWidth / 2,
      cy = stage.clientHeight / 2;
    const r = (cy * camera.zoom) / camera.top;
    const top = cy - r,
      bottom = cy + r,
      x = cx - model.reach * r - 44;
    if (top < 52 || x < 35) return;
    const left = cx - model.back * r,
      a = cx + model.front * r,
      b = cx + model.back * r;
    const y = top - 24;
    // All values are numbers from the local profile and camera.
    dimensions.innerHTML = `
      <path opacity=".5" stroke-dasharray="20 4 3 4" d="M${x + 24} ${cy} H${2 * cx - x - 24}"/>
      <path opacity=".65" d="M${left - 6} ${top} H${x - 8} M${left - 6} ${bottom} H${x - 8}
        M${a} ${top - 5} V${y - 8} M${b} ${top - 5} V${y - 8}"/>
      <path d="M${x} ${top} V${bottom} M${a} ${y} H${b}"/>
      <path class="tips" d="M${x} ${top} l-3 11 h6 z M${x} ${bottom} l-3 -11 h6 z
        M${a} ${y} l10 -3 v6 z M${b} ${y} l-10 -3 v6 z"/>
      <text transform="translate(${x - 9},${cy}) rotate(-90)">Ø${profile.od} mm</text>
      <text x="${(a + b) / 2}" y="${y - 10}">${profile.thickness} mm</text>`;
  }
  function fit() {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h || !model) return;
    const radius =
      model.reach + (loads?.group.visible ? Math.max(0.64, profile.pipe / profile.od + 0.18) : 0);
    const halfH = Math.max(
      view === "section" ? (dialog.open ? 1.36 : 1.28) : 1.42,
      ((radius + (view === "section" ? 0.13 : 0.68)) * h) / w,
    );
    camera.right = (halfH * w) / h;
    camera.left = -camera.right;
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.updateProjectionMatrix();
    if (
      canvas.width !== Math.floor(w * renderer.getPixelRatio()) ||
      canvas.height !== Math.floor(h * renderer.getPixelRatio())
    )
      renderer.setSize(w, h, false);
    render();
  }
  function reset() {
    camera.zoom = 1;
    if (view === "section") camera.position.set(0.001, 0.001, 8);
    else if (view === "exploded") camera.position.set(4.4, 2.65, 7);
    else camera.position.set(5.6, 3.1, 6);
    controls.update();
    fit();
  }
  function select(part?: Part) {
    highlight = part;
    if (!model) return;
    for (const [key, mat] of Object.entries(model.materials))
      mat.emissive.setHex(key === part ? 0x008687 : 0);
    for (const item of host.querySelectorAll<HTMLElement>("[data-part]"))
      item.setAttribute("aria-pressed", String(item.dataset.part === part));
    const d = profile;
    const info: Record<Part, string> = {
      body: d.reference
        ? `Ø${d.od} mm · Plate ${d.thickness} mm · Length ${d.length} mm`
        : "Tapered hub and drilled plate",
      face: d.reference ? `Raised face Ø${d.face} mm` : "Machined sealing surface",
      seal: g
        ? `G ${g} mm · ${!model.showG ? "G not shown to scale" : view === "exploded" ? "Teal reaction circle" : "Explode to see reaction circle"}`
        : "Reaction diameter G unassigned",
      stud: d.reference ? `${d.count} holes Ø${d.hole} mm · PCD ${d.circle} mm` : "Illustrative stud pattern",
      washer: "Illustrative seating washers",
      nut: "Paired nuts on each stud",
      weld: "Circumferential weld at each neck",
      pipe: d.reference
        ? `Pipe OD ${d.pipe.toFixed(1)} mm · Illustrative bore`
        : "Nominal pipe, illustrative bore",
    };
    const read = get(".fj-readout");
    read.textContent = part ? parts[part] + " · " + info[part] : "";
    get(".fj-hint").textContent = part
      ? parts[part] + " · Click again to clear"
      : "Drag to orbit · Select a part";
    render();
  }
  for (const [key, title] of Object.entries(parts)) {
    const btn = document.createElement("button");
    btn.dataset.part = key;
    btn.textContent = title;
    btn.onclick = () => select(highlight === key ? undefined : (key as Part));
    get(".fj-components").append(btn);
  }
  const loadButton = get<HTMLButtonElement>(".fj-forces button");
  function syncLoads() {
    if (loads) {
      scene.remove(loads.group);
      loads.dispose();
      loads = undefined;
    }
    const available = reading && reading.localBendingKnm && model;
    get(".fj-forces").hidden = !available;
    if (available && reading && model) {
      loads = loadSymbols(reading, model.reach, profile.pipe / profile.od);
      scene.add(loads.group);
      const [my, mz] = reading.localBendingKnm!;
      get(".fj-forces div").textContent =
        `${state(reading)} · Local axes\nN  ${reading.axialKn.toFixed(2)} kN\nMy  ${my.toFixed(2)}  ·  Mz  ${mz.toFixed(2)} kN·m\nMoments on −X face · Sense only`;
    } else vectors = false;
    if (loads) loads.group.visible = vectors;
    loadButton.setAttribute("aria-pressed", String(vectors));
    host.classList.toggle("fj-vectors", vectors);
    fit();
  }
  loadButton.onclick = () => {
    vectors = !vectors;
    syncLoads();
  };
  function rebuild() {
    if (model) {
      scene.remove(model.group);
      model.dispose();
    }
    model = jointModel(profile, view, g);
    scene.add(model.group);
    renderer.shadowMap.needsUpdate = true;
    for (const btn of host.querySelectorAll<HTMLElement>(".fj-modes button"))
      btn.setAttribute("aria-pressed", String(view === btn.dataset.jointView));
    syncLoads();
    select(highlight);
  }
  for (const btn of host.querySelectorAll<HTMLButtonElement>(".fj-modes button")) {
    btn.onclick = () => {
      view = btn.dataset.jointView as View;
      rebuild();
      reset();
    };
  }
  function update(next: Site, cls: string, diameter: number, peak?: Reading) {
    const sameSite = site === next;
    const newG = Number.isFinite(diameter) && diameter > 0 ? diameter : undefined;
    const changed = !sameSite || profile.rating !== cls.replace(/^class/, "") || g !== newG;
    if (!changed && reading === peak) return;
    site = next;
    g = newG;
    reading = peak;
    if (!sameSite) {
      highlight = undefined;
      vectors = false;
    }
    profile = jointProfile(site.dn, cls, site.schematic);
    const d = profile;
    get(".fj-identity b").textContent = `DN ${site.dn}${d.rating ? "  /  CL " + d.rating : ""}`;
    get(".fj-identity span").textContent = `E${site.edgeId} · N${site.nodeId}`;
    get(".fj-profile").textContent = d.reference
      ? `WN reference · Ø${d.od} mm · ${d.count} holes · PCD ${d.circle} mm`
      : "Schematic WN · No reference dimensions";
    if (changed) rebuild();
    else syncLoads();
    if (!sameSite) reset();
  }
  const expand = get<HTMLButtonElement>(".fj-enlarge");
  function expanded(on: boolean) {
    expand.textContent = on ? "×" : "⛶";
    expand.setAttribute("aria-label", on ? "Close joint inspection" : "Expand joint");
    controls.enableZoom = on;
    fit();
  }
  expand.onclick = () => {
    if (dialog.open) dialog.close();
    else {
      dialog.append(host);
      dialog.showModal();
      expanded(true);
    }
  };
  dialog.onclose = () => {
    parent.prepend(host);
    expanded(false);
    expand.focus({ preventScroll: true });
  };
  const [minus, home, plus] = host.querySelectorAll<HTMLButtonElement>(".fj-camera button");
  home.onclick = reset;
  function zoom(f: number) {
    camera.zoom = T.MathUtils.clamp(camera.zoom * f, 0.5, 5);
    camera.updateProjectionMatrix();
    render();
  }
  plus.onclick = () => zoom(1.22);
  minus.onclick = () => zoom(1 / 1.22);
  const ray = new T.Raycaster();
  let start: T.Vector2 | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    start = e.isPrimary && e.button === 0 ? new T.Vector2(e.clientX, e.clientY) : undefined;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (start && start.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 4) start = undefined;
  });
  canvas.addEventListener("pointercancel", () => {
    start = undefined;
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!start || !model) return;
    start = undefined;
    const b = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new T.Vector2((2 * (e.clientX - b.left)) / b.width - 1, 1 - (2 * (e.clientY - b.top)) / b.height),
      camera,
    );
    const part = ray.intersectObject(model.group)[0]?.object.userData.part;
    select(part === highlight ? undefined : part);
  });
  controls.addEventListener("change", render);
  const resize = new ResizeObserver(fit);
  resize.observe(stage);
  return {
    update,
    dispose() {
      dialog.onclose = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      model?.dispose();
      loads?.dispose();
      env.dispose();
      light.shadow.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}

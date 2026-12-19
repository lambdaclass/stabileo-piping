import * as THREE from "three";
import type { SelectionTarget } from "./types.ts";
import "./four-views.css";

const views = [
  ["iso", "Isometric", "XYZ", 1, -1, 1],
  ["top", "Plan", "XY", 0, 0, 1],
  ["front", "Front", "XZ", 0, -1, 0],
  ["right", "Side", "YZ", 1, 0, 0],
] as const;
type Pick = { target: NonNullable<SelectionTarget>; point: THREE.Vector3 };
interface Options {
  name: string;
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  points: THREE.Vector3[];
  omit: THREE.Object3D[];
  pick: (ndc: THREE.Vector2, camera: THREE.Camera) => Pick | null;
  restore: () => void;
  open: (preset: typeof views[number][0]) => void;
}

// Four independent projections share one world-space target and one scale.
// Redraw on interaction only. No extra WebGL contexts or copies of model meshes.
export function fourViews({ name, scene, renderer, points, omit, pick, restore, open }: Options) {
  const dialog = document.createElement("dialog");
  dialog.className = "four-views";
  dialog.setAttribute("aria-label", "Four linked views");
  dialog.innerHTML = `
    <header><strong></strong><span>Linked views</span>
      <button data-out aria-label="Zoom out">−</button><output></output><button data-in aria-label="Zoom in">+</button>
      <button data-fit>Fit all</button><button data-save>Save PNG</button><button data-close>Close</button>
    </header>
    <div class="quad-grid"></div>
    <footer><b role="status"></b><span>Drag to pan · Scroll to zoom · Select a part to centre all views</span></footer>`;
  dialog.querySelector("strong")!.textContent = name;
  const status = dialog.querySelector("footer b")!;
  const grid = dialog.querySelector(".quad-grid")!;
  const box = new THREE.Box3().setFromPoints(points);
  const origin = box.getCenter(new THREE.Vector3());
  const center = origin.clone();
  const span = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
  let magnification = 1;
  let selection: Pick | null = null;
  let pending = 0;
  const panes = views.map(([preset, label, axes, x, y, z]) => {
    const pane = document.createElement("section");
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", label + " projection");
    const ctx = canvas.getContext("2d")!;
    const expand = document.createElement("button");
    expand.textContent = label + "  ·  " + axes + "  ↗";
    expand.title = "Open " + label.toLowerCase() + " in the main viewer";
    expand.onclick = () => { dialog.close(); open(preset); };
    pane.append(canvas, expand);
    grid.append(pane);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .0001, 5 * span);
    const dir = new THREE.Vector3(x, y, z).normalize();
    camera.up.set(0, preset === "top" ? 1 : 0, preset === "top" ? 0 : 1);
    camera.position.copy(dir);
    camera.lookAt(0, 0, 0);
    const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
    let halfX = 0, halfY = 0;
    const d = new THREE.Vector3();
    for (const p of points) {
      d.subVectors(p, origin);
      halfX = Math.max(halfX, Math.abs(d.dot(right)));
      halfY = Math.max(halfY, Math.abs(d.dot(up)));
    }
    let drag: { x: number; y: number; start: THREE.Vector3; moved: boolean } | undefined;
    canvas.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, start: center.clone(), moved: false };
    };
    function pan(e: PointerEvent) {
      if (!drag || !e.isPrimary) return false;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return false;
      drag.moved = true;
      const scale = camera.top * 2 / canvas.clientHeight;
      center.copy(drag.start).addScaledVector(right, -dx*scale).addScaledVector(up, dy*scale);
      center.clamp(box.min, box.max);
      schedule();
      return true;
    }
    canvas.onpointermove = pan;
    canvas.onlostpointercapture = () => { drag = undefined; };
    canvas.onpointerup = e => {
      if (!drag || !e.isPrimary) return;
      if (!pan(e)) {
        const r = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(2*(e.clientX-r.left)/r.width-1, 1-2*(e.clientY-r.top)/r.height);
        selection = pick(ndc, camera);
        if (selection) center.copy(selection.point);
        schedule();
      }
      drag = undefined;
    };
    canvas.onwheel = e => { e.preventDefault(); zoom(Math.sign(-e.deltaY)); };
    return { label, axes, camera, dir, canvas, ctx, halfX, halfY };
  });

  function draw() {
    pending = 0;
    if (!dialog.open) return;
    const gl = renderer.domElement;
    const panel = panes[0].canvas;
    const aspect = panel.clientWidth / Math.max(panel.clientHeight, 1);
    if (!aspect) return;
    const w = Math.max(1, Math.floor(Math.min(gl.width, gl.height*aspect)));
    const h = Math.max(1, Math.floor(w/aspect));
    const extent = Math.max(.05, ...panes.map(p => Math.max(p.halfX/aspect, p.halfY))) * 1.19 / magnification;
    const ratio = renderer.getPixelRatio();
    const previous = renderer.getViewport(new THREE.Vector4());
    const visible = omit.map(o => o.visible);
    try {
      omit.forEach(o => { o.visible = false; });
      renderer.setViewport(0, 0, w/ratio, h/ratio);
      for (const { camera, dir, canvas, ctx } of panes) {
        camera.position.copy(center).addScaledVector(dir, span*2);
        camera.top = extent;
        camera.bottom = -extent;
        camera.right = extent * aspect;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(gl, 0, gl.height-h, w, h, 0, 0, w, h);
        if (selection) {
          const p = selection.point.clone().project(camera);
          ctx.beginPath();
          ctx.arc((1+p.x)*w/2, (1-p.y)*h/2, 10*w/panel.clientWidth, 0, Math.PI*2);
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 5;
          ctx.stroke();
          ctx.strokeStyle = "#bd4915";
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
      }
    } finally {
      omit.forEach((o,i) => { o.visible = visible[i]; });
      renderer.setViewport(previous);
      restore();
    }
    status.textContent = selection ? selection.target.kind.toUpperCase() + " " + selection.target.id + " · Pick point" : "Common scale";
    dialog.querySelector("output")!.value = magnification.toFixed(2) + "×";
  }
  function schedule() { if (!pending) pending = requestAnimationFrame(draw); }
  function zoom(step: number) {
    magnification = THREE.MathUtils.clamp(magnification * 1.25 ** step, .5, 32);
    schedule();
  }
  const button = (key: string) => dialog.querySelector<HTMLButtonElement>("[data-" + key + "]")!;
  button("in").onclick = () => zoom(1);
  button("out").onclick = () => zoom(-1);
  button("fit").onclick = () => { center.copy(origin); magnification = 1; selection = null; schedule(); };
  button("close").onclick = () => dialog.close();
  button("save").onclick = () => {
    cancelAnimationFrame(pending);
    draw();
    const sheet = document.createElement("canvas");
    const { width, height } = panes[0].canvas;
    sheet.width = 2*width + 3;
    sheet.height = 2*(height+34) + 36;
    const ctx = sheet.getContext("2d")!;
    ctx.fillStyle = "#17334d";
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = "white";
    ctx.font = "bold 16px sans-serif";
    for (const [i, pane] of panes.entries()) {
      const x = i%2*(width+3), y = Math.floor(i/2)*(height+34);
      ctx.fillText(pane.label + " · " + pane.axes, x+12, y+23);
      ctx.drawImage(pane.canvas, x, y+34);
    }
    ctx.fillText(name + "   /   " + status.textContent + "   /   Orthographic geometry", 12, sheet.height-12, sheet.width-24);
    const link = document.createElement("a");
    link.download = "four-views.png";
    link.href = sheet.toDataURL();
    link.click();
  };
  const resize = new ResizeObserver(schedule);
  dialog.onclose = () => {
    resize.disconnect();
    cancelAnimationFrame(pending);
    dialog.remove();
  };
  (document.fullscreenElement ?? document.body).append(dialog);
  dialog.showModal();
  resize.observe(panes[0].canvas);
  draw();
  return dialog;
}

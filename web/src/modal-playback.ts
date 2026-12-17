import * as THREE from "three";
import type { PipingViewer3D } from "./viewer3d.ts";

interface ShapeMesh {
  positionsM: number[][];
  members: [number, number, number][];
  shapes: number[][][];
}

export class ModalPlayback {
  private readonly positions: THREE.BufferAttribute;
  private readonly line: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly amplitude: number;
  private phase = Math.PI / 2;
  private last?: number;
  private readonly mesh: ShapeMesh;
  private readonly mode: number;
  private readonly onClear: () => void;
  paused = false;

  constructor(
    scene: THREE.Scene,
    mesh: ShapeMesh,
    mode: number,
    scale: number,
    onClear: () => void,
  ) {
    this.mesh = mesh;
    this.mode = mode;
    this.onClear = onClear;
    const bounds = new THREE.Box3();
    const point = new THREE.Vector3();
    for (const p of mesh.positionsM) bounds.expandByPoint(point.fromArray(p));
    this.amplitude = bounds.getSize(point).length() * scale;
    const geometry = new THREE.BufferGeometry();
    this.positions = new THREE.BufferAttribute(new Float32Array(6 * mesh.members.length), 3);
    this.positions.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", this.positions);
    this.line = new THREE.LineSegments(
      geometry,
      new THREE.LineBasicMaterial({
        color: 0xff8521,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      }),
    );
    // Keep Float32 offsets small for models in plant survey coordinates.
    bounds.getCenter(this.line.position);
    this.line.frustumCulled = false;
    this.line.renderOrder = 1000;
    scene.add(this.line);
  }

  update(now: number, hidden: Set<number>, isolated: Set<string> | null) {
    if (!this.paused && this.last !== undefined) this.phase += ((now - this.last) * Math.PI) / 1000;
    this.last = now;
    const factor = this.amplitude * Math.sin(this.phase);
    const vectors = this.mesh.shapes[this.mode];
    const origin = this.line.position;
    let count = 0;
    for (const member of this.mesh.members) {
      const id = member[0];
      if (hidden.has(id) || (isolated && !isolated.has("edge:" + id))) continue;
      for (let j = 1; j <= 2; j++) {
        const i = member[j],
          p = this.mesh.positionsM[i],
          v = vectors[i];
        this.positions.setXYZ(count++, p[0] - origin.x + factor * v[0], p[1] - origin.y + factor * v[1], p[2] - origin.z + factor * v[2]);
      }
    }
    this.line.geometry.setDrawRange(0, count);
    this.positions.needsUpdate = true;
  }

  dispose() {
    this.line.removeFromParent();
    this.line.geometry.dispose();
    this.line.material.dispose();
    this.onClear();
  }
}

export function modalControls(out: HTMLElement, raw: unknown, viewer: PipingViewer3D) {
  const { shapeMesh: mesh, modes } = raw as { shapeMesh?: ShapeMesh; modes: { frequencyHz: number }[] };
  if (!mesh?.shapes.length) return;
  const bar = document.createElement("div");
  bar.className = "review-controls mode-playback";
  const mode = document.createElement("select");
  mode.setAttribute("aria-label", "Mode shape");
  mesh.shapes.forEach((shape, i) => {
    const option = new Option("Mode " + (i + 1) + " · " + modes[i].frequencyHz.toFixed(3) + " Hz", String(i));
    option.disabled = !shape.some((v) => v.some((x) => x !== 0));
    if (option.disabled) option.text += " · no translation";
    mode.add(option);
  });
  mode.selectedIndex = Array.from(mode.options).findIndex((o) => !o.disabled);
  const scale = document.createElement("select");
  scale.setAttribute("aria-label", "Peak animation scale");
  for (const n of [1, 2, 5, 10]) scale.add(new Option(n + "% of model diagonal", String(n / 100)));
  scale.value = "0.05";
  const play = document.createElement("button"),
    clear = document.createElement("button");
  play.className = "btn btn-primary";
  clear.className = "btn";
  play.type = clear.type = "button";
  play.disabled = mode.selectedIndex < 0;
  clear.textContent = "Clear shape";
  let active: ModalPlayback | undefined;
  const reset = () => {
    active = undefined;
    clear.disabled = true;
    play.textContent = "Play shape";
  };
  reset();
  const start = () => {
    active = viewer.playMode(
      (scene) => new ModalPlayback(scene, mesh, mode.selectedIndex, Number(scale.value), reset),
    );
    play.textContent = "Pause";
    clear.disabled = false;
  };
  play.onclick = () => {
    if (!active) return start();
    active.paused = !active.paused;
    play.textContent = active.paused ? "Resume" : "Pause";
  };
  mode.onchange = scale.onchange = () => {
    if (active) start();
  };
  clear.onclick = () => viewer.clearMode();
  const text = document.createElement("small");
  text.textContent = "Normalized translation · 2 s visual cycle · exaggerated amplitude";
  bar.append(mode, scale, play, clear, text);
  out.prepend(bar);
}

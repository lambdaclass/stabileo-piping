import { Vector3, type Camera } from "three";
import type { PipingNode } from "./types.ts";

/** Measurements always use undeformed input coordinates, including theoretical bend intersections. */
export class NodeMeasure {
  private visiblePoint: (point: Vector3,id:number) => boolean = () => true;
  setVisibility(test:(point:Vector3,id:number)=>boolean) {
    this.visiblePoint=test;
    this.picked=this.picked.filter(id=>test(this.points.get(id)!,id));
    this.selects.forEach(s=>s.replaceChildren());
    if(this.active) this.update();
  }
  private readonly layer = document.createElement("canvas");
  private readonly panel = document.getElementById("measure-panel")!;
  private readonly toggle = document.getElementById("btn-measure")!;
  private readonly output = document.getElementById("measure-output")!;
  private readonly selects = [...this.panel.querySelectorAll("select")];
  private points = new Map<number, Vector3>();
  private picked: number[] = [];
  private format: (m: number) => string = m => `${m.toFixed(3)} m`;
  private readonly projected = new Vector3();
  private dirty = true;
  private summary = "";

  constructor(stage: HTMLElement) {
    this.layer.className = "measure-overlay";
    this.layer.hidden = true;
    stage.appendChild(this.layer);
    this.toggle.onclick = () => this.setActive(!this.active);
    document.getElementById("measure-close")!.onclick = () => this.setActive(false);
    document.getElementById("measure-clear")!.onclick = () => this.clear();
    this.selects.forEach((select, i) => {
      select.onchange = () => {
        if (!select.value) this.picked.length = i;
        else this.picked[i] = Number(select.value);
        this.update();
      };
    });
  }

  get active(): boolean { return !this.panel.hidden; }
  get caption(): string { return this.active ? this.summary : ""; }

  setActive(active: boolean): void {
    this.panel.hidden = this.layer.hidden = !active;
    this.toggle.setAttribute("aria-pressed", String(active));
    this.clear();
  }

  setNodes(nodes: PipingNode[], sameModel: boolean): void {
    this.points = new Map(nodes.map(n => [n.id, new Vector3(...n.position)]));
    if (!sameModel || this.picked.some(id => !this.points.has(id))) this.picked = [];
    // Populate only when needed: a large import should not build three hidden node lists.
    this.selects.forEach(select => select.replaceChildren());
    if (this.active) this.update();
  }

  setFormatter(format: (m: number) => string): void {
    this.format = format;
    if (this.active) this.update();
  }

  private clear(): void {
    this.picked = [];
    if (this.active) this.update();
  }

  pick(id: number): void {
    if (!this.points.has(id) || !this.visiblePoint(this.points.get(id)!,id)) return;
    if (this.picked.length === 3) this.picked = [];
    if (this.picked.includes(id)) return;
    this.picked.push(id);
    this.update();
  }

  /** Snap to the nearest projected node, preferring the frontmost for coincident projections. */
  nearest(ev: PointerEvent, camera: Camera): number | undefined {
    const rect = this.layer.getBoundingClientRect();
    let best = 14, depth = Infinity, result: number | undefined;
    for (const [id, point] of this.points) {
      if (!this.visiblePoint(point,id)) continue;
      const p = this.projected.copy(point).project(camera);
      if (Math.abs(p.z) > 1) continue;
      const d = Math.hypot((1 + p.x) * rect.width / 2 + rect.left - ev.clientX,
        (1 - p.y) * rect.height / 2 + rect.top - ev.clientY);
      if (d < best - 0.01 || (Math.abs(d - best) < 0.01 && p.z < depth)) {
        result = id; best = d; depth = p.z;
      }
    }
    return result;
  }

  private update(): void {
    this.dirty = true;
    this.selects.forEach((select, i) => {
      if (!select.options.length) {
        const options = document.createDocumentFragment();
        options.append(new Option("—", ""));
        for (const [id,p] of this.points) if(this.visiblePoint(p,id)) options.append(new Option(`N${id}`, String(id)));
        select.append(options);
      }
      select.disabled = i > this.picked.length;
      select.value = String(this.picked[i] ?? "");
      for (const option of select.options) {
        option.disabled = !!option.value && !option.selected && this.picked.includes(Number(option.value));
      }
    });
    const [a, b, c] = this.picked.map(id => this.points.get(id)!);
    this.summary = "";
    if (!a || !b) {
      this.output.textContent = a ? `A: Z ${this.format(a.z)} · Pick B` : "Pick two nodes for distance, a third for the angle at B.";
      return;
    }
    const ab = b.clone().sub(a);
    const parts = [`AB ${this.format(ab.length())}`, `ΔX ${this.format(ab.x)}`, `ΔY ${this.format(ab.y)}`,
      `ΔZ ${this.format(ab.z)}`, `Z at B ${this.format(b.z)}`];
    if (c) {
      const bc = c.clone().sub(b);
      const angle = ab.lengthSq() && bc.lengthSq() ? `${(ab.negate().angleTo(bc) * 180 / Math.PI).toFixed(2)}°` : "undefined";
      parts.push(`BC ${this.format(bc.length())}`, `∠ABC ${angle}`);
    }
    this.summary = `Undeformed · ${this.picked.map(id => `N${id}`).join(" → ")} · ${parts.join(" · ")}`;
    this.output.replaceChildren(...parts.map(text => {
      const el = document.createElement("span");
      el.textContent = text;
      return el;
    }));
  }

  draw(camera: Camera, changed: boolean): void {
    if (!this.active || (!changed && !this.dirty)) return;
    this.dirty = false;
    const w = this.layer.clientWidth, h = this.layer.clientHeight;
    const scale = Math.min(devicePixelRatio || 1, 2);
    if (this.layer.width !== Math.round(w * scale)) this.layer.width = Math.round(w * scale);
    if (this.layer.height !== Math.round(h * scale)) this.layer.height = Math.round(h * scale);
    const ctx = this.layer.getContext("2d")!;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const screen = (v: Vector3,id:number) => {
      const p = this.projected.copy(v).project(camera);
      return { x: (1 + p.x) * w / 2, y: (1 - p.y) * h / 2, visible: this.visiblePoint(v,id) && Math.abs(p.z) <= 1 };
    };
    const ink = "#006579";
    ctx.fillStyle = ink;
    ctx.strokeStyle = "white";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [id,point] of this.points) {
      const p = screen(point,id);
      if (!p.visible) continue;
      ctx.moveTo(p.x + 3, p.y);
      ctx.arc(p.x, p.y, 3, 0, 2 * Math.PI);
    }
    ctx.fill(); ctx.stroke();
    const picked = this.picked.map(id => screen(this.points.get(id)!,id));
    ctx.font = "bold 11px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    picked.forEach((b, i) => {
      const a = picked[i - 1];
      if (!a?.visible || !b.visible) return;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.lineWidth = 4; ctx.strokeStyle = "white"; ctx.stroke();
      ctx.lineWidth = 2; ctx.strokeStyle = ink; ctx.setLineDash([6, 3]); ctx.stroke(); ctx.setLineDash([]);
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      const label = this.format(this.points.get(this.picked[i])!.distanceTo(this.points.get(this.picked[i - 1])!));
      const width = ctx.measureText(label).width + 14;
      if (Math.hypot(b.x - a.x, b.y - a.y) < width + 22) return;
      ctx.fillStyle = ink; ctx.beginPath(); ctx.roundRect(x - width / 2, y - 10, width, 20, 4); ctx.fill();
      ctx.fillStyle = "white"; ctx.fillText(label, x, y);
    });
    picked.forEach((p, i) => {
      if (!p.visible) return;
      ctx.fillStyle = ink; ctx.strokeStyle = "white"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "white"; ctx.fillText("ABC"[i], p.x, p.y);
    });
  }

  capture(ctx: CanvasRenderingContext2D, camera: Camera, width: number, height: number): void {
    if (!this.active || this.picked.length < 2) return;
    this.draw(camera, true);
    ctx.drawImage(this.layer, 0, 0, width, height);
  }

  dispose(): void {
    this.layer.remove();
    this.toggle.onclick = null;
    for (const el of this.panel.querySelectorAll("button")) el.onclick = null;
    for (const select of this.selects) select.onchange = null;
  }
}

import type {
  ColorMode,
  EdgeHydraulicResult,
  ElementStressResult,
  NodeHydraulicResult,
  ObstacleBox,
  PipingBundle,
  PipingEdge,
  PipingNode,
  SelectionTarget,
  Vec3,
} from "./types.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ColorBand {
  label: string;
  color: string;
}

/** Six ASME B31.3 piping stress-ratio bands. */
export const B313_STRESS_BANDS: readonly ColorBand[] = [
  { label: "< 0.25", color: "#3b82f6" },
  { label: "0.25–0.50", color: "#06b6d4" },
  { label: "0.50–0.75", color: "#22c55e" },
  { label: "0.75–0.90", color: "#eab308" },
  { label: "0.90–1.00", color: "#f97316" },
  { label: "> 1.00 FAIL", color: "#ef4444" },
];

export const VELOCITY_BANDS: readonly ColorBand[] = [
  { label: "< 1.0 m/s", color: "#38bdf8" },
  { label: "1.0–2.0", color: "#22c55e" },
  { label: "2.0–3.0", color: "#84cc16" },
  { label: "3.0–4.5", color: "#f59e0b" },
  { label: "> 4.5 m/s", color: "#ef4444" },
];

export function stressRatioColor(ratio: number): string {
  if (ratio > 1.0) return B313_STRESS_BANDS[5].color;
  if (ratio >= 0.9) return B313_STRESS_BANDS[4].color;
  if (ratio >= 0.75) return B313_STRESS_BANDS[3].color;
  if (ratio >= 0.5) return B313_STRESS_BANDS[2].color;
  if (ratio >= 0.25) return B313_STRESS_BANDS[1].color;
  return B313_STRESS_BANDS[0].color;
}

export function velocityColor(v: number): string {
  const speed = Math.abs(v);
  if (speed > 4.5) return VELOCITY_BANDS[4].color;
  if (speed >= 3.0) return VELOCITY_BANDS[3].color;
  if (speed >= 2.0) return VELOCITY_BANDS[2].color;
  if (speed >= 1.0) return VELOCITY_BANDS[1].color;
  return VELOCITY_BANDS[0].color;
}

export function headColor(head: number, minHead: number, maxHead: number): string {
  const span = Math.max(maxHead - minHead, 1e-6);
  const t = Math.max(0, Math.min(1, (head - minHead) / span));
  const stops: [number, number, number][] = [
    [37, 99, 235],
    [6, 182, 212],
    [34, 197, 94],
    [245, 158, 11],
  ];
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * f);
  const g = Math.round(a[1] + (b[1] - a[1]) * f);
  const bl = Math.round(a[2] + (b[2] - a[2]) * f);
  return `rgb(${r}, ${g}, ${bl})`;
}

interface Projected {
  x: number;
  y: number;
  depth: number;
}

interface ViewerCallbacks {
  onSelect: (target: SelectionTarget) => void;
}

interface CameraState {
  yaw: number;
  pitch: number;
  zoom: number;
  panX: number;
  panY: number;
}

const DEFAULT_CAMERA: CameraState = {
  yaw: -0.68,
  pitch: 0.48,
  zoom: 1.0,
  panX: 0,
  panY: 0,
};

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function niceGridStep(span: number): number {
  const raw = Math.max(span / 8, 0.5);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  if (norm <= 1.5) return 1 * mag;
  if (norm <= 3.5) return 2 * mag;
  if (norm <= 7.5) return 5 * mag;
  return 10 * mag;
}

export class IsometricPipeViewer {
  private readonly svg: SVGSVGElement;
  private readonly stage: HTMLElement;
  private readonly tooltip: HTMLElement;
  private readonly callbacks: ViewerCallbacks;

  private bundle: PipingBundle | null = null;
  private mode: ColorMode = "stress";
  private selection: SelectionTarget = null;
  private camera: CameraState = { ...DEFAULT_CAMERA };

  private center: Vec3 = [0, 0, 0];
  private scale = 30;
  private minZ = 0;
  private spanXY = 20;

  private dragging = false;
  private dragMode: "orbit" | "pan" = "orbit";
  private lastPointer = { x: 0, y: 0 };
  private dragDistance = 0;

  constructor(
    svg: SVGSVGElement,
    stage: HTMLElement,
    tooltip: HTMLElement,
    callbacks: ViewerCallbacks,
  ) {
    this.svg = svg;
    this.stage = stage;
    this.tooltip = tooltip;
    this.callbacks = callbacks;
    this.bindInteractions();
  }

  public setBundle(bundle: PipingBundle, preserveCamera = false): void {
    this.bundle = bundle;
    if (!preserveCamera) {
      this.computeBounds();
      this.resetView();
    } else {
      this.render();
    }
  }

  public setColorMode(mode: ColorMode): void {
    this.mode = mode;
    this.render();
  }

  public setSelection(target: SelectionTarget): void {
    this.selection = target;
    this.render();
  }

  public fitAndResetView(): void {
    this.computeBounds();
    this.resetView();
  }

  public resetView(): void {
    this.camera = { ...DEFAULT_CAMERA };
    this.render();
  }

  public getHeadRange(): [number, number] {
    if (!this.bundle || this.bundle.evaluation.hydraulics.nodes.length === 0) {
      return [0, 100];
    }
    let minH = Infinity;
    let maxH = -Infinity;
    for (const n of this.bundle.evaluation.hydraulics.nodes) {
      if (n.totalHeadM < minH) minH = n.totalHeadM;
      if (n.totalHeadM > maxH) maxH = n.totalHeadM;
    }
    if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return [0, 100];
    return [minH, maxH];
  }

  private computeBounds(): void {
    if (!this.bundle) return;
    let minX = Infinity,
      maxX = -Infinity;
    let minY = Infinity,
      maxY = -Infinity;
    let minZ = Infinity,
      maxZ = -Infinity;

    const extend = (p: Vec3) => {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    };

    for (const n of this.bundle.network.nodes) extend(n.position);
    for (const o of this.bundle.network.obstacles) {
      extend(o.min);
      extend(o.max);
    }

    if (!Number.isFinite(minX)) {
      this.center = [0, 0, 0];
      this.scale = 30;
      this.minZ = 0;
      this.spanXY = 20;
      return;
    }

    this.center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    this.minZ = Math.min(minZ, 0);
    this.spanXY = Math.max(maxX - minX, maxY - minY, 6);
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    this.scale = diag > 1e-6 ? 540 / diag : 36;
  }

  private project(p: Vec3): Projected {
    const cx = p[0] - this.center[0];
    const cy = p[1] - this.center[1];
    const cz = p[2] - this.center[2];

    const cosY = Math.cos(this.camera.yaw);
    const sinY = Math.sin(this.camera.yaw);
    const cosP = Math.cos(this.camera.pitch);
    const sinP = Math.sin(this.camera.pitch);

    const rx = cx * cosY - cy * sinY;
    const ry = cx * sinY + cy * cosY;
    const rz = cz;

    const screenX = rx;
    const screenY = -(ry * sinP + rz * cosP);
    const depth = ry * cosP - rz * sinP;

    const s = this.scale * this.camera.zoom;
    return {
      x: 480 + this.camera.panX + screenX * s,
      y: 345 + this.camera.panY + screenY * s,
      depth,
    };
  }

  private bindInteractions(): void {
    this.stage.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 && ev.button !== 1) return;
      this.dragging = true;
      this.dragMode = ev.shiftKey || ev.button === 1 ? "pan" : "orbit";
      this.dragDistance = 0;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.stage.classList.add("dragging");
      this.stage.setPointerCapture(ev.pointerId);
    });

    this.stage.addEventListener("pointermove", (ev) => {
      if (!this.dragging) return;
      const dx = ev.clientX - this.lastPointer.x;
      const dy = ev.clientY - this.lastPointer.y;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.dragDistance += Math.hypot(dx, dy);

      if (this.dragMode === "pan") {
        this.camera.panX += dx;
        this.camera.panY += dy;
      } else {
        this.camera.yaw += dx * 0.0085;
        this.camera.pitch = Math.max(-1.35, Math.min(1.45, this.camera.pitch + dy * 0.0085));
      }
      this.render();
    });

    const endDrag = (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.stage.classList.remove("dragging");
      if (this.stage.hasPointerCapture(ev.pointerId)) {
        this.stage.releasePointerCapture(ev.pointerId);
      }
    };

    this.stage.addEventListener("pointerup", endDrag);
    this.stage.addEventListener("pointercancel", endDrag);

    this.svg.addEventListener("click", (ev) => {
      if (this.dragDistance > 4) return;
      if (ev.target === this.svg) {
        this.callbacks.onSelect(null);
      }
    });

    this.stage.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
        this.camera.zoom = Math.max(0.25, Math.min(6.0, this.camera.zoom * factor));
        this.render();
      },
      { passive: false },
    );
  }

  private showTooltip(ev: MouseEvent, title: string, rows: [string, string][]): void {
    const rect = this.stage.getBoundingClientRect();
    const x = Math.min(rect.width - 250, Math.max(12, ev.clientX - rect.left + 14));
    const y = Math.min(rect.height - 150, Math.max(12, ev.clientY - rect.top + 14));
    this.tooltip.style.left = `${x}px`;
    this.tooltip.style.top = `${y}px`;
    this.tooltip.innerHTML =
      `<div class="tt-title">${escapeHtml(title)}</div>` +
      rows
        .map(
          ([k, v]) =>
            `<div class="tt-row"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`,
        )
        .join("");
    this.tooltip.hidden = false;
  }

  private hideTooltip(): void {
    this.tooltip.hidden = true;
  }

  public render(): void {
    this.svg.innerHTML = "";
    if (!this.bundle) return;

    const { network, evaluation } = this.bundle;
    const nodeMap = new Map<number, PipingNode>(network.nodes.map((n) => [n.id, n]));
    const hydNodeMap = new Map<number, NodeHydraulicResult>(
      evaluation.hydraulics.nodes.map((n) => [n.nodeId, n]),
    );
    const hydEdgeMap = new Map<number, EdgeHydraulicResult>(
      evaluation.hydraulics.edges.map((e) => [e.edgeId, e]),
    );
    const stressMap = new Map<number, ElementStressResult>(
      evaluation.stress.elements.map((s) => [s.edgeId, s]),
    );
    const collidingIds = new Set<number>(evaluation.clearance.collidingEdges.map(([id]) => id));
    const [minHead, maxHead] = this.getHeadRange();
    const compactLabels = network.nodes.length > 24;

    this.renderGroundGrid();

    interface Drawable {
      depth: number;
      draw: () => SVGElement;
    }
    const drawables: Drawable[] = [];

    for (const obs of network.obstacles) {
      const center: Vec3 = [
        (obs.min[0] + obs.max[0]) / 2,
        (obs.min[1] + obs.max[1]) / 2,
        (obs.min[2] + obs.max[2]) / 2,
      ];
      const cp = this.project(center);
      drawables.push({
        depth: cp.depth - 0.1,
        draw: () => this.buildObstacleGroup(obs),
      });
    }

    for (const edge of network.edges) {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      const pa = this.project(a.position);
      const pb = this.project(b.position);
      const depth = (pa.depth + pb.depth) / 2;
      const hEdge = hydEdgeMap.get(edge.id);
      const sEdge = stressMap.get(edge.id);
      const hA = hydNodeMap.get(edge.from)?.totalHeadM ?? minHead;
      const hB = hydNodeMap.get(edge.to)?.totalHeadM ?? minHead;
      const midHead = (hA + hB) / 2;

      const color =
        this.mode === "stress"
          ? stressRatioColor(sEdge?.governingRatio ?? 0)
          : this.mode === "velocity"
            ? velocityColor(hEdge?.velocityMS ?? 0)
            : headColor(midHead, minHead, maxHead);

      drawables.push({
        depth,
        draw: () =>
          this.buildEdgeGroup(
            edge,
            pa,
            pb,
            color,
            hEdge,
            sEdge,
            midHead,
            collidingIds.has(edge.id),
          ),
      });
    }

    for (const node of network.nodes) {
      const pn = this.project(node.position);
      const hNode = hydNodeMap.get(node.id);
      drawables.push({
        depth: pn.depth + 0.08,
        draw: () => this.buildNodeGroup(node, pn, hNode, compactLabels),
      });
    }

    drawables.sort((u, v) => v.depth - u.depth);
    const scene = el("g");
    for (const item of drawables) {
      scene.appendChild(item.draw());
    }
    this.svg.appendChild(scene);

    this.renderAxesGizmo();
  }

  private renderGroundGrid(): void {
    const gridGroup = el("g", { opacity: "0.35" });
    const step = niceGridStep(this.spanXY);
    const halfCells = 5;
    const halfSpan = step * halfCells;
    const cx = Math.round(this.center[0] / step) * step;
    const cy = Math.round(this.center[1] / step) * step;

    for (let i = -halfCells; i <= halfCells; i++) {
      const dx = i * step;
      const p1 = this.project([cx + dx, cy - halfSpan, this.minZ]);
      const p2 = this.project([cx + dx, cy + halfSpan, this.minZ]);
      gridGroup.appendChild(
        el("line", {
          x1: p1.x.toFixed(1),
          y1: p1.y.toFixed(1),
          x2: p2.x.toFixed(1),
          y2: p2.y.toFixed(1),
          stroke: "#233247",
          "stroke-width": 1,
        }),
      );
    }
    for (let j = -halfCells; j <= halfCells; j++) {
      const dy = j * step;
      const p1 = this.project([cx - halfSpan, cy + dy, this.minZ]);
      const p2 = this.project([cx + halfSpan, cy + dy, this.minZ]);
      gridGroup.appendChild(
        el("line", {
          x1: p1.x.toFixed(1),
          y1: p1.y.toFixed(1),
          x2: p2.x.toFixed(1),
          y2: p2.y.toFixed(1),
          stroke: "#233247",
          "stroke-width": 1,
        }),
      );
    }
    this.svg.appendChild(gridGroup);
  }

  private buildObstacleGroup(obs: ObstacleBox): SVGGElement {
    const g = el("g", { style: "cursor:pointer" });
    const isSel = this.selection?.kind === "obstacle" && this.selection.id === obs.id;

    const [x0, y0, z0] = obs.min;
    const [x1, y1, z1] = obs.max;
    const corners: Vec3[] = [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ];
    const pts = corners.map((c) => this.project(c));
    const faces: [number, number, number, number][] = [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ];

    const sortedFaces = faces
      .map((f) => ({
        f,
        depth: (pts[f[0]].depth + pts[f[1]].depth + pts[f[2]].depth + pts[f[3]].depth) / 4,
      }))
      .sort((a, b) => b.depth - a.depth);

    for (const { f } of sortedFaces) {
      const points = f.map((i) => `${pts[i].x.toFixed(1)},${pts[i].y.toFixed(1)}`).join(" ");
      g.appendChild(
        el("polygon", {
          points,
          fill: isSel ? "rgba(244, 114, 182, 0.24)" : "rgba(148, 163, 184, 0.13)",
          stroke: isSel ? "#f472b6" : "rgba(148, 163, 184, 0.45)",
          "stroke-width": isSel ? 1.8 : 1,
          "stroke-dasharray": "4 3",
        }),
      );
    }

    const topCenter = this.project([(x0 + x1) / 2, (y0 + y1) / 2, z1 + 0.25]);
    const label = el("text", {
      x: topCenter.x.toFixed(1),
      y: topCenter.y.toFixed(1),
      "text-anchor": "middle",
      fill: isSel ? "#f9a8d4" : "#94a3b8",
      "font-size": 10.5,
      "font-family": "ui-monospace, monospace",
    });
    label.textContent = obs.id;
    g.appendChild(label);

    g.addEventListener("mousemove", (ev) => {
      this.showTooltip(ev, `${obs.id} — ${obs.name}`, [
        ["X range", `${x0.toFixed(1)} .. ${x1.toFixed(1)} m`],
        ["Y range", `${y0.toFixed(1)} .. ${y1.toFixed(1)} m`],
        ["Z range", `${z0.toFixed(1)} .. ${z1.toFixed(1)} m`],
        ["Clearance margin", `${(obs.marginM ?? 0).toFixed(2)} m`],
      ]);
    });
    g.addEventListener("mouseleave", () => this.hideTooltip());
    g.addEventListener("click", (ev) => {
      if (this.dragDistance > 4) return;
      ev.stopPropagation();
      this.callbacks.onSelect({ kind: "obstacle", id: obs.id });
    });

    return g;
  }

  private buildEdgeGroup(
    edge: PipingEdge,
    pa: Projected,
    pb: Projected,
    color: string,
    hEdge: EdgeHydraulicResult | undefined,
    sEdge: ElementStressResult | undefined,
    midHead: number,
    isColliding: boolean,
  ): SVGGElement {
    const g = el("g", { style: "cursor:pointer" });
    const isSel = this.selection?.kind === "edge" && this.selection.id === edge.id;
    const dn = edge.kind.dn;
    const baseWidth = Math.max(4.2, Math.min(11.5, 3 + dn / 45));

    if (isColliding) {
      g.appendChild(
        el("line", {
          x1: pa.x.toFixed(1),
          y1: pa.y.toFixed(1),
          x2: pb.x.toFixed(1),
          y2: pb.y.toFixed(1),
          stroke: "#fb7185",
          "stroke-opacity": 0.75,
          "stroke-width": baseWidth + 8,
          "stroke-dasharray": "6 4",
          "stroke-linecap": "round",
        }),
      );
    }

    if (isSel) {
      g.appendChild(
        el("line", {
          x1: pa.x.toFixed(1),
          y1: pa.y.toFixed(1),
          x2: pb.x.toFixed(1),
          y2: pb.y.toFixed(1),
          stroke: "#ffffff",
          "stroke-opacity": 0.55,
          "stroke-width": baseWidth + 6.5,
          "stroke-linecap": "round",
        }),
      );
    }

    g.appendChild(
      el("line", {
        x1: pa.x.toFixed(1),
        y1: pa.y.toFixed(1),
        x2: pb.x.toFixed(1),
        y2: pb.y.toFixed(1),
        stroke: "#090d14",
        "stroke-width": baseWidth + 2.4,
        "stroke-linecap": "round",
      }),
    );

    g.appendChild(
      el("line", {
        x1: pa.x.toFixed(1),
        y1: pa.y.toFixed(1),
        x2: pb.x.toFixed(1),
        y2: pb.y.toFixed(1),
        stroke: color,
        "stroke-width": baseWidth,
        "stroke-linecap": "round",
      }),
    );

    g.appendChild(
      el("line", {
        x1: pa.x.toFixed(1),
        y1: pa.y.toFixed(1),
        x2: pb.x.toFixed(1),
        y2: pb.y.toFixed(1),
        stroke: "#ffffff",
        "stroke-opacity": 0.25,
        "stroke-width": Math.max(1.2, baseWidth * 0.22),
        "stroke-linecap": "round",
      }),
    );

    const mx = (pa.x + pb.x) / 2;
    const my = (pa.y + pb.y) / 2;
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const len = Math.hypot(dx, dy);

    if (edge.kind.kind === "pipe" && len > 28 && Math.abs(hEdge?.flowM3S ?? 0) > 1e-8) {
      const sign = (hEdge?.flowM3S ?? 1) >= 0 ? 1 : -1;
      const ux = (dx / len) * sign;
      const uy = (dy / len) * sign;
      const px = -uy;
      const py = ux;
      const tipX = mx + ux * 6;
      const tipY = my + uy * 6;
      const tailX = mx - ux * 5;
      const tailY = my - uy * 5;
      g.appendChild(
        el("polygon", {
          points: `${tipX.toFixed(1)},${tipY.toFixed(1)} ${(tailX + px * 4.2).toFixed(1)},${(tailY + py * 4.2).toFixed(1)} ${(tailX - px * 4.2).toFixed(1)},${(tailY - py * 4.2).toFixed(1)}`,
          fill: "#f8fafc",
          stroke: "#0f172a",
          "stroke-width": 0.8,
        }),
      );
    }

    if (edge.kind.kind === "pump") {
      g.appendChild(
        el("circle", {
          cx: mx.toFixed(1),
          cy: my.toFixed(1),
          r: 12,
          fill: "#0f172a",
          stroke: "#38bdf8",
          "stroke-width": 2.4,
        }),
      );
      g.appendChild(
        el("polygon", {
          points: `${(mx - 5).toFixed(1)},${(my - 5).toFixed(1)} ${(mx + 7).toFixed(1)},${my.toFixed(1)} ${(mx - 5).toFixed(1)},${(my + 5).toFixed(1)}`,
          fill: "#38bdf8",
        }),
      );
      const lbl = el("text", {
        x: mx.toFixed(1),
        y: (my - 17).toFixed(1),
        "text-anchor": "middle",
        fill: "#7dd3fc",
        "font-size": 10.5,
        "font-weight": 600,
        "font-family": "ui-monospace, monospace",
      });
      lbl.textContent = edge.name ?? `PUMP ${edge.id}`;
      g.appendChild(lbl);
    }

    if (edge.kind.kind === "valve") {
      const pts = `${(mx - 8).toFixed(1)},${(my - 6).toFixed(1)} ${(mx - 8).toFixed(1)},${(my + 6).toFixed(1)} ${(mx + 8).toFixed(1)},${(my - 6).toFixed(1)} ${(mx + 8).toFixed(1)},${(my + 6).toFixed(1)}`;
      g.appendChild(
        el("polygon", {
          points: pts,
          fill: edge.kind.open === false ? "#ef4444" : "#f59e0b",
          stroke: "#0f172a",
          "stroke-width": 1.3,
        }),
      );
      g.appendChild(
        el("line", {
          x1: mx.toFixed(1),
          y1: my.toFixed(1),
          x2: mx.toFixed(1),
          y2: (my - 12).toFixed(1),
          stroke: "#fbbf24",
          "stroke-width": 1.8,
        }),
      );
      g.appendChild(
        el("line", {
          x1: (mx - 6).toFixed(1),
          y1: (my - 12).toFixed(1),
          x2: (mx + 6).toFixed(1),
          y2: (my - 12).toFixed(1),
          stroke: "#fbbf24",
          "stroke-width": 2,
        }),
      );
    }

    g.appendChild(
      el("line", {
        x1: pa.x.toFixed(1),
        y1: pa.y.toFixed(1),
        x2: pb.x.toFixed(1),
        y2: pb.y.toFixed(1),
        stroke: "transparent",
        "stroke-width": 18,
      }),
    );

    g.addEventListener("mousemove", (ev) => {
      const qM3h = hEdge ? (hEdge.flowM3S * 3600).toFixed(1) : "—";
      const vel = hEdge ? `${hEdge.velocityMS.toFixed(2)} m/s` : "—";
      const dh = hEdge ? `${hEdge.headLossM.toFixed(2)} m` : "—";
      const ratio = sEdge ? `${(sEdge.governingRatio * 100).toFixed(1)}%` : "—";
      const sl = sEdge ? `${sEdge.slMpa.toFixed(1)} MPa` : "—";
      const se = sEdge ? `${sEdge.seMpa.toFixed(1)} MPa` : "—";
      const kSif = sEdge
        ? `k=${sEdge.flexibilityFactorK.toFixed(2)} · i=${sEdge.sifInPlane.toFixed(2)}/${sEdge.sifOutPlane.toFixed(2)}`
        : "—";
      const rows: [string, string][] = [
        ["Size", `DN${edge.kind.dn} Sch ${edge.kind.schedule}`],
        ["Flow / Vel", `${qM3h} m³/h · ${vel}`],
        ["Δh / Mid Head", `${dh} · ${midHead.toFixed(1)} m`],
        ["B31.3 SL / SE", `${sl} / ${se}`],
        ["B31J k / SIF", kSif],
        ["Stress Ratio", ratio],
      ];
      if (isColliding) rows.push(["Clearance", "COLLISION DETECTED"]);
      this.showTooltip(ev, `${edge.name ?? `Edge #${edge.id}`} (${edge.kind.kind.toUpperCase()})`, rows);
    });
    g.addEventListener("mouseleave", () => this.hideTooltip());
    g.addEventListener("click", (ev) => {
      if (this.dragDistance > 4) return;
      ev.stopPropagation();
      this.callbacks.onSelect({ kind: "edge", id: edge.id });
    });

    return g;
  }

  private buildNodeGroup(
    node: PipingNode,
    pn: Projected,
    hNode: NodeHydraulicResult | undefined,
    compactLabels: boolean,
  ): SVGGElement {
    const g = el("g", { style: "cursor:pointer" });
    const isSel = this.selection?.kind === "node" && this.selection.id === node.id;

    this.appendSupportGlyph(g, node, pn);

    if (node.hydraulic.kind === "reservoir" || node.hydraulic.kind === "tank") {
      g.appendChild(
        el("rect", {
          x: (pn.x - 10).toFixed(1),
          y: (pn.y - 12).toFixed(1),
          width: 20,
          height: 24,
          rx: 5,
          fill: "#1e3a5f",
          stroke: isSel ? "#ffffff" : "#38bdf8",
          "stroke-width": isSel ? 2.4 : 1.8,
        }),
      );
      g.appendChild(
        el("line", {
          x1: (pn.x - 9).toFixed(1),
          y1: (pn.y - 2).toFixed(1),
          x2: (pn.x + 9).toFixed(1),
          y2: (pn.y - 2).toFixed(1),
          stroke: "#38bdf8",
          "stroke-width": 1.2,
          "stroke-dasharray": "2 2",
        }),
      );
    } else {
      g.appendChild(
        el("circle", {
          cx: pn.x.toFixed(1),
          cy: pn.y.toFixed(1),
          r: isSel ? 6.5 : 4.5,
          fill: isSel ? "#38bdf8" : "#e2e8f0",
          stroke: "#0f172a",
          "stroke-width": 1.6,
        }),
      );
    }

    const showFullLabel =
      !compactLabels || isSel || node.hydraulic.kind !== "junction" || node.support.kind === "anchor";
    const tag = el("text", {
      x: (pn.x + 9).toFixed(1),
      y: (pn.y - 7).toFixed(1),
      fill: isSel ? "#ffffff" : "#cbd5e1",
      "font-size": compactLabels && !isSel ? 9 : 10,
      "font-weight": isSel ? 700 : 500,
      "font-family": "ui-monospace, monospace",
    });
    tag.textContent =
      showFullLabel && node.name ? `N${node.id} ${node.name}` : `N${node.id}`;
    g.appendChild(tag);

    g.addEventListener("mousemove", (ev) => {
      const head = hNode ? `${hNode.totalHeadM.toFixed(2)} m` : "—";
      const press = hNode ? `${(hNode.pressurePa / 1e5).toFixed(2)} bar g` : "—";
      this.showTooltip(ev, `Node N${node.id}${node.name ? ` — ${node.name}` : ""}`, [
        ["Coords", `(${node.position.map((c) => c.toFixed(2)).join(", ")}) m`],
        ["Hydraulic", node.hydraulic.kind],
        ["Support", node.support.kind],
        ["Head / P", `${head} · ${press}`],
      ]);
    });
    g.addEventListener("mouseleave", () => this.hideTooltip());
    g.addEventListener("click", (ev) => {
      if (this.dragDistance > 4) return;
      ev.stopPropagation();
      this.callbacks.onSelect({ kind: "node", id: node.id });
    });

    return g;
  }

  private appendSupportGlyph(g: SVGGElement, node: PipingNode, pn: Projected): void {
    const k = node.support.kind;
    if (k === "free") return;

    if (k === "anchor") {
      g.appendChild(
        el("polygon", {
          points: `${pn.x.toFixed(1)},${(pn.y + 5).toFixed(1)} ${(pn.x - 8).toFixed(1)},${(pn.y + 18).toFixed(1)} ${(pn.x + 8).toFixed(1)},${(pn.y + 18).toFixed(1)}`,
          fill: "#ef4444",
          "fill-opacity": 0.78,
          stroke: "#fca5a5",
          "stroke-width": 1.2,
        }),
      );
    } else if (k === "guide") {
      g.appendChild(
        el("path", {
          d: `M ${(pn.x - 9).toFixed(1)} ${(pn.y + 7).toFixed(1)} L ${(pn.x - 9).toFixed(1)} ${(pn.y + 15).toFixed(1)} L ${(pn.x + 9).toFixed(1)} ${(pn.y + 15).toFixed(1)} L ${(pn.x + 9).toFixed(1)} ${(pn.y + 7).toFixed(1)}`,
          fill: "none",
          stroke: "#f59e0b",
          "stroke-width": 2,
        }),
      );
    } else if (k === "rest") {
      g.appendChild(
        el("line", {
          x1: (pn.x - 9).toFixed(1),
          y1: (pn.y + 11).toFixed(1),
          x2: (pn.x + 9).toFixed(1),
          y2: (pn.y + 11).toFixed(1),
          stroke: "#38bdf8",
          "stroke-width": 2.2,
        }),
      );
    } else if (k === "spring") {
      g.appendChild(
        el("path", {
          d: `M ${pn.x.toFixed(1)} ${(pn.y + 5).toFixed(1)} l -4 3 l 8 3 l -8 3 l 8 3 l -4 2`,
          fill: "none",
          stroke: "#a78bfa",
          "stroke-width": 1.8,
        }),
      );
    } else if (k === "lineStop" || k === "flexible") {
      g.appendChild(
        el("rect", {
          x: (pn.x - 6).toFixed(1),
          y: (pn.y + 7).toFixed(1),
          width: 12,
          height: 8,
          fill: "rgba(34, 197, 94, 0.35)",
          stroke: "#4ade80",
          "stroke-width": 1.4,
        }),
      );
    }
  }

  private renderAxesGizmo(): void {
    const ox = 895;
    const oy = 76;
    const len = 34;
    const cosY = Math.cos(this.camera.yaw);
    const sinY = Math.sin(this.camera.yaw);
    const cosP = Math.cos(this.camera.pitch);
    const sinP = Math.sin(this.camera.pitch);

    const projectDir = (v: Vec3): [number, number] => {
      const rx = v[0] * cosY - v[1] * sinY;
      const ry = v[0] * sinY + v[1] * cosY;
      const rz = v[2];
      return [ox + rx * len, oy - (ry * sinP + rz * cosP) * len];
    };

    const g = el("g");
    g.appendChild(
      el("circle", {
        cx: ox,
        cy: oy,
        r: 44,
        fill: "rgba(19, 26, 36, 0.72)",
        stroke: "#253347",
        "stroke-width": 1,
      }),
    );

    const axes: [string, Vec3, string][] = [
      ["X", [1, 0, 0], "#f87171"],
      ["Y", [0, 1, 0], "#4ade80"],
      ["Z", [0, 0, 1], "#38bdf8"],
    ];

    for (const [name, dir, col] of axes) {
      const [tx, ty] = projectDir(dir);
      g.appendChild(
        el("line", {
          x1: ox,
          y1: oy,
          x2: tx.toFixed(1),
          y2: ty.toFixed(1),
          stroke: col,
          "stroke-width": 2,
          "stroke-linecap": "round",
        }),
      );
      const t = el("text", {
        x: (tx + (tx - ox) * 0.25).toFixed(1),
        y: (ty + (ty - oy) * 0.25 + 3).toFixed(1),
        "text-anchor": "middle",
        fill: col,
        "font-size": 10,
        "font-weight": 700,
        "font-family": "ui-monospace, monospace",
      });
      t.textContent = name;
      g.appendChild(t);
    }

    this.svg.appendChild(g);
  }
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

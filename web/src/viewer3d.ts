import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { formatLoadComponents } from "./types.ts";
import type { CasePoint } from "./load-cases.ts";
import type {
  EdgeHydraulicResult,
  ElementStressResult,
  NodeHydraulicResult,
  ObstacleBox,
  PipingBundle,
  PipingEdge,
  PipingNode,
  PumpNpshResult,
  SelectionTarget,
  SupportKind,
  SupportReactionResult,
  Vec3,
} from "./types.ts";

export type ViewColorMode = "model" | "stress" | "velocity" | "head";
export type CameraPreset = "iso" | "top" | "front" | "right" | "fit";

export interface ColorBand {
  label: string;
  color: string;
}

/** Stabileo ASME B31.3 6-band stress ratio palette. */
export const B313_STRESS_BANDS: readonly ColorBand[] = [
  { label: "≤ 20%", color: "#2563eb" },
  { label: "20–40%", color: "#06b6d4" },
  { label: "40–60%", color: "#22c55e" },
  { label: "60–80%", color: "#eab308" },
  { label: "80–100%", color: "#f97316" },
  { label: "> 100%", color: "#dc2626" },
];

/** Hydraulic fluid velocity 5-band palette. */
export const VELOCITY_BANDS: readonly ColorBand[] = [
  { label: "< 1.0 m/s", color: "#2563eb" },
  { label: "1–2", color: "#06b6d4" },
  { label: "2–3", color: "#22c55e" },
  { label: "3–4.5", color: "#eab308" },
  { label: "> 4.5 m/s", color: "#dc2626" },
];

export function stressRatioColor(ratio: number): string {
  if (ratio > 1.0) return B313_STRESS_BANDS[5].color;
  if (ratio > 0.8) return B313_STRESS_BANDS[4].color;
  if (ratio > 0.6) return B313_STRESS_BANDS[3].color;
  if (ratio > 0.4) return B313_STRESS_BANDS[2].color;
  if (ratio > 0.2) return B313_STRESS_BANDS[1].color;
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
  const stops: readonly [number, number, number][] = [
    [37, 99, 235],
    [6, 182, 212],
    [34, 197, 94],
    [234, 179, 8],
    [249, 115, 22],
  ];
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * f);
  const g = Math.round(a[1] + (b[1] - a[1]) * f);
  const bl = Math.round(a[2] + (b[2] - a[2]) * f);
  return (
    "#" +
    r.toString(16).padStart(2, "0") +
    g.toString(16).padStart(2, "0") +
    bl.toString(16).padStart(2, "0")
  );
}

/** Support symbol colours and names, shared by the 3D symbols and the legend. */
export const SUPPORT_SYMBOLS: readonly { kind: Exclude<SupportKind["kind"], "free">; label: string; detail: string; color: string }[] = [
  { kind: "anchor", label: "Anchor", detail: "ANC · all 6 DOF", color: "#b42318" },
  { kind: "rest", label: "Rest", detail: "+Z one-way, lifts off", color: "#2f9e44" },
  { kind: "guide", label: "Guide", detail: "GUI · lateral, rests in +Z", color: "#1c7ed6" },
  { kind: "lineStop", label: "Line stop", detail: "Axial stop, rests in +Z", color: "#e8590c" },
  { kind: "spring", label: "Spring hanger", detail: "Variable spring, Z", color: "#7048e8" },
  { kind: "flexible", label: "Flexible support", detail: "6-DOF springs", color: "#0c8599" },
];

const SUPPORT_COLOR = new Map(SUPPORT_SYMBOLS.map((s) => [s.kind, new THREE.Color(s.color).getHex()]));
const COLOR_DEFORMED = 0xc2255c;
const GHOST_OPACITY = 0.22;

/** A "nice" 1/2/5 × 10^k number at or below `v`. */
function niceFloor(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

export interface Viewer3DCallbacks {
  onSelect: (target: SelectionTarget) => void;
}

// Stabileo authentic CAD component palette
const COLOR_STEEL_PIPE = 0x8c949c;
const COLOR_WELD_RING = 0x475569;
const COLOR_SUPPORT = 0x2f9e44;
const COLOR_BASEPLATE = 0x334155;
const COLOR_VALVE_BODY = 0x2f6db3;
const COLOR_FLANGE = 0x5d6b78;
const COLOR_HANDWHEEL = 0xc0392b;
const COLOR_PUMP_VOLUTE = 0x2f6fb5;
const COLOR_PUMP_MOTOR = 0x45525f;
const COLOR_PUMP_SKID = 0xa7a39b;
const COLOR_VESSEL = 0xc3ccd6;
const COLOR_OBSTACLE_FILL = 0x94a3b8;
const COLOR_OBSTACLE_EDGE = 0x64748b;
const COLOR_COLLISION = 0xdc2626;
const COLOR_SELECTION_EMISSIVE = 0xf59e0b;
const COLOR_SELECTION_EDGE = 0xf59e0b;
const COLOR_FLOW_ARROW = 0x0f172a;
const COLOR_POINT_LOAD = 0x9f2f39;

/** ASME B36.10M / B36.19M DN (mm) to outside diameter (m). */
const ASME_DN_OD_M: Record<number, number> = {
  15: 0.0213,
  20: 0.0267,
  25: 0.0334,
  32: 0.0422,
  40: 0.0483,
  50: 0.0603,
  65: 0.073,
  80: 0.0889,
  90: 0.1016,
  100: 0.1143,
  125: 0.1413,
  150: 0.1683,
  200: 0.2191,
  250: 0.2731,
  300: 0.3239,
  350: 0.3556,
  400: 0.4064,
  450: 0.4572,
  500: 0.508,
  550: 0.5588,
  600: 0.6096,
  650: 0.6604,
  700: 0.7112,
  750: 0.762,
  800: 0.8128,
  900: 0.9144,
  1000: 1.016,
  1200: 1.2192,
};

const UP_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);
const WORLD_Y = new THREE.Vector3(0, 1, 0);

export function getPipeOdM(dn: number): number {
  const exact = ASME_DN_OD_M[dn];
  if (exact !== undefined) return exact;
  return Math.max(0.02, (dn / 1000) * 1.07 + 0.006);
}

function vec3ToThree(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v[0], v[1], v[2]);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function targetKey(target: SelectionTarget): string | null {
  if (!target) return null;
  return `${target.kind}:${target.id}`;
}

function niceGridStep(span: number): number {
  const candidates = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const ideal = Math.max(span / 14, 0.5);
  for (const step of candidates) {
    if (step >= ideal) return step;
  }
  return Math.pow(10, Math.ceil(Math.log10(ideal)));
}

/**
 * Exact 3D circular arc curve in a plane spanned by orthonormal basis (e1, e2),
 * providing analytical points and unit tangents for seamless TubeGeometry elbows.
 */
class CircularArcCurve3D extends THREE.Curve<THREE.Vector3> {
  private readonly center: THREE.Vector3;
  private readonly e1: THREE.Vector3;
  private readonly e2: THREE.Vector3;
  private readonly radius: number;
  private readonly startAngle: number;
  private readonly sweepAngle: number;

  constructor(
    center: THREE.Vector3,
    e1: THREE.Vector3,
    e2: THREE.Vector3,
    radius: number,
    startAngle: number,
    endAngle: number,
  ) {
    super();
    this.center = center.clone();
    this.e1 = e1.clone();
    this.e2 = e2.clone();
    this.radius = radius;
    this.startAngle = startAngle;
    this.sweepAngle = endAngle - startAngle;
  }

  public override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const theta = this.startAngle + t * this.sweepAngle;
    const c = Math.cos(theta) * this.radius;
    const s = Math.sin(theta) * this.radius;
    return optionalTarget
      .copy(this.center)
      .addScaledVector(this.e1, c)
      .addScaledVector(this.e2, s);
  }

  public override getTangent(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const theta = this.startAngle + t * this.sweepAngle;
    const sign = this.sweepAngle >= 0 ? 1 : -1;
    return optionalTarget
      .set(0, 0, 0)
      .addScaledVector(this.e1, -Math.sin(theta) * sign)
      .addScaledVector(this.e2, Math.cos(theta) * sign)
      .normalize();
  }
}

/** Builds a right-handed basis where local +X = dir, local +Z ≈ world +Z, local +Y = Z × X. */
function makeEdgeQuaternion(dir: THREE.Vector3): THREE.Quaternion {
  const localX = dir.clone().normalize();
  const refUp = Math.abs(localX.dot(WORLD_Z)) > 0.94 ? WORLD_Y : WORLD_Z;
  const localZ = refUp
    .clone()
    .addScaledVector(localX, -refUp.dot(localX))
    .normalize();
  const localY = new THREE.Vector3().crossVectors(localZ, localX).normalize();
  const mat = new THREE.Matrix4().makeBasis(localX, localY, localZ);
  return new THREE.Quaternion().setFromRotationMatrix(mat);
}

function makeYAlignedQuaternion(dir: THREE.Vector3): THREE.Quaternion {
  const unit = dir.clone().normalize();
  if (unit.y < -0.9999) {
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  }
  return new THREE.Quaternion().setFromUnitVectors(UP_Y, unit);
}

function createBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, "#fafcfe");
    grad.addColorStop(1, "#e5edf5");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) materials.add(m);
    } else if (mat) {
      materials.add(mat);
    }
  });

  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
  root.clear();
}

interface ElbowSpec {
  nodeId: number;
  edgeA: PipingEdge;
  edgeB: PipingEdge;
  trimDist: number;
  tangentA: THREE.Vector3;
  tangentB: THREE.Vector3;
  arcCenter: THREE.Vector3;
  e1: THREE.Vector3;
  e2: THREE.Vector3;
  rEff: number;
  turnAngle: number;
  pipeRadius: number;
  midpoint: THREE.Vector3;
  midTangent: THREE.Vector3;
}

interface LabelEntry {
  anchor: THREE.Vector3;
  el: HTMLButtonElement;
  key: string;
  priority: number;
  showByDefault: boolean;
  width: number;
  height: number;
}

interface LabelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ObstacleVisual {
  id: string;
  colliding: boolean;
  fillMat: THREE.MeshStandardMaterial;
  edgeMat: THREE.LineBasicMaterial;
}

interface CameraAnimation {
  startTime: number;
  durationMs: number;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
}

interface BundleLookup {
  nodes: Map<number, PipingNode>;
  edges: Map<number, PipingEdge>;
  obstacles: Map<string, ObstacleBox>;
  hydNodes: Map<number, NodeHydraulicResult>;
  hydEdges: Map<number, EdgeHydraulicResult>;
  pumps: Map<number, PumpNpshResult>;
  stress: Map<number, ElementStressResult>;
  reactions: Map<number, SupportReactionResult>;
  collidingEdgeIds: Set<number>;
  collidingObstacleIds: Set<string>;
}

export class PipingViewer3D {
  private readonly stage: HTMLElement;
  private readonly gizmoCanvas: HTMLCanvasElement;
  private readonly tooltip: HTMLElement;
  private readonly callbacks: Viewer3DCallbacks;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly backdropTexture: THREE.CanvasTexture;

  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;

  private readonly gridGroup = new THREE.Group();
  private readonly modelGroup = new THREE.Group();
  private readonly flowArrowsGroup = new THREE.Group();

  private readonly labelsOverlay: HTMLDivElement;
  private labelEntries: LabelEntry[] = [];
  private showLabels = true;
  private labelsDirty = true;
  private nextLabelLayout = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private pickables: THREE.Object3D[] = [];

  private bundle: PipingBundle | null = null;
  private resultsAvailable = true;
  private lookup: BundleLookup | null = null;
  private colorMode: ViewColorMode = "stress";
  private selection: SelectionTarget = null;
  private headRange: [number, number] = [0, 100];
  private renderedBends = 0;

  // Load-case driven views
  private caseRatios: Map<number, number> | null = null;
  private deformPoints: CasePoint[] | null = null;
  private deformScale = 1;
  private readonly deformedGroup = new THREE.Group();

  // Tracked materials for instant color-mode & selection updates without rebuilding geometry
  private edgePrimaryMaterials = new Map<number, THREE.MeshStandardMaterial[]>();
  private targetMaterials = new Map<string, THREE.MeshStandardMaterial[]>();
  private obstacleVisuals = new Map<string, ObstacleVisual>();
  private highlightedMaterials: THREE.MeshStandardMaterial[] = [];
  private highlightedObstacle: ObstacleVisual | null = null;

  // Scene bounds
  private boundsCenter = new THREE.Vector3(0, 0, 0);
  private modelPoints: THREE.Vector3[] = [];
  private boundsDiag = 20;
  private boundsMinZ = 0;
  private boundsSpanXY = 20;

  // Viewport size cache
  private viewWidth = 800;
  private viewHeight = 600;

  // Interaction state
  private pointerDownPos = { x: 0, y: 0 };
  private pointerDownButton = -1;
  private isPointerDragging = false;
  private hoveredKey: string | null = null;
  private cameraAnim: CameraAnimation | null = null;
  private framingPreset: CameraPreset | null = null;

  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private disposed = false;

  // Bound event listeners for clean removal
  private readonly onPointerDownBound: (ev: PointerEvent) => void;
  private readonly onPointerMoveBound: (ev: PointerEvent) => void;
  private readonly onPointerUpBound: (ev: PointerEvent) => void;
  private readonly onPointerLeaveBound: () => void;
  private readonly onContextMenuBound: (ev: MouseEvent) => void;
  private readonly onControlsStartBound: () => void;
  private readonly onControlsChangeBound: () => void;

  // Reusable scratch objects for animation loop (zero per-frame GC)
  private readonly projVec = new THREE.Vector3();
  private readonly gizmoMat3 = new THREE.Matrix3();

  constructor(
    stage: HTMLElement,
    gizmoCanvas: HTMLCanvasElement,
    tooltip: HTMLElement,
    callbacks: Viewer3DCallbacks,
  ) {
    this.stage = stage;
    this.gizmoCanvas = gizmoCanvas;
    this.tooltip = tooltip;
    this.callbacks = callbacks;

    // Scene & bright CAD gradient backdrop
    this.scene = new THREE.Scene();
    this.backdropTexture = createBackdropTexture();
    this.scene.background = this.backdropTexture;

    // Z-up perspective camera
    this.viewWidth = Math.max(1, stage.clientWidth || 800);
    this.viewHeight = Math.max(1, stage.clientHeight || 600);
    this.camera = new THREE.PerspectiveCamera(24, this.viewWidth / this.viewHeight, 0.05, 5000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(16, -18, 13);

    // WebGL Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.viewWidth, this.viewHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    const canvas = this.renderer.domElement;
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.outline = "none";

    // Ensure stage establishes positioning context without clobbering existing layout
    const computedPos = window.getComputedStyle(stage).position;
    if (computedPos === "static") {
      stage.style.position = "relative";
    }
    stage.insertBefore(canvas, stage.firstChild);

    // Crisp DOM label overlay
    this.labelsOverlay = document.createElement("div");
    this.labelsOverlay.className = "viewer3d-labels-overlay";
    Object.assign(this.labelsOverlay.style, {
      position: "absolute",
      inset: "0",
      overflow: "hidden",
      pointerEvents: "none",
      zIndex: "4",
    });
    stage.insertBefore(this.labelsOverlay, canvas.nextSibling);

    // Lighting rig matching Stabileo CAD clarity
    const ambient = new THREE.AmbientLight(0xffffff, 0.65);
    this.scene.add(ambient);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
    this.keyLight.position.set(28, -22, 36);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
    this.fillLight.position.set(-24, 26, 18);
    this.scene.add(this.fillLight);

    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 0.25);
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);

    // Scene groups
    this.scene.add(this.gridGroup);
    this.scene.add(this.modelGroup);
    this.scene.add(this.flowArrowsGroup);
    this.scene.add(this.deformedGroup);

    // OrbitControls (Z-up, damped, zoom-to-cursor)
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };

    // Bind interaction listeners
    this.onPointerDownBound = (ev) => this.handlePointerDown(ev);
    this.onPointerMoveBound = (ev) => this.handlePointerMove(ev);
    this.onPointerUpBound = (ev) => this.handlePointerUp(ev);
    this.onPointerLeaveBound = () => this.handlePointerLeave();
    this.onContextMenuBound = (ev) => ev.preventDefault();
    this.onControlsStartBound = () => {
      this.cameraAnim = null;
      this.framingPreset = null;
    };
    this.onControlsChangeBound = () => {
      this.labelsDirty = true;
    };

    canvas.addEventListener("pointerdown", this.onPointerDownBound);
    canvas.addEventListener("pointermove", this.onPointerMoveBound);
    canvas.addEventListener("pointerup", this.onPointerUpBound);
    canvas.addEventListener("pointerleave", this.onPointerLeaveBound);
    canvas.addEventListener("contextmenu", this.onContextMenuBound);
    this.controls.addEventListener("start", this.onControlsStartBound);
    this.controls.addEventListener("change", this.onControlsChangeBound);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(stage);

    this.animate();
  }

  public setBundle(bundle: PipingBundle, preserveCamera = false, resultsAvailable = true): void {
    this.bundle = bundle;
    this.resultsAvailable = resultsAvailable;
    this.lookup = this.buildLookup(bundle);
    this.headRange = this.computeHeadRange(bundle);
    this.computeBounds(bundle);
    this.rebuildScene();
    this.modelPoints = this.getModelFitPoints();
    this.hoveredKey = null;
    this.hideTooltip();

    if (!preserveCamera) {
      this.applyCameraPreset("iso", false);
    } else {
      this.updateCameraClipAndLimits();
    }
    this.applySelectionHighlight();
  }

  public setResultsAvailable(available: boolean): void {
    this.resultsAvailable = available;
    if (!available) this.hideTooltip();
  }

  public setColorMode(mode: ViewColorMode): void {
    this.colorMode = mode;
    this.applyColorMode();
    this.applySelectionHighlight();
  }

  /**
   * Stress ratios of the selected load case for the B31.3 colour mode, by edge id.
   * `null` falls back to the governing (enveloped) ratio of each edge.
   */
  public setCaseRatios(ratios: Map<number, number> | null): void {
    this.caseRatios = ratios;
    this.applyColorMode();
    this.applySelectionHighlight();
  }

  /** Shows the deformed shape for these points (undeformed shape ghosted), or hides it. */
  public setDeformedShape(points: CasePoint[] | null): void {
    this.deformPoints = points && points.length ? points : null;
    this.rebuildDeformed();
  }

  public setDeformedScale(scale: number): void {
    this.deformScale = Number.isFinite(scale) && scale >= 0 ? scale : 1;
    this.rebuildDeformed();
  }

  /** Scale at which the largest translation of `points` draws as about 8 % of the model size. */
  public autoDeformScale(points: CasePoint[] | null): number {
    const max = (points ?? []).reduce((m, p) => Math.max(m, Math.hypot(...p.disp.translationM)), 0);
    return max > 1e-12 ? Math.max(1, niceFloor((0.08 * this.boundsDiag) / max)) : 1;
  }

  public get hasDeformedShape(): boolean {
    return this.deformPoints !== null;
  }

  public setSelection(target: SelectionTarget): void {
    this.selection = target;
    this.applySelectionHighlight();
    this.labelsDirty = true;
  }

  public setShowLabels(show: boolean): void {
    this.showLabels = show;
    this.labelsOverlay.style.display = show ? "block" : "none";
    this.labelsDirty = true;
  }

  public setViewPreset(preset: CameraPreset): void {
    this.applyCameraPreset(preset, true);
  }

  public resetView(): void {
    this.applyCameraPreset("iso", true);
  }

  public focusNode(id: number): void {
    const node = this.lookup?.nodes.get(id);
    if (node) this.focusPoints([vec3ToThree(node.position)], this.boundsDiag * 0.08);
  }

  public focusEdge(id: number): void {
    const edge = this.lookup?.edges.get(id);
    if (!edge) return;
    const from = this.lookup?.nodes.get(edge.from);
    const to = this.lookup?.nodes.get(edge.to);
    if (from && to) {
      this.focusPoints(
        [vec3ToThree(from.position), vec3ToThree(to.position)],
        Math.max(this.visualPipeRadius(edge.kind.dn) * 3, this.boundsDiag * 0.04),
      );
    }
  }

  public get bendCount(): number {
    return this.renderedBends;
  }

  public getHeadRange(): [number, number] {
    return [this.headRange[0], this.headRange[1]];
  }

  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.stage.clientWidth);
    const height = Math.max(1, this.stage.clientHeight);
    if (width === this.viewWidth && height === this.viewHeight) return;
    this.viewWidth = width;
    this.viewHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.labelsDirty = true;
    if (this.bundle && this.framingPreset) this.applyCameraPreset(this.framingPreset, false);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();

    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDownBound);
    canvas.removeEventListener("pointermove", this.onPointerMoveBound);
    canvas.removeEventListener("pointerup", this.onPointerUpBound);
    canvas.removeEventListener("pointerleave", this.onPointerLeaveBound);
    canvas.removeEventListener("contextmenu", this.onContextMenuBound);
    this.controls.removeEventListener("start", this.onControlsStartBound);
    this.controls.removeEventListener("change", this.onControlsChangeBound);

    this.controls.dispose();
    disposeObjectTree(this.gridGroup);
    disposeObjectTree(this.modelGroup);
    disposeObjectTree(this.flowArrowsGroup);
    disposeObjectTree(this.deformedGroup);
    this.backdropTexture.dispose();
    this.renderer.dispose();

    this.labelsOverlay.remove();
    canvas.remove();
    this.hideTooltip();

    this.pickables = [];
    this.labelEntries = [];
    this.edgePrimaryMaterials.clear();
    this.targetMaterials.clear();
    this.obstacleVisuals.clear();
  }

  // ---------------------------------------------------------------------------
  // Lookup & Bounds
  // ---------------------------------------------------------------------------

  private buildLookup(bundle: PipingBundle): BundleLookup {
    const nodes = new Map<number, PipingNode>(bundle.network.nodes.map((n) => [n.id, n]));
    const edges = new Map<number, PipingEdge>(bundle.network.edges.map((e) => [e.id, e]));
    const obstacles = new Map<string, ObstacleBox>(bundle.network.obstacles.map((o) => [o.id, o]));
    const hydraulics = this.resultsAvailable ? bundle.evaluation.hydraulics : undefined;
    const stresses = this.resultsAvailable ? bundle.evaluation.stress : undefined;
    const hydNodes = new Map<number, NodeHydraulicResult>(
      hydraulics?.nodes.map((n) => [n.nodeId, n]),
    );
    const hydEdges = new Map<number, EdgeHydraulicResult>(
      hydraulics?.edges.map((e) => [e.edgeId, e]),
    );
    const pumps = new Map<number, PumpNpshResult>(
      hydraulics?.pumps.map((p) => [p.edgeId, p]),
    );
    const stress = new Map<number, ElementStressResult>(
      stresses?.elements.map((s) => [s.edgeId, s]),
    );
    const reactions = new Map<number, SupportReactionResult>(
      stresses?.reactions.map((r) => [r.nodeId, r]),
    );

    const collidingEdgeIds = new Set<number>();
    const collidingObstacleIds = new Set<string>();

    const collisions = this.resultsAvailable ? bundle.evaluation.clearance.collidingEdges : [];
    for (const [edgeId, desc] of collisions) {
      collidingEdgeIds.add(edgeId);
      const descLower = desc.toLowerCase();
      for (const obs of bundle.network.obstacles) {
        if (
          descLower.includes(obs.id.toLowerCase()) ||
          descLower.includes(obs.name.toLowerCase())
        ) {
          collidingObstacleIds.add(obs.id);
        }
      }
    }

    // Fallback geometric overlap test if a collision description didn't include obstacle id/name
    if (collidingEdgeIds.size > 0 && collidingObstacleIds.size === 0) {
      for (const edgeId of collidingEdgeIds) {
        const edge = edges.get(edgeId);
        if (!edge) continue;
        const a = nodes.get(edge.from);
        const b = nodes.get(edge.to);
        if (!a || !b) continue;
        const segBox = new THREE.Box3().setFromPoints([
          vec3ToThree(a.position),
          vec3ToThree(b.position),
        ]);
        for (const obs of bundle.network.obstacles) {
          const margin = (obs.marginM ?? 0) + getPipeOdM(edge.kind.dn) * 0.5;
          const obsBox = new THREE.Box3(
            new THREE.Vector3(obs.min[0] - margin, obs.min[1] - margin, obs.min[2] - margin),
            new THREE.Vector3(obs.max[0] + margin, obs.max[1] + margin, obs.max[2] + margin),
          );
          if (segBox.intersectsBox(obsBox)) {
            collidingObstacleIds.add(obs.id);
          }
        }
      }
    }

    return {
      nodes,
      edges,
      obstacles,
      hydNodes,
      hydEdges,
      pumps,
      stress,
      reactions,
      collidingEdgeIds,
      collidingObstacleIds,
    };
  }

  private computeHeadRange(bundle: PipingBundle): [number, number] {
    const hydNodes = bundle.evaluation.hydraulics.nodes;
    if (hydNodes.length === 0) return [0, 100];
    let minH = Infinity;
    let maxH = -Infinity;
    for (const n of hydNodes) {
      if (Number.isFinite(n.totalHeadM)) {
        if (n.totalHeadM < minH) minH = n.totalHeadM;
        if (n.totalHeadM > maxH) maxH = n.totalHeadM;
      }
    }
    if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return [0, 100];
    if (Math.abs(maxH - minH) < 1e-6) return [minH - 1, maxH + 1];
    return [minH, maxH];
  }

  private computeBounds(bundle: PipingBundle): void {
    const box = new THREE.Box3();
    for (const n of bundle.network.nodes) {
      box.expandByPoint(vec3ToThree(n.position));
    }
    for (const obs of bundle.network.obstacles) {
      box.expandByPoint(vec3ToThree(obs.min));
      box.expandByPoint(vec3ToThree(obs.max));
    }

    if (box.isEmpty()) {
      this.boundsCenter.set(0, 0, 0);
      this.boundsDiag = 20;
      this.boundsMinZ = 0;
      this.boundsSpanXY = 20;
      return;
    }

    const size = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(this.boundsCenter);

    this.boundsDiag = Math.max(size.length(), 2.0);
    // Snap to plant grade z=0 for near-ground industrial skids; otherwise hug terrain elevation
    this.boundsMinZ = box.min.z >= 0 && box.min.z <= 12 ? 0 : Math.floor(box.min.z);
    this.boundsSpanXY = Math.max(size.x, size.y, 6.0);

    // Reposition directional lights relative to scene scale so shading stays consistent
    const d = this.boundsDiag * 1.8;
    this.keyLight.position.set(
      this.boundsCenter.x + d * 0.85,
      this.boundsCenter.y - d * 0.72,
      this.boundsCenter.z + d * 1.15,
    );
    this.fillLight.position.set(
      this.boundsCenter.x - d * 0.78,
      this.boundsCenter.y + d * 0.85,
      this.boundsCenter.z + d * 0.55,
    );
  }

  private updateCameraClipAndLimits(): void {
    this.camera.near = Math.max(this.boundsDiag * 0.001, 0.01);
    this.camera.far = Math.max(this.boundsDiag * 30, 2500);
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = Math.max(this.boundsDiag * 0.03, 0.2);
    this.controls.maxDistance = Math.max(this.boundsDiag * 12, 600);
  }

  private getModelFitPoints(): THREE.Vector3[] {
    this.modelGroup.updateMatrixWorld(true);
    const points: THREE.Vector3[] = [];
    this.modelGroup.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      part.geometry.computeBoundingBox();
      const box = part.geometry.boundingBox;
      if (box && !box.isEmpty()) points.push(...this.boxCorners(box).map((point) => point.applyMatrix4(part.matrixWorld)));
    });
    return points;
  }

  private boxCorners(box: THREE.Box3): THREE.Vector3[] {
    const corners: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
      }
    }
    return corners;
  }

  private computeFitDistance(points: readonly THREE.Vector3[], target: THREE.Vector3, dir: THREE.Vector3): number {
    const halfFovRad = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const vTan = Math.tan(halfFovRad) * (this.viewWidth < 600 ? 0.66 : 0.77);
    const hTan = Math.tan(halfFovRad) * this.camera.aspect * 0.88;
    const right = new THREE.Vector3().crossVectors(this.camera.up, dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const offset = new THREE.Vector3();
    let distance = this.controls.minDistance;
    for (const point of points) {
      offset.copy(point).sub(target);
      const depth = offset.dot(dir);
      distance = Math.max(distance, depth + Math.abs(offset.dot(right)) / hTan,
        depth + Math.abs(offset.dot(up)) / vTan, depth + this.camera.near * 2);
    }
    return distance;
  }

  private currentViewDirection(): THREE.Vector3 {
    const dir = this.camera.position.clone().sub(this.controls.target);
    return dir.lengthSq() > 1e-6 ? dir.normalize() : new THREE.Vector3(0.72, -0.82, 0.56).normalize();
  }

  private focusPoints(points: THREE.Vector3[], padding: number): void {
    this.framingPreset = null;
    const bounds = new THREE.Box3().setFromPoints(points).expandByScalar(padding);
    this.framePoints(this.boxCorners(bounds), this.currentViewDirection(), true);
  }

  private applyCameraPreset(preset: CameraPreset, animate: boolean): void {
    this.updateCameraClipAndLimits();
    this.framingPreset = preset;
    let dir: THREE.Vector3;

    switch (preset) {
      case "top":
        dir = new THREE.Vector3(0, -0.0015, 1).normalize();
        break;
      case "front":
        dir = new THREE.Vector3(0, -1, 0);
        break;
      case "right":
        dir = new THREE.Vector3(1, 0, 0);
        break;
      case "fit":
        dir = this.currentViewDirection();
        break;
      case "iso":
      default:
        dir = new THREE.Vector3(0.72, -0.82, 0.56).normalize();
        break;
    }

    const points = this.modelPoints.length ? this.modelPoints
      : this.boxCorners(new THREE.Box3().setFromCenterAndSize(this.boundsCenter, new THREE.Vector3(12, 12, 12)));
    this.framePoints(points, dir, animate);
  }

  private framePoints(points: THREE.Vector3[], dir: THREE.Vector3, animate: boolean): void {
    // Center in camera space so empty corners of a world-space box do not drive framing.
    const right = new THREE.Vector3().crossVectors(this.camera.up, dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const projected = new THREE.Box3();
    const coords = new THREE.Vector3();
    for (const point of points) projected.expandByPoint(coords.set(point.dot(right), point.dot(up), point.dot(dir)));
    projected.getCenter(coords);
    const target = right.multiplyScalar(coords.x).addScaledVector(up, coords.y).addScaledVector(dir, coords.z);
    const desiredPos = target.clone().addScaledVector(dir, this.computeFitDistance(points, target, dir));

    if (!animate) {
      this.cameraAnim = null;
      this.camera.position.copy(desiredPos);
      this.controls.target.copy(target);
      this.camera.lookAt(target);
      this.controls.update();
      this.labelsDirty = true;
      return;
    }

    this.cameraAnim = {
      startTime: performance.now(),
      durationMs: 260,
      fromPos: this.camera.position.clone(),
      toPos: desiredPos,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
    };
  }

  // ---------------------------------------------------------------------------
  // Scene Construction
  // ---------------------------------------------------------------------------

  private visualPipeRadius(dn: number): number {
    return getPipeOdM(dn) * 0.5;
  }

  private getEdgeColorHex(edge: PipingEdge): number {
    if (this.colorMode === "model") {
      if (edge.kind.kind === "valve") return COLOR_VALVE_BODY;
      if (edge.kind.kind === "pump") return COLOR_PUMP_VOLUTE;
      return COLOR_STEEL_PIPE;
    }
    if (!this.lookup) return COLOR_STEEL_PIPE;

    if (this.colorMode === "stress") {
      const ratio = this.caseRatios ? this.caseRatios.get(edge.id) : this.lookup.stress.get(edge.id)?.governingRatio;
      return ratio === undefined || !Number.isFinite(ratio) ? COLOR_STEEL_PIPE
        : new THREE.Color(stressRatioColor(ratio)).getHex();
    }
    if (this.colorMode === "velocity") {
      const h = this.lookup.hydEdges.get(edge.id);
      return new THREE.Color(velocityColor(h?.velocityMS ?? 0)).getHex();
    }
    const hA = this.lookup.hydNodes.get(edge.from)?.totalHeadM ?? this.headRange[0];
    const hB = this.lookup.hydNodes.get(edge.to)?.totalHeadM ?? this.headRange[0];
    return new THREE.Color(headColor((hA + hB) * 0.5, this.headRange[0], this.headRange[1])).getHex();
  }

  private registerPickable(
    obj: THREE.Object3D,
    target: Exclude<SelectionTarget, null>,
    mat?: THREE.MeshStandardMaterial,
  ): void {
    obj.userData.pickTarget = target;
    this.pickables.push(obj);
    if (mat) {
      const key = targetKey(target);
      if (key) {
        let list = this.targetMaterials.get(key);
        if (!list) {
          list = [];
          this.targetMaterials.set(key, list);
        }
        if (!list.includes(mat)) list.push(mat);
      }
    }
  }

  private registerEdgePrimaryMaterial(edgeId: number, mat: THREE.MeshStandardMaterial): void {
    let list = this.edgePrimaryMaterials.get(edgeId);
    if (!list) {
      list = [];
      this.edgePrimaryMaterials.set(edgeId, list);
    }
    if (!list.includes(mat)) list.push(mat);
  }

  private rebuildScene(): void {
    disposeObjectTree(this.gridGroup);
    disposeObjectTree(this.modelGroup);
    disposeObjectTree(this.flowArrowsGroup);

    this.pickables = [];
    this.edgePrimaryMaterials.clear();
    this.targetMaterials.clear();
    this.obstacleVisuals.clear();
    this.highlightedMaterials = [];
    this.highlightedObstacle = null;
    this.clearLabels();
    this.renderedBends = 0;

    if (!this.bundle || !this.lookup) return;
    const { network } = this.bundle;

    this.buildGroundGrid();

    // Build adjacency table: nodeId -> incident edges
    const incident = new Map<number, PipingEdge[]>();
    for (const node of network.nodes) {
      incident.set(node.id, []);
    }
    for (const edge of network.edges) {
      incident.get(edge.from)?.push(edge);
      incident.get(edge.to)?.push(edge);
    }

    // Precompute smooth circular elbows at qualifying interior degree-2 pipe corners
    const elbowByNode = new Map<number, ElbowSpec>();
    const edgeTrims = new Map<number, { startTrim: number; endTrim: number }>();
    for (const edge of network.edges) {
      edgeTrims.set(edge.id, { startTrim: 0, endTrim: 0 });
    }

    const minTurnRad = THREE.MathUtils.degToRad(15);
    const maxTurnRad = THREE.MathUtils.degToRad(165);

    for (const node of network.nodes) {
      const edgesAtNode = incident.get(node.id);
      if (!edgesAtNode || edgesAtNode.length !== 2) continue;
      const [edgeA, edgeB] = edgesAtNode;
      if (edgeA.kind.kind !== "pipe" || edgeB.kind.kind !== "pipe") continue;

      const otherAId = edgeA.from === node.id ? edgeA.to : edgeA.from;
      const otherBId = edgeB.from === node.id ? edgeB.to : edgeB.from;
      const otherA = this.lookup.nodes.get(otherAId);
      const otherB = this.lookup.nodes.get(otherBId);
      if (!otherA || !otherB) continue;

      const pN = vec3ToThree(node.position);
      const pA = vec3ToThree(otherA.position);
      const pB = vec3ToThree(otherB.position);

      const dA = pA.clone().sub(pN);
      const dB = pB.clone().sub(pN);
      const lenA = dA.length();
      const lenB = dB.length();
      if (lenA < 1e-4 || lenB < 1e-4) continue;

      const uA = dA.clone().divideScalar(lenA);
      const uB = dB.clone().divideScalar(lenB);

      const cosInterior = THREE.MathUtils.clamp(uA.dot(uB), -1, 1);
      const interiorAngle = Math.acos(cosInterior);
      const turnAngle = Math.PI - interiorAngle;

      if (turnAngle < minTurnRad || turnAngle > maxTurnRad) continue;

      const rA = this.visualPipeRadius(edgeA.kind.dn);
      const rB = this.visualPipeRadius(edgeB.kind.dn);
      const pipeRadius = (rA + rB) * 0.5;

      const explicitBend = Math.max(
        edgeA.kind.bendRadiusM ?? 0,
        edgeB.kind.bendRadiusM ?? 0,
      );
      const defaultLongRadius = 1.5 * (Math.max(edgeA.kind.dn, edgeB.kind.dn) / 1000);
      const desiredBendR = Math.max(
        explicitBend > 0 ? explicitBend : defaultLongRadius,
        pipeRadius * 1.65,
      );

      const tanHalf = Math.tan(turnAngle * 0.5);
      const trimDist = Math.min(desiredBendR * tanHalf, 0.42 * lenA, 0.42 * lenB);
      if (trimDist <= 1e-4) continue;

      const rEff = trimDist / tanHalf;
      if (rEff < pipeRadius * 0.72) continue;

      const bisector = uA.clone().add(uB);
      if (bisector.lengthSq() < 1e-8) continue;
      bisector.normalize();

      const distNC = rEff / Math.cos(turnAngle * 0.5);
      const arcCenter = pN.clone().addScaledVector(bisector, distNC);
      const tangentA = pN.clone().addScaledVector(uA, trimDist);
      const tangentB = pN.clone().addScaledVector(uB, trimDist);

      const e1 = tangentA.clone().sub(arcCenter).normalize();
      const vBUnit = tangentB.clone().sub(arcCenter).normalize();
      const planeNormal = new THREE.Vector3().crossVectors(e1, vBUnit);
      if (planeNormal.lengthSq() < 1e-8) continue;
      planeNormal.normalize();
      const e2 = new THREE.Vector3().crossVectors(planeNormal, e1).normalize();

      const midTheta = turnAngle * 0.5;
      const midpoint = arcCenter
        .clone()
        .addScaledVector(e1, Math.cos(midTheta) * rEff)
        .addScaledVector(e2, Math.sin(midTheta) * rEff);
      const midTangent = new THREE.Vector3()
        .addScaledVector(e1, -Math.sin(midTheta))
        .addScaledVector(e2, Math.cos(midTheta))
        .normalize();

      elbowByNode.set(node.id, {
        nodeId: node.id,
        edgeA,
        edgeB,
        trimDist,
        tangentA,
        tangentB,
        arcCenter,
        e1,
        e2,
        rEff,
        turnAngle,
        pipeRadius,
        midpoint,
        midTangent,
      });

      const trimA = edgeTrims.get(edgeA.id)!;
      if (edgeA.from === node.id) trimA.startTrim = trimDist;
      else trimA.endTrim = trimDist;

      const trimB = edgeTrims.get(edgeB.id)!;
      if (edgeB.from === node.id) trimB.startTrim = trimDist;
      else trimB.endTrim = trimDist;
    }

    // Shared materials for secondary CAD hardware
    const weldMat = new THREE.MeshStandardMaterial({
      color: COLOR_WELD_RING,
      metalness: 0.42,
      roughness: 0.36,
    });
    const flangeMat = new THREE.MeshStandardMaterial({
      color: COLOR_FLANGE,
      metalness: 0.45,
      roughness: 0.38,
    });
    const handwheelMat = new THREE.MeshStandardMaterial({
      color: COLOR_HANDWHEEL,
      metalness: 0.2,
      roughness: 0.45,
    });
    const motorMat = new THREE.MeshStandardMaterial({
      color: COLOR_PUMP_MOTOR,
      metalness: 0.36,
      roughness: 0.46,
    });
    const skidMat = new THREE.MeshStandardMaterial({
      color: COLOR_PUMP_SKID,
      metalness: 0.06,
      roughness: 0.86,
    });
    const baseplateMat = new THREE.MeshStandardMaterial({
      color: COLOR_BASEPLATE,
      metalness: 0.4,
      roughness: 0.48,
    });
    const flowArrowMat = new THREE.MeshStandardMaterial({
      color: COLOR_FLOW_ARROW,
      metalness: 0.15,
      roughness: 0.35,
    });

    // 1. Build all edges (pipes, valves, pumps) and flow arrows
    for (const edge of network.edges) {
      const nodeA = this.lookup.nodes.get(edge.from);
      const nodeB = this.lookup.nodes.get(edge.to);
      if (!nodeA || !nodeB) continue;

      const pA = vec3ToThree(nodeA.position);
      const pB = vec3ToThree(nodeB.position);
      const delta = pB.clone().sub(pA);
      const fullLen = delta.length();
      if (fullLen < 1e-4) continue;

      const dir = delta.clone().divideScalar(fullLen);
      const r = this.visualPipeRadius(edge.kind.dn);
      const edgeColor = this.getEdgeColorHex(edge);
      const isColliding = this.lookup.collidingEdgeIds.has(edge.id);

      const primaryMat = new THREE.MeshStandardMaterial({
        color: edgeColor,
        metalness: 0.28,
        roughness: 0.42,
      });
      this.registerEdgePrimaryMaterial(edge.id, primaryMat);

      if (edge.kind.kind === "pipe") {
        const trims = edgeTrims.get(edge.id) ?? { startTrim: 0, endTrim: 0 };
        let tStart = trims.startTrim;
        let tEnd = trims.endTrim;
        if (tStart + tEnd > fullLen * 0.94) {
          const scale = (fullLen * 0.94) / (tStart + tEnd);
          tStart *= scale;
          tEnd *= scale;
        }
        const segStart = pA.clone().addScaledVector(dir, tStart);
        const segEnd = pB.clone().addScaledVector(dir, -tEnd);
        this.buildStraightPipe(edge.id, segStart, segEnd, r, primaryMat, weldMat, isColliding);
      } else if (edge.kind.kind === "valve") {
        this.buildValve(
          edge,
          pA,
          pB,
          dir,
          fullLen,
          r,
          primaryMat,
          flangeMat,
          handwheelMat,
          isColliding,
        );
      } else if (edge.kind.kind === "pump") {
        this.buildPump(
          edge,
          pA,
          pB,
          dir,
          fullLen,
          r,
          primaryMat,
          flangeMat,
          motorMat,
          skidMat,
          isColliding,
        );
      }

      // Flow directional arrow (visible in velocity & head modes)
      const hEdge = this.lookup.hydEdges.get(edge.id);
      if (hEdge && Math.abs(hEdge.flowM3S) > 1e-8 && fullLen > r * 2.2) {
        const flowSign = hEdge.flowM3S >= 0 ? 1 : -1;
        const flowDir = dir.clone().multiplyScalar(flowSign);
        const arrowPos = pA.clone().lerp(pB, 0.5);
        if (edge.kind.kind !== "pipe") {
          // Lift slightly above equipment silhouette so cone stays crisp & visible
          const up = Math.abs(dir.dot(WORLD_Z)) > 0.9 ? WORLD_Y : WORLD_Z;
          arrowPos.addScaledVector(up, r * 2.4);
        }
        const arrowLen = Math.min(fullLen * 0.34, Math.max(r * 3.1, this.boundsDiag * 0.018));
        const arrowRad = Math.max(r * 1.25, arrowLen * 0.36);
        const coneGeo = new THREE.ConeGeometry(arrowRad, arrowLen, 14);
        const cone = new THREE.Mesh(coneGeo, flowArrowMat);
        cone.position.copy(arrowPos);
        cone.quaternion.copy(makeYAlignedQuaternion(flowDir));
        this.flowArrowsGroup.add(cone);
      }
    }

    this.renderedBends = elbowByNode.size;
    // 2. Build smooth curved 3D elbows (split into 2 half-arcs so each half maps to its edge)
    for (const elbow of elbowByNode.values()) {
      this.buildSmoothElbow(elbow, weldMat);
    }

    const loads = new Map<number, { text: string; anchor: THREE.Vector3 }>();
    const loadMaterial = new THREE.MeshBasicMaterial({ color: COLOR_POINT_LOAD });
    // 3. Build nodes (junctions, vessels/reservoirs, and 3D supports)
    for (const node of network.nodes) {
      const edgesAtNode = incident.get(node.id) ?? [];
      const elbow = elbowByNode.get(node.id);
      const maxR =
        edgesAtNode.length > 0
          ? Math.max(...edgesAtNode.map((e) => this.visualPipeRadius(e.kind.dn)))
          : this.visualPipeRadius(150);

      // Compute primary tangent direction at node for orienting supports & vessel nozzles
      let nodeTangent = new THREE.Vector3(1, 0, 0);
      let outwardNozzleDir = new THREE.Vector3(-1, 0, 0);
      if (elbow) {
        nodeTangent = elbow.midTangent.clone();
      } else if (edgesAtNode.length > 0) {
        const e0 = edgesAtNode[0];
        const otherId = e0.from === node.id ? e0.to : e0.from;
        const other = this.lookup.nodes.get(otherId);
        if (other) {
          const v = vec3ToThree(other.position).sub(vec3ToThree(node.position));
          if (v.lengthSq() > 1e-8) {
            nodeTangent = v.normalize();
            outwardNozzleDir = nodeTangent.clone().negate();
          }
        }
      }

      const pNode = vec3ToThree(node.position);
      const supportAnchor = elbow ? elbow.midpoint : pNode;
      const components = formatLoadComponents(node.externalLoadKn);
      if (components.length && node.externalLoadKn) {
        const anchor = this.buildPointLoad(node.externalLoadKn, supportAnchor, maxR, loadMaterial);
        loads.set(node.id, { text: components.join(" · "), anchor });
      }

      // Watertight joint sphere for tees, miter bends, endpoints, or clickable node markers
      const needsJointSphere =
        !elbow ||
        node.hydraulic.kind !== "junction" ||
        node.support.kind !== "free" ||
        edgesAtNode.length !== 2;

      if (needsJointSphere) {
        const jointColor =
          node.hydraulic.kind === "reservoir" || node.hydraulic.kind === "tank"
            ? COLOR_FLANGE
            : node.support.kind !== "free"
              ? (SUPPORT_COLOR.get(node.support.kind) ?? COLOR_SUPPORT)
              : COLOR_WELD_RING;
        const jointMat = new THREE.MeshStandardMaterial({
          color: jointColor,
          metalness: 0.35,
          roughness: 0.4,
        });
        const jointRadius = elbow ? maxR * 0.42 : maxR * 1.12;
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(jointRadius, 16, 12), jointMat);
        sphere.position.copy(supportAnchor);
        this.registerPickable(sphere, { kind: "node", id: node.id }, jointMat);
        this.modelGroup.add(sphere);
      }

      // Translucent industrial vessel / reservoir end
      if (node.hydraulic.kind === "reservoir" || node.hydraulic.kind === "tank") {
        this.buildVesselEnd(node, pNode, outwardNozzleDir, maxR, flangeMat);
      }

      // 3D Structural Support
      if (node.support.kind !== "free") {
        this.buildSupport(node, supportAnchor, nodeTangent, maxR, baseplateMat);
      }
    }

    // 4. Build translucent obstacle envelopes with crisp wireframes
    for (const obs of network.obstacles) {
      this.buildObstacle(obs);
    }

    // 5. Build DOM node & pump labels
    this.buildLabels(network.nodes, network.edges, elbowByNode, loads);

    // Ensure flow arrows visibility matches current mode
    this.flowArrowsGroup.visible = this.colorMode === "velocity" || this.colorMode === "head";
    this.rebuildDeformed();
  }

  // ---------------------------------------------------------------------------
  // Deformed shape
  // ---------------------------------------------------------------------------

  /** Ghosts (or restores) every material of the undeformed model. */
  private setModelGhosted(ghost: boolean): void {
    this.modelGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh | THREE.LineSegments;
      const mats = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
      if (!mats) return;
      for (const mat of Array.isArray(mats) ? mats : [mats]) {
        const ud = mat.userData as { ghostBase?: { opacity: number; transparent: boolean; depthWrite: boolean } };
        if (ghost) {
          if (!ud.ghostBase) ud.ghostBase = { opacity: mat.opacity, transparent: mat.transparent, depthWrite: mat.depthWrite };
          mat.transparent = true;
          mat.opacity = Math.min(ud.ghostBase.opacity, GHOST_OPACITY);
          mat.depthWrite = false;
        } else if (ud.ghostBase) {
          mat.opacity = ud.ghostBase.opacity;
          mat.transparent = ud.ghostBase.transparent;
          mat.depthWrite = ud.ghostBase.depthWrite;
          delete ud.ghostBase;
        }
        mat.needsUpdate = true;
      }
    });
  }

  private rebuildDeformed(): void {
    disposeObjectTree(this.deformedGroup);
    const points = this.deformPoints;
    if (!points || !this.bundle || !this.lookup) {
      this.setModelGhosted(false);
      return;
    }
    this.setModelGhosted(true);
    const scale = this.deformScale;
    const plain = new Map<number, CasePoint>();
    const bends = new Map<number, Partial<Record<"near" | "mid" | "far", CasePoint>>>();
    for (const p of points) {
      if (p.bendPoint) {
        const entry = bends.get(p.nodeId) ?? {};
        entry[p.bendPoint] = p;
        bends.set(p.nodeId, entry);
      } else {
        plain.set(p.nodeId, p);
      }
    }
    const deformed = (p: CasePoint) => vec3ToThree(p.positionM).addScaledVector(vec3ToThree(p.disp.translationM), scale);
    /** End point of an element at `nodeId`: the node itself, or the bend tangent point on this element. */
    const endPoint = (nodeId: number, towards: THREE.Vector3): CasePoint | undefined => {
      const direct = plain.get(nodeId);
      if (direct) return direct;
      const b = bends.get(nodeId);
      const candidates = [b?.near, b?.far].filter((x): x is CasePoint => !!x);
      return candidates.sort((x, y) => vec3ToThree(x.positionM).distanceTo(towards) - vec3ToThree(y.positionM).distanceTo(towards))[0];
    };
    const mat = new THREE.MeshStandardMaterial({ color: COLOR_DEFORMED, metalness: 0.15, roughness: 0.4 });
    const addTube = (curve: THREE.Curve<THREE.Vector3>, radius: number, segments: number) => {
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, segments, radius, 10, false), mat);
      this.deformedGroup.add(mesh);
    };

    for (const edge of this.bundle.network.edges) {
      const a = this.lookup.nodes.get(edge.from);
      const b = this.lookup.nodes.get(edge.to);
      if (!a || !b) continue;
      const pa = endPoint(edge.from, vec3ToThree(b.position));
      const pb = endPoint(edge.to, vec3ToThree(a.position));
      if (!pa || !pb) continue;
      const A = vec3ToThree(pa.positionM);
      const B = vec3ToThree(pb.positionM);
      const L = A.distanceTo(B);
      if (L < 1e-6) continue;
      const t = B.clone().sub(A).divideScalar(L);
      // Cubic Hermite through the end displacements with the slopes given by the end rotations
      // (du/ds = θ × t for small rotations): the beam's own deflected shape between its ends.
      const uA = vec3ToThree(pa.disp.translationM).multiplyScalar(scale);
      const uB = vec3ToThree(pb.disp.translationM).multiplyScalar(scale);
      const sA = vec3ToThree(pa.disp.rotationRad).cross(t).multiplyScalar(scale * L);
      const sB = vec3ToThree(pb.disp.rotationRad).cross(t).multiplyScalar(scale * L);
      const pts: THREE.Vector3[] = [];
      const n = 16;
      for (let i = 0; i <= n; i++) {
        const x = i / n;
        const h00 = 2 * x ** 3 - 3 * x ** 2 + 1;
        const h10 = x ** 3 - 2 * x ** 2 + x;
        const h01 = -2 * x ** 3 + 3 * x ** 2;
        const h11 = x ** 3 - x ** 2;
        pts.push(A.clone().lerp(B, x)
          .addScaledVector(uA, h00).addScaledVector(sA, h10).addScaledVector(uB, h01).addScaledVector(sB, h11));
      }
      addTube(new THREE.CatmullRomCurve3(pts), this.visualPipeRadius(edge.kind.dn) * 0.5, 24);
    }
    // Bends: through the deformed near, mid and far points.
    for (const [nodeId, b] of bends) {
      if (!b.near || !b.mid || !b.far) continue;
      const near = deformed(b.near);
      const mid = deformed(b.mid);
      const far = deformed(b.far);
      const ctrl = mid.clone().multiplyScalar(2).sub(near.clone().add(far).multiplyScalar(0.5));
      const dn = Math.max(...this.bundle.network.edges.filter((e) => e.from === nodeId || e.to === nodeId).map((e) => e.kind.dn), 50);
      addTube(new THREE.QuadraticBezierCurve3(near, ctrl, far), this.visualPipeRadius(dn) * 0.5, 16);
    }
    // Small markers at the reported points.
    const markerGeo = new THREE.SphereGeometry(Math.max(this.boundsDiag * 0.0025, 0.02), 10, 8);
    for (const p of points) {
      const m = new THREE.Mesh(markerGeo, mat);
      m.position.copy(deformed(p));
      this.deformedGroup.add(m);
    }
  }

  private buildGroundGrid(): void {
    const step = niceGridStep(this.boundsSpanXY);
    const halfSpan = Math.max(this.boundsSpanXY * 0.95, step * 7);
    const halfSteps = Math.max(6, Math.min(28, Math.ceil(halfSpan / step)));
    const extent = halfSteps * step;

    const cx = Math.round(this.boundsCenter.x / step) * step;
    const cy = Math.round(this.boundsCenter.y / step) * step;
    const z = this.boundsMinZ - 0.01;

    const minorColor = new THREE.Color("#cfd8e3");
    const majorColor = new THREE.Color("#b6c2cf");

    const positions: number[] = [];
    const colors: number[] = [];

    const pushLine = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      isMajor: boolean,
    ) => {
      positions.push(x1, y1, z, x2, y2, z);
      const c = isMajor ? majorColor : minorColor;
      colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    };

    for (let i = -halfSteps; i <= halfSteps; i++) {
      const isMajor = i % 5 === 0;
      const x = cx + i * step;
      pushLine(x, cy - extent, x, cy + extent, isMajor);
      const y = cy + i * step;
      pushLine(cx - extent, y, cx + extent, y, isMajor);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });

    const lines = new THREE.LineSegments(geo, mat);
    this.gridGroup.add(lines);
  }

  private buildStraightPipe(
    edgeId: number,
    start: THREE.Vector3,
    end: THREE.Vector3,
    r: number,
    pipeMat: THREE.MeshStandardMaterial,
    weldMat: THREE.MeshStandardMaterial,
    isColliding: boolean,
  ): void {
    const delta = end.clone().sub(start);
    const len = delta.length();
    if (len < 1e-4) return;

    const dir = delta.clone().divideScalar(len);
    const mid = start.clone().add(end).multiplyScalar(0.5);
    const quat = makeYAlignedQuaternion(dir);

    const cylGeo = new THREE.CylinderGeometry(r, r, len, 20, 1, false);
    const mesh = new THREE.Mesh(cylGeo, pipeMat);
    mesh.position.copy(mid);
    mesh.quaternion.copy(quat);
    this.registerPickable(mesh, { kind: "edge", id: edgeId }, pipeMat);
    this.modelGroup.add(mesh);

    // Subtle dark weld-ring collars at straight pipe ends
    const ringThick = Math.min(Math.max(r * 0.22, 0.012), len * 0.12);
    if (len > ringThick * 3.5) {
      const ringGeo = new THREE.CylinderGeometry(r * 1.07, r * 1.07, ringThick, 20);
      const ringA = new THREE.Mesh(ringGeo, weldMat);
      ringA.position.copy(start).addScaledVector(dir, ringThick * 0.65);
      ringA.quaternion.copy(quat);
      this.modelGroup.add(ringA);

      const ringB = new THREE.Mesh(ringGeo, weldMat);
      ringB.position.copy(end).addScaledVector(dir, -ringThick * 0.65);
      ringB.quaternion.copy(quat);
      this.modelGroup.add(ringB);
    }

    if (isColliding) {
      const warnMat = new THREE.MeshBasicMaterial({
        color: COLOR_COLLISION,
        wireframe: true,
        transparent: true,
        opacity: 0.55,
      });
      const warnMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 1.24, r * 1.24, len, 12, 1, true),
        warnMat,
      );
      warnMesh.position.copy(mid);
      warnMesh.quaternion.copy(quat);
      this.modelGroup.add(warnMesh);
    }
  }

  private buildSmoothElbow(elbow: ElbowSpec, weldMat: THREE.MeshStandardMaterial): void {
    const halfAngle = elbow.turnAngle * 0.5;
    const curveA = new CircularArcCurve3D(
      elbow.arcCenter,
      elbow.e1,
      elbow.e2,
      elbow.rEff,
      0,
      halfAngle,
    );
    const curveB = new CircularArcCurve3D(
      elbow.arcCenter,
      elbow.e1,
      elbow.e2,
      elbow.rEff,
      halfAngle,
      elbow.turnAngle,
    );

    const matA = new THREE.MeshStandardMaterial({
      color: this.getEdgeColorHex(elbow.edgeA),
      metalness: 0.28,
      roughness: 0.42,
    });
    this.registerEdgePrimaryMaterial(elbow.edgeA.id, matA);

    const matB = new THREE.MeshStandardMaterial({
      color: this.getEdgeColorHex(elbow.edgeB),
      metalness: 0.28,
      roughness: 0.42,
    });
    this.registerEdgePrimaryMaterial(elbow.edgeB.id, matB);

    const tubeA = new THREE.Mesh(
      new THREE.TubeGeometry(curveA, 12, elbow.pipeRadius, 20, false),
      matA,
    );
    this.registerPickable(tubeA, { kind: "edge", id: elbow.edgeA.id }, matA);
    this.modelGroup.add(tubeA);

    const tubeB = new THREE.Mesh(
      new THREE.TubeGeometry(curveB, 12, elbow.pipeRadius, 20, false),
      matB,
    );
    this.registerPickable(tubeB, { kind: "edge", id: elbow.edgeB.id }, matB);
    this.modelGroup.add(tubeB);

    // Subtle tangent butt-weld collar rings at both ends of the elbow
    const ringThick = Math.max(elbow.pipeRadius * 0.18, 0.01);
    const ringGeo = new THREE.CylinderGeometry(
      elbow.pipeRadius * 1.065,
      elbow.pipeRadius * 1.065,
      ringThick,
      20,
    );
    const tanStart = curveA.getTangent(0);
    const ringStart = new THREE.Mesh(ringGeo, weldMat);
    ringStart.position.copy(elbow.tangentA);
    ringStart.quaternion.copy(makeYAlignedQuaternion(tanStart));
    this.modelGroup.add(ringStart);

    const tanEnd = curveB.getTangent(1);
    const ringEnd = new THREE.Mesh(ringGeo, weldMat);
    ringEnd.position.copy(elbow.tangentB);
    ringEnd.quaternion.copy(makeYAlignedQuaternion(tanEnd));
    this.modelGroup.add(ringEnd);
  }

  private buildValve(
    edge: PipingEdge,
    pA: THREE.Vector3,
    pB: THREE.Vector3,
    dir: THREE.Vector3,
    len: number,
    r: number,
    bodyMat: THREE.MeshStandardMaterial,
    flangeMat: THREE.MeshStandardMaterial,
    handwheelMat: THREE.MeshStandardMaterial,
    isColliding: boolean,
  ): void {
    const group = new THREE.Group();
    group.position.copy(pA).add(pB).multiplyScalar(0.5);
    group.quaternion.copy(makeEdgeQuaternion(dir));

    const valveLen = Math.min(len * 0.78, Math.max(r * 6.2, 0.48));
    const halfValve = valveLen * 0.5;
    const target: Exclude<SelectionTarget, null> = { kind: "edge", id: edge.id };

    // Connecting pipe stubs if edge is longer than valve body
    const stubLen = (len - valveLen) * 0.5;
    if (stubLen > 0.01) {
      const stubGeo = new THREE.CylinderGeometry(r, r, stubLen, 18);
      stubGeo.rotateZ(Math.PI * 0.5);

      const stubL = new THREE.Mesh(stubGeo, bodyMat);
      stubL.position.set(-halfValve - stubLen * 0.5, 0, 0);
      this.registerPickable(stubL, target, bodyMat);
      group.add(stubL);

      const stubR = new THREE.Mesh(stubGeo, bodyMat);
      stubR.position.set(halfValve + stubLen * 0.5, 0, 0);
      this.registerPickable(stubR, target, bodyMat);
      group.add(stubR);
    }

    // Two opposing truncated cones (classic industrial gate/globe valve body)
    const coneLen = halfValve * 0.92;
    const coneLGeo = new THREE.CylinderGeometry(r * 0.76, r * 1.28, coneLen, 20);
    coneLGeo.rotateZ(-Math.PI * 0.5);
    const coneL = new THREE.Mesh(coneLGeo, bodyMat);
    coneL.position.set(-coneLen * 0.5, 0, 0);
    this.registerPickable(coneL, target, bodyMat);
    group.add(coneL);

    const coneRGeo = new THREE.CylinderGeometry(r * 1.28, r * 0.76, coneLen, 20);
    coneRGeo.rotateZ(-Math.PI * 0.5);
    const coneR = new THREE.Mesh(coneRGeo, bodyMat);
    coneR.position.set(coneLen * 0.5, 0, 0);
    this.registerPickable(coneR, target, bodyMat);
    group.add(coneR);

    // Central bonnet housing along +Z
    const bonnetH = r * 1.45;
    const bonnetGeo = new THREE.CylinderGeometry(r * 0.62, r * 0.92, bonnetH, 18);
    bonnetGeo.rotateX(Math.PI * 0.5);
    const bonnet = new THREE.Mesh(bonnetGeo, bodyMat);
    bonnet.position.set(0, 0, bonnetH * 0.55);
    this.registerPickable(bonnet, target, bodyMat);
    group.add(bonnet);

    // Two end flanges
    const flangeThick = Math.min(Math.max(r * 0.36, 0.02), valveLen * 0.15);
    const flangeGeo = new THREE.CylinderGeometry(r * 1.62, r * 1.62, flangeThick, 22);
    flangeGeo.rotateZ(Math.PI * 0.5);

    const flangeL = new THREE.Mesh(flangeGeo, flangeMat);
    flangeL.position.set(-halfValve, 0, 0);
    this.registerPickable(flangeL, target);
    group.add(flangeL);

    const flangeR = new THREE.Mesh(flangeGeo, flangeMat);
    flangeR.position.set(halfValve, 0, 0);
    this.registerPickable(flangeR, target);
    group.add(flangeR);

    // Vertical stem along +Z
    const stemH = r * 2.5;
    const stemGeo = new THREE.CylinderGeometry(r * 0.2, r * 0.2, stemH, 12);
    stemGeo.rotateX(Math.PI * 0.5);
    const stem = new THREE.Mesh(stemGeo, flangeMat);
    stem.position.set(0, 0, r * 1.1 + stemH * 0.5);
    this.registerPickable(stem, target);
    group.add(stem);

    // Red torus handwheel + 3 spokes
    const wheelZ = r * 1.1 + stemH;
    const wheelR = r * 1.2;
    const wheelGeo = new THREE.TorusGeometry(wheelR, r * 0.16, 10, 24);
    const wheel = new THREE.Mesh(wheelGeo, handwheelMat);
    wheel.position.set(0, 0, wheelZ);
    this.registerPickable(wheel, target);
    group.add(wheel);

    const spokeGeo = new THREE.CylinderGeometry(r * 0.1, r * 0.1, wheelR * 2, 8);
    for (let i = 0; i < 3; i++) {
      const spoke = new THREE.Mesh(spokeGeo, handwheelMat);
      spoke.position.set(0, 0, wheelZ);
      spoke.rotation.z = (i * Math.PI) / 3;
      group.add(spoke);
    }

    // Closed-valve indicator disc if explicitly shut
    if (edge.kind.kind === "valve" && edge.kind.open === false) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 0.36, 12, 10), handwheelMat);
      cap.position.set(0, 0, wheelZ + r * 0.22);
      group.add(cap);
    }

    if (isColliding) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(valveLen * 1.1, r * 3.4, r * 4.5),
        new THREE.MeshBasicMaterial({
          color: COLOR_COLLISION,
          wireframe: true,
          transparent: true,
          opacity: 0.55,
        }),
      );
      box.position.set(0, 0, r * 1.2);
      group.add(box);
    }

    this.modelGroup.add(group);
  }

  private buildPump(
    edge: PipingEdge,
    pA: THREE.Vector3,
    pB: THREE.Vector3,
    dir: THREE.Vector3,
    len: number,
    r: number,
    voluteMat: THREE.MeshStandardMaterial,
    flangeMat: THREE.MeshStandardMaterial,
    motorMat: THREE.MeshStandardMaterial,
    skidMat: THREE.MeshStandardMaterial,
    isColliding: boolean,
  ): void {
    const group = new THREE.Group();
    group.position.copy(pA).add(pB).multiplyScalar(0.5);
    group.quaternion.copy(makeEdgeQuaternion(dir));

    const pumpSpan = Math.min(len * 0.85, Math.max(r * 7.6, 0.72));
    const halfSpan = pumpSpan * 0.5;
    const target: Exclude<SelectionTarget, null> = { kind: "edge", id: edge.id };

    // Connecting pipe stubs if edge is longer than pump span
    const stubLen = (len - pumpSpan) * 0.5;
    if (stubLen > 0.01) {
      const stubGeo = new THREE.CylinderGeometry(r, r, stubLen, 18);
      stubGeo.rotateZ(Math.PI * 0.5);

      const stubL = new THREE.Mesh(stubGeo, voluteMat);
      stubL.position.set(-halfSpan - stubLen * 0.5, 0, 0);
      this.registerPickable(stubL, target, voluteMat);
      group.add(stubL);

      const stubR = new THREE.Mesh(stubGeo, voluteMat);
      stubR.position.set(halfSpan + stubLen * 0.5, 0, 0);
      this.registerPickable(stubR, target, voluteMat);
      group.add(stubR);
    }

    // Suction & discharge nozzles
    const nozzleGeo = new THREE.CylinderGeometry(r * 1.06, r * 1.06, pumpSpan, 20);
    nozzleGeo.rotateZ(Math.PI * 0.5);
    const nozzle = new THREE.Mesh(nozzleGeo, voluteMat);
    this.registerPickable(nozzle, target, voluteMat);
    group.add(nozzle);

    // Inlet & outlet flanges
    const flangeThick = Math.min(Math.max(r * 0.36, 0.022), pumpSpan * 0.14);
    const flangeGeo = new THREE.CylinderGeometry(r * 1.65, r * 1.65, flangeThick, 22);
    flangeGeo.rotateZ(Math.PI * 0.5);

    const flangeIn = new THREE.Mesh(flangeGeo, flangeMat);
    flangeIn.position.set(-halfSpan, 0, 0);
    this.registerPickable(flangeIn, target);
    group.add(flangeIn);

    const flangeOut = new THREE.Mesh(flangeGeo, flangeMat);
    flangeOut.position.set(halfSpan, 0, 0);
    this.registerPickable(flangeOut, target);
    group.add(flangeOut);

    // Centrifugal volute casing (cylinder aligned along local +Y shaft axis)
    const voluteR = r * 2.05;
    const voluteWidth = r * 1.55;
    const voluteGeo = new THREE.CylinderGeometry(voluteR, voluteR, voluteWidth, 26);
    const volute = new THREE.Mesh(voluteGeo, voluteMat);
    volute.position.set(0, 0, r * 0.18);
    this.registerPickable(volute, target, voluteMat);
    group.add(volute);

    // Bearing housing & shaft coupling along +Y
    const couplingLen = r * 1.35;
    const coupling = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.72, r * 0.88, couplingLen, 16),
      flangeMat,
    );
    coupling.position.set(0, voluteWidth * 0.5 + couplingLen * 0.5, 0);
    this.registerPickable(coupling, target);
    group.add(coupling);

    // Offset charcoal electric motor along +Y
    const motorR = r * 1.58;
    const motorLen = r * 3.1;
    const motorY = voluteWidth * 0.5 + couplingLen + motorLen * 0.5;
    const motor = new THREE.Mesh(
      new THREE.CylinderGeometry(motorR, motorR, motorLen, 24),
      motorMat,
    );
    motor.position.set(0, motorY, 0);
    this.registerPickable(motor, target);
    group.add(motor);

    // Motor cooling fin rings + terminal box
    const finGeo = new THREE.CylinderGeometry(motorR * 1.07, motorR * 1.07, r * 0.18, 24);
    for (const offset of [-0.95, -0.32, 0.32, 0.95]) {
      const fin = new THREE.Mesh(finGeo, motorMat);
      fin.position.set(0, motorY + offset * r, 0);
      group.add(fin);
    }

    const termBox = new THREE.Mesh(
      new THREE.BoxGeometry(r * 0.95, r * 1.0, r * 0.75),
      motorMat,
    );
    termBox.position.set(0, motorY, motorR + r * 0.3);
    group.add(termBox);

    // Pump & motor mounting feet
    const footH = r * 1.05;
    const footYMin = -voluteWidth * 0.65;
    const footYMax = motorY + motorLen * 0.55;
    const skidYCenter = (footYMin + footYMax) * 0.5;
    const skidYLen = footYMax - footYMin + r * 1.1;
    const skidXLen = Math.max(pumpSpan * 0.92, voluteR * 2.2);

    const motorFoot = new THREE.Mesh(
      new THREE.BoxGeometry(motorR * 1.55, motorLen * 0.72, footH),
      flangeMat,
    );
    motorFoot.position.set(0, motorY, -motorR - footH * 0.22);
    group.add(motorFoot);

    // Concrete foundation skid pad underneath volute + motor
    const skidH = Math.max(r * 1.35, 0.22);
    const skidTopZ = -voluteR + r * 0.05;
    const skid = new THREE.Mesh(
      new THREE.BoxGeometry(skidXLen, skidYLen, skidH),
      skidMat,
    );
    skid.position.set(0, skidYCenter, skidTopZ - skidH * 0.5);
    this.registerPickable(skid, target);
    group.add(skid);

    if (isColliding) {
      const warn = new THREE.Mesh(
        new THREE.BoxGeometry(skidXLen * 1.08, skidYLen * 1.05, voluteR * 2.6),
        new THREE.MeshBasicMaterial({
          color: COLOR_COLLISION,
          wireframe: true,
          transparent: true,
          opacity: 0.55,
        }),
      );
      warn.position.set(0, skidYCenter, 0);
      group.add(warn);
    }

    this.modelGroup.add(group);
  }

  private buildVesselEnd(
    node: PipingNode,
    pNode: THREE.Vector3,
    outwardDir: THREE.Vector3,
    pipeR: number,
    flangeMat: THREE.MeshStandardMaterial,
  ): void {
    const target: Exclude<SelectionTarget, null> = { kind: "node", id: node.id };

    // Nozzle flange at the pipe connection point
    const flange = new THREE.Mesh(
      new THREE.CylinderGeometry(pipeR * 1.65, pipeR * 1.65, Math.max(pipeR * 0.36, 0.025), 20),
      flangeMat,
    );
    flange.position.copy(pNode);
    flange.quaternion.copy(makeYAlignedQuaternion(outwardDir));
    this.registerPickable(flange, target);
    this.modelGroup.add(flange);

    // Compute clean vessel dimensions proportional to both tank diameter and scene scale
    const rawTankR =
      node.hydraulic.kind === "tank" && node.hydraulic.diameterM > 0
        ? node.hydraulic.diameterM * 0.5
        : pipeR * 4.5;
    const vesselR = THREE.MathUtils.clamp(
      rawTankR,
      pipeR * 3.2,
      Math.max(pipeR * 7.5, this.boundsDiag * 0.095),
    );
    const bodyHeight = vesselR * 2.15;

    // Offset vessel center horizontally behind the nozzle so nozzle plugs into vessel shell
    const horizOut = new THREE.Vector3(outwardDir.x, outwardDir.y, 0);
    if (horizOut.lengthSq() < 1e-4) {
      horizOut.set(-1, 0, 0);
    } else {
      horizOut.normalize();
    }

    const vesselCenter = pNode.clone().addScaledVector(horizOut, vesselR + pipeR * 0.4);
    // Keep bottom of vessel near or above ground level
    const minCenterZ = this.boundsMinZ + vesselR * 0.9 + bodyHeight * 0.5;
    if (vesselCenter.z < minCenterZ) {
      vesselCenter.z = minCenterZ;
    }

    const vesselMat = new THREE.MeshStandardMaterial({
      color: COLOR_VESSEL,
      transparent: true,
      opacity: 0.34,
      metalness: 0.15,
      roughness: 0.65,
      depthWrite: false,
    });

    const vesselGroup = new THREE.Group();
    vesselGroup.position.copy(vesselCenter);

    // Vertical cylinder shell (Z-up -> rotate CylinderGeometry by +90 deg around X)
    const shellGeo = new THREE.CylinderGeometry(vesselR, vesselR, bodyHeight, 28, 1, true);
    shellGeo.rotateX(Math.PI * 0.5);
    const shell = new THREE.Mesh(shellGeo, vesselMat);
    this.registerPickable(shell, target, vesselMat);
    vesselGroup.add(shell);

    // Ellipsoidal top & bottom heads
    const headGeo = new THREE.SphereGeometry(vesselR, 28, 12, 0, Math.PI * 2, 0, Math.PI * 0.5);
    headGeo.rotateX(Math.PI * 0.5);

    const topHead = new THREE.Mesh(headGeo, vesselMat);
    topHead.scale.set(1, 1, 0.55);
    topHead.position.z = bodyHeight * 0.5;
    this.registerPickable(topHead, target, vesselMat);
    vesselGroup.add(topHead);

    const botHead = new THREE.Mesh(headGeo, vesselMat);
    botHead.scale.set(1, 1, -0.55);
    botHead.position.z = -bodyHeight * 0.5;
    this.registerPickable(botHead, target, vesselMat);
    vesselGroup.add(botHead);

    // Crisp subtle seam rings on the vessel cylinder
    const seamMat = new THREE.LineBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.45,
    });
    const ringPts: THREE.Vector3[] = [];
    const segs = 36;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a) * vesselR, Math.sin(a) * vesselR, 0));
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    const topRing = new THREE.Line(ringGeo, seamMat);
    topRing.position.z = bodyHeight * 0.5;
    vesselGroup.add(topRing);

    const botRing = new THREE.Line(ringGeo, seamMat);
    botRing.position.z = -bodyHeight * 0.5;
    vesselGroup.add(botRing);

    // Short connecting nozzle stub from node into vessel shell
    const stubVec = vesselCenter.clone().sub(pNode);
    stubVec.z = 0;
    const stubDist = Math.max(0.02, stubVec.length() - vesselR * 0.85);
    const stub = new THREE.Mesh(
      new THREE.CylinderGeometry(pipeR * 1.04, pipeR * 1.04, stubDist, 16),
      flangeMat,
    );
    stub.position.copy(pNode).addScaledVector(horizOut, stubDist * 0.5);
    stub.quaternion.copy(makeYAlignedQuaternion(horizOut));
    this.modelGroup.add(stub);

    this.modelGroup.add(vesselGroup);
  }

  private buildSupport(
    node: PipingNode,
    anchor: THREE.Vector3,
    tangent: THREE.Vector3,
    r: number,
    baseplateMat: THREE.MeshStandardMaterial,
  ): void {
    const kind = node.support.kind;
    if (kind === "free") return;

    const supportMat = new THREE.MeshStandardMaterial({
      color: SUPPORT_COLOR.get(kind) ?? COLOR_SUPPORT,
      metalness: 0.25,
      roughness: 0.42,
    });
    const target: Exclude<SelectionTarget, null> = { kind: "node", id: node.id };

    const group = new THREE.Group();
    group.position.copy(anchor);

    // Local X follows the pipe's horizontal heading so saddles, guides and stops stay upright in Z.
    const horizTan = new THREE.Vector3(tangent.x, tangent.y, 0);
    const verticalRun = horizTan.lengthSq() <= 1e-5;
    if (!verticalRun) {
      horizTan.normalize();
      group.rotation.z = Math.atan2(horizTan.y, horizTan.x);
    }

    const addPart = (mesh: THREE.Mesh, isPrimary = true) => {
      this.registerPickable(mesh, target, isPrimary ? supportMat : undefined);
      group.add(mesh);
    };
    /** Restraint arrow: a cone whose tip sits at `tip`, pointing along `dir` (local axes). */
    const arrow = (tip: THREE.Vector3, dir: THREE.Vector3, len = r * 1.5) => {
      const geo = new THREE.ConeGeometry(len * 0.42, len, 14);
      const cone = new THREE.Mesh(geo, supportMat);
      cone.quaternion.copy(makeYAlignedQuaternion(dir.clone().normalize()));
      cone.position.copy(tip).addScaledVector(dir.clone().normalize(), -len * 0.5);
      addPart(cone);
    };
    /** Vertical stanchion from below the pipe down toward grade, with a baseplate. */
    const stanchion = (top: number) => {
      const heightAboveGround = Math.max(0, anchor.z - this.boundsMinZ + top);
      const maxPostH = Math.max(r * 20, Math.min(9.0, this.boundsDiag * 0.45));
      const postH = THREE.MathUtils.clamp(heightAboveGround, r * 2.4, maxPostH);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.42, r * 0.48, postH, 12), supportMat);
      post.rotation.x = Math.PI * 0.5;
      post.position.set(0, 0, top - postH * 0.5);
      addPart(post);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(r * 3.1, r * 3.1, r * 0.38), baseplateMat);
      plate.position.set(0, 0, top - postH);
      addPart(plate, false);
    };
    const coil = (axis: "x" | "y" | "z", at: THREE.Vector3, radius: number, turns: number, pitch: number) => {
      const geo = new THREE.TorusGeometry(radius, radius * 0.14, 8, 18);
      for (let i = 0; i < turns; i++) {
        const ring = new THREE.Mesh(geo, supportMat);
        const offset = (i - (turns - 1) / 2) * pitch;
        ring.position.copy(at);
        if (axis === "z") ring.position.z += offset;
        if (axis === "x") { ring.rotation.y = Math.PI / 2; ring.position.x += offset; }
        if (axis === "y") { ring.rotation.x = Math.PI / 2; ring.position.y += offset; }
        addPart(ring);
      }
    };

    if (kind === "anchor") {
      // Encasing block, gussets and a hatched-looking heavy baseplate: fixed in all six DOF.
      addPart(new THREE.Mesh(new THREE.BoxGeometry(r * 2.5, r * 2.7, r * 2.6), supportMat));
      const finGeo = new THREE.BoxGeometry(r * 0.35, r * 1.15, r * 1.65);
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const fin = new THREE.Mesh(finGeo, supportMat);
          fin.position.set(sx * r * 1.35, sy * r * 1.25, -r * 0.45);
          addPart(fin);
        }
      }
      const plate = new THREE.Mesh(new THREE.BoxGeometry(r * 4.2, r * 4.2, r * 0.42), baseplateMat);
      plate.position.set(0, 0, -r * 1.48);
      addPart(plate, false);
      // Diagonal cross on the plate reads as the conventional anchor hatch.
      const barGeo = new THREE.BoxGeometry(r * 5.6, r * 0.22, r * 0.2);
      for (const ang of [Math.PI / 4, -Math.PI / 4]) {
        const bar = new THREE.Mesh(barGeo, supportMat);
        bar.rotation.z = ang;
        bar.position.set(0, 0, -r * 1.22);
        addPart(bar);
      }
    } else if (kind === "rest") {
      // Shoe on a stanchion, with an upward arrow: one-way +Z restraint (the pipe can lift off).
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(r * 2.2, r * 1.6, r * 0.5), supportMat);
      shoe.position.set(0, 0, -r * 1.25);
      addPart(shoe);
      stanchion(-r * 1.5);
      arrow(new THREE.Vector3(r * 2.1, 0, -r * 1.0), new THREE.Vector3(0, 0, 1));
    } else if (kind === "guide") {
      // Shoe on a stanchion plus two lateral plates with inward arrows: restrains ±lateral.
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(r * 2.2, r * 3.6, r * 0.5), supportMat);
      shoe.position.set(0, 0, -r * 1.25);
      addPart(shoe);
      const plateGeo = new THREE.BoxGeometry(r * 1.8, r * 0.36, r * 2.3);
      for (const sy of [-1, 1]) {
        const sidePlate = new THREE.Mesh(plateGeo, supportMat);
        sidePlate.position.set(0, sy * r * 1.62, -r * 0.1);
        addPart(sidePlate);
        arrow(new THREE.Vector3(0, sy * r * 1.85, r * 1.6), new THREE.Vector3(0, -sy, 0), r * 1.2);
      }
      stanchion(-r * 1.5);
    } else if (kind === "lineStop") {
      // Collar with two lugs bearing on a stop, with axial arrows: restrains ±axial.
      const collarGeo = new THREE.CylinderGeometry(r * 1.32, r * 1.32, r * 0.9, 20);
      collarGeo.rotateZ(Math.PI * 0.5);
      addPart(new THREE.Mesh(collarGeo, supportMat));
      const lugGeo = new THREE.BoxGeometry(r * 0.42, r * 2.6, r * 1.4);
      for (const sx of [-1, 1]) {
        const lug = new THREE.Mesh(lugGeo, supportMat);
        lug.position.set(sx * r * 0.95, 0, -r * 1.05);
        addPart(lug);
        arrow(new THREE.Vector3(sx * r * 1.25, 0, r * 1.75), new THREE.Vector3(-sx, 0, 0), r * 1.2);
      }
      stanchion(-r * 1.75);
    } else if (kind === "spring") {
      // Variable spring can above the pipe on a hanger rod, with visible coils.
      const clampGeo = new THREE.CylinderGeometry(r * 1.22, r * 1.22, r * 0.8, 20);
      clampGeo.rotateZ(Math.PI * 0.5);
      addPart(new THREE.Mesh(clampGeo, supportMat));
      const rodH = r * 2.4;
      const rodGeo = new THREE.CylinderGeometry(r * 0.16, r * 0.16, rodH, 10);
      rodGeo.rotateX(Math.PI * 0.5);
      const rod = new THREE.Mesh(rodGeo, baseplateMat);
      rod.position.set(0, 0, r * 1.1 + rodH * 0.5);
      addPart(rod, false);
      const canH = r * 2.4;
      const canGeo = new THREE.CylinderGeometry(r * 0.85, r * 0.85, canH, 18, 1, true);
      canGeo.rotateX(Math.PI * 0.5);
      const canMat = supportMat.clone();
      canMat.transparent = true;
      canMat.opacity = 0.35;
      canMat.side = THREE.DoubleSide;
      const can = new THREE.Mesh(canGeo, canMat);
      can.position.set(0, 0, r * 3.5 + canH * 0.5);
      addPart(can, false);
      coil("z", new THREE.Vector3(0, 0, r * 3.5 + canH * 0.5), r * 0.62, 5, r * 0.42);
      const top = new THREE.Mesh(new THREE.BoxGeometry(r * 3.0, r * 1.4, r * 0.3), baseplateMat);
      top.position.set(0, 0, r * 3.5 + canH + r * 0.15);
      addPart(top, false);
    } else {
      // Flexible support: a pad on springs in all three directions.
      const pad = new THREE.Mesh(new THREE.BoxGeometry(r * 2.0, r * 2.0, r * 0.5), supportMat);
      pad.position.set(0, 0, -r * 1.25);
      addPart(pad);
      coil("z", new THREE.Vector3(0, 0, -r * 2.35), r * 0.55, 4, r * 0.4);
      coil("x", new THREE.Vector3(-r * 2.1, 0, -r * 1.25), r * 0.45, 3, r * 0.35);
      coil("y", new THREE.Vector3(0, -r * 2.1, -r * 1.25), r * 0.45, 3, r * 0.35);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(r * 3.0, r * 3.0, r * 0.3), baseplateMat);
      plate.position.set(0, 0, -r * 3.35);
      addPart(plate, false);
    }

    this.modelGroup.add(group);
  }

  private buildObstacle(obs: ObstacleBox): void {
    const dx = Math.max(obs.max[0] - obs.min[0], 0.05);
    const dy = Math.max(obs.max[1] - obs.min[1], 0.05);
    const dz = Math.max(obs.max[2] - obs.min[2], 0.05);

    const cx = (obs.min[0] + obs.max[0]) * 0.5;
    const cy = (obs.min[1] + obs.max[1]) * 0.5;
    const cz = (obs.min[2] + obs.max[2]) * 0.5;

    const colliding = this.lookup?.collidingObstacleIds.has(obs.id) ?? false;

    const boxGeo = new THREE.BoxGeometry(dx, dy, dz);
    const fillMat = new THREE.MeshStandardMaterial({
      color: colliding ? COLOR_COLLISION : COLOR_OBSTACLE_FILL,
      transparent: true,
      opacity: colliding ? 0.28 : 0.2,
      roughness: 0.7,
      metalness: 0.05,
      depthWrite: false,
    });

    const boxMesh = new THREE.Mesh(boxGeo, fillMat);
    boxMesh.position.set(cx, cy, cz);
    this.registerPickable(boxMesh, { kind: "obstacle", id: obs.id });
    this.modelGroup.add(boxMesh);

    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    const edgeMat = new THREE.LineBasicMaterial({
      color: colliding ? COLOR_COLLISION : COLOR_OBSTACLE_EDGE,
      transparent: true,
      opacity: colliding ? 0.95 : 0.75,
    });
    const wire = new THREE.LineSegments(edgesGeo, edgeMat);
    wire.position.set(cx, cy, cz);
    this.modelGroup.add(wire);

    this.obstacleVisuals.set(obs.id, {
      id: obs.id,
      colliding,
      fillMat,
      edgeMat,
    });
  }

  // ---------------------------------------------------------------------------
  // Live Color Mode & Selection Highlighting
  // ---------------------------------------------------------------------------

  private applyColorMode(): void {
    if (!this.bundle) return;
    for (const edge of this.bundle.network.edges) {
      const hex = this.getEdgeColorHex(edge);
      const mats = this.edgePrimaryMaterials.get(edge.id);
      if (!mats) continue;
      for (const mat of mats) {
        mat.color.setHex(hex);
      }
    }
    this.flowArrowsGroup.visible = this.colorMode === "velocity" || this.colorMode === "head";
  }

  private applySelectionHighlight(): void {
    // Clear previous emissive highlights
    for (const mat of this.highlightedMaterials) {
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
    this.highlightedMaterials = [];

    if (this.highlightedObstacle) {
      const prev = this.highlightedObstacle;
      prev.fillMat.opacity = prev.colliding ? 0.28 : 0.2;
      prev.edgeMat.color.setHex(prev.colliding ? COLOR_COLLISION : COLOR_OBSTACLE_EDGE);
      prev.edgeMat.opacity = prev.colliding ? 0.95 : 0.75;
      this.highlightedObstacle = null;
    }

    if (!this.selection) return;

    if (this.selection.kind === "obstacle") {
      const obsVis = this.obstacleVisuals.get(this.selection.id);
      if (obsVis) {
        obsVis.fillMat.opacity = 0.34;
        obsVis.edgeMat.color.setHex(COLOR_SELECTION_EDGE);
        obsVis.edgeMat.opacity = 1.0;
        this.highlightedObstacle = obsVis;
      }
      return;
    }

    const key = targetKey(this.selection);
    if (!key) return;
    const mats = this.targetMaterials.get(key);
    if (!mats) return;

    for (const mat of mats) {
      mat.emissive.setHex(COLOR_SELECTION_EMISSIVE);
      mat.emissiveIntensity = 0.42;
      this.highlightedMaterials.push(mat);
    }
  }

  // ---------------------------------------------------------------------------
  // Crisp DOM Node Labels
  // ---------------------------------------------------------------------------

  private clearLabels(): void {
    this.labelsOverlay.textContent = "";
    this.labelEntries = [];
  }

  private buildPointLoad(
    load: NonNullable<PipingNode["externalLoadKn"]>,
    point: THREE.Vector3,
    pipeRadius: number,
    material: THREE.MeshBasicMaterial,
  ): THREE.Vector3 {
    const force = new THREE.Vector3(load[0], load[1], load[2]);
    if (force.lengthSq() < 1e-12) return point.clone().addScaledVector(WORLD_Z, pipeRadius * 3);
    const dir = force.normalize();
    const length = Math.max(pipeRadius * 4, this.boundsDiag * 0.032);
    const headLength = length * 0.3;
    const tip = point.clone().addScaledVector(dir, -pipeRadius * 1.15);
    const tail = tip.clone().addScaledVector(dir, -length);
    const orientation = makeYAlignedQuaternion(dir);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(length * 0.025, length * 0.025, length - headLength, 8), material);
    shaft.position.copy(tail).addScaledVector(dir, (length - headLength) / 2);
    shaft.quaternion.copy(orientation);
    const head = new THREE.Mesh(new THREE.ConeGeometry(length * 0.095, headLength, 12), material);
    head.position.copy(tip).addScaledVector(dir, -headLength / 2);
    head.quaternion.copy(orientation);
    this.modelGroup.add(shaft, head);
    return tail;
  }

  private buildLabels(
    nodes: PipingNode[],
    edges: PipingEdge[],
    elbowByNode: Map<number, ElbowSpec>,
    loads: Map<number, { text: string; anchor: THREE.Vector3 }>,
  ): void {
    this.clearLabels();
    if (!this.lookup) return;

    const adjacentToEquipment = new Set(edges
      .filter((edge) => edge.kind.kind !== "pipe")
      .flatMap((edge) => [edge.from, edge.to]));

    for (const node of nodes) {
      const priority = node.hydraulic.kind !== "junction" ? 3 : node.support.kind !== "free" ? 2 : 0;
      const showByDefault = nodes.length <= 30 || priority > 0 || adjacentToEquipment.has(node.id);
      const anchor = (elbowByNode.get(node.id)?.midpoint ?? vec3ToThree(node.position)).clone();
      anchor.z += this.visualPipeRadius(150) * 1.45;
      const target = { kind: "node", id: node.id } as const;
      this.addLabel(`N${node.id}`, target, anchor, priority, showByDefault, node.name);
      const load = loads.get(node.id);
      if (load) this.addLabel(load.text, target, load.anchor, 3, true, undefined, true);
    }

    for (const edge of edges) {
      if (edge.kind.kind !== "pump") continue;
      const a = this.lookup.nodes.get(edge.from);
      const b = this.lookup.nodes.get(edge.to);
      if (!a || !b) continue;
      const anchor = vec3ToThree(a.position).lerp(vec3ToThree(b.position), 0.5);
      anchor.z += this.visualPipeRadius(edge.kind.dn) * 2.8;
      this.addLabel(edge.name?.trim() || `Pump #${edge.id}`, { kind: "edge", id: edge.id }, anchor, 3, true);
    }
    this.labelsDirty = true;
  }

  private addLabel(
    text: string,
    target: Exclude<SelectionTarget, null>,
    anchor: THREE.Vector3,
    priority: number,
    showByDefault: boolean,
    description?: string,
    load = false,
  ): void {
    const el = document.createElement("button");
    el.type = "button";
    el.className = load ? "viewer-label load" : priority === 3 ? "viewer-label equipment" : "viewer-label";
    el.textContent = text;
    el.title = description ? `${text} · ${description}` : text;
    el.addEventListener("click", () => this.callbacks.onSelect(target));
    this.labelsOverlay.appendChild(el);
    this.labelEntries.push({ anchor, el, key: `${target.kind}:${target.id}`, priority, showByDefault, width: 0, height: 0 });
  }

  private updateLabelsProjection(): void {
    if (!this.showLabels || !this.labelEntries.length) return;
    const selectedKey = targetKey(this.selection);
    const interactionRank = (entry: LabelEntry) => entry.key === selectedKey ? 2 : entry.key === this.hoveredKey ? 1 : 0;
    const priority = (entry: LabelEntry) => entry.priority + interactionRank(entry) * 4;
    const ordered = [...this.labelEntries].sort((a, b) => priority(b) - priority(a) || interactionRank(b) - interactionRank(a));
    const placed: LabelRect[] = [];
    const halfW = this.viewWidth / 2;
    const halfH = this.viewHeight / 2;
    const margin = 4;

    for (const entry of ordered) {
      const highlighted = interactionRank(entry) > 0;
      this.projVec.copy(entry.anchor).project(this.camera);
      const { x, y, z } = this.projVec;
      const onScreen = Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1;
      let placement: LabelRect | undefined;
      if (onScreen && (entry.showByDefault || highlighted)) {
        entry.width ||= entry.el.offsetWidth;
        entry.height ||= entry.el.offsetHeight;
        const sx = (x + 1) * halfW;
        const sy = (1 - y) * halfH;
        const { width, height } = entry;
        const xCenter = sx - width / 2;
        const yCenter = sy - height / 2;
        const candidates = [[xCenter, sy - height - 6]];
        if (highlighted || entry.priority === 3) {
          candidates.push([xCenter, sy + 8], [sx + 10, yCenter], [sx - width - 10, yCenter]);
        }
        if (highlighted) {
          candidates.push([xCenter, sy - 2 * height - 12], [xCenter, sy + height + 14]);
        }
        for (const [left, top] of candidates) {
          if (left < margin || left + width > this.viewWidth - margin ||
              top < margin || top + height > this.viewHeight - margin) continue;
          const intersects = placed.some((rect) =>
            left < rect.x + rect.width + margin && left + width + margin > rect.x &&
            top < rect.y + rect.height + margin && top + height + margin > rect.y);
          if (intersects) continue;
          placement = { x: left, y: top, width, height };
          placed.push(placement);
          break;
        }
      }
      entry.el.style.visibility = placement ? "visible" : "hidden";
      entry.el.classList.toggle("highlighted", highlighted);
      if (placement) entry.el.style.transform = `translate3d(${placement.x.toFixed(1)}px, ${placement.y.toFixed(1)}px, 0)`;
    }
  }

  // ---------------------------------------------------------------------------
  // Live 3D Axis Gizmo
  // ---------------------------------------------------------------------------

  private renderAxisGizmo(): void {
    const canvas = this.gizmoCanvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth || canvas.width || 84;
    const cssH = canvas.clientHeight || canvas.height || 84;
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const cx = cssW * 0.5;
    const cy = cssH * 0.5;
    const radius = Math.min(cssW, cssH) * 0.44;
    const axisLen = radius * 0.72;

    // Subtle frosted circular CAD compass backdrop
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(100, 116, 139, 0.28)";
    ctx.stroke();

    // Extract camera rotation (world -> camera view space)
    this.gizmoMat3.setFromMatrix4(this.camera.matrixWorldInverse);
    const e = this.gizmoMat3.elements;

    const axes = [
      { label: "X", color: "#e03131", vx: e[0], vy: e[1], vz: e[2] },
      { label: "Y", color: "#2f9e44", vx: e[3], vy: e[4], vz: e[5] },
      { label: "Z", color: "#1971c2", vx: e[6], vy: e[7], vz: e[8] },
    ];

    // Painter's sort back-to-front by camera view Z
    axes.sort((a, b) => a.vz - b.vz);

    // Subtle origin dot
    ctx.beginPath();
    ctx.arc(cx, cy, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = "#64748b";
    ctx.fill();

    ctx.lineCap = "round";
    ctx.font = '700 10px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const axis of axes) {
      const tx = cx + axis.vx * axisLen;
      const ty = cy - axis.vy * axisLen;
      const inFront = axis.vz >= -0.05;

      // Axis stem
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.lineWidth = inFront ? 2.1 : 1.5;
      ctx.strokeStyle = axis.color;
      ctx.globalAlpha = inFront ? 1.0 : 0.62;
      ctx.stroke();

      // Tip dot
      ctx.beginPath();
      ctx.arc(tx, ty, inFront ? 4.2 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = axis.color;
      ctx.fill();

      // Bold axis letter just beyond the tip
      const lx = cx + axis.vx * (axisLen + 10.5);
      const ly = cy - axis.vy * (axisLen + 10.5);
      ctx.globalAlpha = 1.0;
      ctx.fillStyle = axis.color;
      ctx.fillText(axis.label, lx, ly);
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 3D Raycasting, Selection & Hover Tooltip
  // ---------------------------------------------------------------------------

  private raycastPointer(ev: PointerEvent): SelectionTarget {
    if (this.pickables.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    if (hits.length === 0) return null;

    // Prefer solid pipes / equipment / nodes over translucent obstacle envelopes when both are under the cursor
    let firstObstacle: SelectionTarget = null;
    for (const hit of hits) {
      const target = hit.object.userData.pickTarget as SelectionTarget | undefined;
      if (!target) continue;
      if (target.kind !== "obstacle") return target;
      if (!firstObstacle) firstObstacle = target;
    }
    return firstObstacle;
  }

  private handlePointerDown(ev: PointerEvent): void {
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
    this.pointerDownButton = ev.button;
    this.isPointerDragging = false;
  }

  private handlePointerMove(ev: PointerEvent): void {
    if (ev.buttons !== 0) {
      const dist = Math.hypot(
        ev.clientX - this.pointerDownPos.x,
        ev.clientY - this.pointerDownPos.y,
      );
      if (dist > 4) {
        this.isPointerDragging = true;
        this.handlePointerLeave();
      }
      return;
    }

    const hit = this.raycastPointer(ev);
    const key = targetKey(hit);
    this.renderer.domElement.style.cursor = hit ? "pointer" : "grab";

    if (this.hoveredKey !== key) {
      this.hoveredKey = key;
      this.labelsDirty = true;
    }

    if (hit) this.showTargetTooltip(ev, hit);
    else this.hideTooltip();
  }

  private handlePointerUp(ev: PointerEvent): void {
    const dist = Math.hypot(
      ev.clientX - this.pointerDownPos.x,
      ev.clientY - this.pointerDownPos.y,
    );
    const wasClick = this.pointerDownButton === 0 && !this.isPointerDragging && dist <= 5;
    this.pointerDownButton = -1;
    this.isPointerDragging = false;

    if (!wasClick) return;
    const hit = this.raycastPointer(ev);
    this.callbacks.onSelect(hit);
  }

  private handlePointerLeave(): void {
    if (this.hoveredKey !== null) this.labelsDirty = true;
    this.hoveredKey = null;
    this.hideTooltip();
    this.renderer.domElement.style.cursor = "grab";
  }

  private showTargetTooltip(ev: PointerEvent, target: Exclude<SelectionTarget, null>): void {
    if (!this.lookup) return;

    let title = "";
    const rows: [string, string][] = [];

    if (target.kind === "edge") {
      const edge = this.lookup.edges.get(target.id);
      if (!edge) return;
      const hEdge = this.resultsAvailable ? this.lookup.hydEdges.get(edge.id) : undefined;
      const sEdge = this.resultsAvailable ? this.lookup.stress.get(edge.id) : undefined;
      const pump = this.resultsAvailable ? this.lookup.pumps.get(edge.id) : undefined;
      const hA = this.lookup.hydNodes.get(edge.from)?.totalHeadM ?? this.headRange[0];
      const hB = this.lookup.hydNodes.get(edge.to)?.totalHeadM ?? this.headRange[0];
      const midHead = (hA + hB) * 0.5;

      title = `${edge.name ?? `Edge #${edge.id}`} (${edge.kind.kind.toUpperCase()})`;
      rows.push(["Size", `DN${edge.kind.dn} Sch ${edge.kind.schedule}`]);

      if (hEdge) {
        rows.push([
          "Q / v",
          `${(hEdge.flowM3S * 3600).toFixed(1)} m³/h · ${hEdge.velocityMS.toFixed(2)} m/s`,
        ]);
        rows.push(["Δh / Mid H", `${hEdge.headLossM.toFixed(2)} m · ${midHead.toFixed(1)} m`]);
      }
      if (sEdge) {
        rows.push(["B31.3 SL / SE", `${sEdge.slMpa.toFixed(1)} / ${sEdge.seMpa.toFixed(1)} MPa`]);
        rows.push([
          "B31J k / SIF",
          `k=${sEdge.flexibilityFactorK.toFixed(2)} · i=${sEdge.sifInPlane.toFixed(2)}/${sEdge.sifOutPlane.toFixed(2)}`,
        ]);
        rows.push([
          "Stress Ratio",
          `${(sEdge.governingRatio * 100).toFixed(1)}%`,
        ]);
      }
      if (pump) {
        rows.push([
          "Pump NPSH",
          pump.npshRequiredM === undefined
            ? `${pump.npshAvailableM.toFixed(2)} m available`
            : `${pump.npshAvailableM.toFixed(2)} / ${pump.npshRequiredM.toFixed(2)} m${pump.marginM === undefined ? "" : ` (margin ${pump.marginM.toFixed(2)} m)`}`,
        ]);
      }
      if (this.resultsAvailable && this.lookup.collidingEdgeIds.has(edge.id)) {
        rows.push(["Clearance", "COLLISION DETECTED"]);
      }
    } else if (target.kind === "node") {
      const node = this.lookup.nodes.get(target.id);
      if (!node) return;
      const hNode = this.resultsAvailable ? this.lookup.hydNodes.get(node.id) : undefined;
      const rx = this.resultsAvailable ? this.lookup.reactions.get(node.id) : undefined;

      title = `${node.name ?? `Node #${node.id}`} (#${node.id})`;
      rows.push([
        "Position",
        `(${node.position[0].toFixed(2)}, ${node.position[1].toFixed(2)}, ${node.position[2].toFixed(2)}) m`,
      ]);
      rows.push(["Hydraulic", node.hydraulic.kind]);
      if (hNode) {
        rows.push([
          "Head / P",
          `${hNode.totalHeadM.toFixed(2)} m · ${(hNode.pressurePa / 1e5).toFixed(2)} bar`,
        ]);
      }
      rows.push(["Support", node.support.kind]);
      if (rx) {
        const fMag = Math.hypot(rx.opeForceKn[0], rx.opeForceKn[1], rx.opeForceKn[2]);
        rows.push(["OPE |F|", `${fMag.toFixed(2)} kN`]);
      }
    } else if (target.kind === "obstacle") {
      const obs = this.lookup.obstacles.get(target.id);
      if (!obs) return;

      title = `${obs.id} — ${obs.name}`;
      rows.push(["X range", `${obs.min[0].toFixed(2)} .. ${obs.max[0].toFixed(2)} m`]);
      rows.push(["Y range", `${obs.min[1].toFixed(2)} .. ${obs.max[1].toFixed(2)} m`]);
      rows.push(["Z range", `${obs.min[2].toFixed(2)} .. ${obs.max[2].toFixed(2)} m`]);
      rows.push(["Margin", `${(obs.marginM ?? 0).toFixed(2)} m`]);
      if (this.resultsAvailable && this.lookup.collidingObstacleIds.has(obs.id)) {
        rows.push(["Status", "COLLISION DETECTED"]);
      }
    }

    const rect = this.stage.getBoundingClientRect();
    const x = Math.min(Math.max(12, ev.clientX - rect.left + 14), Math.max(12, rect.width - 280));
    const y = Math.min(Math.max(12, ev.clientY - rect.top + 14), Math.max(12, rect.height - 170));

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

  // ---------------------------------------------------------------------------
  // Animation Loop
  // ---------------------------------------------------------------------------

  private animate(): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this.animate());

    const now = performance.now();
    if (this.cameraAnim) {
      this.labelsDirty = true;
      const elapsed = now - this.cameraAnim.startTime;
      const t = Math.min(1, elapsed / this.cameraAnim.durationMs);
      // Cubic ease-out
      const ease = 1 - Math.pow(1 - t, 3);
      this.camera.position.lerpVectors(this.cameraAnim.fromPos, this.cameraAnim.toPos, ease);
      this.controls.target.lerpVectors(
        this.cameraAnim.fromTarget,
        this.cameraAnim.toTarget,
        ease,
      );
      if (t >= 1) {
        this.cameraAnim = null;
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.renderAxisGizmo();
    if (this.labelsDirty && now >= this.nextLabelLayout) {
      this.updateLabelsProjection();
      this.labelsDirty = false;
      this.nextLabelLayout = now + 40;
    }
  }
}

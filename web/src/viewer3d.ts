import { sectionBore, sectionFaces, type TubeSource } from "./tube-section-layer.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import { attachmentDistance, attachmentGeometry, equipmentKey } from "./equipment-attachment.ts";
import { displayedPipeLosses } from "./pipe-loss.ts";
import { drawStrainer, strainerPreview } from "./strainer-mesh.ts";
import { strainerFrame, type Strainer, type StrainerFrame } from "./strainer.ts";
import { equipmentShellOwners, layoutEquipment } from "./plant-equipment.ts";
import { equipmentMesh } from "./plant-equipment-mesh.ts";
import type { RackSeat } from "./bypass-rack.ts";
import { jointProfile, type JointProfile } from "./flange-profile.ts";
import type { Site } from "./flange-data.ts";
import { fourViews } from "./four-views.ts";
import type { PressurePlayback } from "./pressure-playback.ts";
import { DirectMove } from "./direct-move.ts";
import { ReviewOverlay, type ReviewMark } from "./review-overlay.ts";
import type { WavePlayback } from "./wave-playback.ts";
import type { ModalPlayback } from "./modal-playback.ts";
import { FlowMarkers, type FlowMarker } from "./flow-markers.ts";
import {signature} from "./view-signature.ts";
import { getPipeOdM } from "./pipe-od.ts";
export { getPipeOdM } from "./pipe-od.ts";
import { importedTaper,miterPath,miterShell,pathLength,reducerShell } from "./fitting-geometry.ts";
import {envelope,envelopeMesh,type Envelope} from "./envelopes.ts";
import { catalogValve, accessory, valveFrame, rimPath } from "./catalog-parts.ts";
import { accessoryLabel, fittingFamily, type LineSpec, type VisualCatalog } from "./catalog.ts";
import type { RunPath, Approach } from "./spatial.ts";
import { loadGlyphs } from "./load-glyphs.ts";
import { splitCaseIssue } from "./split-case.ts";
import { pumpFrame } from "./pump-frame.ts";
import { SectionVolume, type CutBox } from "./section-box.ts";
import type { StructuralLayer } from "./structure.ts";
import * as THREE from "three";
import { NodeMeasure } from "./viewer-measure.ts";
import { walkAt, walkPose } from "./walk.ts";
import { plantWalk } from "./walk-view.ts";
import { ViewportControls } from "./viewport-controls.ts";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { formatLoadComponents } from "./types.ts";
import type { CasePoint, LoadCase } from "./load-cases.ts";
import type { Units } from "./units.ts";
import type { VesselNozzleInput } from "./engine.ts";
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
  StressSectionData,
  SupportKind,
  Vec3,
} from "./types.ts";
import { patchSurfaceShader, pipeTintOf, steelClassOf, surfaceOf, type SteelClass } from "./viewer-finishes.ts";
import { DEFAULT_LIGHTING, LIGHTING_KEYS, lightIntensities, sanitizeLighting, turnOffset } from "./viewer-lighting.ts";
import { StudioOcclusion } from "./viewer-occlusion.ts";
import { MeshBatch, arcPoints, cylX, flangeDims, makeFrame, weldBead, type PartColor } from "./viewer-parts.ts";
import {
  HEX,
  VALVE_STYLE_LABEL,
  addFlangeJoint,
  buildBoundary,
  buildPump,
  buildReducer,
  buildSupport,
  buildSnubber,
  buildTee,
  buildThreadedJoint,
  buildValve,
  buildVessel,
  edgeColor,
  fixed,
  valveStyleOf,
  type Finish,
  type PartSink,
  type ValveStyle,
} from "./viewer-components.ts";

interface CameraPose {
  eye: [number, number, number];
  target: [number, number, number];
  zoom: number;
  orthographic: boolean;
}
export interface DrawingView {
  pose: CameraPose;
  display: ViewerDisplayOptions;
  box?: CutBox;
  isolated: string[];
  isolationName?: string;
  property?: ColorProperty;
  reference: string;
  catalog?:string;
  hidden: number[];
  faded: number[];
}

export type ViewColorMode = "model" | "stress" | "velocity" | "head" | "displacement" | "property" | "temperature";
/** Input property the "property" colour mode paints, one colour per distinct value. */
export type ColorProperty = "system" | "line" | "dn" | "schedule" | "material" | "insulation";

/** Categorical colours for input properties, distinct from the result scales. */
const PROPERTY_COLORS = ["#2f6db5", "#e08a1e", "#2a9d6f", "#c2255c", "#7b5cc4", "#8a6d3b", "#1aa3b8", "#6b7a8f", "#b5a22f", "#d4669b"];
export type CameraPreset = "plant" | "iso" | "top" | "front" | "right" | "fit" | "pipes";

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
const BRANCH_LABELS: Record<string, string> = {
  weldingTee: "welding tee", reinforcedTee: "reinforced tee", fabricatedTee: "fabricated tee",
  extrudedOutlet: "extruded outlet", contourInsert: "contour insert", weldedOnFitting: "welded-on fitting",
};

export const SUPPORT_SYMBOLS: readonly { kind: Exclude<SupportKind["kind"], "free">; label: string; detail: string; color: string }[] = [
  { kind: "anchor", label: "Anchor", detail: "ANC · all 6 DOF", color: "#b42318" },
  { kind: "rest", label: "Rest", detail: "+Z one-way, lifts off", color: "#2f9e44" },
  { kind: "guide", label: "Guide", detail: "GUI · lateral, rests in +Z", color: "#1c7ed6" },
  { kind: "lineStop", label: "Line stop", detail: "Axial stop, rests in +Z", color: "#e8590c" },
  { kind: "spring", label: "Spring hanger", detail: "Variable spring, Z", color: "#7048e8" },
  { kind: "flexible", label: "Flexible support", detail: "6-DOF springs", color: "#0c8599" },
];

/** Small 2D glyph per support type for the legend, in the type's 3D colour. */
export function supportGlyph(kind: string, color: string): string {
  const pipe = (cy: number) => `<circle cx="12" cy="${cy}" r="4" fill="none" stroke="#5b6773" stroke-width="1.6"/>`;
  const line = (d: string, w = 2) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
  const head = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="1.7" fill="${color}"/>`;
  const body: Record<string, string> = {
    anchor: `${pipe(8)}<rect x="5" y="13" width="14" height="7" fill="${color}"/>${`<path d="M5 13l14 7M19 13L5 20" stroke="#fff" stroke-width="1.1"/>`}`,
    rest: `${pipe(8)}${line("M12 12v7M7 20h10")}${line("M20 20v-8", 1.6)}${head(20, 12)}`,
    guide: `${pipe(8)}${line("M5 3v10M19 3v10M12 12v7M7 20h10")}`,
    lineStop: `${pipe(8)}${line("M9 3v10M15 3v10M12 12v7M7 20h10")}${line("M2 8h4", 1.6)}${head(6, 8)}${line("M22 8h-4", 1.6)}${head(18, 8)}`,
    spring: `${pipe(17)}${line("M6 2h12M12 2v2", 1.6)}${line("M12 4l-3 1 6 1.2-6 1.2 6 1.2-6 1.2 3 1v2", 1.4)}`,
    flexible: `${pipe(7)}${line("M12 11l-3 1 6 1.2-6 1.2 6 1.2-3 1v2M7 20h10", 1.4)}${line("M1 7l1.2-3 1.2 6 1.2-6 1.2 6 1.2-3", 1.4)}`,
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${body[kind] ?? ""}</svg>`;
}
const SUPPORT_COLOR = new Map(SUPPORT_SYMBOLS.map((s) => [s.kind, new THREE.Color(s.color).getHex()]));
// Drafting palette applies only to model finishes, never to analysis result colours.
const CAD_FINISH = new Map<number, number>([
  [HEX.pipe, 0x56c6ef], [0x46607c, 0x64d9ff], [HEX.insulation, 0x7edaff],
  [HEX.valveBody, 0xffaa30], [HEX.handwheel, 0xff703f], [HEX.flange, 0x96aabc],
  [HEX.pumpCasing, 0x27d4b1], [HEX.motor, 0x426d9d], [HEX.baseplate, 0x455f73],
  [HEX.supportPlate, 0x95a8bb], [HEX.post, 0x8fa8bb], [HEX.weld, 0x225275],
  [0xb42318, 0xff5948], [0x2f9e44, 0x42df8a], [0x1c7ed6, 0x6c9cff], [0x7048e8, 0xbe96ff],
]);
// Illustrative finishes only. Stress and other result maps take precedence.
const STUDIO_FINISH = new Map([
  ...CAD_FINISH, [HEX.pipe, 0x85bedb], [HEX.flange, 0x7898ac], [HEX.insulation, 0xccdeea],
  [HEX.weld, 0x597384], [HEX.pumpCasing, 0x15b7a5], [HEX.motor, 0x3974ac],
  [HEX.baseplate, 0x415569], [HEX.post, 0x7592a4], [HEX.valveBody, 0xf6a12b],
]);
/** Palette name of each component colour: the drawing role a studio finish is chosen by. */
const HEX_ROLE = new Map<number, string>(Object.entries(HEX).map(([role, hex]) => [hex, role]));
const COLOR_DEFORMED = 0xc2255c;
const DEFORM_PERIOD_MS = 2400;
const GHOST_OPACITY = 0.22;
const COLOR_NO_RESULT = 0xaab0b6;
const KEEP_OUT_OPACITY = 0.085;
const COLOR_OBSTACLE_FILL = 0x94a3b8;
const COLOR_OBSTACLE_EDGE = 0x64748b;
const COLOR_COLLISION = 0xdc2626;
const COLOR_SELECTION = 0xf59e0b;
const COLOR_POINT_LOAD = 0x9f2f39;
const COLOR_CENTERLINE_NODE = 0x1e3a5f;

/** What the viewport draws. Mirrors the display menu of CAESAR II / AutoPIPE. */
export interface ViewerDisplayOptions {
  style: "solid" | "edges" | "wireframe" | "xray" | "centerline";
  orthographic: boolean;
  flow: boolean;
  drafting: boolean;
  finish: "studio" | "cad" | "paper";
  equipmentTags: boolean;
  nodeNumbers: boolean;
  elementNumbers: boolean;
  supports: boolean;
  supportTags: boolean;
  restraintArrows: boolean;
  posts: boolean;
  stressTags: boolean;
  grid: boolean;
  obstacles: boolean;
  /** Element lengths. */
  dimensions: boolean;
  /** OD × wall and material of each element. */
  lineLabels: boolean;
  insulation: boolean;
  inspection: boolean;
  shadows: boolean;
  ambientOcclusion: boolean;
  /** Depth-tested centre strokes for runs narrower than two pixels in a plant overview. */
  overviewLines: boolean;
  collisionRings: boolean;
  /** Studio key light, percent of the built-in intensity. */
  keyLight: number;
  /** Studio fill light, percent of the built-in intensity. */
  fillLight: number;
  /** Turn of the Studio key and fill lights about vertical, degrees. */
  lightAzimuth: number;
}

export const DEFAULT_DISPLAY: ViewerDisplayOptions = {
  style: "solid",
  orthographic: true,
  flow: false,
  drafting: true,
  finish: "studio",
  equipmentTags: true,
  nodeNumbers: true,
  elementNumbers: false,
  supports: true,
  supportTags: false,
  restraintArrows: false,
  posts: true,
  stressTags: true,
  grid: true,
  obstacles: true,
  dimensions: false,
  lineLabels: false,
  insulation: true,
  inspection: false,
  shadows: true,
  ambientOcclusion: false,
  overviewLines: true,
  collisionRings: true,
  ...DEFAULT_LIGHTING,
};

/** A "nice" 1/2/5 × 10^k number at or below `v`. */
function niceFloor(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

export interface Viewer3DCallbacks {
  onReportPointCleared: () => void;
  onWindow: (ids: number[]) => void;
  onContext: (event:MouseEvent, target: SelectionTarget) => void;
  onSelect: (target: SelectionTarget, extend?: boolean) => void;
}

const WORLD_Z = new THREE.Vector3(0, 0, 1);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const UP_Y = WORLD_Y;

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

  public chordError(segments:number) { return this.radius*(1-Math.cos(this.sweepAngle/(2*segments))); }
  public developed() { return Math.abs(this.radius * this.sweepAngle); }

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

/** Arc through `a` and `b` of radius `radius` around `center` (shorter way). */
function arcBetween(center: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, radius: number): CircularArcCurve3D | null {
  const e1 = a.clone().sub(center).normalize();
  const vb = b.clone().sub(center).normalize();
  const n = new THREE.Vector3().crossVectors(e1, vb);
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();
  const e2 = new THREE.Vector3().crossVectors(n, e1).normalize();
  const sweep = Math.atan2(vb.dot(e2), vb.dot(e1));
  return new CircularArcCurve3D(center, e1, e2, radius, 0, sweep);
}

function makeYAlignedQuaternion(dir: THREE.Vector3): THREE.Quaternion {
  const unit = dir.clone().normalize();
  if (unit.y < -0.9999) {
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  }
  return new THREE.Quaternion().setFromUnitVectors(UP_Y, unit);
}

function createBackdropTexture(studio = false): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, studio ? "#2a4052" : "#f8fafb");
    grad.addColorStop(1, studio ? "#101c29" : "#e3e9ed");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Disposes geometries under `root` (and its materials unless they are shared ones), then clears it. */
function disposeObjectTree(root: THREE.Object3D, keep?: ReadonlySet<THREE.Material>): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mat = mesh.material;
    for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
      if (!keep?.has(m)) materials.add(m);
    }
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
  root.clear();
}

interface ElbowSpec {
  miter?: THREE.Vector3[];
  nodeId: number;
  edgeIn: PipingEdge;
  edgeOut: PipingEdge;
  tangentIn: THREE.Vector3;
  tangentOut: THREE.Vector3;
  curve: CircularArcCurve3D;
  radius: number;
  turnAngle: number;
  pipeRadius: number;
  midpoint: THREE.Vector3;
}

/** One element's resolved geometry. */
interface EdgeGeom {
  edge: PipingEdge;
  a: THREE.Vector3;
  b: THREE.Vector3;
  len: number;
  dir: THREE.Vector3;
  od: number;
  wall?: number;
  insulation: number;
  section?: StressSectionData;
  /** Bend chord drawn as its arc. */
  arc?: CircularArcCurve3D;
  startTrim: number;
  endTrim: number;
}

type LabelCategory = "obstacle" | "support" | "stress" | "node" | "element" | "dimension" | "line" | "load" | "equipment";

interface LabelEntry {
  anchor: THREE.Vector3;
  el: HTMLButtonElement;
  leader?: HTMLDivElement;
  key: string;
  category: LabelCategory;
  supportKind?: SupportKind["kind"];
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
  fromZoom: number;
  toZoom: number;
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
  pipeLoss: (id: number) => number | undefined;
  pumps: Map<number, PumpNpshResult>;
  stress: Map<number, ElementStressResult>;
  collidingEdgeIds: Set<number>;
  collidingObstacleIds: Set<string>;
}

/** Analytic pick primitive (no triangle raycasting against the merged meshes). */
type PickPrim =
  | { kind: "seg"; a: THREE.Vector3; b: THREE.Vector3; r: number; target: Exclude<SelectionTarget, null> }
  | { kind: "sphere"; c: THREE.Vector3; r: number; target: Exclude<SelectionTarget, null> }
  | { kind: "shell"; box: THREE.Box3; points: Float32Array; target: Exclude<SelectionTarget, null> }
  | { kind: "obb"; inv: THREE.Matrix4; box: THREE.Box3; target: Exclude<SelectionTarget, null> };

interface CenterlineRange {
  edgeId: number;
  start: number;
  count: number;
}

export class PipingViewer3D {
  private readonly stage: HTMLElement;
  private readonly reviewOverlay: ReviewOverlay;
  public readonly move: DirectMove;

  public setReviewMarks(marks: ReviewMark[]) {
    if (this.reportPoint) {
      if (!marks.length) return;
      this.clearReportPoint();
    }
    this.reviewOverlay.set(marks);
    this.labelsDirty = true;
  }
  public readonly measure: NodeMeasure;
  private readonly gizmoCanvas: HTMLCanvasElement;
  private readonly tooltip: HTMLElement;
  private readonly callbacks: Viewer3DCallbacks;

  private readonly scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private readonly scaleBar = document.getElementById("drawing-scale")!;
  private readonly viewLabel = document.getElementById("drawing-view")!;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: ViewportControls;
  private readonly studioTexture = createBackdropTexture(true);
  private readonly backdropTexture: THREE.CanvasTexture;
  private readonly envTexture: THREE.Texture;

  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly shadowGround: THREE.Mesh;
  private readonly occlusion = new StudioOcclusion();

  private structure?: StructuralLayer;
  // Only seats explicitly accepted in this session can shorten a schematic post.
  private rackSeats = new Map<number,RackSeat>();
  private seatPlacement = "";

  public placeRackSeats(seats:RackSeat[]) {
    if (!this.structure?.visible) return;
    this.seatPlacement = this.structure.matrixWorld.elements.join(",");
    for (const seat of seats) this.rackSeats.set(seat.node,{...seat,position:[...seat.position]});
  }

  public syncRackSeats() {
    if (!this.rackSeats.size) return;
    if (!this.structure || this.structure.matrixWorld.elements.join(",")!==this.seatPlacement)
      this.rackSeats.clear();
    if (this.bundle) {
      this.rebuildScene();
      this.applySelectionHighlight();
    }
  }
  private readonly gridGroup = new THREE.Group();
  private readonly solidGroup = new THREE.Group();
  private readonly insulationGroup = new THREE.Group();
  private readonly supportGroup = new THREE.Group();
  private readonly directionGroup = new THREE.Group();
  private readonly centerlineGroup = new THREE.Group();
  private readonly collisionGroup = new THREE.Group();
  private readonly annotationGroup = new THREE.Group();
  private readonly obstacleGroup = new THREE.Group();
  private arrows?: FlowMarkers;
  private readonly flowArrowsGroup = new THREE.Group();

  // Shared, persistent materials of the batched meshes.
  private readonly matMetal: THREE.MeshStandardMaterial;
  private readonly matPaint: THREE.MeshStandardMaterial;
  private readonly matSupport: THREE.MeshStandardMaterial;
  private readonly matCrease = new THREE.LineBasicMaterial({ color: 0x23394b, transparent: true, opacity: 0.7, depthWrite: false });
  private readonly rim = { value: 0 };
  /** 1 while studio finishes apply; 0 leaves every technical style on the plain batch materials. */
  private readonly surfaceMix = { value: 0 };
  /** Steel family of each run, from its recorded material. Rebuilt with the scene. */
  private steelByEdge = new Map<number, SteelClass>();
  private readonly matInsulation: THREE.MeshStandardMaterial;
  private readonly matAnnotation: THREE.MeshBasicMaterial;
  private readonly matDeformed: THREE.MeshStandardMaterial;
  private readonly matCenterline: LineMaterial;
  private readonly matNodeDots: THREE.PointsMaterial;
  private readonly sharedMaterials: Set<THREE.Material>;

  private batches: MeshBatch[] = [];
  private cutTubes: TubeSource[] = [];
  private cutBatches: MeshBatch[] = [];
  private cutCounts?: ReturnType<typeof sectionFaces>;
  private minPipeOd = Infinity;
  private maxPipeOd = 0;
  private importedReducers = new Map<number, {
    inletOdM: number; outletOdM: number; axis: [number, number, number]; first: boolean;
    eccentric: boolean;
  }>();
  private centerlineGeo: LineSegmentsGeometry | null = null;
  private centerlineRanges: CenterlineRange[] = [];
  private centerlineColors: Float32Array | null = null;

  private readonly labelsOverlay: HTMLDivElement;
  private readonly selectionCard: HTMLDivElement;
  private labelEntries: LabelEntry[] = [];
  private stressTags: [number,number][] = [];
  private supportTagFilter: SupportKind["kind"] | "all" = "all";
  private display: ViewerDisplayOptions = { ...DEFAULT_DISPLAY };
  private labelsDirty = true;
  private nextLabelLayout = 0;
  private forceFormatter = (kn: number) => kn.toFixed(2) + " kN";
  private displacementFormatter = (v: Vec3) => v.map(x => (x * 1000).toFixed(2)).join(", ") + " mm";
  private pressureFormatter = (pa: number) => (pa / 1e5).toFixed(2) + " bar g";
  private lengthFormatter: (m: number) => string = (m) => `${m.toFixed(3)} m`;
  private diameterFormatter: (m: number) => string = (m) => `${(m * 1000).toFixed(1)}`;
  private diameterUnit = "mm";

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private pickPrims: PickPrim[] = [];
  // Drawn flange faces can sit well inside a valve or pump edge. These
  // locations are for framing only. Analysis cuts stay at the pipe ends.
  private readonly jointFaces = new Map<string, {point:THREE.Vector3; axis:THREE.Vector3; od:number}>();
  private readonly splitCases = new Set<number>();
  private readonly pumpDetails = new Map<number,THREE.Box3>();
  private readonly inlineDetails = new Map<number, THREE.Vector3[]>();
  private readonly supportDetails = new Map<number, THREE.Box3>();
  private targetBounds = new Map<string, THREE.Box3>();
  private readonly tmpBox = new THREE.Box3();

  private bundle: PipingBundle | null = null;
  private knownNodeIds: Set<number> | null = null;
  private resultsAvailable = true;
  private lookup: BundleLookup | null = null;
  private edgeGeoms = new Map<number, EdgeGeom>();
  private valveStyles = new Map<number, ValveStyle>();
  private colorMode: ViewColorMode = "stress";
  private caseDisp: Map<number, number> | null = null;
  private colorProperty: ColorProperty = "dn";
  private propertyColors = new Map<string, string>();
  private dispMaxMm = 0;
  private selection: SelectionTarget = null;
  private groupedRuns = new Set<string>();

  public setGroupedRuns(ids: Set<number>): void {
    this.groupedRuns = new Set([...ids].map(id => `edge:${id}`));
    this.recolorAll();
    this.labelsDirty = true;
  }
  private headRange: [number, number] = [0, 100];
  private renderedBends = 0;
  private vesselNozzles: VesselNozzleInput[] = [];
  private plantTags = new Map<number,{label:string, anchor:THREE.Vector3}>();

  // Load-case driven views
  private caseRatios: Map<number, number> | null = null;
  private deformPoints: CasePoint[] | null = null;
  private comparePoints: CasePoint[] | null = null;
  private deformScale = 1;
  private readonly deformedGroup = new THREE.Group();
  private readonly loadGroup = new THREE.Group();
  private stressBand?: string;
  private activeNozzle?:[number,number,"axes"|"force"|"moment"];

  public setStressBand(color?: string) {
    this.stressBand = color;
    this.recolorAll();
  }

  public showNozzle(id?: number, port = 0, mode: "axes" | "force" | "moment" = "axes"): void {
    this.activeNozzle=id==null ? undefined : [id,port,mode];
    disposeObjectTree(this.loadGroup);
    if (id == null || !this.resultsAvailable || this.hiddenEdges.has(id)) return;
    const edge = this.edgeGeoms.get(id);
    const pump = this.bundle?.evaluation.stress.pumpChecks?.find(c => c.edgeId === id);
    const frame = edge && pumpFrame(pump, edge.a, edge.b);
    if (frame && edge && frame.ports[port]) loadGlyphs(this.loadGroup,frame,port,mode,Math.max(0.3,edge.od*3.5));
  }
  private deformAnimated = false;
  /** Vertex positions of the deformed mesh at zero and full scale, interpolated each frame. */
  private deformAnim: { base: Float32Array; target: Float32Array; attr: THREE.BufferAttribute; start: number }[] = [];

  private obstacleVisuals = new Map<string, ObstacleVisual>();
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
  private cubeScale = 1;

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
  private readonly onGizmoClickBound: (ev: MouseEvent) => void;

  // Reusable scratch objects for animation loop (zero per-frame GC)
  private readonly projVec = new THREE.Vector3();
  private readonly gizmoMat3 = new THREE.Matrix3();
  private readonly tmpColor = new THREE.Color();
  private readonly hoverColor = new THREE.Color(0x4cf1e4);
  private readonly selColor = new THREE.Color(COLOR_SELECTION);
  private readonly ghostColor = new THREE.Color(0xe6eaee);
  /** Parts kept in full colour while the rest is dimmed ("node:3", "edge:7"); null shows all. */
  private isolated: Set<string> | null = null;

  constructor(
    stage: HTMLElement,
    gizmoCanvas: HTMLCanvasElement,
    tooltip: HTMLElement,
    callbacks: Viewer3DCallbacks,
  ) {
    this.stage = stage;
    this.reviewOverlay = new ReviewOverlay(stage);
    this.gizmoCanvas = gizmoCanvas;
    this.tooltip = tooltip;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.backdropTexture = createBackdropTexture();
    this.scene.background = this.backdropTexture;

    // Z-up; the orthographic camera uses a one-metre frustum height before zoom.
    this.viewWidth = Math.max(1, stage.clientWidth || 800);
    this.viewHeight = Math.max(1, stage.clientHeight || 600);
    this.camera = this.makeCamera();
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(16, -18, 13);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.viewWidth, this.viewHeight, false);
    // Neutral tone mapping keeps the colour-map hues of the legend.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    // Image-based lighting: a neutral studio environment gives metal its reflections.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const studio = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(studio, 0.04).texture;
    studio.dispose();
    pmrem.dispose();
    this.scene.environment = this.envTexture;
    this.scene.environmentIntensity = 0.62;

    const canvas = this.renderer.domElement;
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.outline = "none";

    const computedPos = window.getComputedStyle(stage).position;
    if (computedPos === "static") {
      stage.style.position = "relative";
    }
    stage.insertBefore(canvas, stage.firstChild);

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
    this.move = new DirectMove(stage,()=>this.camera);
    this.measure = new NodeMeasure(stage);
    this.splitLegend.className = "split-legend";
    this.splitLegend.hidden = true;
    stage.append(this.splitLegend);

    this.selectionCard = document.createElement("div");
    this.selectionCard.className = "viewer-selection-card";
    this.selectionCard.hidden = true;
    (document.getElementById("selection-readout") ?? stage.parentElement ?? stage).appendChild(this.selectionCard);

    // Lighting: sky/ground hemisphere, a key light with soft shadows and a cool fill.
    const hemi = new THREE.HemisphereLight(0xedf6ff, 0x9c958c, 0.72);
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight(0xfff6ea, 1.8);
    this.keyLight.position.set(28, -22, 36);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    // Only the static solid and support batches cast shadows. Orbiting the
    // model changes neither these meshes nor the light's orthographic view.
    this.keyLight.shadow.autoUpdate = false;
    let solidsVisible: boolean | undefined;
    this.scene.onBeforeRender = () => {
      // Overview hides both batches temporarily. Also catch direct draws by
      // the four linked views and full-detail draws during PNG capture.
      if (solidsVisible !== this.solidGroup.visible) {
        this.keyLight.shadow.needsUpdate = true;
        solidsVisible = this.solidGroup.visible;
      }
    };
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.02;
    this.keyLight.shadow.radius = 3;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.fillLight = new THREE.DirectionalLight(0xe8f0ff, 0.28);
    this.fillLight.target = this.keyLight.target;
    this.fillLight.position.set(-24, 26, 18);
    this.scene.add(this.fillLight);
    // Separate the back edges of jackets and motor housings from dark steel.
    const back = new THREE.DirectionalLight(0xc2e1ff, 0.72);
    back.position.set(3, 5, 2);
    this.scene.add(back);

    this.shadowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ color: 0x071423, opacity: 0.24, depthWrite: false }),
    );
    this.shadowGround.receiveShadow = true;
    this.shadowGround.renderOrder = -1;
    this.scene.add(this.shadowGround);

    this.matMetal = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.5, roughness: 0.36 });
    this.matPaint = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.12, roughness: 0.52 });
    // Independent finishes keep supports readable when the pipe wall is transparent.
    this.matSupport = this.matPaint.clone();
    for (const mat of [this.matMetal, this.matPaint, this.matSupport]) {
      // Crease edges alone miss the silhouette of a smooth cylinder or bend.
      mat.onBeforeCompile = shader => {
        shader.uniforms.rimStrength = this.rim;
        shader.uniforms.surfaceMix = this.surfaceMix;
        patchSurfaceShader(shader);
        this.occlusion.patch(shader);
        shader.fragmentShader = "uniform float rimStrength;\n" + shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          `float facing = abs(dot(normal, normalize(vViewPosition)));
           outgoingLight *= 1.0 - rimStrength * (1.0 - smoothstep(0.0, 0.42, facing));
           #include <opaque_fragment>`,
        );
      };
    }
    this.matInsulation = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.0,
      roughness: 0.75,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.matAnnotation = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.matDeformed = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.15, roughness: 0.4 });
    this.matCenterline = new LineMaterial({ vertexColors: true, linewidth: 2.6, worldUnits: false });
    this.matCenterline.resolution.set(this.viewWidth, this.viewHeight);
    this.matNodeDots = new THREE.PointsMaterial({ color: COLOR_CENTERLINE_NODE, size: 5, sizeAttenuation: false });
    this.sharedMaterials = new Set<THREE.Material>([
      this.matMetal, this.matPaint, this.matSupport, this.matCrease, this.matInsulation, this.matAnnotation, this.matDeformed, this.matCenterline, this.matNodeDots,
    ]);

    this.scene.add(this.gridGroup);
    this.scene.add(this.solidGroup);
    this.scene.add(this.insulationGroup);
    this.scene.add(this.supportGroup, this.directionGroup);
    this.scene.add(this.centerlineGroup);
    this.scene.add(this.annotationGroup, this.collisionGroup);
    this.scene.add(this.obstacleGroup);
    this.scene.add(this.flowArrowsGroup);
    this.scene.add(this.deformedGroup, this.loadGroup);

    this.controls = new ViewportControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };

    this.onPointerDownBound = (ev) => this.handlePointerDown(ev);
    this.onPointerMoveBound = (ev) => this.handlePointerMove(ev);
    this.onPointerUpBound = (ev) => this.handlePointerUp(ev);
    this.onPointerLeaveBound = () => this.handlePointerLeave();
    this.bindWindowSelection(canvas);
    this.onContextMenuBound = ev => {
      ev.preventDefault();
      if (Math.hypot(ev.clientX-this.pointerDownPos.x, ev.clientY-this.pointerDownPos.y)>5) return;
      const hit = this.raycastPointer(ev);
      this.handlePointerLeave();
      this.callbacks.onContext(ev, hit);
    };
    this.onControlsStartBound = () => {
      this.rememberPose();
      this.cameraAnim = null;
      this.framingPreset = null;
    };
    this.onControlsChangeBound = () => {
      this.controlsChanged = true;
      this.wavePicker?.leave();
      this.labelsDirty = true;
    };
    this.onGizmoClickBound = (ev) => this.handleGizmoClick(ev);

    canvas.addEventListener("pointerdown", this.onPointerDownBound);
    canvas.addEventListener("pointermove", this.onPointerMoveBound);
    canvas.addEventListener("pointerup", this.onPointerUpBound);
    canvas.addEventListener("pointerleave", this.onPointerLeaveBound);
    canvas.addEventListener("contextmenu", this.onContextMenuBound);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    this.controls.addEventListener("start", this.onControlsStartBound);
    this.controls.addEventListener("change", this.onControlsChangeBound);
    gizmoCanvas.addEventListener("click", this.onGizmoClickBound);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(stage);

    this.animate();
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  private playback?: ModalPlayback | WavePlayback | PressurePlayback;

  public get pressurePlayback() {
    return this.playback && "pressureLegend" in this.playback ? this.playback : undefined;
  }

  public clearPressure() {
    if (this.pressurePlayback) this.clearMode();
  }

  private drawPressureLabels() {
    this.pressurePlayback?.labels(this.camera, this.labelsDirty, p=>!this.section || this.section.contains(p), (id, p) => !this.hiddenNodes.has(id)
      && (!this.section || this.section.contains(p)) && (!this.isolated || this.isolated.has("node:" + id)));
  }

  public get wavePicker() {
    return this.playback && "placing" in this.playback && this.playback.placing() ? this.playback : undefined;
  }

  public get waveLegend() {
    return this.playback && "waveLegend" in this.playback ? this.playback.waveLegend() : undefined;
  }

  public clearWave() {
    if (this.playback && "waveLegend" in this.playback) this.clearMode();
  }

  public playMode<T extends ModalPlayback | WavePlayback | PressurePlayback | undefined>(create: (scene: THREE.Scene) => T): T {
    this.clearMode();
    this.clearReportPoint();
    const playback = create(this.scene);
    this.playback = playback;
    this.updateCutVisibility();
    this.syncFlow();
    return playback;
  }

  public clearMode(): void {
    this.playback?.dispose();
    this.playback = undefined;
    this.updateCutVisibility();
    this.syncFlow();
  }

  public setBundle(bundle: PipingBundle, preserveCamera = false, resultsAvailable = true): void {
    this.walk?.close();
    this.projectionSheet?.close();
    // The caller may have edited the previous network in place, so the ids seen last time are
    // kept apart rather than read from the old bundle.
    const previous = this.knownNodeIds;
    this.knownNodeIds = new Set(bundle.network.nodes.map((n) => n.id));
    this.clearReportPoint();
    this.activeCase = undefined;
    this.reactionForces.clear();
    if (!preserveCamera) {
      this.rackSeats.clear();
      // Clear these session drawings as part of the incoming scene. Calling
      // setVesselNozzles here would rebuild the outgoing project first.
      this.vesselNozzles = [];
    }
    for (const [id,seat] of this.rackSeats) {
      const n=bundle.network.nodes.find(n=>n.id===id);
      if (n?.support.kind!=="rest" || n.position.some((v,i)=>v!==seat.position[i])) this.rackSeats.delete(id);
    }
    this.measure.setNodes(bundle.network.nodes, preserveCamera);
    const added = bundle.network.nodes.filter((n) => previous && !previous.has(n.id));
    // New geometry is never drawn ghosted: an edit that adds points ends the isolation.
    if (added.length || !preserveCamera) this.isolated = null;
    this.bundle = bundle;
    this.syncHiddenNodes();
    this.resultsAvailable = resultsAvailable;
    this.lookup = this.buildLookup(bundle);
    this.headRange = this.computeHeadRange(bundle);
    this.computeBounds(bundle);
    this.hoveredKey = null;
    this.rebuildScene();
    this.modelPoints = this.getModelFitPoints();
    this.hideTooltip();

    if (!preserveCamera) {
      this.applyCameraPreset("plant", false);
    } else {
      this.updateCameraClipAndLimits();
      // Geometry just drawn off screen (an appended leg, say) is reframed into view, keeping
      // the view direction; edits that only change existing geometry leave the camera alone.
      if (added.some((n) => !this.inView(vec3ToThree(n.position)))) this.applyCameraPreset("fit", true);
    }
    this.applySelectionHighlight();
  }

  /**
   * The current view as a PNG: the 3D frame with the visible tags drawn over it (they are HTML
   * on top of the canvas) and a caption strip along the bottom.
   */
  public async captureImage(caption: string, legend?: { title: string; items: { color: string; label: string }[] }): Promise<Blob> {
    const previous = this.renderer.getPixelRatio();
    const scale = Math.min(2,4096/Math.max(this.viewWidth,this.viewHeight));
    let out: HTMLCanvasElement;
    try {
      // Re-render at export resolution, without changing CSS size, camera or fit.
      this.renderer.setPixelRatio(scale);
      this.camera.updateMatrixWorld();
      // The interactive station badge is screen-only. Restore the ordinary
      // node label for the image and put the badge back in charge afterwards.
      if (!this.splitLabels) this.updateLabelsProjection(true);
      this.playback?.update(performance.now(), this.hiddenEdges, this.isolated);
      this.drawPressureLabels();
      out = this.composeSheet(caption, this.pressurePlayback?.pressureLegend() ?? this.waveLegend ?? legend);
    } finally {
      this.renderer.setPixelRatio(previous);
      if (this.reportPoint) this.updateLabelsProjection();
      this.renderFrame();
    }
    return await new Promise<Blob>((resolve, reject) =>
      out.toBlob(blob => blob ? resolve(blob) : reject(new Error("The browser could not encode the image.")), "image/png"));
  }

  private composeSheet(caption: string, legend?: { title: string; items: { color: string; label: string }[] }) {
    this.syncOverviewLines();
    if (this.flowArrowsGroup.visible) this.arrows?.orient(this.camera,this.viewHeight,this.isolated);
    this.renderFrame();
    const gl = this.renderer.domElement;
    const ratio = gl.width / Math.max(1, gl.clientWidth);
    const line = Math.round(26 * ratio);
    const dimension = this.measure.caption;
    const out = document.createElement("canvas");
    const ctx = out.getContext("2d")!;
    const margin = 10*ratio, right = gl.width-margin;
    const items: {x:number; row:number; label:string; color:string}[] = [];
    let x = margin, row = 0;
    const title = legend?.items.length ? legend.title : "";
    if (title) {
      ctx.font = `600 ${12*ratio}px system-ui, sans-serif`;
      x += ctx.measureText(title).width + 14*ratio;
      ctx.font = `500 ${11*ratio}px system-ui, sans-serif`;
      for (const item of legend!.items) {
        const width = ctx.measureText(item.label).width + 32*ratio;
        if (x>margin && x+width>right) { x=margin; row++; }
        items.push({...item,x,row});
        x += width;
      }
    }
    const available = Math.max(1,right-margin);
    ctx.font = `500 ${12*ratio}px system-ui, sans-serif`;
    const footer: string[] = [];
    for (const text of dimension ? [dimension,caption] : [caption]) {
      let current = "";
      for (const word of text.split(/\s+/)) {
        if (current && ctx.measureText(current+" "+word).width>available) {
          footer.push(current);
          current = "";
        }
        current += (current ? " " : "") + word;
      }
      footer.push(current);
    }
    const strip = (footer.length + (items.length ? row+1 : 0)) * line;
    if (gl.height+strip>16384 || gl.width*(gl.height+strip)>32e6) throw new Error("Too many legend entries. Choose a shorter legend and try again.");
    out.width = gl.width;
    out.height = gl.height + strip;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(gl, 0, 0);
    if (this.splitLabels) {
      ctx.save();
      ctx.font = "600 "+(12*ratio)+"px system-ui";
      ctx.textAlign = "center";
      ctx.fillStyle = "#142532";
      ctx.fillRect(0,0,gl.width,line);
      ctx.fillRect(gl.width/2,0,ratio,gl.height);
      this.splitLabels.forEach((label,i)=>{
        ctx.fillStyle = i ? "#68efdb" : "#ff96bc";
        ctx.fillText(label,gl.width*(.25+.5*i),18*ratio,gl.width/2-12*ratio);
      });
      ctx.restore();
    } else {
      const origin = gl.getBoundingClientRect();
      for (const leader of this.labelsOverlay.querySelectorAll<HTMLElement>(".tag-leader:not([hidden])")) {
        const style = getComputedStyle(leader);
        const m = new DOMMatrix(style.transform);
        ctx.beginPath();
        ctx.strokeStyle = style.backgroundColor;
        ctx.lineWidth = ratio;
        ctx.moveTo(m.e*ratio,m.f*ratio);
        const w = parseFloat(style.width);
        ctx.lineTo((m.e+m.a*w)*ratio,(m.f+m.b*w)*ratio);
        ctx.stroke();
      }
      for (const el of this.labelsOverlay.querySelectorAll<HTMLElement>(".viewer-label")) {
        const style = getComputedStyle(el);
        if (el.hidden || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.right < origin.left || r.left > origin.right || r.bottom < origin.top || r.top > origin.bottom) continue;
        const [x, y, w, h] = [(r.left - origin.left) * ratio, (r.top - origin.top) * ratio, r.width * ratio, r.height * ratio];
        ctx.fillStyle = style.backgroundColor;
        ctx.strokeStyle = style.borderTopColor;
        ctx.lineWidth = Math.max(1, parseFloat(style.borderTopWidth) * ratio);
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, parseFloat(style.borderTopLeftRadius) * ratio || 0);
        ctx.fill();
        if (parseFloat(style.borderTopWidth) > 0) ctx.stroke();
        ctx.fillStyle = style.color;
        ctx.font = `${style.fontWeight} ${parseFloat(style.fontSize) * ratio}px ${style.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(el.textContent ?? "", x + w / 2, y + h / 2 + 0.5 * ratio);
      }
      this.measure.capture(ctx, this.camera, gl.width, gl.height);
      if (this.pressurePlayback) ctx.drawImage(this.pressurePlayback.overlay,0,0,gl.width,gl.height);
    }
    ctx.fillStyle = "#f4f6f8";
    ctx.fillRect(0, gl.height, out.width, strip);
    ctx.fillStyle = "#33424d";
    ctx.font = `500 ${12 * ratio}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${12*ratio}px system-ui, sans-serif`;
    ctx.fillText(title,margin,gl.height + line/2,available);
    ctx.font = `500 ${11*ratio}px system-ui, sans-serif`;
    for (const {x,row,label,color} of items) {
      const y = gl.height + (row+.5)*line;
      ctx.fillStyle=color;
      ctx.fillRect(x,y-5*ratio,14*ratio,10*ratio);
      ctx.fillStyle="#33424d";
      ctx.fillText(label,x+18*ratio,y,Math.max(1,right-x-18*ratio));
    }
    ctx.font = `500 ${12*ratio}px system-ui, sans-serif`;
    footer.forEach((text,i) => ctx.fillText(text,margin,out.height-(footer.length-i-.5)*line,available));
    return out;
  }

  private inView(point: THREE.Vector3): boolean {
    const p = point.clone().project(this.camera);
    return p.z < 1 && Math.abs(p.x) <= 0.95 && Math.abs(p.y) <= 0.95;
  }

  public setResultsAvailable(available: boolean): void {
    this.resultsAvailable = available;
    this.collisionGroup.visible = this.display.collisionRings && available;
    this.syncFlow();
    this.labelsDirty = true;
    if (!available) { this.hideTooltip(); this.showNozzle(); }
    this.renderSelectionCard();
  }

  public setColorMode(mode: ViewColorMode): void {
    if (mode !== "model") this.clearWave();
    const changeFinish = (this.colorMode === "model") !== (mode === "model");
    this.colorMode = mode;
    if (changeFinish) this.syncFinishes();
    this.applyColorMode();
  }

  /**
   * Stress ratios of the selected load case for the B31.3 colour mode, by edge id.
   * `null` falls back to the governing (enveloped) ratio of each edge.
   */
  /** Resultant translation of the selected case per run (mm, worst end or bend point). */
  public setCaseDisplacements(points: CasePoint[] | null): void {
    this.caseDisp = null;
    this.dispMaxMm = 0;
    if (points?.length && this.bundle) {
      const byNode = new Map<number, number>();
      for (const p of points) {
        const mm = vec3ToThree(p.disp.translationM).length() * 1000;
        byNode.set(p.nodeId, Math.max(byNode.get(p.nodeId) ?? 0, mm));
      }
      this.caseDisp = new Map();
      for (const e of this.bundle.network.edges) {
        const a = byNode.get(e.from);
        const b = byNode.get(e.to);
        if (a === undefined && b === undefined) continue;
        const mm = Math.max(a ?? 0, b ?? 0);
        this.caseDisp.set(e.id, mm);
        this.dispMaxMm = Math.max(this.dispMaxMm, mm);
      }
    }
    if (this.colorMode === "displacement") this.applyColorMode();
  }

  private thermalColors = new Map<number,string>();
  public setThermalColors(colors: Map<number,string>): void {
    this.thermalColors = colors;
    if (this.colorMode === "temperature") this.applyColorMode();
  }

  public setColorProperty(key: ColorProperty): void {
    this.colorProperty = key;
    if (this.colorMode === "property") this.applyColorMode();
  }

  /** Value of the coloured input property for a run, as shown in the legend. */
  private propertyValue(edge: PipingEdge): string {
    switch (this.colorProperty) {
      case "system": return this.lineSpecs.get(edge.id)?.system ?? "";
      case "line": {
        const spec = this.lineSpecs.get(edge.id);
        return spec ? spec.system + " / " + spec.line : "";
      }
      case "dn": return `DN${edge.kind.dn}`;
      case "schedule": return `Sch ${edge.kind.schedule}`;
      case "material": return this.bundle?.network.materials[edge.material]?.name ?? edge.material;
      case "insulation": {
        const mm = edge.kind.kind === "pipe" ? Math.round((edge.kind.insulationThicknessM ?? 0) * 1000) : 0;
        return mm > 0 ? `${mm} mm` : "None";
      }
    }
  }

  /** Legend of the property colours: each distinct value, its colour and how many runs have it. */
  public propertyLegend() {
    if (!this.bundle) return [];
    const groups = new Map<string, number[]>();
    for (const edge of this.bundle.network.edges) {
      const value = this.propertyValue(edge);
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value)!.push(edge.id);
    }
    return [...this.propertyColors].map(([label, color]) => ({ label: label || "Unassigned", color, ids: groups.get(label) ?? [] }));
  }

  private rebuildPropertyColors(): void {
    this.propertyColors.clear();
    if (!this.bundle) return;
    const values = [...new Set(this.bundle.network.edges.map((e) => this.propertyValue(e)))];
    const numeric = (s: string) => Number(s.replace(/[^\d.]/g, "")) || 0;
    values.sort((a, b) => numeric(a) - numeric(b) || a.localeCompare(b));
    values.filter(Boolean).forEach((value, i) => this.propertyColors.set(value, PROPERTY_COLORS[i % PROPERTY_COLORS.length]));
    if (values.includes("")) this.propertyColors.set("", "#94a3b8");
  }

  public getDisplacementMaxMm(): number {
    return this.dispMaxMm;
  }

  private activeCase?: LoadCase;
  private readonly reactionForces = new Map<number, Vec3>();

  public setCaseResults(ratios: Map<number, number> | null, lc?: LoadCase): void {
    this.caseRatios = ratios;
    if (lc !== this.activeCase) {
      this.hideTooltip();
      this.clearReportPoint();
      this.activeCase = lc;
      this.reactionForces.clear();
      for (const r of lc?.reactions ?? []) this.reactionForces.set(r.nodeId, r.forceKn);
    }
    this.applyColorMode();
    this.renderSelectionCard();
  }

  /** Shows the deformed shape for these points (undeformed shape ghosted), or hides it. */
  public setDeformedShape(points: CasePoint[] | null, comparison: CasePoint[] | null = null, scale = this.deformScale): void {
    this.deformScale = scale;
    this.comparePoints = comparison;
    if (points?.length) this.clearWave();
    if (points?.length) this.clearReportPoint();
    this.deformPoints = points && points.length ? points : null;
    this.rebuildDeformed();
  }

  public setDeformedScale(scale: number): void {
    this.deformScale = Number.isFinite(scale) && scale >= 0 ? scale : 1;
    this.rebuildDeformed();
  }

  /** Scale at which the largest translation of `points` draws as about 8 % of the model size. */
  /** Animates the deformed shape between the undeformed and the scaled position. */
  public setDeformedAnimation(on: boolean): void {
    if (this.deformAnimated === on) return;
    this.deformAnimated = on;
    this.rebuildDeformed();
  }

  public autoDeformScale(...cases: (CasePoint[] | undefined)[]): number {
    let max = 0;
    for (const points of cases) for (const p of points ?? []) max = Math.max(max,Math.hypot(...p.disp.translationM));
    return max > 1e-12 ? Math.max(1, niceFloor((0.08 * this.boundsDiag) / max)) : 1;
  }

  public get hasDeformedShape(): boolean {
    return this.deformPoints !== null;
  }

  private reportPoint?: CasePoint;
  public get locatedPoint() { return this.reportPoint; }

  public clearReportPoint(): void {
    if (!this.reportPoint) return;
    this.reportPoint = undefined;
    this.callbacks.onReportPointCleared();
    this.reviewOverlay.set([]);
    this.hideTooltip();
    this.renderSelectionCard();
    this.labelsDirty = true;
  }

  public setSelection(target: SelectionTarget, point?: CasePoint): void {
    this.clearReportPoint();
    this.selection = target;
    if (point && target?.kind === "node" && target.id === point.nodeId && this.activeCase) {
      this.reportPoint = point;
      const label = `${this.activeCase.name} · N${point.nodeId}${point.bendPoint ? " · " + point.bendPoint : ""}`;
      this.reviewOverlay.set([{ nodeId: point.nodeId, positionM: point.positionM, label, tone: "a", selected: true }]);
    }
    this.applySelectionHighlight();
    this.labelsDirty = true;
  }

  /** Node-number callouts on/off (kept for the older single "Labels" toggle). */
  public setShowLabels(show: boolean): void {
    this.setDisplayOptions({ nodeNumbers: show });
  }

  public setSupportTagFilter(kind: SupportKind["kind"] | "all"): void {
    if (this.supportTagFilter === kind) return;
    this.supportTagFilter = kind;
    this.labelsDirty = true;
  }

  public getDisplayOptions(): ViewerDisplayOptions {
    return { ...this.display };
  }

  public setDisplayOptions(options: Partial<ViewerDisplayOptions>): void {
    const previous = this.display;
    this.display = { ...this.display, ...options };
    if (previous.supports !== this.display.supports) this.occlusion.invalidate();
    if (previous.ambientOcclusion && !this.display.ambientOcclusion) this.occlusion.dispose();
    Object.assign(this.display, sanitizeLighting(this.display));
    // A light change alone touches three uniforms: no scene, label or finish work.
    const changed = (Object.keys(this.display) as (keyof ViewerDisplayOptions)[]).filter(key => previous[key] !== this.display[key]);
    if (changed.length && changed.every(key => (LIGHTING_KEYS as readonly string[]).includes(key))) {
      this.applyLighting();
      return;
    }
    if (previous.orthographic !== this.display.orthographic) this.switchProjection();
    if ((previous.finish !== this.display.finish || previous.drafting !== this.display.drafting || previous.posts !== this.display.posts) && this.bundle) {
      this.rebuildScene();
      this.applySelectionHighlight();
    } else {
      this.applyDisplayOptions();
    }
  }

  /** Keep the callouts, selection card and report on the same display units. */
  public setUnits(u: Units): void {
    this.forceFormatter = kn => `${u.fmt("force", kn)} ${u.label("force")}`;
    this.displacementFormatter = v => v.map(x => u.fmt("displacement", x)).join(", ") + " " + u.label("displacement");
    this.pressureFormatter = pa => `${u.fmt("pressure", pa)} ${u.label("pressure")}`;
    this.lengthFormatter = m => `${u.fmt("length", m)} ${u.label("length")}`;
    this.measure.setFormatter(this.lengthFormatter);
    this.diameterFormatter = m => u.fmt("diameter", m);
    this.diameterUnit = u.label("diameter");
    this.hideTooltip();
    if (this.bundle) {
      this.buildLabels();
      this.renderSelectionCard();
    }
  }

  private lineSpecs = new Map<number, LineSpec>();
  private catalog?:VisualCatalog;
  private catalogSignature?:string;
  public setCatalog(data?:VisualCatalog) {
    this.catalog=data;
    this.lineSpecs = new Map(data?.lines.map(spec => [spec.edge, spec]));
    this.catalogSignature=data ? signature(data) : undefined;
    if(this.bundle) {
      this.rebuildScene();
      this.modelPoints=this.getModelFitPoints();
      this.applySelectionHighlight();
      this.renderSelectionCard();
    }
  }

  public setVesselNozzles(nozzles: readonly VesselNozzleInput[]): void {
    this.vesselNozzles = [...nozzles];
    if (this.bundle) {
      this.rebuildScene();
      this.applySelectionHighlight();
    }
  }

  private hiddenEdges = new Set<number>();
  private fadedEdges = new Set<number>();
  private hiddenNodes = new Set<number>();

  private syncMeasureVisibility() {
    this.measure.setVisibility((point,id)=>!this.hiddenNodes.has(id) && (!this.section || this.section.contains(point)));
  }

  private syncHiddenNodes() {
    const live=new Set(this.bundle?.network.edges.map(e=>e.id));
    for(const ids of [this.hiddenEdges,this.fadedEdges]) for(const id of ids) if(!live.has(id)) ids.delete(id);
    const badge=document.getElementById("visibility-flag")!;
    badge.hidden=!this.hiddenEdges.size && !this.fadedEdges.size;
    badge.textContent=[this.hiddenEdges.size && this.hiddenEdges.size+" hidden",this.fadedEdges.size && this.fadedEdges.size+" faded"].filter(Boolean).join(" · ");

    const visibleNodes = new Set<number>();
    this.hiddenNodes.clear();
    for (const e of this.bundle?.network.edges ?? []) {
      const ids = this.hiddenEdges.has(e.id) ? this.hiddenNodes : visibleNodes;
      ids.add(e.from).add(e.to);
    }
    for (const id of visibleNodes) this.hiddenNodes.delete(id);
    this.syncMeasureVisibility();
  }

  private refreshVisibility(): void {
    this.syncHiddenNodes();
    this.rebuildScene();
    this.applySelectionHighlight();
    this.labelsDirty = true;
  }

  private hiddenKey(key: string | null): boolean {
    if (key?.startsWith("edge:")) return this.hiddenEdges.has(Number(key.slice(5)));
    return !!key?.startsWith("node:") && this.hiddenNodes.has(Number(key.slice(5)));
  }

  public visibility(mode: "hide" | "only" | "fade" | "all", edge?: number): boolean {
    const ids = edge !== undefined ? [edge] : this.groupedRuns.size ? [...this.groupedRuns].map(k => Number(k.slice(5)))
      : this.selection?.kind === "edge" ? [this.selection.id] : [];
    if (mode !== "all" && !ids.length) return false;
    if (mode === "all" || mode === "only") {
      this.hiddenEdges.clear();
      this.fadedEdges.clear();
      this.isolated = null;
      if (mode === "only") {
        const keep = new Set(ids);
        for (const e of this.bundle?.network.edges ?? []) if (!keep.has(e.id)) this.hiddenEdges.add(e.id);
      }
    } else for (const id of ids) {
      if (mode === "hide") { this.hiddenEdges.add(id); this.fadedEdges.delete(id); }
      else if (!this.fadedEdges.delete(id)) this.fadedEdges.add(id);
    }
    this.refreshVisibility();
    if (mode === "only") this.frameElements(new Set(ids.map(id => "edge:" + id)));
    return true;
  }

  public pivotSelection(scope: "group" | "single" = "group"): boolean {
    const box = this.selectionBox(0,scope);
    if (!box) return false;
    this.rememberPose();
    this.cameraAnim = null;
    this.framingPreset = null;
    const offset = new THREE.Vector3(...box.center).sub(this.controls.target);
    this.camera.position.add(offset);
    this.controls.target.add(offset);
    this.controls.update();
    this.labelsDirty = true;
    return true;
  }

  private bindWindowSelection(canvas: HTMLCanvasElement): void {
    const selector = document.createElement("div");
    selector.className = "pick-window";
    let start: {x: number; y: number; id: number} | null = null;
    canvas.addEventListener("pointerdown", e => {
      if (this.splitLabels || e.button !== 0 || !e.shiftKey || this.measure.active || this.wavePicker || start) return;
      e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
      start = {x:e.clientX, y:e.clientY, id:e.pointerId};
      canvas.parentElement!.append(selector);
      this.hideTooltip();
    }, true);
    canvas.addEventListener("pointermove", e => {
      if (!start || start.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      const rect = canvas.getBoundingClientRect();
      Object.assign(selector.style, {
        left: Math.min(start.x,e.clientX)-rect.left+"px", top: Math.min(start.y,e.clientY)-rect.top+"px",
        width: Math.abs(start.x-e.clientX)+"px", height: Math.abs(start.y-e.clientY)+"px",
      });
    }, true);
    const finish = (e: PointerEvent) => {
      if (!start || start.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      const {x,y} = start;
      start = null;
      selector.remove();
      if (e.type !== "pointerup") return;
      const rect = canvas.getBoundingClientRect();
      const ids: number[] = [];
      for (const g of this.edgeGeoms.values()) {
        if (g.edge.kind.kind !== "pipe" || this.hiddenEdges.has(g.edge.id)) continue;
        const inside = [g.a,g.b].every(p => {
          if (this.section && !this.section.contains(p)) return false;
          const q = p.clone().project(this.camera);
          const u = rect.left + (q.x+1)*rect.width/2, v = rect.top + (1-q.y)*rect.height/2;
          return Math.abs(q.z)<=1 && u>=Math.min(x,e.clientX) && u<=Math.max(x,e.clientX)
            && v>=Math.min(y,e.clientY) && v<=Math.max(y,e.clientY);
        });
        if (inside) ids.push(g.edge.id);
      }
      this.callbacks.onWindow(ids);
    };
    for (const name of ["pointerup","pointercancel","lostpointercapture"] as const) canvas.addEventListener(name, finish, true);
  }

  private section?: SectionVolume;
  private walk?: ReturnType<typeof plantWalk>;

  /** Borrow the canvas but leave the orbit camera, user projection and history intact. */
  public startWalk(): string | undefined {
    if (this.walk) return;
    if (!this.bundle?.network.nodes.length) return "Open a plant before walking.";
    if (this.playback || this.splitLabels || this.projectionSheet || this.deformPoints)
      return "Return to a single static, undeformed view before walking.";
    if (this.move.active || this.measure.active || this.wavePicker || this.accessDraft)
      return "Finish moving, measuring or picking before walking.";
    if (this.section || this.isIsolated || this.hiddenEdges.size || this.fadedEdges.size)
      return "Clear the section box and show all runs before walking.";
    const grade=this.boundsMinZ;
    const selected=this.selectionBox(0,"single")?.center;
    const x=selected?.[0] ?? this.boundsCenter.x;
    const y=selected?.[1] ?? this.boundsCenter.y;
    const distance=selected ? 3 : Math.max(3, this.boundsSpanXY*.55);
    const start=walkAt([x,y-distance,grade],1.65,90,
      Math.atan2((selected?.[2] ?? this.boundsCenter.z)-grade-1.65,distance)*180/Math.PI);
    walkPose(start);
    const orbit=this.camera, target=this.controls.target.clone(), preset=this.framingPreset;
    const enabled=this.controls.enabled;
    this.walk=plantWalk(this.stage,start,grade,()=>{
      this.walk=undefined;
      this.camera=orbit;
      this.controls.target.copy(target);
      this.controls.enabled=enabled;
      this.resize(true);
      this.framingPreset=preset;
      this.controlsChanged=this.labelsDirty=true;
    });
    this.hideTooltip();
    this.cameraAnim=null;
    this.framingPreset=null;
    this.controls.enabled=false;
    this.camera=new THREE.PerspectiveCamera(62,this.paneWidth/this.viewHeight,.04,Math.max(2500,this.viewSpan()*30));
    this.camera.up.copy(WORLD_Z);
    return;
  }

  private readonly cameraHistory: CameraPose[] = [];

  public capturePose(): CameraPose {
    return {
      eye: this.camera.position.toArray(), target: this.controls.target.toArray(),
      zoom: this.camera.zoom, orthographic: this.display.orthographic,
    };
  }

  private rememberPose(): void {
    if (!this.bundle) return;
    const current = this.capturePose();
    const last = this.cameraHistory.at(-1);
    if (last && JSON.stringify(last) === JSON.stringify(current)) return;
    this.cameraHistory.push(current);
    if (this.cameraHistory.length > 40) this.cameraHistory.shift();
  }

  public previousCamera(): boolean {
    const pose = this.cameraHistory.pop();
    if (!pose) return false;
    this.restorePose(pose);
    return true;
  }

  /** Restore a review camera in plant coordinates. Standalone snapshots use perspective. */
  public applyPose(eye: [number, number, number], target: [number, number, number], orthographic = false, zoom = 1): void {
    this.restorePose({ eye, target, zoom, orthographic });
  }

  private restorePose(pose: CameraPose): void {
    this.cameraAnim = null;
    this.framingPreset = null;
    this.setDisplayOptions({orthographic: pose.orthographic});
    this.controls.target.set(...pose.target);
    this.camera.position.set(...pose.eye);
    this.camera.zoom = pose.zoom;
    this.updateCameraClipAndLimits();
    this.controls.update();
    this.labelsDirty = true;
  }

  /** Session geometry outside the solved network can also change the drawing. */
  public reportGeometry() {
    const {catalog, reference} = this.captureView();
    return [catalog, reference, [...this.rackSeats], this.vesselNozzles];
  }

  public modelViewForReport() {
    const canvas = this.renderer.domElement;
    if (!canvas.clientWidth || !canvas.clientHeight || this.renderer.getContext().isContextLost())
      throw Error("Show the drawing before attaching a view.");
    if (this.colorMode !== "model" || this.playback || this.splitLabels || this.deformPoints ||
        this.projectionSheet || this.walk || this.loadGroup.children.length || this.flowArrowsGroup.visible)
      throw Error("Use a single, undeformed Model view without playback, flow or nozzle arrows.");
    if (this.cameraAnim || this.move.active || this.measure.active || this.accessDraft || this.dimension ||
        this.envelopeLayer || this.inspected)
      throw Error("Finish navigation, editing, inspection and measurements before attaching a view.");
    if (this.hiddenEdges.size === this.bundle?.network.edges.length)
      throw Error("Show a run before attaching a view.");
    this.updateDrawingInfo();
    const view = this.captureView();
    const framing = [
      this.viewLabel.textContent, this.display.style, view.box ? "Section cut" : "No cut",
      view.hidden.length + " hidden", view.faded.length + " faded",
      view.isolated.length && view.isolated.length + " isolated",
      !this.display.supports && "Supports off", !this.display.insulation && "Insulation off",
      !this.display.obstacles && "Obstacles off",
      view.reference && "Structural reference", view.catalog && "Visual catalog",
      this.selection && "Selection highlighted", this.groupedRuns.size && "Group highlighted",
      this.display.collisionRings && this.lookup?.collidingEdgeIds.size && "Clearance rings",
    ].filter(Boolean).join(" · ");
    return {view, framing};
  }

  public captureView(): DrawingView {
    return {
      pose: this.capturePose(), display: this.getDisplayOptions(),
      box: this.section?.box, isolated: [...(this.isolated ?? [])],
      hidden: [...this.hiddenEdges], faded: [...this.fadedEdges],
      catalog: this.catalogSignature,
      // Saved views retain the selected IDs, not a reading from a past solve.
      isolationName: this.isolated && !this.thermalIsolationKey ? this.isolationName : undefined,
      property: this.colorMode === "property" ? this.colorProperty : undefined,
      reference: this.structure?.visible ? signature([
        this.structure.dataSignature, this.structure.matrixWorld.elements,
        document.getElementById("structure-caption")?.textContent,
      ]) : "",
    };
  }

  public restoreView(view: DrawingView): void {
    const volume = view.box ? new SectionVolume(view.box) : undefined;
    if (![view.pose.eye, view.pose.target].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
      || !Number.isFinite(view.pose.zoom) || view.pose.zoom <= 0 || !Array.isArray(view.isolated)) throw new Error("Invalid camera");
    this.rememberPose();
    this.thermalIsolationKey = undefined;
    this.isolationName = view.isolationName || "Selection";
    this.isolated = view.isolated.length ? new Set(view.isolated) : null;
    this.hiddenEdges = new Set(view.hidden ?? []);
    this.fadedEdges = new Set(view.faded ?? []);
    // Views saved before adjustable lighting carry no light values: they open on the built-in rig.
    this.setDisplayOptions({ ...view.display, ...sanitizeLighting(view.display), finish: view.display.finish ?? "cad",
      ambientOcclusion: view.display.ambientOcclusion === true });
    this.refreshVisibility();
    this.setCut(volume?.box);
    this.restorePose(view.pose);
    this.recolorAll();
  }

  public selectionBox(margin: number, scope: "group" | "single" = "group"): CutBox | undefined {
    const bounds = new THREE.Box3();
    const keys = scope === "group" && this.groupedRuns.size ? this.groupedRuns : [targetKey(this.selection)];
    for (const key of keys) {
      const item = key && this.targetBounds.get(key);
      if (item) bounds.union(item);
    }
    const sel = this.selection;
    if (sel?.kind === "node") {
      const node = this.lookup?.nodes.get(sel.id);
      if (node) bounds.expandByPoint(vec3ToThree(node.position));
    } else if (sel?.kind === "obstacle") {
      const obstacle = this.lookup?.obstacles.get(sel.id);
      if (obstacle) bounds.expandByPoint(vec3ToThree(obstacle.min)).expandByPoint(vec3ToThree(obstacle.max));
    }
    return bounds.isEmpty() ? undefined : SectionVolume.around(bounds, margin);
  }

  // Only cut geometry depends on the six moving planes. The main batches
  // and their selection bounds stay intact while the box is being adjusted.
  private rebuildCuts(): void {
    for (const batch of this.cutBatches) {
      const mesh=batch.mesh!;
      mesh.removeFromParent();
      disposeObjectTree(mesh,this.sharedMaterials);
    }
    this.batches=this.batches.filter(batch=>!this.cutBatches.includes(batch));
    this.cutBatches=[];
    this.cutCounts=undefined;
    if (this.section) {
      const metal=new MeshBatch(this.matMetal);
      const jacket=new MeshBatch(this.matMetal);
      this.cutCounts=sectionFaces(this.cutTubes,this.section.planes,pipe_metal_area_m2,metal,jacket);
      for (const batch of [metal,jacket]) {
        const mesh=batch.build(false);
        if (!mesh) continue;
        (batch===metal ? this.solidGroup : this.insulationGroup).add(mesh);
        this.cutBatches.push(batch);
        this.batches.push(batch);
      }
    }
    this.updateCutVisibility();
  }

  private updateCutVisibility() {
    const visible=!this.playback && !this.deformPoints && (this.display.style==="solid" || this.display.style==="edges");
    for(const batch of this.cutBatches) batch.mesh!.visible=visible;
    const note=document.getElementById("cut-materials");
    if(!note) return;
    note.hidden=!this.cutCounts;
    if (!this.cutCounts) {note.textContent="";return;}
    const {walls,jackets,unknown}=this.cutCounts;
    note.textContent=visible ? "Straight pipes only · "+walls+" with cut wall · "+
      (this.display.insulation ? jackets+" with cut insulation (amber)" : "insulation hidden")+
      (unknown ? " · Wall unavailable on "+unknown+" straight runs before clipping." : "") :
      "Cut faces available in static Solid and Edges views.";
  }

  public setCut(box?: CutBox): void {
    this.section = box ? new SectionVolume(box) : undefined;
    this.renderer.clippingPlanes = this.section?.planes ?? [];
    if (this.section || this.cutCounts) {
      this.rebuildCuts();
      this.syncFinishes();
      this.recolorAll();
    }
    this.occlusion.invalidate();
    this.keyLight.shadow.needsUpdate = true;
    this.syncMeasureVisibility();
    this.labelsDirty = true;
    this.hideTooltip();
    this.framingPreset = null;
  }

  public fitCut(): void {
    if (this.section) this.framePoints(this.section.corners, this.currentViewDirection(), true);
  }

  public resetReview(): void {
    this.setCut();
    this.cameraHistory.length = 0;
    this.hiddenEdges.clear();
    this.fadedEdges.clear();
    this.hiddenNodes.clear();
  }

  private projectionSheet?: HTMLDialogElement;

  public openFourViews(name: string): string | undefined {
    if (this.playback || this.splitLabels || this.deformPoints || this.move.active || this.measure.active)
      return "Close playback, deformation, Move or Measure to inspect the model in four views.";
    const points = this.getModelFitPoints();
    const rack = this.structure?.visible && this.structure.bounds;
    if (rack && !rack.isEmpty()) points.push(...this.boxCorners(rack));
    if (!points.length) return "Load a model first.";
    this.projectionSheet = fourViews({
      name, points, renderer: this.renderer, scene: this.scene,
      omit: [this.flowArrowsGroup, this.annotationGroup, this.loadGroup],
      pick: (ndc, camera) => this.pickAt(ndc, camera),
      restore: () => this.renderFrame(),
      open: preset => this.setViewPreset(preset),
    });
    this.projectionSheet.addEventListener("close", () => { this.projectionSheet = undefined; }, { once: true });
  }

  public setViewPreset(preset: CameraPreset): void {
    this.applyCameraPreset(preset, true);
  }

  public resetView(): void {
    this.applyCameraPreset("plant", true);
  }

  public focusSupportDetail(id: number): void {
    const box = this.supportDetails.get(id);
    if (!box) return this.focusNode(id);
    this.framingPreset = null;
    // Preserve the user's orientation unless a foreground pipe masks the shoe.
    const origin = box.getCenter(new THREE.Vector3());
    const near = box.getSize(new THREE.Vector3()).x * 0.45;
    const sight = new THREE.Ray(origin);
    const hit = new THREE.Vector3();
    const current = this.currentViewDirection();
    let view = current;
    for (const yaw of [0, 45, -45, 90, -90, 135, -135, 180]) {
      const direction = current.clone().applyAxisAngle(WORLD_Z, yaw * Math.PI / 180);
      if (yaw !== 0 && Math.abs(direction.z) > 0.9) direction.setZ(0.001).normalize();
      sight.direction.copy(direction);
      const blocked = this.pickPrims.some(p => p.kind === "seg"
        && sight.distanceSqToSegment(p.a, p.b, hit) <= p.r * p.r && hit.distanceToSquared(origin) > near * near);
      if (!blocked) { view = direction; break; }
    }
    this.framePoints(this.boxCorners(box), view, true);
  }

  private accessDraft?: THREE.Group;

  public drawPipeFrame(points:Vec3[], panelWidth:number, top:boolean) {
    if (this.playback || this.splitLabels || this.projectionSheet || this.deformPoints || this.section || this.isIsolated ||
        this.hiddenEdges.size || this.hiddenNodes.size)
      throw Error("Restore the full undeformed model before drawing a pipe.");
    const dir=top ? new THREE.Vector3(0,-.0001,1) : new THREE.Vector3(1,-1.65,1.05);
    const bounds=new THREE.Box3().setFromPoints(points.map(vec3ToThree)).expandByScalar(.65);
    this.framePoints(this.boxCorners(bounds),dir.normalize(),false,panelWidth);
    this.camera.updateMatrixWorld();
    const rect=this.renderer.domElement.getBoundingClientRect();
    return {
      rect,
      project:(p:Vec3)=>{
        const q=vec3ToThree(p).project(this.camera);
        return [rect.left+(1+q.x)*rect.width/2,rect.top+(1-q.y)*rect.height/2];
      },
      intersect:(x:number,y:number,z:number)=>{
        const ray=new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2(2*(x-rect.left)/rect.width-1,1-2*(y-rect.top)/rect.height),this.camera);
        return ray.ray.intersectPlane(new THREE.Plane(WORLD_Z,-z),new THREE.Vector3())?.toArray();
      }
    };
  }

  private editingStrainer?: number;

  public previewStrainer(id?: number, draft?: {frame: StrainerFrame; spec: Strainer; blocked: boolean},
    inset = 0, view = "Iso") {
    this.previewAccess();
    // Suppress the installed part once, then update just the small draft.
    const previous = this.editingStrainer;
    this.editingStrainer = id;
    if (previous !== id && this.bundle?.network.edges.some(e => e.strainer && (e.id === previous || e.id === id)))
      this.rebuildScene();
    const host = id === undefined ? undefined : this.edgeGeoms.get(id);
    if (id === undefined || !host || !draft) return;
    const {frame, spec, blocked} = draft;
    const group = strainerPreview(id, frame, spec, host.od + 2 * host.insulation, blocked);
    this.accessDraft = group;
    this.scene.add(group);
    const box = new THREE.Box3().setFromObject(group);
    const along = vec3ToThree(frame.axis), pull = vec3ToThree(frame.branch);
    const side = new THREE.Vector3().crossVectors(along, pull).normalize();
    if (side.y > 0) side.negate();
    const dir = view === "Profile" ? side : view === "Cap" ? pull
      : side.addScaledVector(along, -.48).addScaledVector(pull, .42);
    if (Math.hypot(dir.x, dir.y) < 1e-6) dir.y = -.0001;
    this.framePoints(this.boxCorners(box), dir.normalize(), false, inset);
  }

  public previewRelocation(id:number|number[], offset:Vec3, runs:Vec3[][], panelWidth:number, view:string, color=0x00c8cd) {
    this.previewAccess();
    const group=this.accessDraft=new THREE.Group();
    const bounds=new THREE.Box3();
    for(const edge of Array.isArray(id)?id:[id]) for(const batch of this.batches) {
      if(!batch.mesh?.visible || !batch.mesh.parent?.visible) continue;
      const part=batch.partGeometry("edge:"+edge);
      if(!part) continue;
      const moved=new THREE.Mesh(part,new THREE.MeshStandardMaterial({color:0x00b9bc,roughness:.48}));
      moved.position.fromArray(offset);
      group.add(moved);
      bounds.expandByObject(moved);
    }
    const material=new THREE.MeshBasicMaterial({color,transparent:true,depthTest:false,opacity:.88});
    const marker=new THREE.SphereGeometry(.046,16,10);
    for(const points of runs) {
      const path=points.map(vec3ToThree);
      if(path.length>4) {
        // The route study supplies sampled, trimmed half-elbows.
        const curve=new THREE.CatmullRomCurve3(path);
        const elbow=new THREE.Mesh(new THREE.TubeGeometry(curve,path.length-1,.024,10),material);
        elbow.renderOrder=98;
        group.add(elbow);
        bounds.expandByObject(elbow);
        continue;
      }
      for(const [i,p] of path.entries()){
        bounds.expandByPoint(p);
        const dot=new THREE.Mesh(marker,material);
        dot.renderOrder=99;
        dot.position.copy(p);
        group.add(dot);
        if(i===0) continue;
        const tube=new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(path[i-1],p),1,.024,10),material);
        tube.renderOrder=98;
        group.add(tube);
      }
    }
    this.scene.add(group);
    if(view==="Keep") return;
    const dir=view==="Top"?new THREE.Vector3(0,-.0001,1):view==="Front"?new THREE.Vector3(0,-1,0):new THREE.Vector3(1,-1.65,1.05);
    this.framePoints(this.boxCorners(bounds.expandByScalar(.42)),dir.normalize(),false,panelWidth);
  }

  public previewAccess(box?:ObstacleBox, ends:THREE.Vector3[]=[], blocked=false, panelWidth=0, view="Iso",part?:Envelope,shift?:number[]) {
    if (this.accessDraft) {
      this.accessDraft.removeFromParent();
      disposeObjectTree(this.accessDraft);
      this.accessDraft=undefined;
    }
    if (!box) return;
    const bounds=new THREE.Box3(vec3ToThree(box.min),vec3ToThree(box.max));
    const group=new THREE.Group();
    const center=bounds.getCenter(new THREE.Vector3());
    const geometry=new THREE.BoxGeometry(...bounds.getSize(new THREE.Vector3()).toArray());
    const color=blocked ? 0xff653b : 0x00bcdc;
    const solid=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({
      color,transparent:true,opacity:.28,side:THREE.DoubleSide,depthWrite:false
    }));
    const outline=new THREE.LineSegments(new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({color,transparent:true,depthWrite:false,depthTest:false}));
    outline.renderOrder=97;
    solid.position.copy(center);
    outline.position.copy(center);
    group.add(solid,outline);
    const origin=ends[0].clone().lerp(ends[1],.5);
    const vector=center.clone().sub(origin);
    if (part && shift) {
      part.bounds.getCenter(origin);
      vector.fromArray(shift);
      bounds.union(part.bounds).union(part.bounds.clone().translate(vector));
      const mesh=envelopeMesh(part);
      const edges=new THREE.EdgesGeometry(mesh,12);
      const start=new THREE.LineSegments(edges,new THREE.LineBasicMaterial({
        color:0xffbe35,transparent:true,depthTest:false,depthWrite:false
      }));
      const end=new THREE.LineSegments(edges.clone(),new THREE.LineDashedMaterial({
        color:0x99f4ff,transparent:true,depthTest:false,depthWrite:false,dashSize:.06,gapSize:.025
      }));
      end.computeLineDistances();
      end.position.copy(vector);
      start.renderOrder=end.renderOrder=98;
      const ghost=new THREE.Mesh(mesh,new THREE.MeshBasicMaterial({
        color:0x136379,transparent:true,opacity:.28,side:THREE.DoubleSide,depthWrite:false
      }));
      ghost.position.copy(vector);
      group.add(start,end,ghost);
    }
    const arrow=new THREE.ArrowHelper(vector.clone().normalize(),origin,vector.length(),color);
    // ArrowHelper shares its default geometries across instances.
    arrow.line.geometry=arrow.line.geometry.clone();
    arrow.cone.geometry=arrow.cone.geometry.clone();
    group.add(arrow);
    this.accessDraft=group;
    this.scene.add(group);
    for(const point of ends) bounds.expandByPoint(point);
    const dir=view==="Top" ? new THREE.Vector3(0,-.0001,1) :
      view==="Front" ? new THREE.Vector3(0,-1,0) : new THREE.Vector3(1,-1.65,1.05);
    this.framePoints(this.boxCorners(bounds.expandByScalar(.4)),dir.normalize(),false,panelWidth);
  }

  private envelopeLayer?: THREE.Group;

  public rackEnvelopes():Envelope[] {
    return (this.catalog?.envelopes ?? []).map(spec=>{
      if(spec.anchor==="node") {
        const node=this.lookup?.nodes.get(spec.id);
        if(!node) throw Error("Missing envelope node N"+spec.id);
        return envelope(spec,new THREE.Matrix4().setPosition(vec3ToThree(node.position)));
      }
      const g=this.edgeGeoms.get(spec.id);
      if(!g) throw Error("Missing envelope edge E"+spec.id);
      return envelope(spec,makeFrame(g.a.clone().lerp(g.b,.5),g.dir));
    });
  }

  private shownVolumes?:Envelope[];
  private envelopeMaterials=new Map<Envelope,[THREE.MeshBasicMaterial,THREE.LineBasicMaterial]>();
  private activeVolume?:Envelope;
  private secondVolume?:Envelope;
  public showEnvelopes(volumes:Envelope[]=[],selected?:Envelope,second?:Envelope) {
    if(this.shownVolumes!==volumes) {
      if(this.envelopeLayer) {
        this.envelopeLayer.removeFromParent();
        disposeObjectTree(this.envelopeLayer);
        this.envelopeLayer=undefined;
      }
      this.envelopeMaterials.clear();
      this.activeVolume=this.secondVolume=undefined;
      this.shownVolumes=volumes;
      if(!volumes.length) return;
      const group=this.envelopeLayer=new THREE.Group();
      for(const volume of volumes) {
        const geo=envelopeMesh(volume);
        const fill=new THREE.MeshBasicMaterial({color:0x37e5ee,transparent:true,
          opacity:.12,depthWrite:false,side:THREE.DoubleSide});
        const line=new THREE.LineBasicMaterial({color:0x37e5ee,depthTest:false,depthWrite:false,transparent:true,opacity:.7});
        const edges=new THREE.LineSegments(new THREE.EdgesGeometry(geo,12),line);
        edges.renderOrder=95;
        this.envelopeMaterials.set(volume,[fill,line]);
        group.add(new THREE.Mesh(geo,fill),edges);
      }
      this.scene.add(group);
    }
    for(const v of [this.activeVolume,this.secondVolume,selected,second]) {
      const materials=v && this.envelopeMaterials.get(v);
      if(!materials) continue;
      const active=v===selected || v===second;
      for(const mat of materials) mat.color.setHex(v===selected ? 0xffb642 : v===second ? 0xff7996 : 0x37e5ee);
      materials[0].opacity=active ? .25 : .12;
      materials[1].opacity=active ? 1 : .7;
    }
    this.activeVolume=selected;
    this.secondVolume=second;
  }

  private dimension?: THREE.Group;

  public markDistance(hit?:Approach,paths:(RunPath|undefined)[]=[]) {
    if(this.dimension) {
      this.dimension.removeFromParent();
      disposeObjectTree(this.dimension);
      this.dimension=undefined;
    }
    if (!hit) return;
    const group=this.dimension=new THREE.Group();
    for(const [i,path] of paths.entries()) {
      if(!path) continue;
      const axis=new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.points),
        new THREE.LineBasicMaterial({color:i===0?0xffb642:0xff7996,depthTest:false,transparent:true}));
      axis.renderOrder=99;
      group.add(axis);
    }
    const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints([hit.a,hit.b]),
      new THREE.LineBasicMaterial({color:0xffce4d,depthTest:false,transparent:true}));
    line.renderOrder=100;
    group.add(line);
    for(const [i,p] of [hit.a,hit.b].entries()){
      const marker=new THREE.Mesh(new THREE.SphereGeometry(THREE.MathUtils.clamp(hit.distance*.075,.009,.035),12,8),
        new THREE.MeshBasicMaterial({color:i===0?0xffc343:0xffffff,depthTest:false,transparent:true}));
      marker.position.copy(p);
      marker.renderOrder=101;
      group.add(marker);
    }
    this.scene.add(this.dimension);
  }

  public frameMember(points: THREE.Vector3[],margin=.25,panelWidth=0) {
    this.framingPreset=null;
    this.framePoints(this.boxCorners(new THREE.Box3().setFromPoints(points).expandByScalar(margin)),this.currentViewDirection(),true,panelWidth);
  }

  public rackRims() {
    const paths = new Map<number,ReturnType<typeof rimPath>>();
    for (const {edge,handwheel} of this.catalog?.valves ?? []) {
      const g=this.edgeGeoms.get(edge);
      if (!handwheel || !g || g.edge.kind.kind!=="valve") continue;
      const mid=g.a.clone().lerp(g.b,.5);
      paths.set(edge,rimPath(valveFrame(mid,g.dir,handwheel),handwheel));
    }
    return paths;
  }

  public runPath(id:number): (RunPath & {arcError:number}) | undefined {
    const g=this.edgeGeoms.get(id);
    if (!g || g.edge.kind.kind!=="pipe" || this.catalog?.reducers.some(v=>v.edge===id)) return;
    // Bound each tapered half by its larger end when using a constant-radius path.
    const taper = this.importedReducers.get(id);
    const size={radius:taper ? Math.max(taper.inletOdM, taper.outletOdM) / 2 : g.od/2,insulation:g.insulation};
    let arcError=0;
    if (g.arc) return {...size,arcError:g.arc.chordError(96),points:g.arc.getPoints(96),length:g.arc.developed()};
    // Tee and reducer cutbacks make room for drawn fittings. Keep the nominal
    // pipe envelope up to the joint for measurements. Only bends replace a
    // straight portion of the centreline with a different path.
    const start=g.a.clone(), end=g.b.clone();
    const points=[start,end];
    let bendLength=0;
    for(const [node,first] of [[g.edge.from,true],[g.edge.to,false]] as const) {
      const bend=this.pendingElbows.get(node);
      if (!bend || (bend.edgeIn.id!==id && bend.edgeOut.id!==id)) continue;
      const endpoint=bend.edgeIn.id===id ? 0 : 1;
      (first ? start : end).copy(endpoint===0 ? bend.tangentIn : bend.tangentOut);
      const part=bend.miter ? (endpoint===0 ? bend.miter.slice(1,(bend.miter.length+1)/2) : bend.miter.slice((bend.miter.length-1)/2,-1).reverse()) : Array.from({length:48},(_,i)=>bend.curve.getPoint(endpoint+(0.5-endpoint)*(i+1)/48));
      if (first) points.unshift(...part.reverse());
      else points.push(...part);
      if(!bend.miter) arcError=Math.max(arcError,bend.curve.chordError(96));
      bendLength+=(bend.miter ? pathLength(bend.miter) : bend.curve.developed())/2;
    }
    return {...size,arcError,points,length:start.distanceTo(end)+bendLength};
  }

  public setStructure(layer?: StructuralLayer): void {
    if (this.structure !== layer) {
      this.structure?.dispose();
      this.structure = layer;
      if (layer) this.scene.add(layer);
      if (this.rackSeats.size) {
        this.seatPlacement="";
        this.syncRackSeats();
      }
    }
    this.labelsDirty = true;
  }

  private inspected?: { key: string; end: 0 | 1; profile: JointProfile };

  public inspectJoint(site?: Site, cls = ""): void {
    const edge = site?.equipment === undefined ? undefined : this.lookup?.edges.get(site.equipment);
    const profile = site && jointProfile(site.dn, cls, site.schematic);
    const next = edge && site && profile?.reference ? {
      key: "edge:" + edge.id, end: edge.from === site.nodeId ? 0 as const : 1 as const, profile,
    } : undefined;
    const old = this.inspected;
    if (old?.key === next?.key && old?.end === next?.end &&
        old?.profile.dn === next?.profile.dn && old?.profile.rating === next?.profile.rating) return;
    this.inspected = next;
    this.rebuildScene();
    this.applySelectionHighlight();
  }

  public focusJoint(id:number, equipment?:number): void {
    const joint = this.jointFaces.get(equipment+":"+id);
    if (!joint || this.display.style === "centerline") return this.focusNode(id);
    const {point,axis,od} = joint;
    // Look from the pipe side, oblique enough to see both plates.
    const side = this.currentViewDirection().projectOnPlane(axis);
    if (side.lengthSq()<.04) side.setFromMatrixColumn(makeFrame(point,axis),1);
    const dir = side.normalize().addScaledVector(axis,.52).normalize();
    if (Math.abs(dir.z)>.98) dir.addScaledVector(axis,.4).normalize();
    const bounds = new THREE.Box3().expandByPoint(point).expandByScalar(flangeDims(od).od*.94);
    this.framingPreset = null;
    this.framePoints(this.boxCorners(bounds),dir,true);
  }

  /** Restore hidden geometry only around the requested report location. */
  public revealEdge(id: number): boolean {
    const edge = this.edgeGeoms.get(id);
    const clipped = edge && this.section && (!this.section.contains(edge.a) || !this.section.contains(edge.b));
    if (clipped) this.setCut();
    const hidden = this.hiddenEdges.delete(id);
    const faded = this.fadedEdges.delete(id);
    if (hidden || faded) this.refreshVisibility();
    return !!clipped || hidden || faded;
  }

  public revealNode(id: number, point?: CasePoint): boolean {
    const node = this.lookup?.nodes.get(id);
    if (!node) return false;
    const clipped = this.section && !this.section.contains(vec3ToThree(point?.positionM ?? node.position));
    if (clipped) this.setCut();
    if (!this.hiddenNodes.has(id) && !point?.bendPoint) return !!clipped;
    let changed = false;
    for (const edge of this.bundle?.network.edges ?? []) {
      if (edge.from === id || edge.to === id) {
        if (this.hiddenEdges.delete(edge.id) || this.fadedEdges.delete(edge.id)) changed = true;
      }
    }
    if (changed) this.refreshVisibility();
    return !!clipped || changed;
  }

  public focusNode(id: number): void {
    this.focusTarget({ kind: "node", id });
  }

  public hasSplitCase(id:number):boolean { return this.splitCases.has(id); }

  public focusPumpBody(id:number):void {
    const bounds=this.pumpDetails.get(id);
    if(!bounds || this.display.style==="centerline") return this.focusEdge(id);
    this.framingPreset=null;
    this.framePoints(this.boxCorners(bounds),this.currentViewDirection(),true);
  }

  public focusEdge(id: number): void {
    this.focusTarget({ kind: "edge", id });
  }

  /**
   * Dims everything but `keys` ("edge:7", "node:3") and frames what is left; null shows all again.
   */
  public isolationName = "Selection";
  public thermalIsolationKey?: string;
  public setIsolation(keys: Set<string> | null, name = "Selection", thermalKey?: string): void {
    this.thermalIsolationKey = thermalKey;
    this.isolationName = name;
    this.arrows?.invalidate();
    this.isolated = keys && keys.size ? keys : null;
    this.recolorAll();
    this.labelsDirty = true;
    if (this.isolated) this.frameElements(this.isolated);
  }

  /** Frame the pump and the first connected elements without dimming the line. */
  public focusConnections(id: number): void {
    const element = this.edgeGeoms.get(id)?.edge;
    if (!element) return;
    const ends = new Set([element.from, element.to]);
    const keys = new Set<string>();
    for (const { edge } of this.edgeGeoms.values()) {
      if (ends.has(edge.from) || ends.has(edge.to)) keys.add(`edge:${edge.id}`);
    }
    this.frameElements(keys);
  }

  private frameElements(keys: Set<string>): void {
    const bounds = new THREE.Box3();
    for (const key of keys) {
      const b = this.targetBounds.get(key);
      if (b) bounds.union(b);
      const [kind, id] = key.split(":");
      const g = kind === "edge" ? this.edgeGeoms.get(Number(id)) : undefined;
      if (g) bounds.expandByPoint(g.a).expandByPoint(g.b);
    }
    if (bounds.isEmpty()) return;
    bounds.expandByScalar(Math.max(bounds.getSize(new THREE.Vector3()).length() * 0.08, 0.2));
    this.framingPreset = null;
    this.framePoints(this.boxCorners(bounds), this.currentViewDirection(), true);
  }

  public get isIsolated(): boolean {
    return this.isolated !== null;
  }

  /** Frames the current selection; returns false when nothing is selected. */
  public zoomToSelection(scope: "group" | "single" = "group"): boolean {
    if (scope === "group" && this.groupedRuns.size) {
      const bounds = new THREE.Box3();
      for (const key of this.groupedRuns) {
        const box = this.targetBounds.get(key);
        if (box) bounds.union(box);
      }
      if (bounds.isEmpty()) return false;
      this.framingPreset = null;
      this.framePoints(this.boxCorners(bounds.expandByScalar(0.2)), this.currentViewDirection(), true);
      return true;
    }
    if (!this.selection) return false;
    const detail = this.selection.kind === "edge" && this.inlineDetails.get(this.selection.id);
    if (detail && this.display.style !== "centerline") {
      this.framingPreset = null;
      this.framePoints(detail, this.currentViewDirection(), true);
    } else this.focusTarget(this.selection);
    return true;
  }

  public get bendCount(): number {
    return this.renderedBends;
  }

  public getHeadRange(): [number, number] {
    return [this.headRange[0], this.headRange[1]];
  }

  private splitLabels?: [string,string];
  private readonly splitLegend = document.createElement("div");

  private get paneWidth() {
    return this.splitLabels ? this.viewWidth/2 : this.viewWidth;
  }

  public setSplitCases(labels?: [string,string]) {
    const changed = Boolean(labels) !== Boolean(this.splitLabels);
    this.splitLabels = labels;
    this.controls.split = !!labels;
    this.stage.classList.toggle("case-split", !!labels);
    this.splitLegend.hidden = !labels;
    this.splitLegend.replaceChildren(...(labels ?? []).map(label => {
      const badge = document.createElement("span");
      badge.textContent = badge.title = label;
      return badge;
    }));
    if (!changed) return;
    if (labels) { this.move.close(); this.measure.setActive(false); }
    this.resize(true);
    if (this.bundle) this.applyCameraPreset("fit", false);
  }

  private controlsChanged = false;
  private navigationUntil = 0;
  private readonly previousProjection = new THREE.Matrix4();

  /** Start time and camera motion of each displayed frame, excluding exports. */
  public onFrameSample?: (startMs: number, cameraChanged: boolean) => void;

  private settledDialog: HTMLDialogElement | null = null;
  private nextImportDraw = 0;

  private readonly onContextRestored = () => {
    this.settledDialog = null;
    this.occlusion.invalidate();
    this.keyLight.shadow.needsUpdate = true;
  };

  // During navigation, the two smaller plant trials benefited from symbols
  // too. Keep the previous distance and size limits for a stationary view.
  private plantOverview(moving=false): boolean {
    if (this.walk || !this.display.overviewLines || this.display.style !== "solid" || this.colorMode !== "model" ||
        this.edgeGeoms.size < (moving ? 600 : 1500) || this.splitLabels || this.deformPoints || this.section ||
        this.measure.active || this.accessDraft || this.envelopeLayer || this.fadedEdges.size || this.playback || this.isolated ||
        this.display.inspection || this.display.restraintArrows || this.move.active) return false;
    // Only substitute symbols at rest when even the widest insulated pipe is
    // small. Hide this level of detail during inspection, measurement and export.
    return moving || (this.camera instanceof THREE.OrthographicCamera && this.maxPipeOd > 0 &&
      this.maxPipeOd * this.camera.zoom * this.viewHeight < 4.8);
  }

  private renderFrame(interactive=false) {
    if (!interactive) this.settledDialog = null;
    const r = this.renderer;
    // The same window covers orbit/pan inertia, wheel zoom and animated presets.
    // Never change the saved preference, free the depth target or reduce a PNG.
    const moving = interactive && (!!this.cameraAnim || performance.now() < this.navigationUntil);
    const overview = interactive && this.plantOverview(moving);
    const ao = this.display.ambientOcclusion && this.occlusionAdjustable();
    const state = !ao ? "off" : moving ? "paused" : overview ? "overview" : "active";
    if (interactive && this.stage.dataset.occlusionState !== state) this.stage.dataset.occlusionState = state;
    if (overview) {
      const groups=[this.solidGroup,this.insulationGroup,this.supportGroup,this.directionGroup];
      const shown=groups.map(g=>g.visible), lines=this.centerlineGroup.visible;
      const children=this.centerlineGroup.children.map(c=>c.visible);
      try{
        groups.forEach(g=>g.visible=false);
        this.centerlineGroup.visible=true;
        this.centerlineGroup.children.forEach(c=>c.visible=!(c instanceof THREE.Points));
        r.render(this.scene,this.camera);
      }finally{
        groups.forEach((g,i)=>g.visible=shown[i]);
        this.centerlineGroup.visible=lines;
        this.centerlineGroup.children.forEach((c,i)=>c.visible=children[i]);
      }
      return;
    }
    if (!this.splitLabels) {
      if (state === "active")
        this.occlusion.render(r, this.scene, this.camera, [this.solidGroup, this.supportGroup]);
      else r.render(this.scene,this.camera);
      return;
    }
    // One camera, projection and clipping volume for both panes. Only the
    // displayed displacement mesh changes between the two draws.
    const meshes = this.deformedGroup.children;
    const w = Math.floor(this.viewWidth/2);
    r.setScissorTest(true);
    try {
      for (const i of [0,1]) {
        const width = i ? this.viewWidth-w : w;
        r.setViewport(i*w,0,width,this.viewHeight);
        r.setScissor(i*w,0,width,this.viewHeight);
        meshes.forEach((m,j)=>{ m.visible = i===j; });
        r.render(this.scene,this.camera);
      }
    } finally {
      meshes.forEach(m=>{m.visible=true;});
      r.setScissorTest(false);
      r.setViewport(0,0,this.viewWidth,this.viewHeight);
    }
  }

  public resize(force = false): void {
    if (this.disposed) return;
    const width = Math.max(1, this.stage.clientWidth);
    const height = Math.max(1, this.stage.clientHeight);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const resized = width !== this.viewWidth || height !== this.viewHeight || pixelRatio !== this.renderer.getPixelRatio();
    if (!force && !resized) return;
    this.viewWidth = width;
    this.viewHeight = height;
    if (this.camera instanceof THREE.OrthographicCamera) {
      this.camera.right = this.paneWidth / height / 2;
      this.camera.left = -this.camera.right;
    } else {
      this.camera.aspect = this.paneWidth / height;
    }
    this.camera.updateProjectionMatrix();
    if (resized) this.renderer.setDrawingBufferSize(width, height, pixelRatio);
    this.matCenterline.resolution.set(this.paneWidth, height);
    this.labelsDirty = true;
    if (this.bundle && this.framingPreset) this.applyCameraPreset(this.framingPreset, false);
    // ResizeObserver can run after the animation callback, before paint. Resizing
    // clears WebGL even with preserveDrawingBuffer. Paint the new projection
    // here so HTML tags never sit over an empty canvas for that frame.
    if (resized && this.bundle && width > 1 && height > 1) this.renderFrame(true);
  }

  public dispose(): void {
    this.walk?.close();
    this.projectionSheet?.close();
    this.clearMode();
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
    canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.controls.removeEventListener("start", this.onControlsStartBound);
    this.controls.removeEventListener("change", this.onControlsChangeBound);
    this.gizmoCanvas.removeEventListener("click", this.onGizmoClickBound);

    this.structure?.dispose();
    this.controls.dispose();
    for (const g of this.allGroups()) disposeObjectTree(g, this.sharedMaterials);
    disposeObjectTree(this.deformedGroup, this.sharedMaterials);
    for (const m of this.sharedMaterials) m.dispose();
    this.shadowGround.geometry.dispose();
    (this.shadowGround.material as THREE.Material).dispose();
    this.backdropTexture.dispose();
    this.studioTexture.dispose();
    this.envTexture.dispose();
    this.occlusion.dispose();
    this.renderer.dispose();

    this.markDistance();
    this.previewAccess();
    this.showEnvelopes();
    this.move.close();
    this.measure.dispose();
    this.labelsOverlay.remove();
    this.selectionCard.remove();
    canvas.remove();
    this.hideTooltip();

    this.pickPrims = [];
    this.labelEntries = [];
    this.batches = [];
    this.cutTubes = [];
    this.cutBatches = [];
    this.obstacleVisuals.clear();
  }

  private allGroups(): THREE.Group[] {
    return [
      this.gridGroup, this.solidGroup, this.insulationGroup, this.supportGroup, this.directionGroup, this.centerlineGroup,
      this.annotationGroup, this.collisionGroup, this.obstacleGroup, this.flowArrowsGroup, this.loadGroup,
    ];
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
      pipeLoss: hydraulics ? displayedPipeLosses(bundle) : () => undefined,
      pumps,
      stress,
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

    const d = this.boundsDiag * 1.8;
    this.keyLight.target.position.copy(this.boundsCenter);
    this.keyLight.target.updateMatrixWorld();
    this.aimLights();
    // Shadow camera fitted to the model (orthographic, around the key light's view).
    const cam = this.keyLight.shadow.camera;
    const half = this.boundsDiag * 0.62;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.near = Math.max(0.1, d * 0.3);
    cam.far = d * 3.2;
    cam.updateProjectionMatrix();
    this.keyLight.shadow.normalBias = Math.max(0.01, this.boundsDiag * 0.0008);
    this.shadowGround.scale.set(this.boundsSpanXY * 3, this.boundsSpanXY * 3, 1);
    this.shadowGround.position.set(this.boundsCenter.x, this.boundsCenter.y, this.boundsMinZ - 0.005);
  }

  /** True while the adjustable lighting applies: Studio finish on the model colours. */
  public lightingAdjustable(): boolean {
    return this.display.finish === "studio" && this.colorMode === "model";
  }

  public occlusionAdjustable(): boolean {
    const { style } = this.display;
    return this.lightingAdjustable() && (style === "solid" || style === "edges") && !this.deformPoints && !this.splitLabels;
  }

  /** Key and fill around the model. The shadow frustum is symmetric about the target, so a turn keeps it fitted. */
  private aimLights(): void {
    // Also reached when geometry, support visibility or the finish changes.
    this.keyLight.shadow.needsUpdate = true;
    const d = this.boundsDiag * 1.8;
    const turn = this.lightingAdjustable() ? this.display.lightAzimuth : 0;
    const [kx, ky] = turnOffset(d * 0.55, -d * 0.42, turn);
    this.keyLight.position.set(this.boundsCenter.x + kx, this.boundsCenter.y + ky, this.boundsCenter.z + d * 1.15);
    const [fx, fy] = turnOffset(-d * 0.78, d * 0.85, turn);
    this.fillLight.position.set(this.boundsCenter.x + fx, this.boundsCenter.y + fy, this.boundsCenter.z + d * 0.55);
  }

  /** Light gains and direction only: materials, geometry, colours and labels are left alone. */
  private applyLighting(): void {
    this.settledDialog = null;
    const adjust = this.lightingAdjustable();
    const { key, fill } = lightIntensities(adjust && this.display.inspection, adjust, this.display);
    this.keyLight.intensity = key;
    this.fillLight.intensity = fill;
    this.aimLights();
    this.stage.dataset.lightRig = [key, fill, adjust ? this.display.lightAzimuth : 0].map(v => +v.toFixed(4)).join(" ");
  }

  private makeCamera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    const aspect = this.paneWidth / this.viewHeight;
    return this.display.orthographic
      ? new THREE.OrthographicCamera(-aspect / 2, aspect / 2, 0.5, -0.5, 0.01, 5000)
      : new THREE.PerspectiveCamera(24, aspect, 0.05, 5000);
  }

  /** Preserve the visible height at the orbit target when changing projection. */
  private switchProjection(): void {
    const old = this.camera;
    const dir = this.currentViewDirection();
    const height = old instanceof THREE.OrthographicCamera ? 1 / old.zoom
      : 2 * old.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(old.fov / 2));
    this.cameraAnim = null;
    const next = this.makeCamera();
    next.up.copy(old.up);
    if (next instanceof THREE.OrthographicCamera) next.zoom = 1 / height;
    const distance = next instanceof THREE.OrthographicCamera ? this.viewSpan() * 2
      : height / (2 * Math.tan(THREE.MathUtils.degToRad(next.fov / 2)));
    next.position.copy(this.controls.target).addScaledVector(dir, distance);
    next.lookAt(this.controls.target);
    this.controls.object = this.camera = next;
    this.updateCameraClipAndLimits();
    this.controls.update();
  }

  private viewSpan(): number {
    const bounds = this.structure?.visible && this.structure.bounds;
    if (!bounds || bounds.isEmpty()) return this.boundsDiag;
    return Math.max(this.boundsDiag, bounds.getSize(new THREE.Vector3()).length()
      + bounds.getCenter(new THREE.Vector3()).distanceTo(this.boundsCenter));
  }

  private updateCameraClipAndLimits(): void {
    const span = this.viewSpan();
    this.camera.near = Math.max(this.boundsDiag * 0.001, 0.01);
    this.camera.far = Math.max(span * 30, 2500);
    this.camera.updateProjectionMatrix();
    this.controls.minZoom = 1 / (span * 12);
    this.controls.maxZoom = 100;
    this.controls.minDistance = Math.max(this.boundsDiag * 0.01, 0.15);
    this.controls.maxDistance = Math.max(span * 12, 600);
  }

  private getModelFitPoints(): THREE.Vector3[] {
    // The corners of every drawn part (not of one overall box, which frames an iso view loosely).
    const points: THREE.Vector3[] = [];
    for (const b of this.targetBounds.values()) points.push(...this.boxCorners(b));
    if (this.bundle) for (const n of this.bundle.network.nodes) points.push(vec3ToThree(n.position));
    for (const o of this.obstacleVisuals.keys()) {
      const obs = this.lookup?.obstacles.get(o);
      if (obs) points.push(...this.boxCorners(new THREE.Box3(vec3ToThree(obs.min), vec3ToThree(obs.max))));
    }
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
    if (this.camera instanceof THREE.OrthographicCamera) return this.viewSpan() * 2;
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

  /** Frames the drawn extent of a node or element (its component, fitting or support). */
  private focusTarget(target: Exclude<SelectionTarget, null>): void {
    const key = targetKey(target);
    const station = target.kind === "node" && target.id === this.reportPoint?.nodeId ? this.reportPoint : undefined;
    const bounds = key && !station ? this.targetBounds.get(key)?.clone() ?? new THREE.Box3() : new THREE.Box3();
    if (target.kind === "node") {
      const node = this.lookup?.nodes.get(target.id);
      if (node) {
        // A point (or a small fitting) still frames a few pipe diameters around it.
        const od = Math.max(0.05, ...(this.bundle?.network.edges ?? [])
          .filter((e) => e.from === node.id || e.to === node.id)
          .map((e) => this.edgeGeoms.get(e.id)?.od ?? 0));
        const p = vec3ToThree(station?.positionM ?? node.position);
        let span = Math.max(od * 8, 0.6);
        if (station?.bendPoint) {
          // Frame the other stations on this bend around the chosen reading.
          span = 2 * od;
          for (const other of this.activeCase?.displacements ?? []) {
            if (other.nodeId === node.id) span = Math.max(span, 2 * p.distanceTo(vec3ToThree(other.positionM)));
          }
        }
        bounds.union(new THREE.Box3().setFromCenterAndSize(p, new THREE.Vector3(span, span, span)));
      }
    } else if (target.kind === "edge") {
      const g = this.edgeGeoms.get(target.id);
      if (g) bounds.expandByPoint(g.a).expandByPoint(g.b);
    } else {
      const obs = this.lookup?.obstacles.get(target.id);
      if (obs) bounds.expandByPoint(vec3ToThree(obs.min)).expandByPoint(vec3ToThree(obs.max));
    }
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new THREE.Vector3()).length();
    const equipment=target.kind==="edge" && this.pumpDetails.has(target.id);
    bounds.expandByScalar(equipment ? size*.025 : Math.max(size*.12,.1));
    this.framingPreset = null;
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
      case "pipes":
      case "fit":
        dir = this.currentViewDirection();
        break;
      case "plant":
        dir = new THREE.Vector3(0.58, -1, 0.66).normalize();
        break;
      case "iso":
      default:
        dir = new THREE.Vector3(1, -1, 1).normalize();
        break;
    }
    this.viewAlong(dir, animate, preset !== "pipes");
  }

  private viewAlong(dir: THREE.Vector3, animate: boolean, includeStructure = true): void {
    const points = this.modelPoints.length ? this.modelPoints
      : this.boxCorners(new THREE.Box3().setFromCenterAndSize(this.boundsCenter, new THREE.Vector3(12, 12, 12)));
    const layer = this.structure;
    this.framePoints(includeStructure && layer?.visible && !layer.bounds.isEmpty() ? [...points, ...this.boxCorners(layer.bounds)] : points, dir, animate);
  }

  private framePoints(points: THREE.Vector3[], dir: THREE.Vector3, animate: boolean, panelWidth=0): void {
    if (animate) this.rememberPose();
    const right = new THREE.Vector3().crossVectors(this.camera.up, dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const projected = new THREE.Box3();
    const coords = new THREE.Vector3();
    for (const point of points) projected.expandByPoint(coords.set(point.dot(right), point.dot(up), point.dot(dir)));
    const span = projected.getSize(new THREE.Vector3());
    const inset=Math.min(panelWidth,this.paneWidth*.55);
    const height = Math.max(span.y / 0.82, span.x * this.viewHeight / (this.paneWidth-inset) / 0.89, 0.1);
    const zoom = this.camera instanceof THREE.OrthographicCamera ? 1 / height : 1;
    projected.getCenter(coords);
    if(inset) coords.x+=height*inset/(2*this.viewHeight);
    const target = right.multiplyScalar(coords.x).addScaledVector(up, coords.y).addScaledVector(dir, coords.z);
    const desiredPos = target.clone().addScaledVector(dir, this.computeFitDistance(points, target, dir));

    if (!animate) {
      this.cameraAnim = null;
      this.camera.zoom = zoom;
      this.camera.updateProjectionMatrix();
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
      fromZoom: this.camera.zoom,
      toZoom: zoom,
      fromPos: this.camera.position.clone(),
      toPos: desiredPos,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
    };
  }

  // ---------------------------------------------------------------------------
  // Colours
  // ---------------------------------------------------------------------------

  /** Colour-mapped colour of an edge in the current mode, or null in model mode / without data. */
  private mappedEdgeHex(edgeId: number): number | null {
    if (this.colorMode === "model" || !this.lookup) return null;
    if (this.colorMode === "temperature") {
      const color = this.thermalColors.get(edgeId);
      return color ? new THREE.Color(color).getHex() : COLOR_NO_RESULT;
    }
    if (this.colorMode === "stress") {
      const ratio = this.caseRatios ? this.caseRatios.get(edgeId) : this.lookup.stress.get(edgeId)?.governingRatio;
      return ratio === undefined || !Number.isFinite(ratio) ? COLOR_NO_RESULT : new THREE.Color(stressRatioColor(ratio)).getHex();
    }
    if (this.colorMode === "property") {
      const edge = this.lookup.edges.get(edgeId);
      const color = edge ? this.propertyColors.get(this.propertyValue(edge)) : undefined;
      return color ? new THREE.Color(color).getHex() : COLOR_NO_RESULT;
    }
    if (this.colorMode === "displacement") {
      const mm = this.caseDisp?.get(edgeId);
      return mm === undefined ? COLOR_NO_RESULT : new THREE.Color(headColor(mm, 0, Math.max(this.dispMaxMm, 1e-9))).getHex();
    }
    const edge = this.lookup.edges.get(edgeId);
    if (!edge) return COLOR_NO_RESULT;
    if (this.colorMode === "velocity") {
      const h = this.lookup.hydEdges.get(edge.id);
      return new THREE.Color(velocityColor(h?.velocityMS ?? 0)).getHex();
    }
    const hA = this.lookup.hydNodes.get(edge.from)?.totalHeadM ?? this.headRange[0];
    const hB = this.lookup.hydNodes.get(edge.to)?.totalHeadM ?? this.headRange[0];
    return new THREE.Color(headColor((hA + hB) * 0.5, this.headRange[0], this.headRange[1])).getHex();
  }

  private recolorAll(keys?: string[]): void {
    this.settledDialog = null;
    if (!keys && this.colorMode === "property") this.rebuildPropertyColors();
    const cache = new Map<number, number | null>();
    const mapped = (id: number) => {
      if (!cache.has(id)) cache.set(id, this.mappedEdgeHex(id));
      return cache.get(id) ?? null;
    };
    const cad = this.display.drafting;
    const palette = this.display.finish === "studio" ? STUDIO_FINISH : cad ? CAD_FINISH : undefined;
    // Bare pipe wall of a recognised steel family. Only in the studio model view; data colours win.
    let solids = true;
    const steelTint = (pc: PartColor & { kind: "edge" }) =>
      solids && this.surfaceMix.value && pc.role === "pipe" && pc.modelHex === HEX.pipe
        ? pipeTintOf(this.steelByEdge.get(pc.edgeId) ?? "unknown") : undefined;
    const selKey = targetKey(this.selection);
    const resolve = (pc: PartColor, key: string | null): THREE.Color => {
      const c = this.tmpColor;
      if (pc.kind === "fixed") c.setHex(palette?.get(pc.hex) ?? pc.hex);
      else c.setHex(mapped(pc.edgeId) ?? steelTint(pc) ?? palette?.get(pc.modelHex) ?? pc.modelHex);
      if (key && (key === selKey || this.groupedRuns.has(key))) {
        // Keep motor, fasteners and frame distinguishable from the selected casing.
        const steel = pc.kind === "fixed" && (pc.hex === HEX.post || pc.hex === HEX.supportPlate || pc.hex === HEX.bolt);
        const tint = pc.kind === "fixed" && (key.startsWith("edge:") || steel) ? 0.06
          : this.colorMode === "model" && cad ? 0.9 : 0.35;
        c.lerp(this.selColor, tint);
      }
      if (key && key === this.hoveredKey && key !== selKey && !this.groupedRuns.has(key)) {
        if (this.colorMode === "model") c.lerp(this.hoverColor, pc.kind === "fixed" ? .28 : .68);
        else c.multiplyScalar(1.28);
      }
      if (this.stressBand && this.colorMode === "stress" && key?.startsWith("edge:")) {
        const id = Number(key.slice(5));
        const ratio = this.caseRatios ? this.caseRatios.get(id) : this.lookup?.stress.get(id)?.governingRatio;
        if (ratio == null || stressRatioColor(ratio) !== this.stressBand) c.lerp(this.ghostColor, .92);
      }
      if (this.isolated && !(key && (this.isolated.has(key) || this.groupedRuns.has(key)))) c.lerp(this.ghostColor, cad ? 0.96 : 0.82);
      return c;
    };
    for (const batch of this.batches) batch.recolor(resolve, keys);
    solids = false;
    if (keys && !this.centerlineGroup.visible && !this.plantOverview(true)) return;
    // Single-line view: one colour per element.
    if (this.centerlineGeo && this.centerlineColors) {
      const arr = this.centerlineColors;
      for (const range of this.centerlineRanges) {
        const c = resolve(edgeColor(range.edgeId, "pipe", cad ? HEX.pipe : 0x46607c), `edge:${range.edgeId}`);
        for (let i = range.start; i < range.start + range.count; i++) {
          arr[i * 3] = c.r;
          arr[i * 3 + 1] = c.g;
          arr[i * 3 + 2] = c.b;
        }
      }
      this.centerlineGeo.setColors(arr);
    }
  }

  private syncFlow(): void {
    const hydraulic = this.colorMode === "velocity" || this.colorMode === "head";
    this.flowArrowsGroup.visible = this.resultsAvailable && !this.deformPoints && !this.pressurePlayback && !this.waveLegend &&
      (hydraulic || (this.display.flow && (this.colorMode === "model" || this.colorMode === "property")));
  }

  private applyColorMode(): void {
    if (!this.bundle) return;
    this.recolorAll();
    this.syncFlow();
  }

  private applySelectionHighlight(): void {
    if (this.highlightedObstacle) {
      const prev = this.highlightedObstacle;
      prev.fillMat.opacity = prev.colliding ? 0.28 : KEEP_OUT_OPACITY;
      prev.edgeMat.color.setHex(prev.colliding ? COLOR_COLLISION : COLOR_OBSTACLE_EDGE);
      this.highlightedObstacle = null;
    }
    if (this.selection?.kind === "obstacle") {
      const obsVis = this.obstacleVisuals.get(this.selection.id);
      if (obsVis) {
        obsVis.fillMat.opacity = 0.34;
        obsVis.edgeMat.color.setHex(COLOR_SELECTION);
        this.highlightedObstacle = obsVis;
      }
    }
    this.recolorAll();
    this.renderSelectionCard();
  }

  private applyDisplayOptions(): void {
    const solid = this.display.style !== "centerline";
    const cad = this.display.drafting;
    this.stage.parentElement?.classList.toggle("drafting", cad);
    this.labelsOverlay.classList.toggle("show-constraints", this.display.supports);
    this.scene.background = cad
      ? this.display.finish === "studio" ? this.studioTexture : new THREE.Color(0x18232f)
      : this.display.finish === "paper" ? new THREE.Color(0xffffff) : this.backdropTexture;
    this.matNodeDots.color.setHex(cad ? 0xf2faff : COLOR_CENTERLINE_NODE);
    this.ghostColor.setHex(cad ? 0x101922 : 0xe6eaee);
    this.solidGroup.visible = solid;
    this.insulationGroup.visible = solid && this.display.style !== "wireframe" && this.display.insulation;
    this.syncOverviewLines();
    this.supportGroup.visible = this.display.supports;
    this.directionGroup.visible = this.display.supports && this.display.restraintArrows;
    this.gridGroup.visible = this.display.grid;
    this.obstacleGroup.visible = this.display.obstacles;
    this.collisionGroup.visible = this.display.collisionRings && this.resultsAvailable;
    this.syncFinishes();
    this.labelsOverlay.style.display = "block";
    this.labelsDirty = true;
  }

  // ---------------------------------------------------------------------------
  // Scene Construction
  // ---------------------------------------------------------------------------

  private sectionOf(edgeId: number): StressSectionData | undefined {
    return this.bundle?.network.stressData?.sections?.[String(edgeId)];
  }

  private resolveEdgeGeoms(): void {
    this.edgeGeoms.clear();
    this.minPipeOd = Infinity;
    this.maxPipeOd = 0;
    if (!this.bundle || !this.lookup) return;
    for (const edge of this.bundle.network.edges) {
      const na = this.lookup.nodes.get(edge.from);
      const nb = this.lookup.nodes.get(edge.to);
      if (!na || !nb) continue;
      const a = vec3ToThree(na.position);
      const b = vec3ToThree(nb.position);
      const len = a.distanceTo(b);
      if (len < 1e-5) continue;
      const section = this.sectionOf(edge.id);
      // The as-entered OD of an import, unless the edge was resized since (then the DN rules).
      const nominal = getPipeOdM(edge.kind.dn);
      const od = section && section.odM > 0 && Math.abs(section.odM - nominal) <= 0.3 * nominal ? section.odM : nominal;
      const kindIns = edge.kind.kind === "pipe" ? edge.kind.insulationThicknessM ?? 0 : 0;
      if (edge.kind.kind === "pipe" && !this.hiddenEdges.has(edge.id)) {
        this.minPipeOd = Math.min(this.minPipeOd, od);
        this.maxPipeOd = Math.max(this.maxPipeOd, od + 2 * kindIns);
      }
      this.edgeGeoms.set(edge.id, {
        edge,
        a,
        b,
        len,
        dir: b.clone().sub(a).divideScalar(len),
        od,
        wall: section && section.wallM > 0 ? section.wallM : undefined,
        insulation: Math.max(kindIns, section?.insulationThicknessM ?? 0),
        section,
        startTrim: 0,
        endTrim: 0,
      });
    }
  }

  private rebuildScene(): void {
    this.settledDialog = null;
    this.occlusion.invalidate();
    this.stage.dataset.sceneBuilds = String(Number(this.stage.dataset.sceneBuilds ?? 0) + 1);
    for (const g of this.allGroups()) disposeObjectTree(g, this.sharedMaterials);
    this.pickPrims = [];
    this.targetBounds.clear();
    this.jointFaces.clear();
    this.inlineDetails.clear();
    this.importedReducers.clear();
    this.pumpDetails.clear();
    this.splitCases.clear();
    this.supportDetails.clear();
    this.obstacleVisuals.clear();
    this.highlightedObstacle = null;
    this.batches = [];
    this.cutTubes = [];
    this.cutBatches = [];
    this.centerlineGeo = null;
    this.centerlineRanges = [];
    this.centerlineColors = null;
    this.valveStyles.clear();
    this.plantTags.clear();
    this.clearLabels();
    this.renderedBends = 0;

    if (!this.bundle || !this.lookup) return;
    const { network } = this.bundle;
    const lookup = this.lookup;
    this.buildGroundGrid();
    this.resolveEdgeGeoms();
    const geoms = this.edgeGeoms;
    let jacketBandsLeft = 1200;
    const seg = network.edges.length > 600 ? 14 : network.edges.length > 250 ? 18 : 24;

    // Batches: one draw call per finish.
    const batchMetal = new MeshBatch(this.matMetal);
    const glass = () => new MeshBatch(new THREE.MeshStandardMaterial({vertexColors:true, transparent:true, opacity:0.22, depthWrite:false}));
    const faded = this.fadedEdges.size ? [glass(),glass()] : [];
    const batchPaint = new MeshBatch(this.matPaint);
    const batchInsulation = new MeshBatch(this.matInsulation);
    const batchSupport = new MeshBatch(this.matSupport);
    const batchDirections = new MeshBatch(this.matPaint);
    const batchGlyph = new MeshBatch(this.matPaint);
    const batchAnnotation = new MeshBatch(this.matAnnotation);
    const batchCollisions = new MeshBatch(this.matAnnotation);
    const markers: FlowMarker[] = [];
    const byFinish: Record<Finish, MeshBatch> = {
      metal: batchMetal,
      paint: batchPaint,
      insulation: batchInsulation,
      support: batchSupport,
      direction: batchDirections,
      glyph: batchGlyph,
      annotation: batchAnnotation,
    };
    const bounds = this.targetBounds;
    const tmpBox = this.tmpBox;
    const inspected = this.inspected;
    // Finish by recorded material and drawing role. Unrecognised materials stay neutral.
    const steelByMaterial = new Map<string, SteelClass>();
    this.steelByEdge = new Map(network.edges.map(edge => {
      let steel = steelByMaterial.get(edge.material);
      if (!steel) steelByMaterial.set(edge.material, steel = steelClassOf(network.materials[edge.material]));
      return [edge.id, steel];
    }));
    const surface = (finish: Finish, color: PartColor) => {
      if (finish !== "metal" && finish !== "paint" && finish !== "support") return undefined;
      return color.kind === "fixed"
        ? surfaceOf(finish, HEX_ROLE.get(color.hex))
        : surfaceOf(finish, color.role === "pipe" ? "pipe" : HEX_ROLE.get(color.modelHex), this.steelByEdge.get(color.edgeId));
    };
    const sink: PartSink = {
      flangeProfile: (key, end) => inspected && key === inspected.key && end === inspected.end
        ? inspected.profile : undefined,
      add: (finish, geo, frame, color, key) => {
        if (this.hiddenKey(key)) { geo.dispose(); return; }
        if (key && finish !== "glyph" && finish !== "annotation") {
          geo.computeBoundingBox();
          if (geo.boundingBox) {
            tmpBox.copy(geo.boundingBox);
            if (frame) tmpBox.applyMatrix4(frame);
            const prev = bounds.get(key);
            if (prev) prev.union(tmpBox);
            else bounds.set(key, tmpBox.clone());
          }
        }
        if (key?.startsWith("edge:") && this.fadedEdges.has(Number(key.slice(5))) && finish !== "glyph") {
          faded[finish === "insulation" ? 1 : 0].add(geo, frame, color, key);
        } else byFinish[finish].add(geo, frame, color, key, surface(finish, color));
      },
    };

    const reducers=new Map(this.catalog?.reducers.map(v=>[v.edge,v]));
    const catalogValves=new Map(this.catalog?.valves.map(v=>[v.edge,v]));
    const accessories=new Map(this.catalog?.accessories.map(item=>[item.node,item]));
    // Incidence.
    const incident = new Map<number, PipingEdge[]>();
    for (const node of network.nodes) incident.set(node.id, []);
    for (const edge of network.edges) {
      if (!geoms.has(edge.id)) continue;
      incident.get(edge.from)?.push(edge);
      incident.get(edge.to)?.push(edge);
    }
    const otherEnd = (edge: PipingEdge, nodeId: number) => (edge.from === nodeId ? edge.to : edge.from);
    /** Unit vector from `nodeId` along `edge`. */
    const outDir = (edge: PipingEdge, nodeId: number): THREE.Vector3 => {
      const g = geoms.get(edge.id)!;
      return edge.from === nodeId ? g.dir.clone() : g.dir.clone().negate();
    };
    const trimAt = (edge: PipingEdge, nodeId: number) => {
      const g = geoms.get(edge.id)!;
      return edge.from === nodeId ? g.startTrim : g.endTrim;
    };
    const setTrim = (edge: PipingEdge, nodeId: number, d: number) => {
      const g = geoms.get(edge.id);
      if (!g || edge.kind.kind !== "pipe" || g.arc) return;
      if (edge.from === nodeId) g.startTrim = Math.max(g.startTrim, d);
      else g.endTrim = Math.max(g.endTrim, d);
    };
    const nodeRadius = (nodeId: number) =>
      Math.max(0.01, ...(incident.get(nodeId) ?? []).map((e) => (geoms.get(e.id)?.od ?? 0.1) / 2));

    // 1. Bend chords of imported models (section bend arc): draw each chord as its arc.
    for (const g of geoms.values()) {
      const arc = g.section?.bendArc;
      if (g.edge.kind.kind !== "pipe" || !arc || !(arc.radiusM > 0) || g.len >= 2 * arc.radiusM) continue;
      const n = vec3ToThree(arc.normal);
      if (n.lengthSq() < 1e-8) continue;
      n.normalize();
      const s = new THREE.Vector3().crossVectors(n, g.dir);
      if (s.lengthSq() < 1e-8) continue;
      s.normalize();
      const mid = g.a.clone().add(g.b).multiplyScalar(0.5);
      const h = Math.sqrt(Math.max(arc.radiusM ** 2 - (g.len / 2) ** 2, 0));
      const candidates = [mid.clone().addScaledVector(s, h), mid.clone().addScaledVector(s, -h)];
      // Choose the centre whose arc is tangent to the neighbouring element.
      const score = (c: THREE.Vector3): number => {
        const curve = arcBetween(c, g.a, g.b, arc.radiusM);
        if (!curve) return -Infinity;
        const prev = (incident.get(g.edge.from) ?? []).find((e) => e.id !== g.edge.id);
        if (prev) {
          const arrive = outDir(prev, g.edge.from).negate();
          return curve.getTangent(0).dot(arrive);
        }
        const next = (incident.get(g.edge.to) ?? []).find((e) => e.id !== g.edge.id);
        if (next) return curve.getTangent(1).dot(outDir(next, g.edge.to));
        return 0;
      };
      const best = score(candidates[0]) >= score(candidates[1]) ? candidates[0] : candidates[1];
      g.arc = arcBetween(best, g.a, g.b, arc.radiusM) ?? undefined;
    }

    // CII keeps the two analysis edges separate. Share the centre ring without
    // inventing a weld there. Explicit catalog geometry takes precedence.
    for (const mid of network.stressData?.ciiReducerMidpoints ?? []) {
      const pair = incident.get(mid);
      if (pair?.length !== 2 || pair.some(e => e.kind.kind !== "pipe" || reducers.has(e.id))) continue;
      const left = pair.find(e => e.to === mid);
      const right = pair.find(e => e.from === mid);
      if (!left || !right) continue;
      const a = geoms.get(left.id)!, b = geoms.get(right.id)!;
      if (a.arc || b.arc) continue;
      const faceAxis = (node: number, half: number) => {
        const adjacent = incident.get(node)?.filter(e => e.id !== half);
        if (adjacent?.length !== 1) return;
        const g = geoms.get(adjacent[0].id);
        return g && !g.arc ? g.dir : undefined;
      };
      const inlet = faceAxis(left.from, left.id), outlet = faceAxis(right.to, right.id);
      const direction = outlet ?? inlet;
      if (!direction || (inlet && outlet && Math.abs(inlet.dot(outlet)) < .99999)) continue;
      const taper = importedTaper(a.a, a.b, b.b, a.od, b.od, direction);
      if (!taper) continue;
      const {midOd, eccentric} = taper;
      const axis = taper.axis.toArray();
      this.importedReducers.set(left.id, {axis, eccentric, first: true, inletOdM: a.od, outletOdM: midOd});
      this.importedReducers.set(right.id, {axis, eccentric, first: false, inletOdM: midOd, outletOdM: b.od});
    }
    const hasReducer = (e: PipingEdge) => reducers.has(e.id) || this.importedReducers.has(e.id);

    // 2. Bends at corners, with the stress model's rules: the incoming pipe carries the radius,
    //    the corner joins exactly two pipes, carries no support or load, and the tangent fits.
    const caseLoadNodes = new Set<number>();
    for (const c of Object.values(network.stressData?.cases ?? {})) {
      for (const k of Object.keys(c?.loads ?? {})) caseLoadNodes.add(Number(k));
    }
    const elbows = new Map<number, ElbowSpec>();
    for (const node of [...network.nodes].sort((x, y) => x.id - y.id)) {
      const inc = incident.get(node.id) ?? [];
      const incoming = inc
        .filter((e) => e.to === node.id && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0)
        .sort((x, y) => x.id - y.id);
      if (!incoming.length || inc.length !== 2 || inc.some(hasReducer)) continue;
      if (node.support.kind !== "free" || node.externalLoadKn || node.imposedDisplacementM || caseLoadNodes.has(node.id)) continue;
      const edgeIn = incoming[0];
      const edgeOut = inc[0].id === edgeIn.id ? inc[1] : inc[0];
      if (edgeIn.kind.kind !== "pipe" || edgeOut.kind.kind !== "pipe") continue;
      const gIn = geoms.get(edgeIn.id)!;
      const gOut = geoms.get(edgeOut.id)!;
      if (gIn.arc || gOut.arc) continue;
      const radius = edgeIn.kind.bendRadiusM ?? 0;
      const u1 = outDir(edgeIn, node.id);
      const u2 = outDir(edgeOut, node.id);
      const theta = Math.acos(THREE.MathUtils.clamp(u1.dot(u2), -1, 1));
      const deflection = Math.PI - theta;
      if (!(deflection > 1e-3 && theta > 1e-3)) continue;
      const tangent = radius * Math.tan(deflection / 2);
      const otherIn = trimAt(edgeIn, otherEnd(edgeIn, node.id));
      const otherOut = trimAt(edgeOut, otherEnd(edgeOut, node.id));
      if (!(tangent > 1e-6 && tangent + otherIn < 0.98 * gIn.len && tangent + otherOut < 0.98 * gOut.len)) continue;
      const p = vec3ToThree(node.position);
      const t1 = p.clone().addScaledVector(u1, tangent);
      const t2 = p.clone().addScaledVector(u2, tangent);
      const bis = u1.clone().add(u2).normalize();
      const centre = p.clone().addScaledVector(bis, radius / Math.sin(theta / 2));
      const curve = arcBetween(centre, t1, t2, radius);
      if (!curve) continue;
      setTrim(edgeIn, node.id, tangent);
      setTrim(edgeOut, node.id, tangent);
      const miter=miterPath(curve,radius,deflection,network.stressData?.miterBends?.[edgeIn.id]?.joints ?? 0);
      elbows.set(node.id, {
        miter,
        nodeId: node.id,
        edgeIn,
        edgeOut,
        tangentIn: t1,
        tangentOut: t2,
        curve,
        radius,
        turnAngle: deflection,
        pipeRadius: Math.max(gIn.od, gOut.od) / 2,
        midpoint: miter?.[(miter.length-1)/2] ?? curve.getPoint(0.5),
      });
    }
    this.renderedBends = elbows.size + new Set([...geoms.values()].filter((g) => g.arc).map((g) => g.edge.id)).size;

    // 3. Fittings at nodes: tees, reducers, mitred corners, joints.
    const joints = network.stressData?.joints ?? {};
    const branches = network.stressData?.branches ?? {};
    for (const node of network.nodes) {
      if (elbows.has(node.id)) continue;
      const inc = incident.get(node.id) ?? [];
      const p = vec3ToThree(node.position);
      const key = `node:${node.id}`;
      if(inc.some(hasReducer)) continue;
      const pipeLike = (e: PipingEdge) => e.kind.kind === "pipe";
      if (inc.length === 2) {
        const [e1, e2] = inc;
        const g1 = geoms.get(e1.id)!;
        const g2 = geoms.get(e2.id)!;
        if (g1.arc || g2.arc) continue;
        const u1 = outDir(e1, node.id);
        const u2 = outDir(e2, node.id);
        const dot = u1.dot(u2);
        if (dot < -0.996) {
          if (pipeLike(e1) && pipeLike(e2) && Math.abs(g1.od - g2.od) > 1e-4) {
            const [large, small, uLarge] = g1.od > g2.od ? [g1, g2, u1] : [g2, g1, u2];
            const frame = makeFrame(p, uLarge.clone().negate());
            const half = buildReducer(sink, frame, large.od, small.od, key, edgeColor(large.edge.id, "pipe", HEX.pipe), seg);
            setTrim(e1, node.id, half);
            setTrim(e2, node.id, half);
          }
        } else if (dot < 0.999) {
          // Corner without a modelled bend: a sharp (mitred) intersection, as the stress model has it.
          const r = Math.max(g1.od, g2.od) / 2;
          const ball = new THREE.SphereGeometry(r, seg, Math.max(8, seg / 2));
          ball.translate(p.x, p.y, p.z);
          sink.add("metal", ball, null, edgeColor(e1.id, "pipe", HEX.pipe), key);
        }
      } else if (inc.length >= 3) {
        // Header = the most opposite pair; branch = the largest remaining.
        let best: [PipingEdge, PipingEdge] | null = null;
        let bestDot = 1;
        for (let i = 0; i < inc.length; i++) {
          for (let j = i + 1; j < inc.length; j++) {
            const d = outDir(inc[i], node.id).dot(outDir(inc[j], node.id));
            if (d < bestDot) {
              bestDot = d;
              best = [inc[i], inc[j]];
            }
          }
        }
        const rest = inc.filter((e) => best && e.id !== best[0].id && e.id !== best[1].id);
        if (best && bestDot < -0.94 && rest.length === 1 && [...best, rest[0]].every((e) => !geoms.get(e.id)?.arc)) {
          const [h1, h2] = best;
          const br = rest[0];
          const gh1 = geoms.get(h1.id)!;
          const gh2 = geoms.get(h2.id)!;
          const gb = geoms.get(br.id)!;
          const headerOd = Math.max(gh1.od, gh2.od);
          const bDir = outDir(br, node.id);
          const frame = makeFrame(p, outDir(h2, node.id), bDir);
          const type = branches[String(node.id)];
          const trims = buildTee(sink, frame, type, headerOd, gb.od, key,
            edgeColor(h1.id, "pipe", HEX.pipe), edgeColor(br.id, "pipe", HEX.pipe), seg);
          if (trims.headerTrim > 0) {
            setTrim(h1, node.id, trims.headerTrim);
            setTrim(h2, node.id, trims.headerTrim);
          }
          setTrim(br, node.id, trims.branchTrim);
        } else {
          const r = nodeRadius(node.id);
          const ball = new THREE.SphereGeometry(r * 1.04, seg, Math.max(8, seg / 2));
          ball.translate(p.x, p.y, p.z);
          sink.add("metal", ball, null, edgeColor(inc[0].id, "pipe", HEX.pipe), key);
        }
      }
      // Joints declared at the node (B31J items 4.7, 4.8 and 5.1).
      const joint = joints[String(node.id)];
      if (joint && inc.length) {
        const g = geoms.get(inc[0].id)!;
        const axis = outDir(inc[0], node.id).negate();
        const frame = makeFrame(p, axis);
        if (joint === "threaded") buildThreadedJoint(sink, frame, g.od, key, seg);
        else addFlangeJoint(sink, frame, g.od, 0, true, true, key, seg);
      }
    }

    // 4. Elements.
    for (const g of geoms.values()) {
      const edge = g.edge;
      const key = `edge:${edge.id}`;
      const target = { kind: "edge", id: edge.id } as const;
      const r = g.od / 2;
      if (edge.kind.kind === "pipe") {
        const pipeColor = edgeColor(edge.id, "pipe", HEX.pipe);
        const imported = this.importedReducers.get(edge.id);
        const reducer=imported ?? reducers.get(edge.id);
        if(reducer) {
          const axis=new THREE.Vector3(...reducer.axis),r0=reducer.inletOdM/2,r1=reducer.outletOdM/2;
          sink.add("metal",reducerShell(g.a,g.b,axis,r0,r1,seg),null,pipeColor,key);
          if(g.insulation>0) sink.add("insulation",reducerShell(g.a,g.b,axis,r0+g.insulation,r1+g.insulation,seg),null,fixed(HEX.insulation),key);
          if (!imported || imported.first) sink.add("metal",weldBead(r0,0),makeFrame(g.a,axis),fixed(HEX.weld),key);
          if (!imported || !imported.first) sink.add("metal",weldBead(r1,0),makeFrame(g.b,axis),fixed(HEX.weld),key);
          if (this.lookup.collidingEdgeIds.has(edge.id)) this.addCollisionMarker(batchCollisions, g, 0, 0);
          this.pickPrims.push({kind:"seg",a:g.a,b:g.b,r:Math.max(r0,r1),target});
          continue;
        }
        if (g.arc) {
          const steps = Math.max(6, Math.ceil(g.len / Math.max(r * 0.35, 0.01)));
          sink.add("metal", new THREE.TubeGeometry(g.arc, Math.min(steps, 48), r, seg, false), null, pipeColor, key);
          if (g.insulation > 0) sink.add("insulation", new THREE.TubeGeometry(g.arc, Math.min(steps, 48), r + g.insulation, seg, false), null, fixed(HEX.insulation), key);
          const pts = arcPoints(g.arc, 8);
          for (let i = 0; i < pts.length - 1; i++) this.pickPrims.push({ kind: "seg", a: pts[i], b: pts[i + 1], r: r * 1.25, target });
          // Weld lines where the bend meets a straight element.
          for (const [nodeId, t] of [[edge.from, 0], [edge.to, 1]] as const) {
            const neighbour = (incident.get(nodeId) ?? []).find((e) => e.id !== edge.id);
            if (neighbour && geoms.get(neighbour.id)?.arc) continue;
            const frame = makeFrame(g.arc.getPoint(t), g.arc.getTangent(t));
            sink.add("metal", weldBead(r, 0), frame, fixed(HEX.weld), key);
          }
          continue;
        }
        let ts = g.startTrim;
        let te = g.endTrim;
        if (ts + te > g.len * 0.96) {
          const f = (g.len * 0.96) / (ts + te);
          ts *= f;
          te *= f;
        }
        const frame = makeFrame(g.a, g.dir);
        sink.add("metal", cylX(r, r, ts, g.len - te, seg, true), frame, pipeColor, key);
        const tube: TubeSource = {id:edge.id,frame,start:ts,end:g.len-te,seg,diameter:g.od,insulation:g.insulation,
          section:g.section,dn:edge.kind.dn,schedule:edge.kind.schedule};
        if (!edge.strainer && !this.hiddenEdges.has(edge.id) && !this.fadedEdges.has(edge.id) &&
            !network.stressData?.inlineComponents?.[edge.id] && g.section?.rigidMassKg===undefined)
          this.cutTubes.push(tube);
        if (edge.strainer && edge.id !== this.editingStrainer) {
          let fit: StrainerFrame | undefined;
          try { fit = strainerFrame(network, edge, edge.strainer); }
          catch { /* Invalidated by a later edit. Issues links to the retained declaration. */ }
          if (fit) {
            drawStrainer(sink, edge.id, fit, edge.strainer, g.od + 2 * g.insulation, seg);
            const body = new THREE.Box3().setFromPoints([fit.inlet,fit.outlet].map(vec3ToThree))
              .expandByScalar(edge.strainer.bodyDiaMm / 2000);
            const cover = new THREE.Box3().setFromPoints([fit.center,fit.cap].map(vec3ToThree))
              .expandByScalar(edge.strainer.branchDiaMm / 2000);
            this.inlineDetails.set(edge.id, this.boxCorners(body.union(cover)));
            this.pickPrims.push({kind:"seg", a:vec3ToThree(fit.inlet), b:vec3ToThree(fit.outlet),
              r:edge.strainer.bodyDiaMm / 2000, target});
            this.pickPrims.push({kind:"seg", a:vec3ToThree(fit.center), b:vec3ToThree(fit.cap),
              r:edge.strainer.branchDiaMm / 2000, target});
          }
        }
        // Close the open pipe ends only at free ends (no fitting or other element there).
        for (const [nodeId, x] of [[edge.from, ts], [edge.to, g.len - te]] as const) {
          if ((incident.get(nodeId)?.length ?? 0) === 1 && lookup.nodes.get(nodeId)?.hydraulic.kind === "junction") {
            const bore=sectionBore(tube,pipe_metal_area_m2);
            const cap = bore===undefined ? new THREE.CircleGeometry(r, seg) : new THREE.RingGeometry(bore,r,seg);
            cap.rotateY(nodeId === edge.from ? -Math.PI / 2 : Math.PI / 2);
            cap.translate(x, 0, 0);
            sink.add("metal", cap, frame, pipeColor, key);
          }
        }
        if (g.insulation > 0) {
          const outer = r + g.insulation, end = g.len - te;
          const jacket = fixed(HEX.insulation);
          sink.add("insulation", cylX(outer, outer, ts, end, seg, true), frame, jacket, key);
          // Leave the bore clear. Bands are schematic and never change the clearance envelope.
          for (const side of [-1, 1]) {
            const ring = new THREE.RingGeometry(r, outer, seg);
            ring.rotateY(side * Math.PI / 2).translate(side < 0 ? ts : end, 0, 0);
            sink.add("insulation", ring, frame, jacket, key);
          }
          if (this.display.finish === "studio" && end - ts >= 0.25) {
            const bands = Math.min(16, jacketBandsLeft, Math.ceil((end - ts) / 1.2));
            jacketBandsLeft -= bands;
            for (let i = 0; i < bands; i++) {
              const x = ts + (i + .5) * (end - ts) / bands;
              sink.add("insulation", cylX(outer + .001, outer + .001, x - .012, x + .012, seg, true), frame, fixed(HEX.weld), key);
            }
          }
        }
        this.pickPrims.push({ kind: "seg", a: g.a.clone().addScaledVector(g.dir, ts), b: g.b.clone().addScaledVector(g.dir, -te), r: r * 1.25 + g.insulation, target });
        if (this.lookup.collidingEdgeIds.has(edge.id)) this.addCollisionMarker(batchCollisions, g, ts, te);
      } else if (edge.kind.kind === "valve") {
        const section = g.section;
        const isRigid = section?.rigidMassKg !== undefined && !edge.kind.control;
        const style = valveStyleOf(edge.kind.control?.type, isRigid);
        this.valveStyles.set(edge.id, style);
        const mid = g.a.clone().add(g.b).multiplyScalar(0.5);
        const declared=catalogValves.get(edge.id);
        const frame = valveFrame(mid,g.dir,declared?.handwheel);
        const family=!isRigid && fittingFamily(edge);
        const spec=declared ?? (family ? {family,edge:edge.id,dn:edge.kind.dn,
          faceM:g.len,pressureClass:"",connection:"weldNeck" as const,actuator:"none" as const} : undefined);
        const built = spec ? catalogValve(sink,frame,spec,g.len,g.od,edge.kind.open===false) : buildValve(sink, frame, style, edge.id, g.len, g.od, {
          closed: edge.kind.open === false,
          rigidMassKg: section?.rigidMassKg,
          seg,
        });
        if (style !== "rigid" && spec?.connection !== "weld" && spec?.connection !== "union") {
          for (const side of [-1,1]) {
            const node = side < 0 ? edge.from : edge.to;
            this.jointFaces.set(edge.id+":"+node, {
              point: mid.clone().addScaledVector(g.dir, side*built.faceToFace/2),
              axis: g.dir.clone().multiplyScalar(side), od:g.od,
            });
          }
        }
        if (style !== "rigid" && !spec) {
          // Keep narrow pipe stubs pickable separately from the wider flange rims.
          for (const side of [-1, 1]) {
            const flange = flangeDims(g.od, sink.flangeProfile?.(key, side < 0 ? 0 : 1));
            const center = side * built.faceToFace / 2;
            const radius = flange.od / 2;
            this.pickPrims.push({
              kind: "obb", inv: frame.clone().invert(), target,
              box: new THREE.Box3(
                new THREE.Vector3(center - flange.studHalfLength, -radius, -radius),
                new THREE.Vector3(center + flange.studHalfLength, radius, radius)),
            });
          }
          const flange = flangeDims(g.od, sink.flangeProfile?.(key, 0) ?? sink.flangeProfile?.(key, 1));
          const half = built.faceToFace / 2 + flange.thickness + flange.gap / 2 + flange.hubLength;
          const box = new THREE.Box3(new THREE.Vector3(-half, -built.width, -flange.od / 2),
            new THREE.Vector3(half, built.width, built.height));
          this.inlineDetails.set(edge.id, this.boxCorners(box.expandByScalar(r * 0.6)).map(p => p.applyMatrix4(frame)));
        }
        if (declared?.handwheel) {
          const {odM,heightM,rimM}=declared.handwheel;
          const wheelBox=new THREE.Box3(new THREE.Vector3(-odM/2,-odM/2,heightM-rimM/2),
            new THREE.Vector3(odM/2,odM/2,heightM+rimM/2));
          this.pickPrims.push({kind:"obb",inv:frame.clone().invert(),box:wheelBox,target});
        }
        this.pickPrims.push({ kind: "seg", a: g.a, b: g.b, r: r * 1.3, target });
        this.pickPrims.push({
          kind: "obb",
          inv: frame.clone().invert(),
          box: new THREE.Box3(new THREE.Vector3(-built.faceToFace / 2, -built.width, -built.width), new THREE.Vector3(built.faceToFace / 2, built.width, built.height)),
          target,
        });
        // Single-line glyph: a bow tie (two cones), as on isometrics.
        const gr = Math.max(r * 1.6, this.boundsDiag * 0.004);
        const gl = Math.min(built.faceToFace / 2, gr * 1.5);
        sink.add("glyph", cylX(gr, 0, -gl, 0, 4), frame, edgeColor(edge.id, "body", style === "relief" ? HEX.reliefBody : style === "rigid" ? HEX.rigid : HEX.valveBody), key);
        sink.add("glyph", cylX(0, gr, 0, gl, 4), frame, edgeColor(edge.id, "body", style === "relief" ? HEX.reliefBody : style === "rigid" ? HEX.rigid : HEX.valveBody), key);
        if (this.lookup.collidingEdgeIds.has(edge.id)) this.addCollisionMarker(batchCollisions, g, 0, 0);
      } else {
        const mid = g.a.clone().add(g.b).multiplyScalar(0.5);
        const check = this.resultsAvailable ? this.bundle.evaluation.stress.pumpChecks?.find(c => c.edgeId === edge.id) : undefined;
        const resolved = pumpFrame(check, g.a, g.b);
        const frame = resolved?.body ?? makeFrame(mid, g.dir);
        const sOd = edge.kind.suctionDn ? getPipeOdM(edge.kind.suctionDn) : g.od;
        const dOd = edge.kind.dischargeDn ? getPipeOdM(edge.kind.dischargeDn) : g.od;
        const split = edge.pumpDrawing === "doubleSuction" && !!resolved && !splitCaseIssue(this.bundle.network,edge);
        if (split) this.splitCases.add(edge.id);
        const built = buildPump(sink, frame, edge.id, g.len, g.od, sOd, dOd, seg, resolved, split);
        this.pumpDetails.set(edge.id,built.bodyBounds);
        for (const [i,point] of built.flangeCenters.entries()) {
          this.jointFaces.set(edge.id+":"+(i?edge.to:edge.from), {
            point, axis:resolved?.ports[i].axis ?? g.dir.clone().multiplyScalar(i?1:-1), od:i?dOd:sOd,
          });
        }
        if (resolved) for (const [i, port] of resolved.ports.entries()) {
          const od = i ? dOd : sOd;
          const points=built.necks[i];
          for(let j=1;j<points.length;j++) this.pickPrims.push({kind:"seg",a:points[j-1],b:points[j],r:od*.56,target});
          const fd = flangeDims(od, sink.flangeProfile?.(key, i ? 1 : 0));
          this.pickPrims.push({kind:"obb",inv:makeFrame(port.point,port.axis).invert(),
            box:new THREE.Box3(new THREE.Vector3(-fd.studHalfLength,-fd.od/2,-fd.od/2),
              new THREE.Vector3(fd.studHalfLength,fd.od/2,fd.od/2)),target});
        }
        if (!resolved || this.display.style === "centerline") this.pickPrims.push({ kind: "seg", a: g.a, b: g.b, r: r * 1.3, target });
        this.pickPrims.push({
          kind: "obb",
          inv: built.frame.clone().invert(),
          box: built.localBounds,
          target,
        });
        const gr = Math.max(r * 2.4, this.boundsDiag * 0.006);
        const ball = new THREE.SphereGeometry(gr, 16, 12);
        sink.add("glyph", ball, frame, edgeColor(edge.id, "body", HEX.pumpCasing), key);
        if (this.lookup.collidingEdgeIds.has(edge.id)) this.addCollisionMarker(batchCollisions, g, 0, 0);
      }
    }

    // 5. Elbows (near and far weld lines at the tangent points).
    for (const elbow of elbows.values()) {
      const r = elbow.pipeRadius;
      const steps = Math.max(8, Math.ceil(elbow.turnAngle / (Math.PI / 24)));
      const keyIn = `edge:${elbow.edgeIn.id}`;
      const keyOut = `edge:${elbow.edgeOut.id}`;
      const halfA = new CircularArcCurve3DPart(elbow.curve, 0, 0.5);
      const halfB = new CircularArcCurve3DPart(elbow.curve, 0.5, 1);
      const shell=(first:boolean,rad:number)=>{
        const path=elbow.miter;
        if(!path) return new THREE.TubeGeometry(first?halfA:halfB,Math.ceil(steps/2),rad,seg,false);
        const middle=(path.length-1)/2;
        return miterShell(path,rad,seg,first?0:middle,first?middle:path.length-1);
      };
      for(const first of [true,false]) {
        const edge=first?elbow.edgeIn:elbow.edgeOut, key=first?keyIn:keyOut;
        const ins=geoms.get(edge.id)!.insulation;
        sink.add("metal",shell(first,r),null,edgeColor(edge.id,"pipe",HEX.pipe),key);
        if(ins>0) sink.add("insulation",shell(first,r+ins),null,fixed(HEX.insulation),key);
      }
      sink.add("metal", weldBead(r, 0), makeFrame(elbow.tangentIn, elbow.curve.getTangent(0)), fixed(HEX.weld), keyIn);
      sink.add("metal", weldBead(r, 0), makeFrame(elbow.tangentOut, elbow.curve.getTangent(1)), fixed(HEX.weld), keyOut);
      const pts = elbow.miter ?? arcPoints(elbow.curve, 6);
      for (let i = 0; i < pts.length - 1; i++) {
        this.pickPrims.push({ kind: "seg", a: pts[i], b: pts[i + 1], r: r * 1.25, target: { kind: "edge", id: i < (pts.length-1)/2 ? elbow.edgeIn.id : elbow.edgeOut.id } });
      }
    }

    // 6. Nodes: supports, vessels and boundaries, loads, pick spheres.
    const loads = new Map<number, { text: string; anchor: THREE.Vector3 }>();
    const equipment = layoutEquipment(network);
    const shells = new Map(this.catalog?.equipmentMeshes?.map(item=>[item.tag,item]));
    const drawnShells: number[] = [];
    this.stage.dataset.equipmentGlb = "";
    const nozzlesByNode = new Map(this.vesselNozzles.map((n) => [n.nodeId, n]));
    const shellOwners = equipmentShellOwners(equipment.values(), id =>
      !this.hiddenNodes.has(id) && !accessories.has(id) && !nozzlesByNode.has(id));
    const sharedShells = new Set([...equipment.values()].filter(e => e.nodeId !== e.shellNodeId).map(e => e.shellNodeId));
    const maxPost = (r: number) => Math.max(r * 20, Math.min(9.0, this.boundsDiag * 0.45));
    for (const node of network.nodes) {
      const inc = incident.get(node.id) ?? [];
      const elbow = elbows.get(node.id);
      const p = vec3ToThree(node.position);
      const at = elbow ? elbow.midpoint : p;
      const r = nodeRadius(node.id);
      const key = `node:${node.id}`;
      const target = { kind: "node", id: node.id } as const;
      const tangent = elbow ? elbow.curve.getTangent(0.5) : inc.length ? outDir(inc[0], node.id) : new THREE.Vector3(1, 0, 0);

      this.pickPrims.push({ kind: "sphere", c: at.clone(), r: r * 1.45, target });

      if (this.hiddenNodes.has(node.id)) continue;
      const item=accessories.get(node.id);
      if(item) {
        accessory(sink,item,item.template ? p : at,r,tangent);
        const box=bounds.get(key);
        if(box) this.pickPrims.push({kind:"obb",inv:new THREE.Matrix4(),box:box.clone(),target});
      }
      for (const device of network.stressData?.snubbers?.[node.id] ?? []) {
        buildSnubber(sink, at, vec3ToThree(device.direction), r, key);
      }
      const components = formatLoadComponents(node.externalLoadKn);
      if (components.length && node.externalLoadKn) {
        const anchor = this.buildPointLoad(node.externalLoadKn, at, r, batchAnnotation);
        loads.set(node.id, { text: components.join(" · "), anchor });
      }

      const outward = inc.length ? outDir(inc[0], node.id) : new THREE.Vector3(1, 0, 0);
      const nozzle = nozzlesByNode.get(node.id);
      const plant = equipment.get(node.id);
      if (plant && !nozzle && !item) {
        const drawBody = shellOwners.has(node.id);
        const shell = shells.get(equipmentKey(plant.tag));
        const datum = shell && equipment.get(shell.nodeId);
        const box = equipmentMesh(sink, plant, key, drawBody && !datum);
        if (drawBody && shell && datum) {
          const geo = attachmentGeometry(shell,datum);
          const points = geo.getAttribute("position").array as Float32Array;
          this.pickPrims.push({kind:"shell", box:geo.boundingBox!, points, target});
          sink.add("metal",geo,null,fixed(0x6894a3),key);
          drawnShells.push(node.id);
          this.stage.dataset.equipmentGlb = drawnShells.join(",");
        }
        this.pickPrims.push({ kind: "obb", inv: new THREE.Matrix4(), box, target });
        const anchor = vec3ToThree(sharedShells.has(plant.shellNodeId) ? plant.face : plant.centre);
        anchor.z = bounds.get(key)?.max.z ?? box.max.z;
        this.plantTags.set(node.id, { label: plant.tag + " · " + plant.nozzle, anchor });
      } else if (nozzle && inc.length) {
        const vb = buildVessel(sink, p, outward, {
          radius: nozzle.vesselOdM / 2,
          height: Math.max(nozzle.vesselOdM * 2.2, nozzle.nozzleOdM * 8),
          axis: vec3ToThree(nozzle.vesselAxis).lengthSq() > 1e-8 ? vec3ToThree(nozzle.vesselAxis) : WORLD_Z.clone(),
          nozzleOd: nozzle.nozzleOdM,
          nozzleLen: nozzle.nozzleLengthM,
          groundZ: this.boundsMinZ,
          key,
          seg,
        });
        this.pickPrims.push({ kind: "obb", inv: new THREE.Matrix4(), box: vb, target });
      } else if (node.hydraulic.kind === "tank" && inc.length) {
        const D = node.hydraulic.diameterM > 0 ? node.hydraulic.diameterM : r * 10;
        const vb = buildVessel(sink, p, outward, {
          radius: D / 2,
          height: Math.max(D * 1.2, node.hydraulic.levelM * 1.25),
          axis: WORLD_Z.clone(),
          nozzleOd: r * 2,
          nozzleLen: Math.max(0.15, r * 3),
          groundZ: this.boundsMinZ,
          key,
          seg,
        });
        this.pickPrims.push({ kind: "obb", inv: new THREE.Matrix4(), box: vb, target });
      } else if (item?.family!=="blindFlange" && node.hydraulic.kind === "reservoir" && inc.length === 1 && node.support.kind === "free") {
        // A schematic nozzle can terminate a free end. An internal fixed-head
        // node keeps its actual fitting and carries the hydraulic label only.
        buildBoundary(sink, p, outward, r * 2, key, seg);
      }

      if (node.support.kind !== "free") {
        // Frame the restraint at the actual elbow midpoint independently of post height.
        const hanger = node.support.kind === "spring";
        const center = at.clone().addScaledVector(WORLD_Z, r * (hanger ? 2.5 : -0.8));
        const clearance = "clearanceM" in node.support ? Math.max(0,node.support.clearanceM ?? 0) : 0;
        const span = r * (hanger ? 8 : 5) + 2*clearance;
        this.supportDetails.set(node.id, new THREE.Box3().setFromCenterAndSize(center, new THREE.Vector3(span, span, span)));
        // A boundary condition at a pump face does not imply a second foundation.
        // Show a narrow restraint band on the flange and retain the support tag.
        const pump=inc.find(e=>e.kind.kind==="pump");
        if(pump && !item && (node.support.kind==="anchor" || node.support.kind==="rest")) {
          const check=this.resultsAvailable && this.bundle.evaluation.stress.pumpChecks?.find(c=>c.edgeId===pump.id);
          const axis=check && check.nozzles?.[pump.from===node.id?0:1]?.axisGlobal;
          const mount=makeFrame(at,axis?vec3ToThree(axis):tangent);
          const rim=flangeDims(2*r).od/2;
          sink.add("support",new THREE.TorusGeometry(rim,r*.07,8,32).rotateY(Math.PI/2),mount,
            fixed(SUPPORT_COLOR.get(node.support.kind)!),key);
          continue;
        }
        // Match the compiler's aligned average run direction, including
        // the global X/Y convention for guides on near-vertical risers.
        let run = tangent;
        const directional = node.support.kind==="guide" || node.support.kind==="lineStop";
        if (directional && inc.length) {
          const first = geoms.get(inc[0].id)!.dir;
          const sum = new THREE.Vector3();
          for (const e of inc) {
            const dir = geoms.get(e.id)!.dir;
            sum.addScaledVector(dir,dir.dot(first)<0?-1:1);
          }
          run = sum.lengthSq()>1e-12 ? sum.normalize() : first;
        }
        const seat=this.structure?.visible ? this.rackSeats.get(node.id) : undefined;
        if (!item?.family.endsWith("Hanger") && !(item?.template && ["uBolt","trunnion","pipeShoe","splitClamp","fourBoltClamp"].includes(item.family))) buildSupport(sink,node.support.kind,at,run,r,seat?.topM??this.boundsMinZ,
          maxPost(r),SUPPORT_COLOR.get(node.support.kind) ?? 0x2f9e44,key,this.display.posts,clearance,!!seat);
        const riser = directional && Math.abs(run.z)>.95;
        const frame = makeFrame(at,Math.abs(run.z)>.95 ? new THREE.Vector3(1,0,0) : new THREE.Vector3(run.x,run.y,0));
        const halfX=1.6*r+(node.support.kind==="lineStop" || riser ? clearance : 0);
        const halfY=1.8*r+(node.support.kind==="guide" ? clearance : 0);
        // An anchor has a foot, not a post to grade. A ground-height hit box would
        // intercept clicks on the entire vertical pipe immediately below that anchor.
        const depth = riser ? 1.6*r+clearance : node.support.kind === "anchor" ? 2.5 * r : node.support.kind === "spring" ? 1.2 * r
          : node.support.kind === "flexible" ? 3.4 * r : !this.display.posts ? 1.6 * r : seat ? Math.max(1.6*r,at.z-seat.topM) : Math.min(maxPost(r) + 1.6 * r, Math.max(3.6 * r, at.z - this.boundsMinZ));
        this.pickPrims.push({
          kind: "obb",
          inv: frame.invert(),
          box: new THREE.Box3(new THREE.Vector3(-halfX,-halfY,-depth),
            new THREE.Vector3(halfX,halfY,riser ? depth : node.support.kind === "spring" ? r*6 : r*1.4)),
          target,
        });
      }
    }

    // 7. Flow arrows (velocity / head modes).
    for (const g of geoms.values()) {
      if (this.hiddenEdges.has(g.edge.id)) continue;
      const hEdge = lookup.hydEdges.get(g.edge.id);
      const r = g.od / 2;
      if (g.edge.kind.kind !== "pipe" || !hEdge || !Number.isFinite(hEdge.flowM3S) || Math.abs(hEdge.flowM3S) <= 1e-8 || g.len <= r * 2.2) continue;
      const sign = hEdge.flowM3S >= 0 ? 1 : -1;
      const span = g.len - g.startTrim - g.endTrim;
      if (span < 3 * r) continue;
      const len = Math.min(span * .36, Math.max(r * 3.4, this.boundsDiag * .019));

      const count = g.arc ? 1 : Math.min(4, Math.max(1, Math.floor(span / (len * 9))));
      for (let i=0; i<count; i++) {
        const t = (i + .5) / count;
        const dir = (g.arc ? g.arc.getTangent(t) : g.dir.clone()).multiplyScalar(sign);
        const pos = g.arc ? g.arc.getPoint(t) : g.a.clone().addScaledVector(g.dir,g.startTrim + span*t);
        markers.push({key:"edge:"+g.edge.id,point:pos,tangent:dir,radius:r+g.insulation,spacing:span/count});
      }
    }

    // 8. Single-line (centreline) geometry.
    this.buildCenterline(elbows);

    // 9. Obstacles.
    for (const obs of network.obstacles) this.buildObstacle(obs);

    // Assemble batches.
    const place = (batch: MeshBatch, group: THREE.Group, shadow: boolean) => {
      const mesh = batch.build(shadow);
      if (mesh) {
        group.add(mesh);
        this.batches.push(batch);
      }
    };
    for (const [i,batch] of faded.entries()) {
      if (batch.isEmpty) batch.material.dispose();
      else place(batch, i ? this.insulationGroup : this.solidGroup, false);
    }
    place(batchMetal, this.solidGroup, true);
    place(batchPaint, this.solidGroup, true);
    place(batchInsulation, this.insulationGroup, false);
    place(batchSupport, this.supportGroup, true);
    place(batchDirections, this.directionGroup, false);
    place(batchGlyph, this.centerlineGroup, false);
    place(batchAnnotation, this.annotationGroup, false);
    place(batchCollisions, this.collisionGroup, false);
    this.arrows = markers.length ? new FlowMarkers(markers) : undefined;
    if (this.arrows) this.flowArrowsGroup.add(this.arrows);

    if(this.activeNozzle) this.showNozzle(...this.activeNozzle);
    this.buildLabels(loads, elbows);
    this.rebuildCuts();
    this.applyDisplayOptions();
    this.recolorAll();
    this.syncFlow();
    this.rebuildDeformed();
  }

  /** Clearance hit: red rings around the element (a sleeve would hide the pipe). */
  private addCollisionMarker(batch: MeshBatch, g: EdgeGeom, ts: number, te: number): void {
    const r = g.od / 2 + g.insulation;
    if (this.hiddenEdges.has(g.edge.id)) return;
    const len = g.len - ts - te;
    if (len <= 1e-4) return;
    const n = Math.max(2, Math.min(9, Math.round(len / Math.max(g.od * 4, 0.05))));
    const frame = makeFrame(g.a, g.dir);
    for (let i = 0; i < n; i++) {
      const x = ts + (len * (i + 0.5)) / n;
      const ring = new THREE.TorusGeometry(r * 1.22, Math.max(r * 0.07, 0.003), 6, 28);
      ring.rotateY(Math.PI / 2);
      ring.translate(x, 0, 0);
      batch.add(ring, frame, fixed(COLOR_COLLISION), null);
    }
  }


  // A real diameter below one pixel can vanish entirely between samples. Reuse the
  // line view under the solids, with the depth test intact. Picking, dimensions,
  // mesh geometry and clearances always use the original pipe dimensions.
  private syncOverviewLines(): void {
    const line = this.display.style === "centerline";
    const overview = this.display.overviewLines && this.display.style === "solid" &&
      this.camera instanceof THREE.OrthographicCamera &&
      !this.section && !this.measure.active && !this.fadedEdges.size &&
      this.minPipeOd * this.camera.zoom * this.viewHeight < 2.4;
    const visible = line || overview;
    this.matCenterline.linewidth = line ? 2.6 : 2.4;
    for (const child of this.centerlineGroup.children) child.visible = line || child instanceof LineSegments2;
    if (this.centerlineGroup.visible !== visible) {
      this.centerlineGroup.visible = visible;
      if (visible) this.recolorAll();
      this.labelsDirty = true;
    }
  }

  private buildCenterline(elbows: Map<number, ElbowSpec>): void {
    if (!this.bundle) return;
    const positions: number[] = [];
    const ranges: CenterlineRange[] = [];
    const push = (edgeId: number, pts: THREE.Vector3[]) => {
      if (this.hiddenEdges.has(edgeId)) return;
      const start = positions.length / 3;
      for (let i = 0; i < pts.length - 1; i++) {
        positions.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
      }
      ranges.push({ edgeId, start, count: positions.length / 3 - start });
    };
    for (const g of this.edgeGeoms.values()) {
      if (g.arc) {
        push(g.edge.id, arcPoints(g.arc, 8));
        continue;
      }
      push(g.edge.id, [g.a.clone().addScaledVector(g.dir, g.startTrim), g.b.clone().addScaledVector(g.dir, -g.endTrim)]);
    }
    for (const elbow of elbows.values()) {
      const pts = elbow.miter ?? arcPoints(elbow.curve, 12);
      push(elbow.edgeIn.id, pts.slice(0, (pts.length+1)/2));
      push(elbow.edgeOut.id, pts.slice((pts.length-1)/2));
    }
    // Fill tee/reducer trims so the single line is continuous through fittings.
    for (const g of this.edgeGeoms.values()) {
      if (g.arc) continue;
      const fromElbow = elbows.get(g.edge.from);
      const toElbow = elbows.get(g.edge.to);
      if (g.startTrim > 0 && !fromElbow) push(g.edge.id, [g.a, g.a.clone().addScaledVector(g.dir, g.startTrim)]);
      if (g.endTrim > 0 && !toElbow) push(g.edge.id, [g.b.clone().addScaledVector(g.dir, -g.endTrim), g.b]);
    }
    if (!positions.length) return;
    const geo = new LineSegmentsGeometry();
    geo.setPositions(positions);
    this.centerlineColors = new Float32Array(positions.length);
    geo.setColors(this.centerlineColors);
    const lines = new LineSegments2(geo, this.matCenterline);
    lines.computeLineDistances();
    this.centerlineGroup.add(lines);
    this.centerlineGeo = geo;
    this.centerlineRanges = ranges;

    const dots: number[] = [];
    for (const node of this.bundle.network.nodes) {
      if (this.hiddenNodes.has(node.id)) continue;
      const at = elbows.get(node.id)?.midpoint ?? vec3ToThree(node.position);
      dots.push(at.x, at.y, at.z);
    }
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute("position", new THREE.Float32BufferAttribute(dots, 3));
    this.centerlineGroup.add(new THREE.Points(dotGeo, this.matNodeDots));
  }

  // ---------------------------------------------------------------------------
  // Deformed shape
  // ---------------------------------------------------------------------------

  /** Compose view style and deformation without storing temporary state on materials. */
  private syncFinishes(): void {
    this.updateCutVisibility();
    this.syncFlow();
    const { style, shadows } = this.display;
    const ghost = this.deformPoints !== null;
    const outlined = style === "edges" && !ghost;
    const xray = style === "xray" && !ghost;
    const studio = this.display.finish === "studio" && this.colorMode === "model";
    const inspection = studio && this.display.inspection;
    this.applyLighting();
    this.fillLight.color.setHex(inspection ? 0xa2d8ff : 0xe8f0ff);
    this.matSupport.metalness = studio ? .38 : .12;
    this.matSupport.roughness = studio ? .44 : .52;
    this.scene.environmentIntensity = inspection ? .68 : studio ? .88 : .62;
    this.keyLight.shadow.radius = inspection ? 2 : studio ? 4 : 3;
    (this.shadowGround.material as THREE.ShadowMaterial).opacity = inspection ? .45 : studio ? .32 : .24;
    for (const group of [this.solidGroup,this.supportGroup]) {
      for (const mesh of group.children) mesh.receiveShadow = studio && shadows && mesh.castShadow;
    }
    const mix = studio && style !== "wireframe" && !ghost ? 1 : 0;
    if (this.surfaceMix.value !== mix) {
      this.surfaceMix.value = mix;
      // The shader and vertex colours must both drop the finish on a style change.
      this.recolorAll();
    }
    this.matMetal.roughness = inspection ? .23 : studio ? 0.30 : 0.36;
    this.rim.value = outlined ? 0.88 : this.display.drafting ? 0.44 : 0;
    this.matMetal.metalness = studio ? 0.62 : this.display.drafting ? 0.38 : 0.5;
    this.matPaint.roughness = inspection ? .31 : studio ? 0.39 : this.display.drafting ? 0.33 : 0.49;
    this.keyLight.castShadow = this.shadowGround.visible = !ghost && shadows && (style === "solid" || outlined);
    const opacity = (mat: THREE.Material, value: number, writeDepth = true) => {
      if (mat.transparent !== (value < 1)) mat.needsUpdate = true;
      mat.transparent = value < 1;
      mat.opacity = value;
      mat.depthWrite = writeDepth && !mat.transparent;
    };
    for (const mat of [this.matMetal, this.matPaint, this.matSupport]) {
      mat.wireframe = style === "wireframe";
      mat.polygonOffset = outlined;
      mat.polygonOffsetFactor = mat.polygonOffsetUnits = 1;
      opacity(mat, ghost ? GHOST_OPACITY : xray && mat !== this.matSupport ? 0.3 : 1);
    }
    this.matInsulation.metalness = studio ? 0.4 : 0;
    this.matInsulation.roughness = studio ? 0.46 : 0.75;
    opacity(this.matInsulation, ghost ? GHOST_OPACITY : xray ? 0.09 : this.display.drafting ? 0.22 : 0.34, false);
    for (const mat of [this.matCenterline, this.matNodeDots, this.matAnnotation]) opacity(mat, ghost ? GHOST_OPACITY : 1);
    // Allocate only on first use, per batch rather than per part. The parent mesh owns the lines.
    for (const group of [this.solidGroup, this.supportGroup]) {
      for (const mesh of group.children) {
        if (!(mesh instanceof THREE.Mesh)) continue;
        let lines = mesh.getObjectByName("creases");
        if (outlined && !lines) {
          lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 35), this.matCrease);
          lines.name = "creases";
          mesh.add(lines);
        }
        if (lines) lines.visible = outlined;
      }
    }
  }

  private rebuildDeformed(): void {
    disposeObjectTree(this.deformedGroup, this.sharedMaterials);
    this.deformAnim = [];
    const points = this.deformPoints;
    if (!points || !this.bundle || !this.lookup) {
      this.syncFinishes();
      return;
    }
    this.syncFinishes();
    const mesh = this.buildDeformedMesh(points, this.deformScale);
    if (!mesh) return;
    this.deformedGroup.add(mesh);
    const other = this.comparePoints && this.buildDeformedMesh(this.comparePoints, this.deformScale, 0x2ccaba);
    if (other) this.deformedGroup.add(other);
    if (!this.deformAnimated) return;
    const start = performance.now();
    const animate = (surface:THREE.Mesh, stations:CasePoint[]) => {
      const rest = this.buildDeformedMesh(stations, 0);
      if (!rest) return;
      const attr = surface.geometry.getAttribute("position") as THREE.BufferAttribute;
      const base = rest.geometry.getAttribute("position").array;
      rest.geometry.dispose();
      if (base.length !== attr.array.length) return;
      surface.frustumCulled = false;
      this.deformAnim.push({base:Float32Array.from(base),target:Float32Array.from(attr.array),attr,start});
    };
    animate(mesh,points);
    if (other && this.comparePoints) animate(other,this.comparePoints);
  }

  private buildDeformedMesh(points: CasePoint[], scale: number, tint = COLOR_DEFORMED): THREE.Mesh | null {
    if (!this.bundle || !this.lookup) return null;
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
    const endPoint = (nodeId: number, towards: THREE.Vector3): CasePoint | undefined => {
      const direct = plain.get(nodeId);
      if (direct) return direct;
      const b = bends.get(nodeId);
      const candidates = [b?.near, b?.far].filter((x): x is CasePoint => !!x);
      return candidates.sort((x, y) => vec3ToThree(x.positionM).distanceTo(towards) - vec3ToThree(y.positionM).distanceTo(towards))[0];
    };
    const batch = new MeshBatch(this.matDeformed);
    const color = fixed(tint);
    const tubeRadius = (dn: number, od?: number) => (od ?? getPipeOdM(dn)) * 0.25;

    for (const edge of this.bundle.network.edges) {
      const a = this.lookup.nodes.get(edge.from);
      const b = this.lookup.nodes.get(edge.to);
      if (!a || !b) continue;
      if (this.hiddenEdges.has(edge.id)) continue;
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
      batch.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, tubeRadius(edge.kind.dn, this.edgeGeoms.get(edge.id)?.od), 10, false), null, color, null);
    }
    for (const [nodeId, b] of bends) {
      if (this.hiddenNodes.has(nodeId) || !b.near || !b.mid || !b.far) continue;
      const near = deformed(b.near);
      const mid = deformed(b.mid);
      const far = deformed(b.far);
      const ctrl = mid.clone().multiplyScalar(2).sub(near.clone().add(far).multiplyScalar(0.5));
      const ods = this.bundle.network.edges.filter((e) => e.from === nodeId || e.to === nodeId).map((e) => this.edgeGeoms.get(e.id)?.od ?? getPipeOdM(e.kind.dn));
      batch.add(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(near, ctrl, far), 16, Math.max(0.03, ...ods) * 0.25, 10, false), null, color, null);
    }
    const markerR = Math.max(this.boundsDiag * 0.0025, 0.02);
    for (const p of points) {
      if (this.hiddenNodes.has(p.nodeId)) continue;
      const g = new THREE.SphereGeometry(markerR, 10, 8);
      const d = deformed(p);
      g.translate(d.x, d.y, d.z);
      batch.add(g, null, color, null);
    }
    const mesh = batch.build(false);
    if (mesh) batch.recolor((pc) => this.tmpColor.setHex(pc.kind === "fixed" ? pc.hex : COLOR_DEFORMED));
    return mesh;
  }

  private buildGroundGrid(): void {
    const step = niceGridStep(this.boundsSpanXY);
    const halfSpan = Math.max(this.boundsSpanXY * (this.display.drafting ? 2.4 : 0.95), step * 7);
    const halfSteps = Math.max(6, Math.min(80, Math.ceil(halfSpan / step)));
    const extent = halfSteps * step;

    const cx = Math.round(this.boundsCenter.x / step) * step;
    const cy = Math.round(this.boundsCenter.y / step) * step;
    const z = this.boundsMinZ - 0.01;

    const minorColor = new THREE.Color(this.display.drafting ? "#354655" : "#cfd8e3");
    const majorColor = new THREE.Color(this.display.drafting ? "#526674" : "#b6c2cf");

    const positions: number[] = [];
    const colors: number[] = [];

    const pushLine = (x1: number, y1: number, x2: number, y2: number, isMajor: boolean) => {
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
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: this.display.drafting ? 0.34 : 0.46, depthWrite: false });
    this.gridGroup.add(new THREE.LineSegments(geo, mat));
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
      opacity: colliding ? 0.28 : KEEP_OUT_OPACITY,
      roughness: 0.7,
      metalness: 0.05,
      depthWrite: false,
    });
    const boxMesh = new THREE.Mesh(boxGeo, fillMat);
    boxMesh.position.set(cx, cy, cz);
    this.obstacleGroup.add(boxMesh);
    const box = new THREE.Box3(vec3ToThree(obs.min), vec3ToThree(obs.max));
    this.pickPrims.push({ kind: "obb", inv: new THREE.Matrix4(), box, target: { kind: "obstacle", id: obs.id } });

    // Reserved space has no physical members. Keep collision outlines solid.
    const step = Math.min(dx, dy, dz) / 12;
    const edgeMat = colliding
      ? new THREE.LineBasicMaterial({ color: COLOR_COLLISION })
      : new THREE.LineDashedMaterial({ color: COLOR_OBSTACLE_EDGE, dashSize: step, gapSize: step * 0.55 });
    const wire = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), edgeMat);
    if (!colliding) wire.computeLineDistances();
    wire.position.set(cx, cy, cz);
    this.obstacleGroup.add(wire);
    this.obstacleVisuals.set(obs.id, { id: obs.id, colliding, fillMat, edgeMat });
  }

  // ---------------------------------------------------------------------------
  // Labels
  // ---------------------------------------------------------------------------

  private clearLabels(): void {
    this.labelsOverlay.textContent = "";
    this.labelEntries = [];
  }

  private buildPointLoad(
    load: NonNullable<PipingNode["externalLoadKn"]>,
    point: THREE.Vector3,
    pipeRadius: number,
    batch: MeshBatch,
  ): THREE.Vector3 {
    const force = new THREE.Vector3(load[0], load[1], load[2]);
    if (force.lengthSq() < 1e-12) return point.clone().addScaledVector(WORLD_Z, pipeRadius * 3);
    const dir = force.normalize();
    const length = Math.max(pipeRadius * 4, this.boundsDiag * 0.032);
    const headLength = length * 0.3;
    const tip = point.clone().addScaledVector(dir, -pipeRadius * 1.15);
    const tail = tip.clone().addScaledVector(dir, -length);
    const q = makeYAlignedQuaternion(dir);
    const shaft = new THREE.CylinderGeometry(length * 0.025, length * 0.025, length - headLength, 8);
    shaft.applyQuaternion(q);
    const sp = tail.clone().addScaledVector(dir, (length - headLength) / 2);
    shaft.translate(sp.x, sp.y, sp.z);
    const head = new THREE.ConeGeometry(length * 0.095, headLength, 12);
    head.applyQuaternion(q);
    const hp = tip.clone().addScaledVector(dir, -headLength / 2);
    head.translate(hp.x, hp.y, hp.z);
    batch.add(shaft, null, fixed(COLOR_POINT_LOAD), null);
    batch.add(head, null, fixed(COLOR_POINT_LOAD), null);
    return tail;
  }

  private pendingLoads = new Map<number, { text: string; anchor: THREE.Vector3 }>();
  private pendingElbows = new Map<number, ElbowSpec>();

  private buildLabels(
    loads: Map<number, { text: string; anchor: THREE.Vector3 }> = this.pendingLoads,
    elbows: Map<number, ElbowSpec> = this.pendingElbows,
  ): void {
    this.pendingLoads = loads;
    this.pendingElbows = elbows;
    const accessoryLabels=new Map(this.catalog?.accessories.map(a=>[a.node,a]));
    this.clearLabels();
    if (!this.lookup || !this.bundle) return;
    const { nodes, edges, materials } = this.bundle.network;

    const radiusAt = new Map<number,number>();
    const degree = new Map<number,number>();
    for (const edge of edges) {
      for (const id of [edge.from,edge.to]) degree.set(id,(degree.get(id) ?? 0)+1);
      const r = (this.edgeGeoms.get(edge.id)?.od ?? 0.1) / 2;
      for (const id of [edge.from,edge.to]) radiusAt.set(id,Math.max(radiusAt.get(id) ?? 0.05,r));
    }
    const adjacentToEquipment = new Set(edges
      .filter((edge) => edge.kind.kind !== "pipe")
      .flatMap((edge) => [edge.from, edge.to]));

    for (const node of nodes) {
      const priority = node.hydraulic.kind !== "junction" ? 3 : node.support.kind !== "free" ? 2 : 1;
      // Large models: only equipment ends by default (hover or select shows the rest).
      const showByDefault = nodes.length <= 30 || priority === 3 ||
        (nodes.length <= 200 && (priority > 1 || adjacentToEquipment.has(node.id)));
      const anchor = (elbows.get(node.id)?.midpoint ?? vec3ToThree(node.position)).clone();
      const r = radiusAt.get(node.id) ?? 0.05;
      anchor.z += r * 1.6;
      const target = { kind: "node", id: node.id } as const;
      const nodeLabel = this.addLabel(`${node.id}`, target, anchor, "node", priority, showByDefault, node.name);
      if (node.support.kind !== "free") nodeLabel.el.dataset.support = node.support.kind;
      const symbol = SUPPORT_SYMBOLS.find(s => s.kind === node.support.kind);
      if (symbol) {
        const at = anchor.clone().addScaledVector(WORLD_Z, -r * 1.6);
        const entry = this.addLabel(`N${node.id} · ${symbol.label}`, target, at, "support", 3, true, symbol.detail);
        entry.supportKind = symbol.kind;
        entry.el.insertAdjacentHTML("afterbegin", supportGlyph(symbol.kind, symbol.color));
        entry.el.style.setProperty("--tag-color", symbol.color);
      }
      const equipment = this.plantTags.get(node.id);
      if (equipment) this.addLabel(equipment.label, target, equipment.anchor.clone(), "equipment", 4, true);
      const item=accessoryLabels.get(node.id);
      if(item) this.addLabel(accessoryLabel(item),target,anchor.clone().addScaledVector(WORLD_Z,item.family==="exchanger"?item.diameterM/2:item.heightM),"equipment",3,true);
      const load = loads.get(node.id);
      if (load) this.addLabel(load.text, target, load.anchor, "load", 3, true);
      if (node.hydraulic.kind === "reservoir") {
        const boundary = (degree.get(node.id) ?? 0) > 1 ? "Fixed head" : "Reservoir";
        this.addLabel(`${boundary} · H ${node.hydraulic.totalHeadM.toFixed(1)} m`, target, anchor.clone().addScaledVector(WORLD_Z, r * 3), "equipment", 3, true);
      } else if (node.hydraulic.kind === "tank") {
        this.addLabel(`Tank Ø${node.hydraulic.diameterM.toFixed(2)} m`, target, anchor.clone().addScaledVector(WORLD_Z, r * 3), "equipment", 3, true);
      }
    }
    for (const nz of this.vesselNozzles) {
      const node = this.lookup.nodes.get(nz.nodeId);
      if (!node) continue;
      this.addLabel(nz.name, { kind: "node", id: node.id }, vec3ToThree(node.position).addScaledVector(WORLD_Z, nz.nozzleOdM * 2), "equipment", 3, true);
    }

    for (const g of this.edgeGeoms.values()) {
      const edge = g.edge;
      const target = { kind: "edge", id: edge.id } as const;
      const mid = g.arc ? g.arc.getPoint(0.5) : g.a.clone().lerp(g.b, 0.5);
      const r = g.od / 2;
      if (edge.kind.kind === "pump") {
        this.addLabel(edge.name?.trim() || `Pump #${edge.id}`, target, this.pumpDetails.get(edge.id)?.getCenter(new THREE.Vector3()) ?? mid, "equipment", 4, true);
      } else if (edge.kind.kind === "valve" && edge.name?.trim() && this.valveStyles.get(edge.id) !== "rigid") {
        this.addLabel(edge.name.trim(), target, mid, "equipment", 4, true);
      }
      this.addLabel(`E${edge.id}`, target, mid.clone().addScaledVector(WORLD_Z, r * 1.8), "element", 1, true);
      const side = new THREE.Vector3().crossVectors(g.dir, WORLD_Z);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      this.addLabel(this.lengthFormatter(g.len), target, mid.clone().addScaledVector(side, r * 2.2).addScaledVector(WORLD_Z, -r * 1.2), "dimension", 1, true);
      const mat = materials[edge.material];
      const wall = g.wall !== undefined ? `×${this.diameterFormatter(g.wall)} ${this.diameterUnit}` : ` ${this.diameterUnit} Sch ${edge.kind.schedule}`;
      this.addLabel(`Ø${this.diameterFormatter(g.od)}${wall} · ${mat?.grade || mat?.name || edge.material}`, target,
        mid.clone().addScaledVector(side, -r * 2.2).addScaledVector(WORLD_Z, r * 1.2), "line", 1, true);
    }
    for (const obs of this.bundle.network.obstacles) {
      const top = vec3ToThree(obs.min).lerp(vec3ToThree(obs.max), 0.5);
      top.z = obs.max[2];
      this.addLabel(`Keep-out · ${obs.name || obs.id}`, { kind: "obstacle", id: obs.id }, top, "obstacle", 1, true);
    }
    this.appendStressTags();
    this.labelsDirty = true;
  }

  public setStressTags(tags: [number, number][]): void {
    this.stressTags = tags;
    this.labelEntries = this.labelEntries.filter(entry => {
      if (entry.category !== "stress") return true;
      entry.el.remove();
      entry.leader?.remove();
      return false;
    });
    this.appendStressTags();
    this.labelsDirty = true;
  }

  private appendStressTags(): void {
    for (const [id,ratio] of this.stressTags) {
      const g = this.edgeGeoms.get(id);
      if (!g) continue;
      const at = g.arc ? g.arc.getPoint(0.5) : g.a.clone().lerp(g.b,0.5);
      const entry = this.addLabel(`E${id} · ${(ratio*100).toFixed(1)}%`, {kind:"edge",id}, at, "stress", 5, true);
      entry.el.style.setProperty("--tag-color",stressRatioColor(ratio));
      entry.el.classList.toggle("over",ratio>1);
    }
  }

  private addLabel(
    text: string,
    target: Exclude<SelectionTarget, null>,
    anchor: THREE.Vector3,
    category: LabelCategory,
    priority: number,
    showByDefault: boolean,
    description?: string,
  ): LabelEntry {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `viewer-label ${category}${priority === 3 && category === "node" ? " equipment" : ""}`;
    el.textContent = text;
    el.title = description ? `${text} · ${description}` : text;
    el.addEventListener("click", ev => {
      if (!this.measure.active) this.callbacks.onSelect(target, ev.ctrlKey || ev.metaKey);
      else if (target.kind === "node") this.measure.pick(target.id);
    });
    this.labelsOverlay.appendChild(el);
    const entry: LabelEntry = { anchor, el, key: `${target.kind}:${target.id}`, category, priority, showByDefault, width: 0, height: 0 };
    if (category === "support" || category === "stress" || (category === "equipment" && target.kind === "edge")) {
      entry.leader = document.createElement("div");
      entry.leader.className = `tag-leader ${category}-leader`;
      entry.leader.hidden = true;
      this.labelsOverlay.appendChild(entry.leader);
    }
    this.labelEntries.push(entry);
    return entry;
  }

  private categoryVisible(category: LabelCategory): boolean {
    switch (category) {
      case "equipment": return this.display.equipmentTags;
      case "obstacle": return this.display.obstacles;
      case "support": return this.display.supports && this.display.supportTags;
      case "stress": return this.resultsAvailable && this.colorMode === "stress" && this.display.stressTags;
      case "node":
        return this.display.nodeNumbers;
      case "element":
        return this.display.elementNumbers;
      case "dimension":
        return this.display.dimensions;
      case "line":
        return this.display.lineLabels;
      default:
        return true;
    }
  }

  /** Screen rectangles of the HUD over the viewport, which callouts must not cover. */
  private hudRects(): LabelRect[] {
    const host = this.stage.parentElement;
    if (!host) return [];
    const origin = this.stage.getBoundingClientRect();
    const rects: LabelRect[] = [];
    for (const el of host.querySelectorAll<HTMLElement>(
      ".viewport-heading > *, .viewport-controls > *, .drawing-info, #isolation-note, #drawing-scale, #btn-maximize, #axis-gizmo, .legend-pill, #support-legend, .viewport-help > summary, .viewer-selection-card",
    )) {
      if (el.hidden || el.offsetParent === null) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      rects.push({ x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height });
    }
    return rects;
  }

  private updateDrawingInfo(): void {
    const ortho = this.camera instanceof THREE.OrthographicCamera;
    const dir = this.currentViewDirection();
    const view = this.walk ? "WALK" : dir.z > 0.99999 ? "TOP" : dir.x > 0.99999 ? "RIGHT" : dir.y < -0.99999 ? "FRONT"
      : dir.distanceTo(new THREE.Vector3(0.58, -1, 0.66).normalize()) < 0.001 ? "PLANT"
      : dir.distanceTo(new THREE.Vector3(1, -1, 1).normalize()) < 0.001 ? "SE ISO" : "CUSTOM";
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preset]")) {
      const on = (view === "SE ISO" ? "iso" : view.toLowerCase()) === btn.dataset.preset;
      if (btn.classList.contains("active") !== on) btn.classList.toggle("active", on);
    }
    const overview = this.centerlineGroup.visible && this.display.style === "solid";
    const detail = this.plantOverview() ? " · SYMBOLS · ZOOM FOR SOLIDS" : overview ? " · MIN 2.4 PX" : "";
    const label = `${view}  /  ${ortho ? "ORTHO" : "PERSPECTIVE"}${detail}`;
    const ringsOff = !this.display.collisionRings && this.resultsAvailable && this.lookup?.collidingEdgeIds.size;
    const text = ringsOff ? label + " · RINGS OFF" : label;
    if (this.viewLabel.textContent !== text) this.viewLabel.textContent = text;
    this.scaleBar.hidden = !ortho;
    if (ortho) {
      const pixelsPerMetre = this.camera.zoom * this.viewHeight;
      const length = niceFloor(115 / pixelsPerMetre);
      this.scaleBar.style.width = `${length * pixelsPerMetre}px`;
      this.scaleBar.textContent = this.lengthFormatter(length);
    }
  }

  private updateLabelsProjection(exporting = false): void {
    if (!this.labelEntries.length) return;
    const selectedKey = targetKey(this.selection);
    const stationKey = !exporting && this.reportPoint ? "node:" + this.reportPoint.nodeId : undefined;
    const interactionRank = (entry: LabelEntry) => entry.key === selectedKey ? 2 : entry.key === this.hoveredKey ? 1 : 0;
    const priority = (entry: LabelEntry) => entry.priority + interactionRank(entry) * 4;
    const taggedNodes = new Set(this.display.supportTags && this.display.supports
      ? this.labelEntries.filter(e => e.category === "support"
        && (this.supportTagFilter === "all" || e.supportKind === this.supportTagFilter)).map(e => e.key) : []);
    // Skip hidden categories before sorting, and bound automatic label density
    // on large models. Selected and hovered entries always get first choice.
    const dense = this.edgeGeoms.size > 250;
    const budget = Math.max(24, Math.floor(this.viewWidth*this.viewHeight/4800));
    const ordered = this.labelEntries.filter(entry => {
      if (this.categoryVisible(entry.category)) return true;
      if (entry.el.style.visibility !== "hidden") entry.el.style.visibility = "hidden";
      if (entry.leader) entry.leader.hidden = true;
      return false;
    }).sort((a, b) => priority(b) - priority(a) || interactionRank(b) - interactionRank(a));
    const placed: LabelRect[] = this.hudRects();
    const halfW = this.viewWidth / 2;
    const halfH = this.viewHeight / 2;
    const margin = 3;
    // Reserve space around equipment and run axes before placing tags on small drawings.
    const occupied: LabelRect[] = [];
    // A pump's motor and coupling extend well beyond its hydraulic centreline.
    // Reserve their projected footprint at detail scale, even on a large network.
    const equipmentRects = new Map<string, LabelRect>();
    const reserve = (id: number, corners: THREE.Vector3[]) => {
      const key = "edge:" + id;
      if (this.hiddenKey(key)) return;
      const projected = new THREE.Box3().setFromPoints(corners.map(p => p.project(this.camera)));
      if (projected.min.z < -1 || projected.max.z > 1 || projected.max.x < -1 || projected.min.x > 1 || projected.max.y < -1 || projected.min.y > 1) return;
      const rect = {
        x: (projected.min.x + 1) * halfW, y: (1 - projected.max.y) * halfH,
        width: (projected.max.x - projected.min.x) * halfW,
        height: (projected.max.y - projected.min.y) * halfH,
      };
      if (Math.max(rect.width,rect.height) < 68) return;
      equipmentRects.set(key, rect);
      occupied.push(rect);
    };
    if (this.display.style !== "centerline") {
      for (const [id, box] of this.pumpDetails) reserve(id, this.boxCorners(box));
      for (const [id, corners] of this.inlineDetails) reserve(id, corners.map(p => p.clone()));
    }
    if (this.edgeGeoms.size <= 100) {
      for (const g of this.edgeGeoms.values()) {
        const a = g.a.clone().project(this.camera), b = g.b.clone().project(this.camera);
        if (Math.abs(a.z) > 1 || Math.abs(b.z) > 1) continue;
        const dx = (b.x - a.x) * halfW, dy = (a.y - b.y) * halfH;
        const count = Math.min(64, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 12)));
        const radius = g.edge.kind.kind === "pipe" ? 4 : 13;
        for (let i = 0; i <= count; i++) {
          occupied.push({ x: (a.x + 1) * halfW + dx * i / count - radius,
            y: (1 - a.y) * halfH + dy * i / count - radius, width: 2 * radius, height: 2 * radius });
        }
      }
    }

    // Suppress secondary node numbers around dense fittings. Screen-space
    // spacing makes the numbers reappear as the user zooms in.
    const nodeAnchors: { x: number; y: number }[] = [];
    for (const entry of ordered) {
      const highlighted = interactionRank(entry) > 0;
      const visible = (!dense || highlighted || placed.length < budget) && !this.hiddenKey(entry.key) && (!this.section || this.section.contains(entry.anchor))
        && (entry.category !== "support" || taggedNodes.has(entry.key))
        && !(entry.category === "node" && (entry.key === stationKey || taggedNodes.has(entry.key)))
        && (!this.isolated || this.isolated.has(entry.key));
      if (entry.leader) entry.leader.hidden = true;
      let placement: LabelRect | undefined;
      if (visible) {
        this.projVec.copy(entry.anchor).project(this.camera);
        const { x, y, z } = this.projVec;
        const onScreen = Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1;
        if (onScreen && (entry.showByDefault || highlighted)) {
          entry.width ||= entry.el.offsetWidth;
          entry.height ||= entry.el.offsetHeight;
          const sx = (x + 1) * halfW;
          const sy = (1 - y) * halfH;
          const { width, height } = entry;
          const xCenter = sx - width / 2;
          const yCenter = sy - height / 2;
          const candidates = entry.leader ? [] : [[xCenter, sy - height - 6], [sx + 10, yCenter], [sx - width - 10, yCenter],
            [sx + 9, sy - height - 7], [sx - width - 9, sy - height - 7], [xCenter, sy + 11]];
          if (entry.leader) {
            const body = equipmentRects.get(entry.key);
            if (body && entry.category === "equipment") {
              const sides = [
                [body.x - width - 10, yCenter], [body.x + body.width + 10, yCenter],
                [xCenter, body.y - height - 10], [xCenter, body.y + body.height + 10],
              ];
              const distance = ([x, y]: number[]) => Math.hypot(x - xCenter, y - yCenter);
              candidates.push(...sides.sort((a,b) => distance(a) - distance(b)));
            }
            const sign = entry.category === "support" || entry.category === "equipment" && sy > halfH ? 1 : -1;
            for (const offset of [36, 54, 78]) {
              for (const dir of [sign,-sign]) {
                const y = yCenter + dir * offset;
                candidates.push([sx+22,y],[sx-width-22,y],[xCenter,y]);
              }
            }
          }
          if (highlighted || entry.priority === 3) candidates.push([xCenter, sy + 6]);
          if (highlighted) candidates.push([xCenter, sy - 2 * height - 10], [xCenter, sy + height + 12]);
          // Prefer a clear leader over a label that masks a fitting.
          const overlaps = (left: number, top: number, rect: LabelRect) =>
            left < rect.x + rect.width + margin && left + width + margin > rect.x &&
            top < rect.y + rect.height + margin && top + height + margin > rect.y;
          const clear = candidates.filter(([x,y]) => !occupied.some(rect => overlaps(x,y,rect)));
          const secondary = entry.category === "node" && entry.priority < 3 && !highlighted;
          const crowded = secondary && nodeAnchors.some(p => Math.hypot(p.x - sx, p.y - sy) < 32);
          const options = crowded ? [] : secondary ? clear : [...clear, ...candidates];
          for (const [left, top] of options) {
            if (left < margin || left + width > this.viewWidth - margin ||
                top < margin || top + height > this.viewHeight - margin) continue;
            const intersects = placed.some(rect => overlaps(left,top,rect));
            if (intersects) continue;
            placement = { x: left, y: top, width, height };
            if (entry.leader) {
              const dx = Math.min(left+width,Math.max(left,sx)) - sx;
              const dy = Math.min(top+height,Math.max(top,sy)) - sy;
              entry.leader.style.width = `${Math.hypot(dx,dy)}px`;
              entry.leader.style.transform = `translate(${sx}px,${sy}px) rotate(${Math.atan2(dy,dx)}rad)`;
              entry.leader.hidden = false;
            }
            if (entry.category === "node") nodeAnchors.push({ x: sx, y: sy });
            placed.push(placement);
            break;
          }
        }
      }
      const visibility = placement ? "visible" : "hidden";
      if (entry.el.style.visibility !== visibility) entry.el.style.visibility = visibility;
      entry.el.classList.toggle("highlighted", highlighted);
      if (placement) entry.el.style.transform = `translate3d(${placement.x.toFixed(1)}px, ${placement.y.toFixed(1)}px, 0)`;
    }
  }

  // ---------------------------------------------------------------------------
  // Axis triad (click an axis to look along it)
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
    this.cubeScale = radius * 0.56;

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = this.display.drafting ? "#101b26bb" : "rgba(255, 255, 255, 0.78)";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(100, 116, 139, 0.3)";
    ctx.stroke();

    this.gizmoMat3.setFromMatrix4(this.camera.matrixWorldInverse);
    const colors=["#b8534b","#248669","#286da0"];
    ctx.font="bold 11px system-ui";
    ctx.textAlign="center";
    ctx.textBaseline="middle";
    for(let i=0;i<3;i++) {
      const normal=this.gizmoMat3.elements[3*i+2];
      if(Math.abs(normal)<0.01) continue;
      const side=Math.sign(normal);
      const project=(u:number,v:number)=>{
        const p=new THREE.Vector3().setComponent(i,side).setComponent((i+1)%3,u).setComponent((i+2)%3,v)
          .applyMatrix3(this.gizmoMat3);
        return [cx+p.x*this.cubeScale,cy-p.y*this.cubeScale] as const;
      };
      ctx.beginPath();
      ctx.moveTo(...project(-1,-1));
      ctx.lineTo(...project(1,-1));
      ctx.lineTo(...project(1,1));
      ctx.lineTo(...project(-1,1));
      ctx.closePath();
      ctx.fillStyle=colors[i];
      ctx.fill();
      ctx.strokeStyle="#c5deec";
      ctx.stroke();
      if(Math.abs(normal)>0.34) {
        ctx.fillStyle="white";
        ctx.fillText((side<0?"−":"")+"XYZ"[i],...project(0,0));
      }
    }
    ctx.restore();
  }

  private handleGizmoClick(ev: MouseEvent): void {
    const rect = this.gizmoCanvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const inverse=this.gizmoMat3.clone().transpose();
    const start=new THREE.Vector3((x-rect.width/2)/this.cubeScale,(rect.height/2-y)/this.cubeScale,4).applyMatrix3(inverse);
    const ray=new THREE.Ray(start,new THREE.Vector3(0,0,-1).applyMatrix3(inverse));
    const point=ray.intersectBox(new THREE.Box3(new THREE.Vector3(-1,-1,-1),new THREE.Vector3(1,1,1)),new THREE.Vector3());
    if(!point) { this.applyCameraPreset("iso",true); return; }
    // Corners and edges snap to equal-axis directions. The centre selects a face.
    const dir=new THREE.Vector3().fromArray(point.toArray().map(v=>Math.abs(v)>0.68 ? Math.sign(v) : 0)).normalize();
    this.framingPreset=null;
    if (Math.abs(dir.z) > 0.99) dir.set(0, -0.0015 * Math.sign(dir.z), dir.z).normalize();
    this.viewAlong(dir, true);
  }

  // ---------------------------------------------------------------------------
  // Picking, Tooltip & Selection Card
  // ---------------------------------------------------------------------------

  private raycastPointer(ev: MouseEvent): SelectionTarget {
    return this.pointerHit(ev)?.target ?? null;
  }

  private pointerHit(ev: MouseEvent, filter?: "edge"|"obstacle") {
    if (this.pickPrims.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const fraction = (ev.clientX - rect.left) / rect.width;
    this.pointerNdc.x = (this.splitLabels ? 2*fraction - (fraction < .5 ? 0 : 1) : fraction) * 2 - 1;
    this.pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    return this.pickAt(this.pointerNdc, this.camera, filter);
  }

  private pickAt(ndc: THREE.Vector2, camera: THREE.Camera, filter?: "edge"|"obstacle") {
    this.raycaster.setFromCamera(ndc, camera);
    const ray = this.raycaster.ray;
    const onRay = new THREE.Vector3();
    const local = new THREE.Ray();
    const hit = new THREE.Vector3();
    let best: { t: number; target: Exclude<SelectionTarget, null> } | null = null;
    let bestObstacle: { t: number; target: Exclude<SelectionTarget, null> } | null = null;
    const solid = this.display.style !== "centerline";
    for (const prim of this.pickPrims) {
      if (filter && prim.target.kind !== filter) continue;
      if (this.hiddenKey(targetKey(prim.target))) continue;
      if (!this.display.obstacles && prim.target.kind === "obstacle") continue;
      if (!this.display.supports && prim.target.kind === "node" && prim.kind === "obb") continue;
      let t = Infinity;
      if (prim.kind === "seg") {
        // Single-line view: a fixed screen-space pick tolerance around the centreline.
        const r = solid ? prim.r : Math.max(prim.r, this.boundsDiag * 0.004);
        if (ray.distanceSqToSegment(prim.a, prim.b, onRay) <= r * r) t = onRay.distanceTo(ray.origin) - r * 0.5;
      } else if (prim.kind === "shell") {
        if (solid && ray.intersectsBox(prim.box)) t = attachmentDistance(ray, prim.points);
      } else if (prim.kind === "sphere") {
        if (ray.intersectSphere(new THREE.Sphere(prim.c, prim.r), hit)) t = hit.distanceTo(ray.origin);
      } else {
        local.copy(ray).applyMatrix4(prim.inv);
        if (local.intersectBox(prim.box, hit)) {
          hit.applyMatrix4(this.tmpInverse(prim.inv));
          t = hit.distanceTo(ray.origin);
        }
      }
      if (!Number.isFinite(t)) continue;
      if (this.section && !this.section.contains(ray.at(Math.max(0,t), hit))) continue;
      if (prim.target.kind === "obstacle") {
        if (!bestObstacle || t < bestObstacle.t) bestObstacle = { t, target: prim.target };
      } else if (!best || t < best.t) {
        best = { t, target: prim.target };
      }
    }
    const result = best ?? bestObstacle;
    return result && { target: result.target, point: ray.at(result.t, hit) };
  }

  private readonly tmpMat4 = new THREE.Matrix4();
  private tmpInverse(m: THREE.Matrix4): THREE.Matrix4 {
    return this.tmpMat4.copy(m).invert();
  }

  private handlePointerDown(ev: PointerEvent): void {
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
    this.pointerDownButton = ev.button;
    this.isPointerDragging = false;
  }

  private handlePointerMove(ev: PointerEvent): void {
    if (ev.buttons !== 0) {
      const dist = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
      if (dist > 4) {
        this.isPointerDragging = true;
        this.handlePointerLeave();
      }
      return;
    }
    if (this.measure.active) {
      if (this.hoveredKey !== null) this.handlePointerLeave();
      const node = this.measure.nearest(ev, this.camera);
      this.renderer.domElement.style.cursor = node === undefined ? "crosshair" : "pointer";
      if (node === undefined) this.hideTooltip();
      else this.showTargetTooltip(ev, { kind: "node", id: node });
      return;
    }
    const picker = this.wavePicker;
    if (picker) {
      if (this.hoveredKey !== null) this.handlePointerLeave();
      this.hideTooltip();
      picker.point(ev,this.camera,false,v=>!this.section || this.section.contains(v));
      return;
    }
    const picked = this.pointerHit(ev, this.move.snapFilter);
    const hit = picked?.target ?? null;
    this.move.hoverSnapTarget(hit, picked?.point);
    const key = targetKey(hit);
    this.renderer.domElement.style.cursor = hit ? "pointer" : "grab";
    if (this.hoveredKey !== key) {
      const previous = this.hoveredKey;
      this.hoveredKey = key;
      this.recolorAll([previous,key].filter((k): k is string=>k!==null));
      this.labelsDirty = true;
    }
    if (hit && key !== targetKey(this.selection)) this.showTargetTooltip(ev, hit);
    else this.hideTooltip();
  }

  private handlePointerUp(ev: PointerEvent): void {
    const dist = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
    const wasClick = this.pointerDownButton === 0 && !this.isPointerDragging && dist <= 5;
    this.pointerDownButton = -1;
    this.isPointerDragging = false;
    if (!wasClick) return;
    this.hideTooltip();
    if (this.measure.active) {
      const id = this.measure.nearest(ev, this.camera);
      if (id !== undefined) this.measure.pick(id);
      return;
    }
    const picker = this.wavePicker;
    if (picker) {
      picker.point(ev,this.camera,true,v=>!this.section || this.section.contains(v));
      return;
    }
    const filter = this.move.snapFilter;
    if (filter) {
      const picked = this.pointerHit(ev, filter);
      this.move.pickSnapTarget(picked?.target ?? null, picked?.point);
      return;
    }
    this.callbacks.onSelect(this.raycastPointer(ev), ev.ctrlKey || ev.metaKey);
  }

  private handlePointerLeave(): void {
    this.move.hoverSnapTarget(null);
    this.wavePicker?.leave();
    if (this.hoveredKey !== null) {
      const previous = this.hoveredKey;
      this.hoveredKey = null;
      this.recolorAll([previous]);
      this.labelsDirty = true;
    }
    this.hideTooltip();
    this.renderer.domElement.style.cursor = "grab";
  }

  /** Title and data rows describing a node, element or obstacle. */
  private describeTarget(target: Exclude<SelectionTarget, null>, detailed: boolean): { title: string; subtitle: string; rows: [string, string][] } | null {
    if (!this.lookup || !this.bundle) return null;
    const rows: [string, string][] = [];
    const len = (m: number) => this.lengthFormatter(m);
    const dia = (m: number) => this.diameterFormatter(m);
    if (target.kind === "edge") {
      const edge = this.lookup.edges.get(target.id);
      if (!edge) return null;
      const g = this.edgeGeoms.get(edge.id);
      const hEdge = this.resultsAvailable ? this.lookup.hydEdges.get(edge.id) : undefined;
      const sEdge = this.resultsAvailable ? this.lookup.stress.get(edge.id) : undefined;
      const pump = this.resultsAvailable ? this.lookup.pumps.get(edge.id) : undefined;
      const style = this.valveStyles.get(edge.id);
      const spec=this.catalog?.valves.find(v=>v.edge===edge.id);
      const line=this.catalog?.lines.find(l=>l.edge===edge.id);
      if(line) rows.push(["System / Line",line.system+" / "+line.line]);
      if(spec) {
        rows.push(["Spec",this.catalog!.spec+" · "+spec.pressureClass],["Source",this.catalog!.source+" · "+this.catalog!.revision],
          ["Face to face",len(spec.faceM)+(spec.native?" · built-in":" · declared")],["Assembly",spec.actuator+" · "+spec.connection+" · schematic"]);
        if(spec.handwheel) {
          const w=spec.handwheel;
          rows.push(["Wheel Ø / height",len(w.odM)+" / "+len(w.heightM)],["Rim Ø / roll",len(w.rimM)+" / "+(w.rollDeg ?? 0)+"°"]);
        }
      } else if(edge.kind.kind==="valve") rows.push(["Geometry","Schematic"]);
      const imported = this.importedReducers.get(edge.id);
      if (imported) rows.push(["CII reducer", (imported.eccentric ? "Eccentric" : "Concentric") + (imported.first ? " · inlet half" : " · outlet half")]);
      const reducer=this.catalog?.reducers.find(v=>v.edge===edge.id);
      if(reducer) rows.push(["Reducer OD",len(reducer.inletOdM)+" → "+len(reducer.outletOdM)],["Source",this.catalog!.source+" · "+this.catalog!.revision]);
      const family=style!=="rigid" && fittingFamily(edge);
      const kindLabel = reducer ? reducer.family+" reducer" : spec ? spec.family+" valve" : family ? family+" valve · fitting" : edge.kind.kind === "valve" && style ? VALVE_STYLE_LABEL[style]
        : edge.kind.kind === "pump" ? "Centrifugal pump"
        : g?.arc || this.pendingElbows.get(edge.to)?.edgeIn.id === edge.id || this.pendingElbows.get(edge.from)?.edgeOut.id === edge.id ? "Pipe with bend" : "Pipe";
      const title = `${edge.name ?? `Element ${edge.id}`}`;
      const subtitle = `${kindLabel} · ${edge.from} → ${edge.to}`;
      if (g) rows.push(["Length", len(g.len)]);
      const mat = this.bundle.network.materials[edge.material];
      rows.push(["Size", `DN${edge.kind.dn} Sch ${edge.kind.schedule}`]);
      if (g) rows.push([g.wall === undefined ? "OD" : "OD × wall", `${dia(g.od)}${g.wall !== undefined ? ` × ${dia(g.wall)}` : ""} ${this.diameterUnit}`]);
      if (detailed) rows.push(["Material", mat?.name ?? edge.material]);
      if (g && g.insulation > 0) rows.push(["Insulation", `${dia(g.insulation)} ${this.diameterUnit}`]);
      if (edge.kind.kind === "pipe") {
        const r = edge.kind.bendRadiusM ?? g?.section?.bendArc?.radiusM;
        const joints=this.bundle.network.stressData?.miterBends?.[edge.id]?.joints;
        if(joints) rows.push(["Miter joints",String(joints)+(this.pendingElbows.get(edge.to)?.miter?"":" · schematic fallback")]);
        if (r) rows.push(["Bend radius", `${len(r)}${g ? ` (${(r / g.od).toFixed(2)} D)` : ""}`]);
      }
      if (edge.kind.kind === "valve") {
        const c = edge.kind.control;
        if (style === "rigid") rows.push(["Rigid mass", `${(g?.section?.rigidMassKg ?? 0).toFixed(1)} kg`]);
        else rows.push(["Position", edge.kind.open === false ? "Closed" : "Open"]);
        if (c) {
          if (c.flowCoeff) rows.push(["Rated", "cv" in c.flowCoeff ? `Cv ${c.flowCoeff.cv}` : `Kv ${c.flowCoeff.kv}`]);
          if (c.opening !== undefined && c.type === "throttle") rows.push(["Opening", `${c.opening * 100} %`]);
          if (c.setpointPa !== undefined) rows.push(["Set pressure", this.pressureFormatter(c.setpointPa)]);
          if (c.setpointM3S !== undefined) rows.push(["Set flow", `${(c.setpointM3S * 3600).toFixed(1)} m³/h`]);
        }
        if (hEdge?.valve) rows.push(["Status", hEdge.valve.status]);
        if (hEdge && detailed && style !== "rigid") {
          for (const id of [edge.from, edge.to]) {
            const node = this.lookup.hydNodes.get(id);
            if (node) rows.push(["P · Node " + id, this.pressureFormatter(node.pressurePa)]);
          }
        }
      }
      if (edge.strainer) {
        const s = edge.strainer;
        const [a,b] = s.flow === "forward" ? [edge.from,edge.to] : [edge.to,edge.from];
        rows.push(["Strainer layout", `${s.kind === "y" ? "Y" : "Basket"} · N${a} → N${b}`]);
        rows.push(["Extraction", `${s.pullMm} mm`]);
      }
      if (edge.kind.kind === "pump") {
        const check = this.resultsAvailable ? this.bundle.evaluation.stress.pumpChecks?.find(c => c.edgeId === edge.id) : undefined;
        if (detailed && g && check && pumpFrame(check,g.a,g.b)) {
          rows.push(["Shaft", check.shaftInferred ? "Inferred" : "Declared"]);
          rows.push(["Centre", check.centerInferred ? "Inferred" : "Declared"]);
          for (const n of check.nozzles ?? []) rows.push([n.name, n.face ?? "—"]);
        }
        if (edge.pumpDrawing) rows.push(["Casing", this.splitCases.has(edge.id)
          ? "Double suction · schematic" : "Generic · review split casing"]);
        else if (detailed) rows.push(["Casing", "Schematic"]);
        rows.push(["Nozzles", `DN${edge.kind.suctionDn ?? edge.kind.dn} → DN${edge.kind.dischargeDn ?? edge.kind.dn}`]);
        if (detailed) rows.push(["Design point", `${(edge.kind.curve.designFlowM3S * 3600).toFixed(1)} m³/h @ ${edge.kind.curve.designHeadM.toFixed(1)} m`]);
      }
      if (hEdge) {
        const fixedNoNegZero = (v: number, d: number) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d);
        rows.push(["Q / v", `${fixedNoNegZero(hEdge.flowM3S * 3600, 1)} m³/h · ${fixedNoNegZero(hEdge.velocityMS, 2)} m/s`]);
        if (detailed) {
          const head = (n?: number) => n == null ? "—" : fixedNoNegZero(n, 3) + " m";
          rows.push(["ΔH ref", head(hEdge.headLossM)]);
          if (edge.kind.kind === "pipe") rows.push(["Pipe loss", head(this.lookup.pipeLoss(edge.id))]);
        }
      }
      if (sEdge) {
        rows.push(["Envelope SL / SE", `${sEdge.slMpa?.toFixed(1) ?? "—"} / ${sEdge.seMpa?.toFixed(1) ?? "—"} MPa`]);
        if (detailed) rows.push(["k / SIF in·out", `${sEdge.flexibilityFactorK.toFixed(2)} / ${sEdge.sifInPlane.toFixed(2)}·${sEdge.sifOutPlane.toFixed(2)}`]);
        const ratio = this.caseRatios ? this.caseRatios.get(edge.id) : sEdge.governingRatio;
        rows.push([this.caseRatios ? "Ratio (case)" : "Ratio (governing)", ratio === undefined ? "—" : `${(ratio * 100).toFixed(1)} %`]);
      }
      if (pump) {
        rows.push([
          "Pump NPSH",
          pump.npshRequiredM === undefined
            ? `${pump.npshAvailableM.toFixed(2)} m available`
            : `${pump.npshAvailableM.toFixed(2)} / ${pump.npshRequiredM.toFixed(2)} m${pump.marginM === undefined ? "" : ` (margin ${pump.marginM.toFixed(2)} m)`}`,
        ]);
      }
      if (this.resultsAvailable && this.lookup.collidingEdgeIds.has(edge.id)) rows.push(["Clearance", "COLLISION"]);
      return { title, subtitle, rows };
    }
    if (target.kind === "node") {
      const node = this.lookup.nodes.get(target.id);
      if (!node) return null;
      const hNode = this.resultsAvailable ? this.lookup.hydNodes.get(node.id) : undefined;
      const rx = this.resultsAvailable ? this.reactionForces.get(node.id) : undefined;
      const title = `Node ${node.id}${node.name ? ` · ${node.name}` : ""}`;
      const inc = this.bundle.network.edges.filter((e) => e.from === node.id || e.to === node.id);
      const branch = this.bundle.network.stressData?.branches?.[String(node.id)];
      const joint = this.bundle.network.stressData?.joints?.[String(node.id)];
      const fitting = this.pendingElbows.has(node.id) ? "Bend"
        : branch ? `Branch: ${BRANCH_LABELS[branch] ?? branch}` : inc.length >= 3 ? "Branch (type not declared)" : joint ? `Joint: ${joint}` : inc.length === 1 ? "End" : "Point";
      const support = SUPPORT_SYMBOLS.find((s) => s.kind === node.support.kind)?.label ?? "Free";
      // Two pipes of different size meeting in line: the solver takes a concentric reducer there
      // (ASME B31J-2017 Table 1-1, 3.1), so the card says so.
      const sizes = inc.map((e) => (e.kind.kind === "pipe" ? e.kind.dn : undefined));
      const reducer = inc.length === 2 && sizes.every((dn) => dn !== undefined) && sizes[0] !== sizes[1]
        ? `Reducer DN${Math.max(sizes[0]!, sizes[1]!)} × DN${Math.min(sizes[0]!, sizes[1]!)}` : "";
      const subtitle = `${reducer ? `${fitting === "Point" ? "" : `${fitting} + `}${reducer}` : fitting} · ${support}`;
      const point = this.reportPoint?.nodeId === node.id ? this.reportPoint : undefined;
      const coordinates = (p: Vec3) => p.map(len).join(", ").replace(/ (m|ft),/g, ",");
      rows.push([point?.bendPoint ? "Vertex X, Y, Z" : "X, Y, Z", coordinates(node.position)]);
      if (point && this.activeCase) {
        if (point.bendPoint) rows.push([`Bend ${point.bendPoint} · X, Y, Z`, coordinates(point.positionM)]);
        const lc = this.activeCase;
        rows.push([`${lc.name} DX, DY, DZ${lc.verified === false ? " · unverified" : ""}`, this.displacementFormatter(point.disp.translationM)]);
      }
      if (inc.some(e=>e.kind.kind==="pump") && ["anchor","rest"].includes(node.support.kind))
        rows.push(["Restraint","Pump boundary · analytical"]);
      if (node.hydraulic.kind !== "junction") rows.push(["Hydraulic", node.hydraulic.kind]);
      if (this.catalog?.equipmentMeshes?.length) {
        const face=layoutEquipment(this.bundle.network).get(node.id);
        const shell=face && this.catalog.equipmentMeshes.find(a=>a.tag===equipmentKey(face.tag));
        if (shell) rows.push(["GLB · visual only",shell.tag+" · "+shell.source+" · "+shell.revision],
          ["Datum","N"+shell.nodeId+" / "+shell.nozzle+" · "+shell.rotationDeg+"°"]);
      }
      const item=this.catalog?.accessories.find(a=>a.node===node.id);
      if(item) rows.push(["Accessory",accessoryLabel(item)],["Source",this.catalog!.source+" · "+this.catalog!.revision],
        [item.family==="pipeShoe" ? "Base B / H" : item.family==="splitClamp" || item.family==="fourBoltClamp" ? "Box W / H" : "Ø / span",len(item.diameterM)+" / "+len(item.heightM)+(item.template ? item.template.modified ? " · edited" : " · dimensioned" : " · schematic")]);
      if(item?.template) rows.push(["Part",[item.template.maker,item.template.model,item.template.revision].filter(Boolean).join(" · ")]);
      if (hNode) rows.push(["Head / P", `${hNode.totalHeadM.toFixed(2)} m · ${this.pressureFormatter(hNode.pressurePa)}`]);
      if (rx && this.activeCase) {
        const lc = this.activeCase;
        rows.push([`${lc.name} ${lc.type} |F|${lc.verified === false ? " · unverified" : ""}`, this.forceFormatter(Math.hypot(...rx))]);
      }
      const loads = formatLoadComponents(node.externalLoadKn);
      if (loads.length && detailed) rows.push(["Load", loads.join(" · ")]);
      return { title, subtitle, rows };
    }
    const obs = this.lookup.obstacles.get(target.id);
    if (!obs) return null;
    rows.push(["X range", `${obs.min[0].toFixed(2)} .. ${obs.max[0].toFixed(2)} m`]);
    rows.push(["Y range", `${obs.min[1].toFixed(2)} .. ${obs.max[1].toFixed(2)} m`]);
    rows.push(["Z range", `${obs.min[2].toFixed(2)} .. ${obs.max[2].toFixed(2)} m`]);
    rows.push(["Margin", `${(obs.marginM ?? 0).toFixed(2)} m`]);
    if (this.resultsAvailable && this.lookup.collidingObstacleIds.has(obs.id)) rows.push(["Status", "COLLISION"]);
    return { title: obs.id, subtitle: obs.name, rows };
  }

  private showTargetTooltip(ev: PointerEvent, target: Exclude<SelectionTarget, null>): void {
    const d = this.describeTarget(target, false);
    if (!d) return;
    const rect = this.stage.getBoundingClientRect();
    const x = Math.min(Math.max(12, ev.clientX - rect.left + 14), Math.max(12, rect.width - 280));
    const y = Math.min(Math.max(12, ev.clientY - rect.top + 14), Math.max(12, rect.height - 170));
    this.tooltip.style.left = `${x}px`;
    this.tooltip.style.top = `${y}px`;
    this.tooltip.innerHTML =
      `<div class="tt-title">${escapeHtml(d.title)}<span class="tt-sub">${escapeHtml(d.subtitle)}</span></div>` +
      d.rows.map(([k, v]) => `<div class="tt-row"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join("");
    this.tooltip.hidden = false;
  }

  private hideTooltip(): void {
    this.tooltip.hidden = true;
  }

  /** Pinned card with the data of the selected node or element. */
  private renderSelectionCard(): void {
    const card = this.selectionCard;
    const d = this.selection ? this.describeTarget(this.selection, true) : null;
    if (!d) {
      card.hidden = true;
      card.textContent = "";
      this.labelsDirty = true;
      return;
    }
    card.innerHTML =
      `<div class="sel-head"><div><div class="sel-title">${escapeHtml(d.title)}</div><div class="sel-sub">${escapeHtml(d.subtitle)}</div></div>` +
      `<div class="sel-actions"><button type="button" class="sel-zoom" title="Zoom to selection (F)">Zoom</button>` +
      `<button type="button" class="sel-close" aria-label="Clear selection" title="Clear selection (Esc)">×</button></div></div>` +
      d.rows.map(([k, v]) => `<div class="tt-row" data-info="${/^(Length|Size|OD|Material|Shaft|Centre|Suction|Discharge|Casing|Nozzles|X, Y, Z|Vertex X, Y, Z|Support|Wall|Insulation|Hydraulic|Rigid mass|Branch|Joint|Bend radius|Design point|Position|Rated|Opening|Set |[XYZ] range|Margin)/.test(k) ? "geometry" : "results"}"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join("");
    card.querySelector(".sel-close")?.addEventListener("click", () => this.callbacks.onSelect(null));
    card.querySelector(".sel-zoom")?.addEventListener("click", () => this.zoomToSelection());
    card.hidden = false;
    this.labelsDirty = true;
  }

  // ---------------------------------------------------------------------------
  // Animation Loop
  // ---------------------------------------------------------------------------

  private animate(): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this.animate());

    const now = performance.now();
    this.playback?.update(now, this.hiddenEdges, this.isolated);
    if (this.cameraAnim) {
      this.labelsDirty = true;
      const elapsed = now - this.cameraAnim.startTime;
      const t = Math.min(1, elapsed / this.cameraAnim.durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      this.camera.zoom = THREE.MathUtils.lerp(this.cameraAnim.fromZoom, this.cameraAnim.toZoom, ease);
      this.camera.updateProjectionMatrix();
      this.camera.position.lerpVectors(this.cameraAnim.fromPos, this.cameraAnim.toPos, ease);
      this.controls.target.lerpVectors(this.cameraAnim.fromTarget, this.cameraAnim.toTarget, ease);
      if (t >= 1) this.cameraAnim = null;
    }

    for (const { base, target, attr, start } of this.deformAnim) {
      const f = 0.5 - 0.5 * Math.cos(((now - start) / DEFORM_PERIOD_MS) * 2 * Math.PI);
      const out = attr.array as Float32Array;
      for (let i = 0; i < out.length; i++) out[i] = base[i] + f * (target[i] - base[i]);
      attr.needsUpdate = true;
    }

    if (this.walk) {
      const pose=this.walk.update(now);
      if (pose) {
        this.camera.position.set(...pose.eye);
        this.controls.target.set(...pose.target);
        this.camera.lookAt(this.controls.target);
        this.controlsChanged=this.labelsDirty=true;
      }
    } else this.controls.update();
    this.syncOverviewLines();
    if (this.flowArrowsGroup.visible) this.arrows?.orient(this.camera,this.viewHeight,this.isolated);
    // Controls can emit change between frames. Start the grace period at
    // presentation so even a slow GPU displays the first frame without AO.
    // OrbitControls filters out rounding drift in position and rotation.
    const changed = this.controlsChanged || !this.previousProjection.equals(this.camera.projectionMatrix);
    this.controlsChanged = false;
    this.previousProjection.copy(this.camera.projectionMatrix);
    if (changed) this.navigationUntil = performance.now() + 180;
    // Draw the settled scene once for this exact modal. Resize and review
    // changes mark the labels dirty. A closed or replaced dialog cannot reuse
    // the frame, even if the incoming project uses the same node numbers.
    const settled = !changed && !this.labelsDirty &&
      !this.cameraAnim && now >= this.navigationUntil && !this.onFrameSample &&
      !this.walk && !this.playback && !this.deformAnim.length && !this.splitLabels &&
      !this.projectionSheet && !this.move.active && !this.measure.active;
    const doc = this.stage.ownerDocument;
    const importing = settled && this.pointerDownButton < 0 && !this.deformPoints && !this.activeNozzle &&
      !this.structure && !this.accessDraft && !this.envelopeLayer && !this.dimension
      ? doc.getElementById("import-solve") : null;
    const element = importing ?? (settled && this.groupedRuns.size >= 32 ? doc.getElementById("group-transform") : null);
    const dialog = element instanceof HTMLDialogElement && element.open && element.matches(":modal") ? element : null;
    const retained = dialog && this.settledDialog === dialog;
    if (retained && !importing) return; // The group dialog previews a separate SVG.
    // Only skip the old WebGL scene during import. Keep RAF, controls and
    // overlays live and refresh at least once per second on longer imports.
    if (!retained || now >= this.nextImportDraw) {
      this.renderFrame(true);
      this.settledDialog = dialog;
      if (importing) this.nextImportDraw = now + 1000;
    }
    this.renderAxisGizmo();
    this.measure.draw(this.camera, this.labelsDirty);
    this.drawPressureLabels();
    if (this.labelsDirty && now >= this.nextLabelLayout) {
      this.move.draw();
      this.updateDrawingInfo();
      if (!this.splitLabels) this.updateLabelsProjection();
      this.reviewOverlay.draw(this.camera, this.bundle?.network.nodes ?? [], this.pendingElbows, (id,p) =>
        !this.hiddenNodes.has(id) && (!this.section || this.section.contains(p))
        && (!this.isolated || this.isolated.has("node:" + id)),
        (equipment,id) => this.display.style === "centerline" || this.hiddenEdges.has(equipment)
          ? undefined : this.jointFaces.get(equipment+":"+id)?.point);
      this.labelsDirty = false;
      this.nextLabelLayout = now + 40;
    }
    this.onFrameSample?.(now, changed);
  }
}

/** A sub-range [t0, t1] of a curve (used to split an elbow between its two elements). */
class CircularArcCurve3DPart extends THREE.Curve<THREE.Vector3> {
  constructor(private readonly base: THREE.Curve<THREE.Vector3>, private readonly t0: number, private readonly t1: number) {
    super();
  }

  public override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    return this.base.getPoint(this.t0 + (this.t1 - this.t0) * t, optionalTarget);
  }

  public override getTangent(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    return this.base.getTangent(this.t0 + (this.t1 - this.t0) * t, optionalTarget);
  }
}

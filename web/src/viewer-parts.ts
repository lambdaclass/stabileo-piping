import type { JointProfile } from "./flange-profile.ts";
/**
 * Geometry building blocks for the piping viewer: a vertex-coloured mesh batch (one draw call per
 * finish instead of one per part), primitive helpers in a component's local frame, and the visual
 * proportions of fittings.
 *
 * Proportions: the model gives each element its outside diameter (and, for imported models, wall,
 * insulation, bend radius, rigid mass, branch and joint types). It does not give flange ratings,
 * valve face-to-face lengths or pump frame sizes, so those are drawn with proportions fitted to
 * typical ASME B16.5 Class 150 weld-neck flanges, B16.10 valves and B16.9 fittings. They are
 * drawing proportions only, never analysis data.
 */
import * as THREE from "three";

/** Colour of a batched part: a fixed finish, or the element's colour-mapped colour. */
export type PartColor =
  | { kind: "fixed"; hex: number }
  /** `pipe` = line pipe of the element; `body` = the component body (valve, rigid, pump casing). */
  | { kind: "edge"; edgeId: number; role: "pipe" | "body"; modelHex: number };

interface PartRange {
  start: number;
  count: number;
  color: PartColor;
  targetKey: string | null;
}

/** Accumulates transformed indexed geometries into one vertex-coloured mesh. */
export class MeshBatch {
  private positions: number[] = [];
  private normals: number[] = [];
  private indices: number[] = [];
  /** Per-vertex finish as [roughness scale − 1, metalness scale − 1]; allocated on first use. */
  private surfaces: number[] | null = null;
  private ranges: PartRange[] = [];
  private byKey = new Map<string,PartRange[]>();
  private vertexCount = 0;
  private colorAttr: THREE.BufferAttribute | null = null;
  public mesh: THREE.Mesh | null = null;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpN = new THREE.Vector3();
  private readonly normalMat = new THREE.Matrix3();

  readonly material: THREE.Material;

  constructor(material: THREE.Material) {
    this.material = material;
  }

  public get isEmpty(): boolean {
    return this.vertexCount === 0;
  }

  /** Adds `geo` (disposed afterwards) transformed by `matrix`. */
  public add(geo: THREE.BufferGeometry, matrix: THREE.Matrix4 | null, color: PartColor, targetKey: string | null,
    surface?: readonly [number, number]): void {
    const pos = geo.getAttribute("position");
    let nrm = geo.getAttribute("normal");
    if (!nrm) {
      geo.computeVertexNormals();
      nrm = geo.getAttribute("normal");
    }
    if (matrix) this.normalMat.getNormalMatrix(matrix);
    const base = this.vertexCount;
    for (let i = 0; i < pos.count; i++) {
      this.tmpV.fromBufferAttribute(pos, i);
      this.tmpN.fromBufferAttribute(nrm, i);
      if (matrix) {
        this.tmpV.applyMatrix4(matrix);
        this.tmpN.applyMatrix3(this.normalMat).normalize();
      }
      this.positions.push(this.tmpV.x, this.tmpV.y, this.tmpV.z);
      this.normals.push(this.tmpN.x, this.tmpN.y, this.tmpN.z);
    }
    const index = geo.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) this.indices.push(base + index.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) this.indices.push(base + i);
    }
    if (surface && (surface[0] !== 1 || surface[1] !== 1)) {
      this.surfaces ??= [];
      // Parts added before the first finished one are neutral.
      while (this.surfaces.length < base * 2) this.surfaces.push(0);
      for (let i = 0; i < pos.count; i++) this.surfaces.push(surface[0] - 1, surface[1] - 1);
    }
    this.vertexCount += pos.count;
    const last = this.ranges[this.ranges.length - 1];
    if (last && last.targetKey === targetKey && sameColor(last.color, color) && last.start + last.count === base) {
      last.count += pos.count;
    } else {
      const range = {start:base, count:pos.count, color, targetKey};
      this.ranges.push(range);
      if (targetKey) {
        if (!this.byKey.has(targetKey)) this.byKey.set(targetKey,[]);
        this.byKey.get(targetKey)!.push(range);
      }
    }
    geo.dispose();
  }

  public build(castShadow: boolean): THREE.Mesh | null {
    if (this.vertexCount === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    this.colorAttr = new THREE.Float32BufferAttribute(new Float32Array(this.vertexCount * 3), 3);
    geo.setAttribute("color", this.colorAttr);
    if (this.surfaces) {
      const surface = new Float32Array(this.vertexCount * 2);
      surface.set(this.surfaces);
      geo.setAttribute("surface", new THREE.BufferAttribute(surface, 2));
      this.surfaces = null;
    }
    geo.setIndex(this.vertexCount > 65535 ? new THREE.Uint32BufferAttribute(this.indices, 1) : new THREE.Uint16BufferAttribute(this.indices, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    this.positions = [];
    this.normals = [];
    this.indices = [];
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    this.mesh = mesh;
    return mesh;
  }

  /** Isolate one item for a disposable translation preview without copying the plant. */
  public partGeometry(key:string) {
    const ranges=this.byKey.get(key), geometry=this.mesh?.geometry;
    if(!ranges || !geometry?.index) return;
    const position=geometry.getAttribute("position"), normal=geometry.getAttribute("normal");
    const vertices:number[]=[], normals:number[]=[], triangles:number[]=[];
    const indices=new Map<number,number>();
    for(const {start,count} of ranges) for(let i=start;i<start+count;i++) {
      indices.set(i,indices.size);
      vertices.push(position.getX(i),position.getY(i),position.getZ(i));
      normals.push(normal.getX(i),normal.getY(i),normal.getZ(i));
    }
    for(const i of geometry.index.array) {
      const index=indices.get(i);
      if(index!==undefined) triangles.push(index);
    }
    const part=new THREE.BufferGeometry();
    part.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
    part.setAttribute("normal",new THREE.Float32BufferAttribute(normals,3));
    part.setIndex(triangles);
    return part;
  }

  /** Rewrites the colour of every part. `resolve` returns a linear-space colour. */
  public recolor(resolve: (color: PartColor, targetKey: string | null) => THREE.Color, keys?: string[]): void {
    const attr = this.colorAttr;
    if (!attr) return;
    const arr = attr.array as Float32Array;
    const ranges = keys ? keys.flatMap(k=>this.byKey.get(k) ?? []) : this.ranges;
    if (!ranges.length) return;
    for (const range of ranges) {
      const c = resolve(range.color, range.targetKey);
      for (let v = range.start, end = range.start + range.count; v < end; v++) {
        arr[v * 3] = c.r;
        arr[v * 3 + 1] = c.g;
        arr[v * 3 + 2] = c.b;
      }
    }
    attr.needsUpdate = true;
  }
}

function sameColor(a: PartColor, b: PartColor): boolean {
  if (a.kind === "fixed" && b.kind === "fixed") return a.hex === b.hex;
  if (a.kind === "edge" && b.kind === "edge") return a.edgeId === b.edgeId && a.role === b.role && a.modelHex === b.modelHex;
  return false;
}

// ---------------------------------------------------------------------------
// Local frames and primitives. A component frame has +X along its axis (flow), +Z up.
// ---------------------------------------------------------------------------

const WORLD_Z = new THREE.Vector3(0, 0, 1);
const WORLD_Y = new THREE.Vector3(0, 1, 0);

/** Frame with +X = `xAxis`, +Z as close to world +Z (or `up`) as possible, at `origin`. */
export function makeFrame(origin: THREE.Vector3, xAxis: THREE.Vector3, up: THREE.Vector3 = WORLD_Z): THREE.Matrix4 {
  const x = xAxis.clone().normalize();
  const ref = Math.abs(x.dot(up)) > 0.94 ? (up === WORLD_Z ? WORLD_Y : WORLD_Z) : up;
  const z = ref.clone().addScaledVector(x, -ref.dot(x)).normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(origin);
}

/** Truncated cone along local X from x0 (radius r0) to x1 (radius r1). */
export function cylX(r0: number, r1: number, x0: number, x1: number, seg = 24, open = false): THREE.BufferGeometry {
  const len = Math.abs(x1 - x0);
  const [ra, rb, a] = x1 >= x0 ? [r0, r1, x0] : [r1, r0, x1];
  const g = new THREE.CylinderGeometry(rb, ra, Math.max(len, 1e-5), seg, 1, open);
  g.rotateZ(-Math.PI / 2);
  g.translate(a + len / 2, 0, 0);
  return g;
}

/** Truncated cone along local Z from z0 (radius r0) to z1 (radius r1), centred at (cx, cy). */
export function cylZ(r0: number, r1: number, z0: number, z1: number, seg = 20, cx = 0, cy = 0, open = false): THREE.BufferGeometry {
  const len = Math.abs(z1 - z0);
  const [ra, rb, a] = z1 >= z0 ? [r0, r1, z0] : [r1, r0, z1];
  const g = new THREE.CylinderGeometry(rb, ra, Math.max(len, 1e-5), seg, 1, open);
  g.rotateX(Math.PI / 2);
  g.translate(cx, cy, a + len / 2);
  return g;
}

/** Truncated cone along local Y from y0 (radius r0) to y1 (radius r1), centred at (cx, cz). */
export function cylY(r0: number, r1: number, y0: number, y1: number, seg = 20, cx = 0, cz = 0): THREE.BufferGeometry {
  const len = Math.abs(y1 - y0);
  const [ra, rb, a] = y1 >= y0 ? [r0, r1, y0] : [r1, r0, y1];
  const g = new THREE.CylinderGeometry(rb, ra, Math.max(len, 1e-5), seg);
  g.translate(0, a + len / 2, 0);
  g.translate(cx, 0, cz);
  return g;
}

/** Ring in the plane normal to local X, at x. */
export function ringX(radius: number, tube: number, x: number, seg = 28): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(radius, tube, 6, seg);
  g.rotateY(Math.PI / 2);
  g.translate(x, 0, 0);
  return g;
}

/** Ring in the plane normal to local Z, at (cx, cy, z). */
export function ringZ(radius: number, tube: number, z: number, seg = 28, cx = 0, cy = 0): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(radius, tube, 8, seg);
  g.translate(cx, cy, z);
  return g;
}

export function box(sx: number, sy: number, sz: number, cx = 0, cy = 0, cz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate(cx, cy, cz);
  return g;
}

export function ellipsoid(rx: number, ry: number, rz: number, cx = 0, cy = 0, cz = 0, seg = 24): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, seg, Math.max(8, Math.round(seg * 0.6)));
  g.scale(rx, ry, rz);
  g.translate(cx, cy, cz);
  return g;
}

/** Half-ellipsoid head on local Z: `up` = dome above z, else below. */
export function headZ(r: number, depth: number, z: number, up: boolean, seg = 28): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, seg, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  g.rotateX(Math.PI / 2);
  g.scale(r, r, up ? depth : -depth);
  g.translate(0, 0, z);
  return g;
}

/** Cone (arrow head) along local X with its tip at `tip`. */
export function arrowHeadX(radius: number, length: number, tip: number, seg = 16): THREE.BufferGeometry {
  return cylX(radius, 0, tip - length, tip, seg);
}

// ---------------------------------------------------------------------------
// Fitting proportions (metres, from the outside diameter `od`)
// ---------------------------------------------------------------------------

export interface FlangeDims {
  od: number;
  thickness: number;
  gap: number;
  studHalfLength: number;
  hubLength: number;
  hubRadius: number;
  boltCircleR: number;
  bolts: number;
  boltR: number;
  raisedFaceR: number;
}

/** Visual weld-neck flange proportions fitted to typical Class 150 sizes (2"–24"). */
export function flangeDims(pipeOd: number, profile?: JointProfile): FlangeDims {
  // Keep the schematic nozzle and pipe endpoints fixed. Only substitute a matching WN.
  if (profile?.reference && Math.abs(pipeOd - profile.pipe / 1000) < 1e-6) {
    const base = flangeDims(pipeOd);
    const thickness = profile.thickness / 1000;
    const boltR = Math.min(profile.hole * .0004, (profile.od - profile.circle) / 3700);
    return {
      od: profile.od / 1000, thickness, gap: base.gap,
      hubLength: base.hubLength + base.thickness - thickness,
      hubRadius: profile.hub / 2000, raisedFaceR: profile.face / 2000,
      bolts: profile.count, boltR, boltCircleR: profile.circle / 2000,
      studHalfLength: thickness + base.gap / 2 + boltR * 1.7 * 1.5,
    };
  }
  const od = 1.25 * pipeOd + 0.075;
  const thickness = 0.05 * pipeOd + 0.016;
  const boltR = 0.006 + 0.012 * pipeOd;
  const gap = Math.max(0.003, 0.01 * pipeOd);
  const boltCircleR = (0.5 * (od + pipeOd) + 0.02) / 2;
  const bolts = pipeOd < 0.1 ? 4 : pipeOd < 0.3 ? 8 : pipeOd < 0.4 ? 12 : pipeOd < 0.55 ? 16 : 20;
  return {
    od,
    thickness,
    hubLength: 0.06 + 0.15 * pipeOd,
    hubRadius: pipeOd * 0.5 * 1.16 + 0.004,
    boltCircleR,
    bolts,
    boltR, gap,
    studHalfLength: thickness + gap / 2 + boltR * 1.7 * 1.5,
    raisedFaceR: pipeOd * 0.5 + (boltCircleR - pipeOd * 0.5) * 0.45,
  };
}

/** Face-to-face length of a valve body by type (≈ ASME B16.10 Class 150 trend). */
export function valveFaceToFace(pipeOd: number, type: "gate" | "globe" | "check" | "control" | "relief"): number {
  switch (type) {
    case "gate":
      return 0.75 * pipeOd + 0.13;
    case "check":
      return 1.25 * pipeOd + 0.15;
    case "control":
      return 1.5 * pipeOd + 0.18;
    case "relief":
      return 1.1 * pipeOd + 0.16;
    case "globe":
    default:
      return 1.35 * pipeOd + 0.13;
  }
}

/** Centre-to-end of a B16.9 tee (≈ 0.7·OD + 25 mm). */
export function teeCentreToEnd(pipeOd: number): number {
  return 0.7 * pipeOd + 0.025;
}

/** Overall length of a B16.9 concentric reducer. */
export function reducerLength(largeOd: number, smallOd: number): number {
  return Math.max(0.6 * largeOd + 0.04, 2 * (largeOd - smallOd));
}

/**
 * A flange joint centred at local x = `x` along +X: two flanges face to face with gasket, bolts and
 * nuts. `hubLeft`/`hubRight` draw the weld-neck hub on that side (false for a flange integral with a
 * valve or nozzle body). Returns the geometries in local coordinates.
 */
export function flangeJoint(pipeOd: number, x: number, hubLeft: boolean, hubRight: boolean, seg = 32, d = flangeDims(pipeOd)): {
  metal: THREE.BufferGeometry[];
  bolts: THREE.BufferGeometry[];
  gasket: THREE.BufferGeometry[];
  halfWidth: number;
} {
  const r = pipeOd / 2;
  const gap = d.gap;
  const metal: THREE.BufferGeometry[] = [];
  const bolts: THREE.BufferGeometry[] = [];
  const gasket: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1] as const) {
    const face = x + side * gap / 2;
    const back = face + side * d.thickness;
    // Flange plate with a slight raised face toward the gasket.
    metal.push(cylX(d.od / 2, d.od / 2, back, face + side * gap * 0.25, seg));
    metal.push(cylX(d.raisedFaceR, d.raisedFaceR, face + side * gap * 0.25, face, seg));
    if (side < 0 ? hubLeft : hubRight) {
      metal.push(cylX(d.hubRadius, r * 1.01, back, back + side * d.hubLength, seg));
    }
  }
  gasket.push(cylX(d.raisedFaceR * 0.98, d.raisedFaceR * 0.98, x - gap / 2, x + gap / 2, seg));
  const span = d.thickness * 2 + gap;
  const nutH = d.boltR * 1.7;
  for (let i = 0; i < d.bolts; i++) {
    const a = (i + 0.5) * (2 * Math.PI / d.bolts);
    const cy = Math.cos(a) * d.boltCircleR;
    const cz = Math.sin(a) * d.boltCircleR;
    const stud = cylX(d.boltR * 0.8, d.boltR * 0.8, x - d.studHalfLength, x + d.studHalfLength, 12);
    stud.translate(0, cy, cz);
    bolts.push(stud);
    for (const side of [-1, 1]) {
      const seat = x + side * span / 2;
      const base = seat + side * d.boltR * 0.25;
      const washer = cylX(d.boltR * 1.85, d.boltR * 1.85, seat, base, 16);
      metal.push(washer.translate(0, cy, cz));
      const nut = cylX(d.boltR * 1.6, d.boltR * 1.6, base, base + side * nutH, 6);
      nut.translate(0, cy, cz);
      bolts.push(nut);
    }
  }
  return { metal, bolts, gasket, halfWidth: span / 2 + (hubLeft || hubRight ? d.hubLength : 0) };
}

/** Thin weld bead ring around a pipe of radius r at local x. */
export function weldBead(r: number, x: number): THREE.BufferGeometry {
  // Flatten the crown axially and vary it slightly around the seam.
  const bead = ringX(r * 1.004, Math.max(r * 0.035, 0.0015), 0, 48);
  const pos = bead.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), z = pos.getZ(i);
    const k = 1 + 0.004 * Math.cos(16 * Math.atan2(z,y));
    pos.setXYZ(i,x + pos.getX(i) * 1.45,y*k,z*k);
  }
  bead.computeVertexNormals();
  return bead;
}

/** Points along a circular arc (for single-line elbows and pick primitives). */
export function arcPoints(curve: THREE.Curve<THREE.Vector3>, segments: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i++) pts.push(curve.getPoint(i / segments));
  return pts;
}

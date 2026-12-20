import type { JointProfile } from "./flange-profile.ts";
import type { PumpFrame } from "./pump-frame.ts";
/**
 * Piping components for the 3D viewer, built from the element's outside diameter and the model
 * data: valves by control type, flange joints, tees by B31J branch type, reducers, rigid elements,
 * pumps, vessels and support symbols. Every builder writes into a `PartSink` (batched meshes).
 */
import * as THREE from "three";
import type { BranchType, SupportKind, ValveType } from "./types.ts";
import {
  box,
  cylX,
  cylY,
  cylZ,
  ellipsoid,
  flangeDims,
  flangeJoint,
  headZ,
  makeFrame,
  reducerLength,
  ringX,
  ringZ,
  teeCentreToEnd,
  valveFaceToFace,
  weldBead,
  type PartColor,
} from "./viewer-parts.ts";

export type Finish = "metal" | "paint" | "insulation" | "support" | "direction" | "glyph" | "annotation";

export interface PartSink {
  flangeProfile?: (key: string | null, end: 0 | 1) => JointProfile | undefined;
  add(finish: Finish, geo: THREE.BufferGeometry, frame: THREE.Matrix4 | null, color: PartColor, key: string | null): void;
}

// Model-mode palette (sRGB).
export const HEX = {
  pipe: 0x87919b,
  weld: 0x56606b,
  flange: 0x7c8690,
  bolt: 0x30353b,
  gasket: 0x1d242c,
  valveBody: 0x35628f,
  reliefBody: 0xb0372f,
  rigid: 0x8a6c42,
  rigidWeightless: 0xb8a882,
  handwheel: 0xc23b2c,
  actuator: 0xa9bbcc,
  spring: 0x6f7d8b,
  pumpCasing: 0x2c7a6c,
  motor: 0x3b4855,
  couplingGuard: 0xd9a21b,
  baseplate: 0x5d6873,
  vessel: 0xc8d0d8,
  vesselSkirt: 0x7f8a95,
  insulation: 0xe7e1cf,
  post: 0x8b949d,
  supportPlate: 0x48525d,
  flowArrow: 0xf3f6f9,
  closedMarker: 0xd7261e,
} as const;

export function fixed(hex: number): PartColor {
  return { kind: "fixed", hex };
}

export function edgeColor(edgeId: number, role: "pipe" | "body", modelHex: number): PartColor {
  return { kind: "edge", edgeId, role, modelHex };
}

/** Drawing style of a valve edge, from its control data (or a rigid of an imported model). */
export type ValveStyle = "gate" | "globe" | "check" | "control" | "regulator" | "relief" | "rigid";

export function valveStyleOf(control: ValveType | undefined, isRigid: boolean): ValveStyle {
  if (isRigid) return "rigid";
  switch (control) {
    case "check":
      return "check";
    case "fcv":
      return "control";
    case "prv":
      return "regulator";
    case "psv":
      return "relief";
    case "throttle":
      return "globe";
    default:
      return "gate";
  }
}

export const VALVE_STYLE_LABEL: Record<ValveStyle, string> = {
  gate: "Valve (schematic)",
  globe: "Throttle valve (globe)",
  check: "Check valve",
  control: "Flow control valve",
  regulator: "Pressure reducing valve",
  relief: "Pressure safety valve",
  rigid: "Rigid element",
};

/** Flange joint at local x of `frame`; flanges/bolts are fixed metal, keyed to `key`. */
export function addFlangeJoint(sink: PartSink, frame: THREE.Matrix4, od: number, x: number, hubLeft: boolean, hubRight: boolean, key: string | null, seg: number, end: 0 | 1 = x < 0 ? 0 : 1): number {
  const dims = flangeDims(od, sink.flangeProfile?.(key, end));
  const j = flangeJoint(od, x, hubLeft, hubRight, seg, dims);
  for (const g of j.metal) sink.add("metal", g, frame, fixed(HEX.flange), key);
  for (const g of j.bolts) sink.add("metal", g, frame, fixed(HEX.bolt), key);
  for (const g of j.gasket) sink.add("paint", g, frame, fixed(HEX.gasket), key);
  // Machined outer lips and a weld at each pipe-side neck.
  if (seg >= 20) {
    for (const side of [-1,1]) {
      const rim = x + side * (dims.gap / 2 + dims.thickness * .86);
      sink.add("metal",ringX(dims.od * .498,dims.thickness * .047,rim,seg),frame,fixed(HEX.weld),key);
      if (side < 0 ? hubLeft : hubRight)
        sink.add("metal",weldBead(od * .505,x + side * j.halfWidth),frame,fixed(HEX.weld),key);
    }
  }
  return j.halfWidth;
}

/** Handwheel (rim, hub and 3 spokes) in the local XY plane at height z. */
function handwheel(sink: PartSink, frame: THREE.Matrix4, radius: number, z: number, key: string | null, hex: number = HEX.handwheel): void {
  const tube = Math.max(radius * 0.08, 0.004);
  sink.add("paint", ringZ(radius, tube, z, 32), frame, fixed(hex), key);
  sink.add("paint", cylZ(tube * 2.2, tube * 2.2, z - tube * 1.6, z + tube * 1.6, 12), frame, fixed(hex), key);
  for (let i = 0; i < 3; i++) {
    const spoke = box(radius * 2, tube * 1.3, tube * 1.3, 0, 0, z);
    spoke.rotateZ((i * Math.PI) / 3);
    // rotateZ spins about the origin; the spoke is centred on the axis so this keeps it in place.
    sink.add("paint", spoke, frame, fixed(hex), key);
  }
}

export interface ValveBuild {
  /** Length of the valve body (flange face to flange face) actually drawn. */
  faceToFace: number;
  /** Half extents for pick and label placement (local Y/Z). */
  height: number;
  width: number;
}

/**
 * A valve or rigid on edge `edgeId`, centred at the frame origin, spanning local x ∈ [−len/2, len/2].
 * Pipe stubs fill the edge beyond the valve body.
 */
export function buildValve(
  sink: PartSink,
  frame: THREE.Matrix4,
  style: ValveStyle,
  edgeId: number,
  len: number,
  od: number,
  opts: { closed: boolean; rigidMassKg?: number; seg: number },
): ValveBuild {
  const key = `edge:${edgeId}`;
  const r = od / 2;
  const seg = opts.seg;
  const fd = flangeDims(od);
  const pipe = edgeColor(edgeId, "pipe", HEX.pipe);

  if (style === "rigid") {
    const weightless = opts.rigidMassKg === 0;
    const body = edgeColor(edgeId, "body", weightless ? HEX.rigidWeightless : HEX.rigid);
    const joint = 2 * fd.thickness + Math.max(0.003, 0.01 * od);
    const h = len / 2;
    if (len <= 1.6 * joint + 2 * fd.hubLength) {
      // Too short for a body between flanges: a flange set, drawn as one joint.
      sink.add("metal", cylX(r * 1.0, r * 1.0, -h, h, seg), frame, body, key);
      addFlangeJoint(sink, frame, od, 0, true, true, key, seg);
      return { faceToFace: len, height: fd.od / 2, width: fd.od / 2 };
    }
    const rb = r * 1.22;
    const bevel = Math.min(r * 0.5, len * 0.12);
    sink.add("metal", cylX(rb, rb, -h + joint / 2 + bevel, h - joint / 2 - bevel, seg), frame, body, key);
    sink.add("metal", cylX(r * 1.02, rb, -h + joint / 2, -h + joint / 2 + bevel, seg), frame, body, key);
    sink.add("metal", cylX(rb, r * 1.02, h - joint / 2 - bevel, h - joint / 2, seg), frame, body, key);
    // Hatch rings mark a rigid (as CAESAR II draws rigids distinct from pipe).
    const rings = Math.max(1, Math.min(6, Math.floor((len - joint) / (od * 0.9))));
    for (let i = 1; i <= rings; i++) {
      const x = -h + joint / 2 + bevel + ((len - joint - 2 * bevel) * i) / (rings + 1);
      sink.add("metal", ringX(rb * 1.005, Math.max(rb * 0.05, 0.002), x, 24), frame, fixed(HEX.weld), key);
    }
    addFlangeJoint(sink, frame, od, -h + joint / 2, true, false, key, seg);
    addFlangeJoint(sink, frame, od, h - joint / 2, false, true, key, seg);
    return { faceToFace: len, height: fd.od / 2, width: fd.od / 2 };
  }

  const nominal = valveFaceToFace(od, style === "gate" ? "gate" : style === "check" ? "check" : style === "control" ? "control" : style === "relief" ? "relief" : "globe");
  const F = Math.min(nominal, len);
  const h = F / 2;
  // Line pipe stubs from the nodes to the valve flanges.
  if (len - F > 1e-3) {
    sink.add("metal", cylX(r, r, -len / 2, -h, seg), frame, pipe, key);
    sink.add("metal", cylX(r, r, h, len / 2, seg), frame, pipe, key);
  }
  const bodyHex = style === "relief" ? HEX.reliefBody : HEX.valveBody;
  const body = edgeColor(edgeId, "body", bodyHex);
  addFlangeJoint(sink, frame, od, -h, true, false, key, seg);
  addFlangeJoint(sink, frame, od, h, false, true, key, seg);
  const inner = h - fd.thickness;
  sink.add("metal", cylX(r * 1.14, r * 1.14, -inner, inner, seg), frame, body, key);

  // Bonnet studs and packing gland are schematic, scaled to the body.
  const bonnet = (radius: number, z: number) => {
    if (seg >= 20) sink.add("metal",ringZ(radius*.992, .018*radius,z,seg),frame,fixed(HEX.gasket),key);
    for (let i = 0; i < 8; i++) {
      const a = (i + 0.5) * Math.PI / 4;
      const x = radius * 0.85 * Math.cos(a), y = radius * 0.85 * Math.sin(a);
      if (seg >= 20) {
        sink.add("metal",cylZ(radius*.118,radius*.118,z,z+radius*.022,12,x,y),frame,fixed(HEX.flange),key);
        sink.add("metal",cylZ(radius*.054,radius*.054,z+radius*.11,z+radius*.15,10,x,y),frame,fixed(HEX.flange),key);
      }
      sink.add("metal", cylZ(radius * 0.09, radius * 0.09, z, z + radius * 0.11, 6, x, y), frame, fixed(HEX.bolt), key);
    }
  };
  const gland = (z: number) => {
    sink.add("metal", cylZ(0.42*r, 0.42*r, z, z + 0.12*r, seg), frame, fixed(HEX.flange), key);
    sink.add("metal", cylZ(0.21*r, 0.17*r, z + 0.12*r, z + 0.28*r, 6), frame, fixed(HEX.bolt), key);
  };
  let top = 0;
  const wheelR = 0.8 * od + 0.05;
  if (style === "gate") {
    const rB = r * 1.3 + 0.01;
    sink.add("metal", ellipsoid(Math.max(inner * 0.55, r * 0.9), rB * 0.85, rB * 1.2, 0, 0, 0, seg), frame, body, key);
    const zb = rB * 1.05;
    sink.add("metal", cylZ(rB * 0.92, rB * 0.92, zb, zb + fd.thickness * 0.8, seg), frame, body, key);
    const zBon = zb + fd.thickness * 0.8;
    const zBonTop = zBon + 1.5 * r + 0.03;
    sink.add("metal", cylZ(rB * 0.72, rB * 0.48, zBon, zBonTop, seg), frame, body, key);
    bonnet(rB * 0.92, zBon);
    gland(zBonTop);
    const zYoke = zBonTop + 1.3 * r + 0.05;
    for (const sy of [-1, 1]) sink.add("metal", box(rB * 0.18, rB * 0.14, zYoke - zBonTop, 0, sy * rB * 0.42, (zBonTop + zYoke) / 2), frame, body, key);
    sink.add("metal", box(rB * 0.3, rB * 1.05, rB * 0.16, 0, 0, zYoke), frame, body, key);
    const zWheel = zYoke + rB * 0.12;
    const stemR = Math.max(0.006, 0.05 * r);
    sink.add("metal", cylZ(stemR, stemR, zBonTop, zWheel + 0.6 * r + 0.03, 10), frame, fixed(HEX.flange), key);
    handwheel(sink, frame, wheelR, zWheel, key, opts.closed ? HEX.closedMarker : HEX.handwheel);
    top = zWheel + 0.6 * r + 0.03;
  } else if (style === "globe" || style === "control" || style === "regulator") {
    const rG = r * 1.5 + 0.012;
    sink.add("metal", ellipsoid(Math.max(inner * 0.62, r * 1.05), rG, rG, 0, 0, 0, seg), frame, body, key);
    const zb = rG * 0.9;
    sink.add("metal", cylZ(rG * 0.62, rG * 0.62, zb, zb + fd.thickness, seg), frame, body, key);
    const zBon = zb + fd.thickness;
    if (style !== "regulator") bonnet(rG * 0.62, zBon);
    if (style === "globe") {
      const zBonTop = zBon + 1.0 * r + 0.03;
      sink.add("metal", cylZ(rG * 0.5, rG * 0.34, zBon, zBonTop, seg), frame, body, key);
      gland(zBonTop);
      const zWheel = zBonTop + 0.8 * r + 0.04;
      const stemR = Math.max(0.006, 0.05 * r);
      sink.add("metal", cylZ(stemR, stemR, zBonTop, zWheel + 0.3 * r, 10), frame, fixed(HEX.flange), key);
      handwheel(sink, frame, wheelR * 0.9, zWheel, key, opts.closed ? HEX.closedMarker : HEX.handwheel);
      top = zWheel + 0.3 * r;
    } else if (style === "control") {
      // Yoke and spring-diaphragm actuator dome.
      const zYoke = zBon + 1.6 * r + 0.06;
      for (const sy of [-1, 1]) sink.add("metal", box(rG * 0.16, rG * 0.14, zYoke - zBon, 0, sy * rG * 0.38, (zBon + zYoke) / 2), frame, body, key);
      gland(zBon);
      sink.add("metal", cylZ(0.08*r, 0.08*r, zBon, zYoke, 12), frame, fixed(HEX.flange), key);
      const stemMid = (zBon + zYoke) / 2;
      sink.add("metal", box(0.42*r, 0.36*r, 0.28*r, 0, 0, stemMid), frame, fixed(HEX.bolt), key);
      const rA = 0.9 * od + 0.08;
      const hA = rA * 0.62;
      const act = fixed(HEX.actuator);
      sink.add("paint", cylZ(rA * 0.28, rA, zYoke, zYoke + hA * 0.42, seg + 8), frame, act, key);
      sink.add("paint", ringZ(rA * 1.0, Math.max(rA * 0.035, 0.004), zYoke + hA * 0.42, seg + 8), frame, fixed(HEX.spring), key);
      sink.add("paint", headZ(rA, hA * 0.5, zYoke + hA * 0.42, true, seg + 8), frame, act, key);
      // Mount the positioner to the yoke with a bracket and a separate cover.
      sink.add("metal", box(rG*0.28, rG*0.25, rG*0.3, 0, rG*0.5, stemMid), frame, fixed(HEX.flange), key);
      sink.add("metal", box(rG*0.45, rG*0.04, rG*0.5, 0, rG*0.94, stemMid), frame, fixed(HEX.bolt), key);
      sink.add("paint", box(rG * 0.5, rG * 0.35, rG * 0.55, 0, rG * 0.75, (zBon + zYoke) / 2), frame, act, key);
      top = zYoke + hA * 0.92;
    } else {
      // Self-acting pressure reducing valve: diaphragm case and spring bonnet with adjusting screw.
      const rD = 0.6 * od + 0.06;
      const zD = zBon + 0.5 * r + 0.03;
      sink.add("metal", cylZ(rG * 0.3, rG * 0.3, zBon, zD, 12), frame, body, key);
      sink.add("paint", cylZ(rD * 0.35, rD, zD, zD + rD * 0.25, seg + 8), frame, fixed(HEX.actuator), key);
      sink.add("paint", cylZ(rD, rD * 0.45, zD + rD * 0.25, zD + rD * 0.5, seg + 8), frame, fixed(HEX.actuator), key);
      const zS = zD + rD * 0.5;
      const zSTop = zS + 2.2 * r + 0.08;
      sink.add("paint", cylZ(rD * 0.42, rD * 0.3, zS, zSTop, seg), frame, fixed(HEX.spring), key);
      sink.add("metal", cylZ(rD * 0.12, rD * 0.12, zSTop, zSTop + 0.4 * r + 0.02, 10), frame, fixed(HEX.bolt), key);
      top = zSTop + 0.4 * r + 0.02;
    }
  } else if (style === "check") {
    const rC = r * 1.35 + 0.01;
    sink.add("metal", ellipsoid(Math.max(inner * 0.7, r), rC, rC * 1.05, 0, 0, rC * 0.08, seg), frame, body, key);
    const zc = rC * 1.0;
    const coverR = rC * 0.78;
    sink.add("metal", cylZ(coverR, coverR, zc, zc + fd.thickness, seg), frame, body, key);
    const nb = 6;
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * Math.PI * 2;
      sink.add("metal", cylZ(fd.boltR, fd.boltR, zc, zc + fd.thickness + fd.boltR * 2.2, 6, Math.cos(a) * coverR * 0.82, Math.sin(a) * coverR * 0.82), frame, fixed(HEX.bolt), key);
    }
    // Cast flow arrow on both body sides (flow runs from the edge's start node to its end node).
    for (const sy of [-1, 1]) {
      const y = sy * rC * 1.02;
      const L = Math.max(inner * 1.1, r * 1.6);
      const t = Math.max(r * 0.12, 0.006);
      sink.add("paint", box(L * 0.62, t, t * 1.4, -L * 0.12, y, rC * 0.08), frame, fixed(HEX.flowArrow), key);
      const head = cylX(t * 2.4, 0, L * 0.18, L * 0.5, 4);
      head.translate(0, y, rC * 0.08);
      sink.add("paint", head, frame, fixed(HEX.flowArrow), key);
    }
    top = zc + fd.thickness;
  } else {
    // Pressure safety valve: angle body, spring bonnet, cap and lifting lever.
    const rB = r * 1.4 + 0.012;
    sink.add("metal", cylZ(rB, rB, -rB * 0.75, rB * 0.85, seg), frame, body, key);
    sink.add("metal", headZ(rB, rB * 0.4, -rB * 0.75, false, seg), frame, body, key);
    sink.add("metal", cylZ(rB * 0.82, rB * 0.82, rB * 0.85, rB * 0.85 + fd.thickness, seg), frame, body, key);
    const z0 = rB * 0.85 + fd.thickness;
    const zTop = z0 + 2.6 * r + 0.12;
    sink.add("metal", cylZ(rB * 0.66, rB * 0.4, z0, zTop, seg), frame, body, key);
    // Open-yoke coil hint.
    for (let i = 1; i <= 4; i++) {
      const z = z0 + ((zTop - z0) * i) / 5;
      const rr = rB * (0.66 - (0.26 * i) / 5) * 1.03;
      sink.add("metal", ringZ(rr, Math.max(rr * 0.07, 0.002), z, 20), frame, fixed(HEX.spring), key);
    }
    sink.add("metal", cylZ(rB * 0.3, rB * 0.22, zTop, zTop + 0.5 * r + 0.03, 14), frame, body, key);
    const lever = box(rB * 1.4, rB * 0.12, rB * 0.1, rB * 0.55, 0, zTop + 0.15 * r);
    sink.add("paint", lever, frame, fixed(HEX.bolt), key);
    top = zTop + 0.5 * r + 0.03;
  }
  if (opts.closed && style !== "gate" && style !== "globe") {
    sink.add("paint", ellipsoid(r * 0.35, r * 0.35, r * 0.35, 0, 0, top + r * 0.4, 12), frame, fixed(HEX.closedMarker), key);
  }
  const width = style === "control" ? (0.9 * od + 0.08) * 1.04 : wheelR * 1.08;
  return { faceToFace: F, height: Math.max(top, fd.od / 2), width: Math.max(fd.od / 2, width) };
}

/**
 * Centrifugal pump on edge `edgeId` between suction (local −X) and discharge (local +X) nozzles,
 * with flanged nozzles, concentric reducers to line size, bearing frame, coupling guard, motor and
 * baseplate. Returns the height of the assembly above the axis.
 */
export function buildPump(
  sink: PartSink,
  frame: THREE.Matrix4,
  edgeId: number,
  len: number,
  lineOd: number,
  suctionOd: number,
  dischargeOd: number,
  seg: number,
  resolved?: PumpFrame,
): { frame:THREE.Matrix4; localBounds:THREE.Box3; bodyBounds: THREE.Box3; necks:THREE.Vector3[][]; flangeCenters:THREE.Vector3[] } {
  const key = `edge:${edgeId}`;
  const pipe = edgeColor(edgeId, "pipe", HEX.pipe);
  const casing = edgeColor(edgeId, "body", HEX.pumpCasing);
  const nozzleMax = Math.max(suctionOd, dischargeOd);
  let Rc = 1.15 * nozzleMax + 0.06;
  const fdS = flangeDims(suctionOd);
  const fdD = flangeDims(dischargeOd);
  const jS = 2 * fdS.thickness + 0.004;
  const jD = 2 * fdD.thickness + 0.004;
  let nozzleS = 0.5 * suctionOd + 0.05;
  let nozzleD = 0.5 * dischargeOd + 0.05;
  const redS = Math.abs(suctionOd - lineOd) > 1e-4 ? reducerLength(Math.max(suctionOd, lineOd), Math.min(suctionOd, lineOd)) : 0;
  const redD = Math.abs(dischargeOd - lineOd) > 1e-4 ? reducerLength(Math.max(dischargeOd, lineOd), Math.min(dischargeOd, lineOd)) : 0;
  let need = 2 * Rc * 0.85 + nozzleS + nozzleD + jS + jD + redS + redD;
  if (need > len * 0.96) {
    const f = (len * 0.96) / need;
    Rc *= f;
    nozzleS *= f;
    nozzleD *= f;
    need *= f;
  }
  const xS = -(Rc * 0.85 + nozzleS); // suction flange face
  const xD = Rc * 0.85 + nozzleD; // discharge flange face
  const rs = suctionOd / 2;
  const rd = dischargeOd / 2;
  const rl = lineOd / 2;
  const necks:THREE.Vector3[][]=[];
  const casingCenter = new THREE.Vector3().setFromMatrixPosition(frame);
  if (resolved) {
    // Only the schematic casting moves when the inferred reference is on a face.
    // The analysis origin, connection points and axes stay in the pump frame.
    const drive=new THREE.Vector3().setFromMatrixColumn(frame,1);
    const face=resolved.ports.find(p=>p.axis.dot(drive)<-.98 && p.point.distanceTo(resolved.center)<Rc*.55);
    if (face && resolved.centerInferred) {
      casingCenter.addScaledVector(drive,Rc*1.25);
      frame=frame.clone().setPosition(casingCenter);
    }
    for (const [i, port] of resolved.ports.entries()) {
      const od = i ? dischargeOd : suctionOd;
      const flange = makeFrame(port.point, port.axis);
      addFlangeJoint(sink, flange, od, 0, false, true, key, seg, i ? 1 : 0);
      const delta=port.point.clone().sub(casingCenter);
      const distance=delta.length();
      if (distance < 1e-6) { necks.push([]); continue; }
      const reach=Math.min(distance*.42,Math.max(od*1.9,Rc));
      const end=port.point.clone().addScaledVector(port.axis,-Math.min(distance*.14,od*.42));
      const control=end.clone().addScaledVector(port.axis,-reach);
      const start=casingCenter.clone().lerp(control,.12);
      const path=new THREE.CubicBezierCurve3(start,start.clone().lerp(control,.72),control,end);
      const points=path.getPoints(16);
      points.push(port.point);
      necks.push(points);
      sink.add("metal",new THREE.TubeGeometry(path,24,od*.53,seg,false),null,casing,key);
      sink.add("metal",cylX(od*.54,od*.69,-end.distanceTo(port.point)-.002,0,seg),flange,casing,key);
      if(distance>Rc*2.6) {
        const collar=makeFrame(path.getPoint(.32),path.getTangent(.32));
        sink.add("metal",cylX(od*.61,od*.61,-od*.08,od*.08,seg),collar,casing,key);
      }
    }
  } else {
    // Nozzles (casing colour) and flanges.
    sink.add("metal", cylX(rs * 1.08, rs * 1.15, xS, -Rc * 0.55, seg), frame, casing, key);
    sink.add("metal", cylX(rd * 1.15, rd * 1.08, Rc * 0.55, xD, seg), frame, casing, key);
    addFlangeJoint(sink, frame, suctionOd, xS - jS / 2, true, false, key, seg);
    addFlangeJoint(sink, frame, dischargeOd, xD + jD / 2, false, true, key, seg);
    // Reducers to line size and line stubs to the nodes.
    let xa = xS - jS - fdS.hubLength;
    if (redS > 0) {
      sink.add("metal", cylX(rl, rs, xa - redS, xa, seg), frame, pipe, key);
      xa -= redS;
    }
    if (xa > -len / 2) sink.add("metal", cylX(rl, rl, -len / 2, xa, seg), frame, pipe, key);
    let xb = xD + jD + fdD.hubLength;
    if (redD > 0) {
      sink.add("metal", cylX(rd, rl, xb, xb + redD, seg), frame, pipe, key);
      xb += redD;
    }
    if (xb < len / 2) sink.add("metal", cylX(rl, rl, xb, len / 2, seg), frame, pipe, key);

  }

  // Local Y is the drive axis. Keep separate material keys for machined bands,
  // fasteners and painted castings even when the equipment is highlighted.
  const Wc = Rc * .85;
  const cast=(geo:THREE.BufferGeometry)=>sink.add("paint",geo,frame,casing,key);
  const steel=(geo:THREE.BufferGeometry,hex:number=HEX.flange)=>sink.add("metal",geo,frame,fixed(hex),key);
  const paint=(geo:THREE.BufferGeometry,hex:number=HEX.motor)=>sink.add("paint",geo,frame,fixed(hex),key);
  const ring=(radius:number,tube:number,y:number)=>new THREE.TorusGeometry(radius,tube,8,seg+12).rotateX(Math.PI/2).translate(0,y,0);
  const bolts=(radius:number,y:number,count:number,size:number)=>{
    for(let i=0;i<count;i++){
      const a=(i+.5)*2*Math.PI/count;
      const x=radius*Math.cos(a),z=radius*Math.sin(a);
      steel(cylY(size*1.28,size*1.28,y-size*.23,y+size*.23,12,x,z));
      steel(cylY(size,size,y-size*.84,y+size*.84,6,x,z),HEX.bolt);
    }
  };
  // Scroll, split flange, recessed covers and bearing caps.
  cast(cylY(Rc*.94,Rc*.94,-Wc*.46,Wc*.46,seg+16));
  cast(ring(Rc*.72,Rc*.29,0).translate(.05*Rc,0,.09*Rc));
  for(const sign of [-1,1]) {
    const y=sign*Wc*.5;
    cast(cylY(Rc,Rc,y-Rc*.075,y+Rc*.075,seg+16));
    cast(cylY(Rc*.74,Rc*.74,y-Rc*.13,y+Rc*.13,seg+8));
    steel(ring(.74*Rc,.019*Rc,y+sign*Rc*.13),0x344c59);
    bolts(.858*Rc,y+sign*Rc*.09,12,.055*Rc);
    for(let i=0;i<8;i++) {
      const rib=box(.37*Rc,.125*Rc,.054*Rc,.55*Rc,y+sign*Rc*.14,0);
      cast(rib.rotateY(i*Math.PI/4));
    }
  }
  cast(cylY(Rc*.47,Rc*.53,-Wc*.85,-Wc*.56,seg));
  paint(ring(.14*Rc,.048*Rc,0).translate(0,0,Rc*1.15),0x275361);
  const yB0=Wc/2,yB1=yB0+Rc*1.18;
  cast(cylY(Rc*.53,Rc*.32,yB0,yB1,seg));
  for(const f of [.26,.78,.94]){
    const y=yB0+(yB1-yB0)*f;
    steel(cylY(Rc*.49,Rc*.49,y-.055*Rc,y+.055*Rc,seg),0x35576a);
  }
  steel(cylZ(Rc*.08,Rc*.08,Rc*.32,Rc*.57,8,0,yB1-Rc*.32),0xb49a68);
  const yG1=yB1+Rc*1.12;
  const guardMid=(yG1+yB1)/2;
  steel(cylY(.17*Rc,.17*Rc,yB1,yG1,seg),HEX.bolt);
  // Split coupling, open slotted guard and two stiffening hoops.
  for (const sign of [-1,1]) {
    const y=guardMid+sign*.135*Rc;
    steel(cylY(.31*Rc,.31*Rc,y-.105*Rc,y+.105*Rc,seg),0x475461);
    steel(cylY(.245*Rc,.245*Rc,y-.19*Rc,y+.19*Rc,seg),0x273c4a);
    paint(cylY(.48*Rc,.48*Rc,y+sign*.31*Rc-.045*Rc,y+sign*.31*Rc+.045*Rc,seg),0xe49615);
  }
  for(let i=0;i<18;i++) {
    const slat=box(.104*Rc,.86*Rc,.032*Rc,0,guardMid,.458*Rc);
    paint(slat.rotateY(i*Math.PI/9),0xffb423);
  }
  for(const d of [-.36,0,.36]) paint(ring(.472*Rc,.025*Rc,guardMid+d*Rc),0xf5a219);
  for(const sign of [-1,1]) paint(box(.1*Rc,.94*Rc,.57*Rc,sign*.37*Rc,guardMid,-.28*Rc),0xe7a42b);
  const Rm=Rc*.82, yM1=yG1+Rc*2.42, mid=(yM1+yG1)/2;
  paint(cylY(Rm,Rm,yG1,yM1,seg+8));
  const fins=seg>=16?32:16;
  for(let i=0;i<fins;i++) {
    const angle=i*2*Math.PI/fins;
    paint(box(.052*Rm,(yM1-yG1)*.84,.16*Rm,0,mid,1.055*Rm).rotateY(angle));
  }
  for(const y of [yG1,yM1]) {
    paint(cylY(1.12*Rm,1.12*Rm,y-.105*Rm,y+.105*Rm,seg+8));
    steel(ring(1.115*Rm,.025*Rm,y),0x27415c);
  }
  // Rear fan shroud with a recessed radial grille.
  paint(cylY(Rm*1.05,Rm*.91,yM1,yM1+Rm*.49,seg+12),0x34567b);
  const rear=yM1+Rm*.5;
  steel(cylY(Rm*.8,Rm*.8,rear-.025*Rm,rear,seg+12),0x1b2f40);
  for(const f of [.24,.36,.48,.6,.72,.83]) steel(ring(f*Rm,.023*Rm,rear+.02*Rm),0x8195a8);
  for(let i=0;i<5;i++) steel(box(1.6*Rm,.036*Rm,.033*Rm,0,rear+.03*Rm,0).rotateY(i*Math.PI/5),0x718597);
  paint(cylY(Rm*.2,Rm*.2,rear,rear+Rm*.075,seg));
  bolts(.925*Rm,yG1-.11*Rm,8,.046*Rm);
  // Terminal box, gasket, cable glands and bolted lid.
  paint(box(Rm,1.12*Rm,.5*Rm,0,mid,1.23*Rm));
  steel(box(1.08*Rm,1.2*Rm,.042*Rm,0,mid,1.49*Rm),0x172f41);
  paint(box(1.08*Rm,1.2*Rm,.085*Rm,0,mid,1.55*Rm));
  for(const x of [-.415,.415]) for(const d of [-.48,.48])
    steel(cylZ(.045*Rm,.045*Rm,1.58*Rm,1.64*Rm,6,x*Rm,mid+d*Rm),HEX.bolt);
  for(const d of [-.24,.24]) steel(cylX(.111*Rm,.111*Rm,-.71*Rm,-.49*Rm,8).translate(0,mid+d*Rm,1.28*Rm),0xb2a581);

  // Armoured conduit from the terminal gland to the skid. Keep the exit
  // tangent to the gland and the run inside the illustrated skid envelope.
  const cable = new THREE.CatmullRomCurve3([
    [-.69,-.24,1.28],[-1.02,-.24,1.28],[-1.29,-.24,1.07],
    [-1.34,-.24,.48],[-1.34,-.24,-.96],[-1.34,.02,-1.37],[-1.34,.91,-1.49],
  ].map(([x,y,z]) => new THREE.Vector3(x*Rm,mid+y*Rm,z*Rm)));
  paint(new THREE.TubeGeometry(cable,24,.068*Rm,8,false),0x202e39);
  for(const y of [-.24,.24]) {
    steel(cylX(.124*Rm,.124*Rm,-.76*Rm,-.69*Rm,6).translate(0,mid+y*Rm,1.28*Rm),0xb89a61);
  }
  // Cast ribs at each foot, inspection covers and grease points.
  for (const sign of [-1,1]) {
    const x=sign*.49*Rc;
    cast(box(.1*Rc,.16*Rc,.52*Rc,x,0,-.96*Rc));
    steel(cylX(.16*Rc,.16*Rc,sign*.37*Rc,sign*.48*Rc,12).translate(0,yB0+.58*Rc,0),0x344956);
    steel(cylX(.105*Rc,.105*Rc,sign*.47*Rc,sign*.50*Rc,12).translate(0,yB0+.58*Rc,0),0xc79848);
  }
  const zBase=-Rc*1.32, yBase0=-Wc/2-Rc*.4,yBase1=rear+Rc*.23;
  const baseWidth=Math.max(Rc*2.5,need*.6),baseLength=yBase1-yBase0,baseMid=(yBase0+yBase1)/2;
  for(const side of [-1,1]) {
    cast(box(.27*Rc,.72*Rc,.86*Rc,side*.55*Rc,0,zBase+.43*Rc));
    steel(box(.66*Rc,1.03*Rc,.1*Rc,side*.55*Rc,0,zBase+.05*Rc),0x405160);
    for(const y of [yG1+.41*Rc,yM1-.41*Rc]) {
      paint(box(.4*Rc,.38*Rc,.82*Rc,side*.57*Rc,y,zBase+.41*Rc));
      paint(box(.74*Rc,.48*Rc,.16*Rc,side*.72*Rc,y,zBase+.08*Rc));
      steel(cylZ(.09*Rc,.09*Rc,zBase+.16*Rc,zBase+.25*Rc,6,side*.94*Rc,y),HEX.bolt);
    }
  }
  // A thin grout bed distinguishes the base from the bearing surface.
  sink.add("metal", box(baseWidth*1.04, baseLength*1.02, Rc*0.09, 0, baseMid, zBase-Rc*0.285), frame, fixed(0x858b8e), key);
  // Fabricated skid with longitudinal runners and corner hold-downs.
  sink.add("paint", box(baseWidth, baseLength, Rc * 0.08, 0, baseMid, zBase - Rc * 0.04), frame, fixed(HEX.baseplate), key);
  for (const side of [-1, 1]) {
    const x = side * (baseWidth / 2 - Rc * 0.18);
    sink.add("metal", box(Rc * 0.26, baseLength, Rc * 0.16, x, baseMid, zBase - Rc * 0.16), frame, fixed(HEX.supportPlate), key);
  }
  // Recessed channels between skid runners, cross ties and levelling studs.
  for (const y of [yBase0+.12*Rc,guardMid,yBase1-.12*Rc]) {
    steel(box(baseWidth-.61*Rc,.12*Rc,.15*Rc,0,y,zBase-.16*Rc),0x344957);
  }
  for(const sign of [-1,1]) {
    const x=sign*(baseWidth/2-.18*Rc);
    for(const y of [yBase0+.2*Rc,yBase1-.2*Rc,guardMid]) {
      steel(cylZ(.145*Rc,.145*Rc,zBase,zBase+.027*Rc,14,x,y));
      steel(cylZ(.096*Rc,.096*Rc,zBase+.026*Rc,zBase+.116*Rc,6,x,y),0x536576);
      steel(cylZ(.052*Rc,.052*Rc,zBase+.116*Rc,zBase+.19*Rc,12,x,y));
    }
  }
  const localBounds=new THREE.Box3(new THREE.Vector3(-baseWidth*.53,yBase0,zBase-.34*Rc),
    new THREE.Vector3(baseWidth*.53,yBase1,1.65*Rm));
  const flangeCenters = resolved ? resolved.ports.map(port => port.point.clone())
    : [xS-jS/2, xD+jD/2].map(x => new THREE.Vector3(x,0,0).applyMatrix4(frame));
  return { frame,localBounds,bodyBounds:localBounds.clone().applyMatrix4(frame),necks,flangeCenters };
}

/** Tee (or branch connection) at a node. `frame`: +X along the header, +Z toward the branch. */
export function buildTee(
  sink: PartSink,
  frame: THREE.Matrix4,
  type: BranchType | undefined,
  headerOd: number,
  branchOd: number,
  key: string,
  headerColor: PartColor,
  branchColor: PartColor,
  seg: number,
): { headerTrim: number; branchTrim: number } {
  const rh = headerOd / 2;
  const rb = Math.min(branchOd / 2, rh);
  const bead = fixed(HEX.weld);
  if (type === "weldingTee" || type === "extrudedOutlet" || type === "contourInsert") {
    const C = teeCentreToEnd(headerOd);
    const M = branchOd >= headerOd * 0.98 ? C : C * 0.92;
    if (type === "weldingTee") {
      sink.add("metal", cylX(rh * 1.03, rh * 1.03, -C, C, seg), frame, headerColor, key);
      sink.add("metal", weldBead(rh * 1.03, -C), frame, bead, key);
      sink.add("metal", weldBead(rh * 1.03, C), frame, bead, key);
    }
    // Branch outlet with a flared crotch.
    sink.add("metal", cylZ(Math.min(rh * 0.98, rb * 1.4), rb * 1.03, rh * 0.45, rh + 0.35 * rb, seg), frame, branchColor, key);
    sink.add("metal", cylZ(rb * 1.03, rb * 1.03, rh + 0.35 * rb, M, seg), frame, branchColor, key);
    sink.add("metal", weldBead(rb * 1.03, 0).rotateY(-Math.PI / 2).translate(0, 0, M), frame, bead, key);
    return { headerTrim: type === "weldingTee" ? C : 0, branchTrim: M };
  }
  if (type === "weldedOnFitting") {
    // Weldolet boss on the header.
    const top = rh + 0.55 * rb + 0.02;
    const rBase = Math.min(rb * 1.6, rh * 0.95);
    sink.add("metal", cylZ(rBase, rb * 1.12, Math.sqrt(Math.max(rh * rh - rBase * rBase, 0)) * 0.9, top, seg), frame, branchColor, key);
    sink.add("metal", weldBead(rb * 1.12, 0).rotateY(-Math.PI / 2).translate(0, 0, top), frame, bead, key);
    return { headerTrim: 0, branchTrim: top };
  }
  if (type === "reinforcedTee") {
    // Stub-in with a saddle reinforcing pad wrapped on the header.
    const padHalf = Math.min(rb * 1.9, rh * 2.2);
    const tp = Math.max(rh * 0.08, 0.004);
    const pad = new THREE.CylinderGeometry(rh + tp, rh + tp, padHalf * 2, seg, 1, false, -Math.PI / 2 * 0.62, Math.PI * 0.62);
    pad.rotateZ(-Math.PI / 2);
    sink.add("metal", pad, frame, fixed(HEX.flange), key);
    return { headerTrim: 0, branchTrim: Math.sqrt(Math.max(rh * rh - rb * rb, 0)) };
  }
  // Fabricated (stub-in) or undeclared: the branch pipe meets the header surface.
  return { headerTrim: 0, branchTrim: Math.sqrt(Math.max(rh * rh - rb * rb, 0)) };
}

/** Concentric reducer centred at the frame origin from the large end (−X) to the small end (+X). */
export function buildReducer(sink: PartSink, frame: THREE.Matrix4, largeOd: number, smallOd: number, key: string, color: PartColor, seg: number): number {
  const L = reducerLength(largeOd, smallOd);
  const rl = largeOd / 2;
  const rs = smallOd / 2;
  const straight = L * 0.12;
  sink.add("metal", cylX(rl, rl, -L / 2, -L / 2 + straight, seg), frame, color, key);
  sink.add("metal", cylX(rl, rs, -L / 2 + straight, L / 2 - straight, seg), frame, color, key);
  sink.add("metal", cylX(rs, rs, L / 2 - straight, L / 2, seg), frame, color, key);
  sink.add("metal", weldBead(rl, -L / 2), frame, fixed(HEX.weld), key);
  sink.add("metal", weldBead(rs, L / 2), frame, fixed(HEX.weld), key);
  return L / 2;
}

/** Threaded coupling at a node (B31J item 5.1 joint). */
export function buildThreadedJoint(sink: PartSink, frame: THREE.Matrix4, od: number, key: string, seg: number): void {
  const r = od / 2;
  const L = 0.9 * od + 0.02;
  sink.add("metal", cylX(r * 1.08, r * 1.2, -L / 2, -L / 2 + L * 0.12, seg), frame, fixed(HEX.flange), key);
  sink.add("metal", cylX(r * 1.2, r * 1.2, -L / 2 + L * 0.12, L / 2 - L * 0.12, 8), frame, fixed(HEX.flange), key);
  sink.add("metal", cylX(r * 1.2, r * 1.08, L / 2 - L * 0.12, L / 2, seg), frame, fixed(HEX.flange), key);
}

/**
 * Vertical pressure vessel (cylindrical shell, 2:1 ellipsoidal heads, skirt or legs to grade)
 * whose nozzle of length `nozzleLen` ends at `nozzleEnd` pointing along `outward` (toward the pipe).
 */
export function buildVessel(
  sink: PartSink,
  nozzleEnd: THREE.Vector3,
  outward: THREE.Vector3,
  opts: { radius: number; height: number; axis: THREE.Vector3; nozzleOd: number; nozzleLen: number; groundZ: number; key: string; seg: number },
): THREE.Box3 {
  const { radius: R, height: H, key, seg } = opts;
  const axis = opts.axis.clone().normalize();
  const out = outward.clone().normalize();
  // Nozzle direction relative to the shell axis: radial (side nozzle) or axial (head nozzle).
  const axial = Math.abs(out.dot(axis)) > 0.7;
  const headDepth = R / 2;
  let centre: THREE.Vector3;
  if (axial) {
    centre = nozzleEnd.clone().addScaledVector(out, -(opts.nozzleLen + headDepth * 0.85 + H / 2));
  } else {
    const radial = out.clone().addScaledVector(axis, -out.dot(axis)).normalize();
    centre = nozzleEnd.clone().addScaledVector(radial, -(opts.nozzleLen + R * 0.98));
    // Put the nozzle in the lower third of the shell.
    centre.addScaledVector(axis, H * 0.18);
  }
  // Shell frame: local +Z along the vessel axis.
  const helper = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const fx = helper.addScaledVector(axis, -helper.dot(axis)).normalize();
  const frame = new THREE.Matrix4().makeBasis(fx, axis.clone().cross(fx), axis).setPosition(centre);
  const shell = fixed(HEX.vessel);
  sink.add("metal", cylZ(R, R, -H / 2, H / 2, seg + 16), frame, shell, key);
  sink.add("metal", headZ(R, headDepth, H / 2, true, seg + 16), frame, shell, key);
  sink.add("metal", headZ(R, headDepth, -H / 2, false, seg + 16), frame, shell, key);
  // Circumferential seams.
  for (const z of [-H / 2, H / 2]) sink.add("metal", ringZ(R * 1.002, Math.max(R * 0.006, 0.003), z, seg + 16), frame, fixed(HEX.weld), key);
  // Skirt to grade when the vessel axis is vertical and the bottom is above grade.
  const bottomZ = centre.z - (H / 2 + headDepth) * Math.abs(axis.z);
  if (Math.abs(axis.z) > 0.95 && bottomZ - opts.groundZ > 0.05) {
    const skirtH = Math.min(bottomZ - opts.groundZ + headDepth * 0.6, 12);
    sink.add("paint", cylZ(R * 0.98, R * 0.98, -H / 2 - skirtH + headDepth * 0.6, -H / 2, seg + 8, 0, 0, true), frame, fixed(HEX.vesselSkirt), key);
    sink.add("paint", cylZ(R * 1.12, R * 1.12, -H / 2 - skirtH + headDepth * 0.6, -H / 2 - skirtH + headDepth * 0.6 + Math.max(0.02, R * 0.05), seg + 8), frame, fixed(HEX.supportPlate), key);
  }
  // Nozzle neck from the shell to the pipe end, with a weld bead at the pipe end.
  const nFrame = makeFrame(nozzleEnd, out);
  const rn = opts.nozzleOd / 2;
  const back = axial ? opts.nozzleLen + headDepth * 0.6 : opts.nozzleLen + R * 0.15;
  sink.add("metal", cylX(rn * 1.05, rn * 1.05, -back, 0, seg), nFrame, shell, key);
  sink.add("metal", ringX(rn * 1.6, rn * 0.12, -opts.nozzleLen * 0.98, seg), nFrame, shell, key);
  sink.add("metal", weldBead(rn * 1.05, 0), nFrame, fixed(HEX.weld), key);
  const bounds = new THREE.Box3().setFromCenterAndSize(centre, new THREE.Vector3(1, 1, 1).multiplyScalar(2 * R));
  bounds.expandByPoint(centre.clone().addScaledVector(axis, H / 2 + headDepth));
  bounds.expandByPoint(centre.clone().addScaledVector(axis, -H / 2 - headDepth));
  bounds.expandByPoint(nozzleEnd);
  return bounds;
}

/**
 * Hydraulic boundary (a reservoir: fixed total head, no vessel geometry in the model): a nozzle
 * neck ending on a plate that stands for the equipment wall.
 */
export function buildBoundary(sink: PartSink, nozzleEnd: THREE.Vector3, outward: THREE.Vector3, od: number, key: string, seg: number): void {
  const frame = makeFrame(nozzleEnd, outward);
  const r = od / 2;
  const L = 1.2 * od + 0.05;
  sink.add("metal", cylX(r * 1.05, r * 1.05, -L, 0, seg), frame, fixed(HEX.vessel), key);
  sink.add("metal", weldBead(r * 1.05, 0), frame, fixed(HEX.weld), key);
  sink.add("metal", ringX(r * 1.6, r * 0.12, -L * 0.85, seg), frame, fixed(HEX.vessel), key);
  sink.add("metal", box(Math.max(r * 0.3, 0.02), 3.2 * od, 3.2 * od, -L - Math.max(r * 0.15, 0.01), 0, 0), frame, fixed(HEX.vessel), key);
}

export const SUPPORT_POST_HEX = HEX.post;

/**
 * Support symbol at `anchor`; local +X follows the pipe's horizontal heading, +Z is up.
 * `colorHex` is the support kind colour. Geometry is schematic and does not define structural dimensions.
 */
export function buildSupport(
  sink: PartSink,
  kind: Exclude<SupportKind["kind"], "free">,
  anchor: THREE.Vector3,
  tangent: THREE.Vector3,
  r: number,
  groundZ: number,
  maxPost: number,
  colorHex: number,
  key: string,
  posts: boolean,
  clearance = 0,
  onRack = false,
): void {
  const horiz = new THREE.Vector3(tangent.x, tangent.y, 0);
  const frame = Math.abs(tangent.z) <= .95 && horiz.lengthSq() > 1e-5 ? makeFrame(anchor, horiz) : makeFrame(anchor, new THREE.Vector3(1, 0, 0));
  const sym = fixed(colorHex);
  const post = fixed(HEX.post);
  const plateC = fixed(HEX.supportPlate);
  const add = (geo: THREE.BufferGeometry, color: PartColor = sym) => sink.add("support", geo, frame, color, key);
  const arrow = (tip: THREE.Vector3, dir: THREE.Vector3, len = r * 1.4) => {
    const d = dir.clone().normalize();
    const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    const head = new THREE.ConeGeometry(len * 0.24, len * 0.48, 12).translate(0, -len * 0.24, 0);
    const stem = new THREE.CylinderGeometry(len * 0.08, len * 0.08, len * 0.52, 8).translate(0, -len * 0.74, 0);
    for (const piece of [head, stem]) {
      piece.applyQuaternion(orientation).translate(tip.x, tip.y, tip.z);
      sink.add("direction", piece, frame, sym, key);
    }
  };
  const holdDowns = (z: number) => {
    for (const x of [-1.16, 1.16]) for (const y of [-1.16, 1.16]) {
      add(cylZ(0.19*r, 0.19*r, z, z+0.06*r, 12, x*r, y*r), post);
      add(cylZ(.085*r,.085*r,z+.22*r,z+.31*r,10,x*r,y*r),post);
      add(cylZ(0.145*r, 0.145*r, z+0.06*r, z+0.22*r, 6, x*r, y*r), fixed(HEX.bolt));
    }
  };
  const stanchion = (top: number) => {
    if (!posts) return;
    const above = anchor.z - groundZ + top;
    if (onRack) {
      // Display only the shoe extension to top of steel, without a grade footing.
      if (above>0) {
        add(box(r*1.4,r*.16,above,0,0,top-above/2),post);
        const plate=Math.min(above,r*.15);
        add(box(1.8*r,2.4*r,plate,0,0,top-above+plate/2),plateC);
      }
      return;
    }
    const postH = THREE.MathUtils.clamp(above, r * 2.0, maxPost);
    // Schematic steel I-post, cap and sole plate. These dimensions are display-only.
    const z = top - postH / 2;
    add(box(r * 0.14, r * 1.2, postH, 0, 0, z), post);
    for (const side of [-1, 1]) add(box(r * 1.2, r * 0.15, postH, 0, side * r * 0.6, z), post);
    add(box(r * 2.5, r * 3.4, r * 0.22, 0, 0, top - r * 0.11), plateC);
    const foot = top - postH + r * 0.25;
    add(box(r * 3.2, r * 3.2, r * 0.25, 0, 0, foot - r * 0.125), plateC);
    holdDowns(foot);
    // Fillets at the bearing plate and the two flanges of the post.
    for (const side of [-1,1]) {
      for (const level of [foot+.035*r, top-.255*r])
        add(cylX(.044*r,.044*r,-.6*r,.6*r,8).translate(0,side*.68*r,level),fixed(HEX.weld));
    }
    // Pair of tapered web stiffeners above the sole plate.
    for (const side of [-1, 1]) {
      const profile = new THREE.Shape();
      profile.moveTo(0, 0);
      profile.lineTo(side * r, 0);
      profile.lineTo(0, Math.min(1.8*r, postH*0.6));
      profile.closePath();
      const rib = new THREE.ExtrudeGeometry(profile, { depth: r*0.14, bevelEnabled: false });
      rib.rotateX(Math.PI / 2);
      rib.translate(side*r*0.07, r*0.07, foot);
      add(rib, post);
    }
  };
  const coil = (axis: "x" | "y" | "z", at: THREE.Vector3, radius: number, turns: number, pitch: number) => {
    const points = Array.from({ length: turns * 12 + 1 }, (_, i) => {
      const angle = i * Math.PI / 6;
      return new THREE.Vector3(radius * Math.cos(angle), radius * Math.sin(angle), (i / 12 - turns / 2) * pitch);
    });
    const spring = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), turns * 12, radius * 0.13, 6);
    if (axis === "x") spring.rotateY(Math.PI / 2);
    if (axis === "y") spring.rotateX(Math.PI / 2);
    spring.translate(at.x, at.y, at.z);
    add(spring);
  };

  if (kind === "anchor") {
    // On a riser the collar follows the pipe; a horizontal sleeve reads as a branch.
    if (horiz.lengthSq() < 1e-5) {
      add(cylZ(r * 1.16, r * 1.16, -r * 0.95, r * 0.95, 24));
      for (const z of [-0.76, 0.76]) add(ringZ(r * 1.16, r * 0.095, z * r), plateC);
    } else {
      add(cylX(r * 1.16, r * 1.16, -r * 0.95, r * 0.95, 24));
      for (const x of [-0.76, 0.76]) add(ringX(r * 1.16, r * 0.095, x * r), plateC);
    }
    for (const side of [-1, 1]) add(box(r * 1.4, r * 0.18, r * 1.8, 0, side * r * 0.98, -r * 1.3));
    add(box(r * 3.2, r * 3.2, r * 0.3, 0, 0, -r * 2.35), plateC);
    holdDowns(-r * 2.2);
  } else if (kind === "rest") {
    // The shoe is free to slide on a separate stainless bearing surface.
    add(box(2.45*r,2.62*r,.075*r,0,0,-1.3625*r),fixed(0x8197a8));
    add(box(2.28*r,2.37*r,.065*r,0,0,-1.2925*r),fixed(0x364658));
    add(box(2.15*r,2.2*r,.14*r,0,0,-1.19*r));
    for (const sx of [-1,1]) for (const sy of [-1,1]) {
      add(box(.115*r,.26*r,.43*r,sx*.83*r,sy*.76*r,-.905*r),plateC);
      if (sx>0) add(cylX(.038*r,.038*r,-.94*r,.94*r,8).translate(0,sy*.94*r,-1.1*r),fixed(HEX.weld));
    }
    // Open saddle bears on the lower arc without suggesting a hold-down clamp.
    const saddle = new THREE.Shape();
    saddle.absarc(0, 0, r, -Math.PI * 0.82, -Math.PI * 0.18, false);
    saddle.absarc(0, 0, r * 1.12, -Math.PI * 0.18, -Math.PI * 0.82, true);
    saddle.closePath();
    const shell = new THREE.ExtrudeGeometry(saddle, { depth: r * 2.1, bevelEnabled: false, curveSegments: 12 });
    shell.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0,1,0), new THREE.Vector3(0,0,1), new THREE.Vector3(1,0,0)));
    add(shell.translate(-1.05*r, 0, 0));
    for (const side of [-1, 1]) add(box(r * 2.0, r * 0.14, r * 0.24, 0, side * r * 0.74, -r * 0.91), plateC);
    stanchion(-r * 1.4);
    arrow(new THREE.Vector3(r * 1.9, 0, -r * 0.95), new THREE.Vector3(0, 0, 1));
  } else if (kind === "guide") {
    // Inner wear-plate faces sit at the pipe radius plus the specified gap.
    const face = r + clearance;
    const riser = Math.abs(tangent.z) > .95;
    const axes = riser ? [0, Math.PI/2] : [0];
    if (!riser) {
      add(box(2.35*r,2*(face+.57*r),.32*r,0,0,-1.24*r));
      add(box(1.96*r,1.75*r,.08*r,0,0,-1.04*r),plateC);
    }
    for (const angle of axes) for (const side of [-1,1]) {
      const at = (d:number)=>side*(face+d*r);
      add(box(1.68*r,.08*r,1.42*r,0,at(.04),0).rotateZ(angle),plateC);
      add(box(1.8*r,.23*r,1.92*r,0,at(.195),-.12*r).rotateZ(angle));
      for (const x of [-.61,.61]) {
        add(box(.12*r,.24*r,1.18*r,x*r,at(.43),-.49*r).rotateZ(angle),plateC);
        add(cylZ(.11*r,.11*r,.84*r,.96*r,6,x*r,at(.19)).rotateZ(angle),fixed(HEX.bolt));
      }
      arrow(new THREE.Vector3(0,side*(face+.57*r),1.33*r).applyAxisAngle(new THREE.Vector3(0,0,1),angle),
        new THREE.Vector3(0,-side,0).applyAxisAngle(new THREE.Vector3(0,0,1),angle),1.1*r);
    }
    if (!riser) stanchion(-1.4*r);
  } else if (kind === "lineStop") {
    // The nominal gap is between the collar and each stop, not its centre.
    const riser = Math.abs(tangent.z) > .95;
    if (riser) {
      add(cylZ(1.32*r,1.32*r,-.4*r,.4*r,28));
      for (const side of [-1,1]) {
        for (const x of [-1,1]) add(box(.65*r,1.45*r,.26*r,x*1.42*r,0,side*(.53*r+clearance)),plateC);
        arrow(new THREE.Vector3(1.42*r,0,side*(.75*r+clearance)),new THREE.Vector3(0,0,-side),1.1*r);
      }
    } else {
      add(cylX(1.25*r,1.25*r,-.4*r,.4*r,28));
      add(box(2.6*r+2*clearance,2.5*r,.35*r,0,0,-1.425*r),plateC);
      for (const side of [-1,1]) {
        const face = side*(.4*r+clearance);
        add(box(.08*r,2.1*r,.25*r,face+side*.04*r,0,-1.125*r),fixed(HEX.flange));
        add(box(.32*r,2.3*r,.25*r,face+side*.24*r,0,-1.125*r));
        for (const y of [-.86,.86])
          add(cylZ(.125*r,.125*r,-r,-.85*r,6,face+side*.25*r,y*r),fixed(HEX.bolt));
        arrow(new THREE.Vector3(face+side*.8*r,0,1.6*r),new THREE.Vector3(-side,0,0),1.1*r);
      }
      stanchion(-1.6*r);
    }
  } else if (kind === "spring") {
    add(cylX(r * 1.18, r * 1.18, -r * 0.35, r * 0.35, 20));
    add(cylZ(r * 0.13, r * 0.13, r * 1.1, r * 3.4, 10), post);
    const canZ = r * 3.4;
    const canH = r * 2.4;
    add(cylZ(r * 0.85, r * 0.85, canZ, canZ + canH, 18));
    for (const z of [canZ,canZ+canH]) add(cylZ(.93*r,.93*r,z-.1*r,z+.1*r,20), plateC);
    for (const z of [1.3,3.05]) add(cylZ(.26*r,.26*r,z*r,(z+.23)*r,6),fixed(HEX.bolt));
    // Load scale slot on the can.
    add(box(r * 0.22, r * 0.08, canH * 0.7, 0, -r * 0.86, canZ + canH / 2), plateC);
    add(box(r * 2.8, r * 1.3, r * 0.26, 0, 0, canZ + canH + r * 0.13), plateC);
  } else {
    add(box(r * 1.8, r * 1.8, r * 0.4, 0, 0, -r * 1.2));
    coil("z", new THREE.Vector3(0, 0, -r * 2.25), r * 0.5, 4, r * 0.36);
    coil("x", new THREE.Vector3(-r * 1.9, 0, -r * 1.2), r * 0.4, 3, r * 0.32);
    coil("y", new THREE.Vector3(0, -r * 1.9, -r * 1.2), r * 0.4, 3, r * 0.32);
    add(box(r * 2.6, r * 2.6, r * 0.25, 0, 0, -r * 3.2), plateC);
  }
}

/** Schematic axial damper, in the direction declared in stressData.snubbers. */
export function buildSnubber(sink: PartSink, at: THREE.Vector3, axis: THREE.Vector3, r: number, key: string) {
  if (axis.lengthSq() < 1e-16 || !Number.isFinite(axis.lengthSq())) return;
  const frame = makeFrame(at,axis);
  const add = (geo: THREE.BufferGeometry, color: number) => sink.add("support",geo,frame,fixed(color),key);
  add(cylX(.14*r,.14*r,.8*r,3.4*r,12),HEX.flange);
  add(cylX(.42*r,.42*r,3*r,5.8*r,20),0xe49a32);
  for (const x of [3,5.8]) add(cylX(.47*r,.47*r,(x-.1)*r,(x+.1)*r,16),HEX.bolt);
  add(cylX(.16*r,.16*r,5.9*r,6.5*r,12),HEX.flange);
  add(box(.24*r,1.6*r,1.6*r,6.5*r,0,0),HEX.supportPlate);
}

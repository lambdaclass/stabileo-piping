import * as THREE from "three";
import type { Strainer, StrainerFrame } from "./strainer.ts";
import { edgeColor, fixed, HEX, type PartSink } from "./viewer-components.ts";
import { cylX, MeshBatch } from "./viewer-parts.ts";

// A narrow painted strip wrapped around the local X axis. Each row gives
// the angle from +Y and the left and right X positions along that generator.
function stripe(radius: number, rows: number[][]): THREE.BufferGeometry {
  const vertices: number[] = [], normals: number[] = [], indices: number[] = [];
  for (const [a, left, right] of rows) {
    const y = Math.cos(a), z = Math.sin(a), i = vertices.length / 3;
    for (const x of [left, right]) {
      vertices.push(x, radius * y, radius * z);
      normals.push(0, y, z);
    }
    if (i) {
      if (vertices[3*i - 6] < vertices[3*i - 3]) indices.push(i - 2, i, i - 1);
      if (left < right) indices.push(i - 1, i, i + 1);
    }
  }
  return new THREE.BufferGeometry()
    .setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3))
    .setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3))
    .setIndex(indices);
}

/**
 * Draw a validated strainer in plant metres. Pass the frame from strainerFrame,
 * its matching declaration and the host pipe OD in metres (including a visible
 * jacket). The host runs through the casting. Local +X follows declared flow.
 * The body fits between inlet and outlet. The lid and its hardware terminate
 * at frame.cap. Pull clearance and picking are handled by the viewer.
 */
export function drawStrainer(
  sink: PartSink, edgeId: number, frame: StrainerFrame, spec: Strainer, odM: number, seg = 24,
): void {
  const key = "edge:" + edgeId;
  const center = new THREE.Vector3(...frame.center);
  const flow = new THREE.Vector3(...frame.axis);
  const branch = new THREE.Vector3(...frame.branch);
  const side = new THREE.Vector3().crossVectors(branch, flow).normalize();
  const local = (x: THREE.Vector3) => new THREE.Matrix4()
    .makeBasis(x, side, new THREE.Vector3().crossVectors(x, side)).setPosition(center);
  const line = local(flow), arm = local(branch);
  const cast = edgeColor(edgeId, "body", HEX.pumpCasing);
  const paint = (m: THREE.Matrix4, g: THREE.BufferGeometry) => sink.add("paint", g, m, cast, key);
  const metal = (m: THREE.Matrix4, g: THREE.BufferGeometry, hex: number = HEX.flange) =>
    sink.add("metal", g, m, fixed(hex), key);
  const n = Math.max(16, Math.ceil(seg / 4) * 4);
  // Scale a unit primitive so even shallow relief stays inside the declared faces.
  function sleeve(r0: number, r1: number, from: number, to: number, facets = n) {
    const forward = from < to;
    return cylX(forward ? r0 : r1, forward ? r1 : r0, 0, 1, facets)
      .scale(Math.abs(to - from), 1, 1).translate(Math.min(from, to), 0, 0);
  }

  const basket = spec.kind === "basket";
  const h = spec.lengthMm / 2000, r = spec.bodyDiaMm / 2000, pipeRadius = odM / 2;
  const b = spec.branchDiaMm / 2000, p = spec.projectionMm / 1000;
  const barrel = Math.max(r * (basket ? 0.91 : 0.86), pipeRadius + (r - pipeRadius) * 0.52);
  const neck = Math.max(0.58 * r, pipeRadius + (barrel - pipeRadius) * 0.18);
  const collar = Math.min(0.17 * h, 0.22 * r);
  paint(line, sleeve(barrel, barrel, -0.56*h, 0.56*h));
  for (const s of [-1, 1]) {
    const face = s*h, back = s*(h - collar), shoulder = s*0.78*h;
    paint(line, sleeve(barrel, neck, s*0.56*h, shoulder));
    paint(line, sleeve(neck, neck, shoulder, back));
    metal(line, sleeve(0.94*r, r, back, back + s*0.16*collar));
    const seam = back + s*0.45*collar;
    metal(line, sleeve(r, r, back + s*0.16*collar, seam));
    metal(line, sleeve(0.985*r, 0.985*r, seam, seam + s*0.09*collar), HEX.gasket);
    metal(line, sleeve(r, r, seam + s*0.09*collar, face - s*0.29*collar));
    metal(line, sleeve(r, 0.94*r, face - s*0.29*collar, face - s*0.16*collar));
    metal(line, sleeve(neck, neck, face - s*0.16*collar, face));
    const bolt = Math.min((r - neck)*0.21, 0.082*r);
    if (bolt > 0.02*r) {
      const pitch = (r + neck)/2;
      for (let i = 0; i < 8; i++) {
        const angle = (i + 0.5)*Math.PI/4;
        const y = pitch*Math.cos(angle), z = pitch*Math.sin(angle);
        metal(line, sleeve(bolt, bolt, face - s*0.16*collar, face, 6).translate(0,y,z), HEX.bolt);
        metal(line, sleeve(bolt, bolt, back - s*0.17*collar, back, 6).translate(0,y,z), HEX.bolt);
      }
    }
  }

  // Two enamel direction plates. Fixed graphite and white keep their contrast
  // over technical maps. The shared edge key retains selection and isolation.
  const half = Math.min(0.48*h, 0.97*barrel);
  const rise = Math.min(0.012*barrel, (r - barrel)*0.38);
  const spread = 0.43*half/barrel;
  for (const a of [-0.15, Math.PI + 0.15]) {
    const panel: number[][] = [], arrow: number[][] = [];
    for (let i = -8; i <= 8; i++) {
      const w = half * (1 - Math.max(0, Math.abs(i) - 6) * 0.055);
      panel.push([a + spread*i/8, -w, w]);
      const tip = 0.25*half + 0.57*half*(1 - Math.abs(i)/8);
      arrow.push([a + 0.75*spread*i/8, 0.25*half, tip]);
    }
    sink.add("paint", stripe(barrel + rise, panel), line, fixed(HEX.gasket), key);
    sink.add("paint", stripe(barrel + 2*rise, arrow), line, fixed(HEX.flowArrow), key);
    const shaft = [-2,-1,0,1,2].map(i => [a + spread*i/8, -0.78*half, 0.25*half]);
    sink.add("paint", stripe(barrel + 2*rise, shaft), line, fixed(HEX.flowArrow), key);
  }

  // Basket bowl or swept Y barrel, stepped seat, gasket and bevelled lid.
  const d = Math.min(0.42*b, 0.25*p), base = p - d;
  const cup = (basket ? 0.83 : 0.73)*b;
  paint(arm, sleeve(0.77*b, cup, 0, base*0.8));
  paint(arm, sleeve(cup, 0.91*b, base*0.8, base));
  paint(arm, sleeve(0.94*b, b, base, base + d*0.1));
  paint(arm, sleeve(b, b, base + d*0.1, base + d*0.35));
  metal(arm, sleeve(0.975*b, 0.975*b, base + d*0.35, base + d*0.43), HEX.gasket);
  metal(arm, sleeve(b, b, base + d*0.43, p - d*0.33));
  metal(arm, sleeve(b, 0.96*b, p - d*0.33, p - d*0.24));
  paint(arm, sleeve(0.63*b, 0.57*b, p - d*0.24, p - d*0.07));
  metal(arm, sleeve(0.57*b, 0.56*b, p - d*0.07, p - d*0.04), HEX.weld);
  paint(arm, sleeve(0.5*b, 0.49*b, p - d*0.04, p));
  const count = basket ? 8 : 6;
  for (let i = 0; i < count; i++) {
    const angle = (i + 0.5)*2*Math.PI/count;
    const y = 0.795*b*Math.cos(angle), z = 0.795*b*Math.sin(angle);
    metal(arm, sleeve(0.129*b, 0.129*b, p - d*0.24, p - d*0.19, 12).translate(0,y,z), HEX.weld);
    metal(arm, sleeve(0.1*b, 0.1*b, p - d*0.19, p - d*0.025, 6).translate(0,y,z), HEX.bolt);
  }
}

/** Only the draft and the removable screen use temporary draw calls. */
export function strainerPreview(edgeId: number, frame: StrainerFrame, spec: Strainer, od: number, blocked: boolean) {
  const group = new THREE.Group();
  const body = new MeshBatch(new THREE.MeshStandardMaterial({vertexColors:true, roughness:.48, metalness:.25}));
  drawStrainer({add: (_, geometry, matrix, color, key) => body.add(geometry, matrix, color, key)},
    edgeId, frame, spec, od, 32);
  const mesh = body.build(false)!;
  body.recolor(c => new THREE.Color(c.kind === "fixed" ? c.hex : c.modelHex));
  group.add(mesh);

  const start = new THREE.Vector3(...frame.cap);
  const axis = new THREE.Vector3(...frame.branch);
  const r = spec.branchDiaMm / 2000, length = spec.pullMm / 1000;
  const color = blocked ? 0xff653b : 0x00bdd2;
  const path = new THREE.CylinderGeometry(r, r, length, 32);
  path.rotateX(Math.PI/2).translate(0,0,length/2);
  path.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),axis));
  path.translate(start.x,start.y,start.z);
  const removal = new THREE.Mesh(path,new THREE.MeshBasicMaterial({
    color,transparent:true,opacity:.24,depthWrite:false,side:THREE.DoubleSide,
  }));
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(path,9),
    new THREE.LineBasicMaterial({color,transparent:true,opacity:.7,depthTest:false,depthWrite:false}));
  outline.renderOrder=97;
  const head = Math.min(r, length*.25);
  const arrow = new THREE.ArrowHelper(axis,start,length,color,head,.75*head);
  arrow.line.geometry = arrow.line.geometry.clone();
  arrow.cone.geometry = arrow.cone.geometry.clone();
  group.add(removal, outline, arrow);
  return group;
}

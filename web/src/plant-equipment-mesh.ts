import * as THREE from "three";
import { box, cylX, cylZ, headZ, makeFrame, ringZ, weldBead } from "./viewer-parts.ts";
import { fixed, HEX, type PartSink } from "./viewer-components.ts";
import type { PlacedEquipment } from "./plant-equipment.ts";

/**
 * Local +Z is the shell axis, local +Y the vertical on horizontal machines.
 * Every call draws the nozzle. Only one nozzle per shell draws the body, so the
 * returned bounds cover just the neck on the others.
 */
export function equipmentMesh(
  sink: PartSink,
  e: PlacedEquipment,
  key: string,
  drawShell = e.shellNodeId === e.nodeId,
) {
  const centre = new THREE.Vector3(...e.centre);
  const z = new THREE.Vector3(...e.axis);
  const y = e.kind === "vessel" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const frame = new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z).setPosition(centre);
  const neck = makeFrame(new THREE.Vector3(...e.face), new THREE.Vector3(...e.outward));
  const r = e.diameterM / 2,
    half = e.lengthM / 2,
    n = e.odM / 2;
  const hx = e.kind === "exchanger";
  const bounds = new THREE.Box3();
  function add(g: THREE.BufferGeometry, c: number, f = frame) {
    g.computeBoundingBox();
    bounds.union(g.boundingBox!.clone().applyMatrix4(f));
    sink.add("metal", g, f, fixed(c), key);
  }
  if (drawShell && e.kind === "compressor") {
    // Schematic split barrel on twin rails. Flat end covers sit inside the
    // declared length. Leave the middle of the skid clear for bottom nozzles.
    const cover = Math.min(.12 * r, .14 * half), lip = Math.min(.08 * r, .025);
    add(cylZ(r, r, -half + cover, half - cover, 48), 0x337b8e);
    for (const s of [-1, 1]) {
      const end = s * half;
      add(cylZ(r, r, end - s * cover, end - s * .3 * cover, 48), 0x284e65);
      add(cylZ(.72 * r, .72 * r, end - s * .3 * cover, end - s * .15 * cover, 40), HEX.flange);
      add(cylZ(.45 * r, .45 * r, end - s * .15 * cover, end, 36), 0x337b8e);
      add(ringZ(.55 * r, .12 * cover, end - s * .15 * cover, 36), HEX.motor);
      for (let i = 0; i < 12; i++) {
        const a = (i + .5) * Math.PI / 6;
        add(cylZ(.05*r, .05*r, end - s * .35 * cover, end, 6, .86*r*Math.cos(a), .86*r*Math.sin(a)), HEX.bolt);
      }
      // Joint along each side of the horizontal split and two mounting feet.
      for (const side of [-1, 1])
        add(box(2 * lip, .93 * lip, 2 * (half - cover), s * r, side * .535 * lip, 0), HEX.flange);
      add(box(2 * lip, .14 * lip, 2 * (half - cover), s * r, 0, 0), HEX.gasket);
      add(box(.24*r, .14*r, 1.9*half, s*1.13*r, -1.22*r, 0), HEX.baseplate);
      for (const side of [-1, 1]) {
        add(box(.42*r, .24*r, .28*half, s*.92*r, -.68*r, side*.61*half), 0x284e65);
        add(box(.18*r, .5*r, .23*half, s*1.1*r, -.92*r, side*.61*half), HEX.supportPlate);
      }
    }
  } else if (drawShell) {
    add(cylZ(r, r, -half, half, 48), hx ? 0x96b6c8 : HEX.vessel);
    for (const sign of [-1, 1]) {
      const end = half * sign;
      add(headZ(r, r / 2, end, sign === 1, 48), hx ? 0x42627d : HEX.vessel);
      if (hx) {
        const h = Math.min(0.04, r * 0.085, half * 0.1);
        add(cylZ(r * 1.1, r * 1.1, end - h, end + h, 48), HEX.flange);
        add(ringZ(r * 1.1, h * 0.12, end, 48), HEX.gasket);
        for (let i = 0; i < 16; i++) {
          const angle = (i * Math.PI) / 8,
            bolt = r * 0.025;
          add(
            cylZ(
              bolt,
              bolt,
              end - 1.35 * h,
              end + 1.35 * h,
              6,
              1.05 * r * Math.cos(angle),
              1.05 * r * Math.sin(angle),
            ),
            HEX.bolt,
          );
        }
        const a = sign * half * 0.62;
        add(box(r * 1.22, r * 0.42, half * 0.13, 0, -r, a), HEX.baseplate);
        add(box(r * 1.55, r * 0.06, half * 0.21, 0, -r * 1.22, a), HEX.supportPlate);
      } else {
        add(ringZ(r, 0.009 * r, end, 48), HEX.weld);
      }
    }
  }
  // Extend the neck just inside the curved shell. The projection is to
  // the shell centreline intercept, independent of the head shape.
  const L = e.projectionM;
  const embed = e.kind === "compressor" && e.axial ? Math.min(r, half) : r;
  add(cylX(n, n, -L - embed * 0.7, 0, 32), HEX.vessel, neck);
  add(weldBead(n, 0), HEX.weld, neck);
  add(cylX(n * 1.42, n * 1.42, -L * 0.58, -L * 0.42, 32), HEX.flange, neck);
  add(cylX(n * 1.43, n * 1.43, -L * 0.51, -L * 0.49, 32), HEX.gasket, neck);
  return bounds;
}

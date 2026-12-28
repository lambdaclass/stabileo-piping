import * as THREE from "three";
import type { PartSink } from "./viewer-components.ts";
import { edgeColor, fixed, HEX } from "./viewer-palette.ts";
import { box, cylX, cylY, cylZ, ringX } from "./viewer-parts.ts";

/**
 * Schematic horizontal double-suction pump with a horizontal casing joint.
 * Local Y points to the drive, Z is up. Only the casing, drive and bedplate
 * are drawn here. buildPump retains both actual nozzle paths and flange faces.
 * All proportions are relative to its fitted casing radius Rc (metres).
 */
export function buildSplitCaseModel(
  sink: PartSink, frame: THREE.Matrix4, edgeId: number, Rc: number, seg: number,
) {
  const key = "edge:" + edgeId;
  const body = edgeColor(edgeId, "body", HEX.pumpCasing);
  const localBounds = new THREE.Box3();
  const n = Math.max(16, Math.ceil(seg / 4) * 4);
  const turn = 2 * Math.PI;

  function put(g: THREE.BufferGeometry, finish: "paint" | "metal", hex?: number) {
    g.scale(Rc, Rc, Rc);
    g.computeBoundingBox();
    localBounds.union(g.boundingBox!);
    sink.add(finish, g, frame, hex === undefined ? body : fixed(hex), key);
  }
  const cast = (g: THREE.BufferGeometry) => put(g, "paint");
  const metal = (g: THREE.BufferGeometry, color: number = HEX.flange) => put(g, "metal", color);
  const motor = (g: THREE.BufferGeometry) => put(g, "paint", HEX.motor);
  const guard = (g: THREE.BufferGeometry) => put(g, "paint", HEX.couplingGuard);
  const hoop = (radius: number, tube: number, y: number) =>
    new THREE.TorusGeometry(radius, tube, 6, n).rotateX(Math.PI / 2).translate(0, y, 0);
  function stud(x: number, y: number, z: number, r: number) {
    metal(cylZ(1.32*r, 1.32*r, z, z + .3*r, 12, x, y));
    metal(cylZ(r, r, z + .3*r, z + 1.44*r, 6, x, y), HEX.bolt);
    if (seg >= 20) metal(cylZ(.56*r, .56*r, z + 1.44*r, z + 1.8*r, 10, x, y));
  }

  // A broad central scroll flanked by the two rounded suction chambers.
  // The two eyes share one external suction connection.
  const half = [[1, 0], [1, .075], [.96, .16], [.84, .245], [.755, .32],
    [.72, .39], [.75, .52], [.745, .61], [.69, .73], [.60, .82],
    [.44, .90], [.35, .96], [.29, 1.06]];
  const profile = [...half.slice(1).reverse().map(([r,y]) => new THREE.Vector2(r, -y)),
    ...half.map(([r,y]) => new THREE.Vector2(r, y))];
  cast(new THREE.LatheGeometry(profile, n + 12));
  for (const s of [-1, 1]) {
    cast(hoop(.739, .036, s*.55));
    cast(hoop(.966, .028, s*.127));
    // Lifting eyes set into the top half, with a flat cast boss below each.
    cast(cylZ(.148, .107, .704, .82, 16, 0, s*.54));
    cast(ringX(.104, .039, 0, 18).translate(0, s*.54, .906));
  }
  metal(cylZ(.077, .077, .972, 1.04, 12));
  metal(cylZ(.054, .054, 1.04, 1.096, 6), HEX.bolt);

  // Horizontal parting line. Keep the two sides of the flanged rim clear
  // of the real necks at ±X and the two shaft seals at ±Y.
  const rim = (from: number, to: number, scale = 1) =>
    cylZ(scale, scale, from, to, n + 16).scale(1.215, 1.126, 1);
  cast(rim(-.107, -.012));
  metal(rim(-.012, .012, 1.004), HEX.gasket);
  cast(rim(.012, .107));
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    for (const degrees of [26, 40, 54, 68]) {
      const a = degrees * Math.PI / 180;
      const x = sx*1.105*Math.cos(a), y = sy*1.026*Math.sin(a);
      stud(x, y, .107, .061);
      metal(cylZ(.062, .062, -.177, -.107, 6, x, y), HEX.bolt);
    }
  }

  // The web widens into a foot at the deck. Four flat faces keep the
  // gussets distinct from the surrounding turned parts.
  const deck = -1.32;
  const foot = (x: number, y: number, w: number, d: number, top: number) => {
    const g = cylZ(1, .58, deck+.111, top, 4).rotateZ(Math.PI/4)
      .scale(w*Math.SQRT1_2, d*Math.SQRT1_2, 1).translate(x, y, 0).toNonIndexed();
    g.computeVertexNormals();
    return g;
  };

  // Bearing housings, end caps, feet and holding-down bolts on both
  // sides of the impeller. The shaft continues through the drive end.
  for (const s of [-1, 1]) {
    const y = s*1.38;
    cast(cylY(.34, .29, s*.955, s*1.13, n));
    metal(cylY(.275, .275, s*1.12, s*1.22, n));
    cast(cylY(.354, .354, s*1.18, s*1.595, n));
    cast(cylY(.391, .391, s*1.53, s*1.643, n));
    metal(hoop(.318, .016, s*1.65), HEX.gasket);
    metal(cylY(.28, .25, s*1.643, s*1.715, n), HEX.baseplate);
    metal(cylY(.173, .173, s*1.715, s*1.75, n), HEX.supportPlate);
    for (let j = 0; j < 8; j++) {
      const a = turn*j/8;
      metal(cylY(.034, .034, s*1.644, s*1.704, 6, .333*Math.sin(a), .333*Math.cos(a)), HEX.bolt);
    }
    // Fill plug and inspection glass.
    metal(cylZ(.069, .069, .337, .411, 6, 0, y), HEX.bolt);
    metal(cylX(.086, .086, .322, .377, 16).translate(0, y, -.097));
    metal(cylX(.062, .062, .377, .393, 16).translate(0, y, -.097), 0xb2752d);
    cast(foot(0, y, .5, .372, -.212));
    cast(box(.97, .425, .119, 0, y, deck+.0595));
    cast(box(.673, .38, .082, 0, y, -.236));
    for (const side of [-1, 1]) {
      const x = side*.652;
      cast(foot(x, .683*s, .228, .456, -.075));
      cast(box(.45, .093, .808, side*.525, .683*s, -.723));
      cast(box(.506, .511, .124, x, .683*s, deck+.062));
      stud(side*.806, .683*s, deck+.124, .059);
      stud(side*.36, y, deck+.119, .058);
    }
  }

  // An enclosed coupling guard with pressed ventilation slots and two
  // bolted mounting rails. The polished shaft remains visible at each end.
  metal(cylY(.108, .108, 1.74, 2.97, n));
  const guardY = 2.302;
  guard(cylY(.433, .433, 1.832, 2.772, n));
  for (const y of [1.855, 2.749]) {
    guard(hoop(.432, .032, y));
    metal(cylY(.161, .161, y-.032, y+.032, n), HEX.bolt);
  }
  for (let i = -5; i <= 5; i++) {
    metal(box(.044, .611, .012, 0, guardY, .433).rotateY(i*.245), HEX.supportPlate);
  }
  for (const s of [-1, 1]) {
    guard(box(.098, .837, .483, s*.337, guardY, -.442));
    guard(box(.236, .91, .064, s*.397, guardY, -.683));
    metal(box(.089, .680, .64, s*.37, guardY, -1.001), HEX.supportPlate);
    for (const y of [2.011, 2.593]) stud(s*.451, y, -.651, .037);
  }

  // Finned drive with separate end bells, terminal box and intake screen.
  const front = 2.912, back = 5.114, mid = (front + back)/2;
  motor(cylY(.792, .792, front, back, n));
  const fins = seg >= 16 ? 28 : 16;
  for (let i = 0; i < fins; i++)
    motor(box(.055, 1.89, .16, 0, mid, .841).rotateY(turn*i/fins));
  for (const y of [front, back]) {
    motor(cylY(.932, .932, y-.089, y+.089, n+8));
    metal(hoop(.927, .018, y), HEX.supportPlate);
  }
  motor(cylY(.423, .736, 2.797, front-.069, n));
  motor(hoop(.643, .028, front-.088));
  for (let j = 0; j < 8; j++) {
    const a = (j+.5)*turn/8;
    metal(cylY(.045, .045, front-.15, front-.089, 6, .784*Math.sin(a), .784*Math.cos(a)), HEX.bolt);
  }
  motor(cylY(.883, .775, back+.08, back+.481, n+8));
  const grill = back+.49;
  metal(cylY(.704, .704, grill-.018, grill, n), HEX.gasket);
  for (const r of [.243,.389,.536,.674]) metal(hoop(r, .018, grill+.011));
  for (let j = 0; j < 4; j++) metal(box(1.351, .038, .035, 0, grill+.028, 0).rotateY(j*Math.PI/4));
  motor(cylY(.135, .135, grill, grill+.063, n));
  motor(box(.826, .904, .383, 0, mid, 1.013));
  metal(box(.907, .96, .029, 0, mid, 1.211), HEX.gasket);
  motor(box(.927, .978, .081, 0, mid, 1.264));
  for (const s of [-1, 1]) {
    metal(cylX(.081, .081, -.56, -.412, 6).translate(0, mid+s*.217, 1.056));
    for (const y of [mid-.396, mid+.396]) stud(s*.362, y, 1.304, .034);
    for (const y of [front+.402, back-.402]) {
      motor(foot(s*.566, y, .501, .48, -.384));
      motor(box(.435, .096, .51, s*.617, y, -.851));
      motor(box(.673, .571, .124, s*.735, y, deck+.062));
      stud(s*.938, y, deck+.124, .062);
    }
  }

  // Fabricated skid with longitudinal beams, crossmembers and anchor pads.
  const length = 7.91, center = 1.94;
  put(box(2.556, length, .094, 0, center, deck-.047), "paint", HEX.baseplate);
  for (const s of [-1, 1]) {
    metal(box(.214, length, .166, s*1.142, center, deck-.177), HEX.supportPlate);
    for (const y of [-1.807, guardY, 5.683]) {
      metal(box(.342, .408, .058, s*1.07, y, deck+.029), HEX.flange);
      stud(s*1.104, y, deck+.058, .076);
    }
  }
  for (const y of [-1.807, guardY, 5.683])
    metal(box(2.072, .204, .166, 0, y, deck-.177), HEX.supportPlate);
  return { frame, localBounds, bodyBounds: localBounds.clone().applyMatrix4(frame) };
}

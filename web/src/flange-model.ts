// Dimensioned reference envelope. The bore, weld, gasket, threads and fastener
// details are visual aids. No dimension here enters the stress or bolting checks.
import * as T from "three";
import type { JointProfile } from "./flange-profile.ts";

export const parts = {
  body: "Weld neck",
  face: "Raised face",
  seal: "Gasket",
  stud: "Studs",
  nut: "Hex nuts",
  washer: "Washers",
  weld: "Weld bead",
  pipe: "Pipe",
};
export type Part = keyof typeof parts;
export type View = "assembled" | "exploded" | "section";
const tau = Math.PI * 2;

export function jointModel(d: JointProfile, view: View, g?: number) {
  const group = new T.Group();
  const section = view === "section";
  const exploded = view === "exploded";
  const ratio = 2 / d.od;
  const plate = d.thickness * ratio;
  const circle = d.circle / d.od,
    drill = d.hole / d.od;
  const pipe = d.pipe / d.od,
    bore = pipe * 0.9,
    hub = d.hub / d.od;
  const face = d.face / d.od;
  const raised = d.raised * ratio,
    halfSeal = 0.013;
  const seat = halfSeal + (exploded ? 0.53 : 0);
  const front = seat + raised,
    back = front + plate,
    neck = seat + d.length * ratio;
  const stud = drill * 0.82,
    washer = stud * 0.24,
    nut = stud * 1.55;
  const hardware = back + (exploded ? 0.065 : 0);
  const tip = hardware + washer + nut + stud * 0.86;
  const reach = Math.max(neck + 0.32, tip);
  const angles = Array.from({ length: d.count }, (_, i) => (tau * (i + 0.5)) / d.count);
  const steel = (color: number, metalness = 0.78, roughness = 0.32) =>
    new T.MeshStandardMaterial({ color, metalness, roughness, side: T.DoubleSide });
  const materials = {
    body: steel(0xa9b9c8),
    face: steel(0xe4ebf0, 0.8, 0.26),
    seal: steel(0xee8f28, 0.5, 0.36),
    stud: steel(0x74828e, 0.74, 0.35),
    nut: steel(0xe2e7ec, 0.83, 0.26),
    washer: steel(0x6f7d8e),
    weld: steel(0x8392a3, 0.6, 0.44),
    pipe: steel(0x798fa3, 0.65, 0.43),
  };
  // Diagonal hatch in local X/Y makes all cut faces read as one section.
  const pixels = new Uint8Array(32 * 32 * 4);
  const hatch = new T.DataTexture(pixels, 32, 32);
  for (let i = 0; i < 32 * 32; i++) {
    const stripe = ((i % 32) + (i >> 5)) % 32 < 3;
    pixels.set(stripe ? [81, 77, 64, 255] : [248, 215, 148, 255], 4 * i);
  }
  hatch.wrapS = hatch.wrapT = T.RepeatWrapping;
  hatch.repeat.set(17, 17);
  hatch.magFilter = T.LinearFilter;
  hatch.minFilter = T.LinearMipmapLinearFilter;
  hatch.generateMipmaps = true;
  hatch.needsUpdate = true;
  const cut = new T.MeshBasicMaterial({ map: hatch, side: T.DoubleSide });
  const dark = steel(0x263848, 0.47, 0.56);
  const reaction = new T.MeshBasicMaterial({ color: 0x35ffe2 });
  const geometries = new Set<T.BufferGeometry>();
  function add(part: Part, geom: T.BufferGeometry, x = 0, material: T.Material = materials[part]) {
    geometries.add(geom);
    const mesh = new T.Mesh(geom, material);
    mesh.userData.part = part;
    mesh.position.x = x;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  // Sweep a radial profile about local X. In section, retain the back half
  // and close both sawn surfaces, including the wall of the bore.
  function turn(part: Part, profile: [number, number][], mat = materials[part]) {
    const points = [...profile, profile[0]].map(([x, r]) => new T.Vector2(r, x));
    const shell = new T.LatheGeometry(
      points,
      section ? 80 : 144,
      section ? Math.PI / 2 : 0,
      section ? Math.PI : tau,
    );
    add(part, shell, 0, mat).rotation.z = -Math.PI / 2;
    if (section)
      for (const side of [-1, 1]) {
        const plane = new T.Shape(profile.map(([x, r]) => new T.Vector2(x, r * side)));
        add(part, new T.ShapeGeometry(plane), 0, part === "seal" ? materials.seal : cut);
      }
  }
  function band(part: Part, x: number, w: number, inner: number, outer: number, mat = materials[part]) {
    turn(
      part,
      [
        [x - w / 2, inner],
        [x - w / 2, outer],
        [x + w / 2, outer],
        [x + w / 2, inner],
      ],
      mat,
    );
  }
  // Flange plates have real through holes. The half profile leaves the
  // section plane between two holes, so neither exposed stud is bisected.
  const plateShape = new T.Shape();
  if (section) {
    plateShape.absarc(0, 0, 1, -Math.PI / 2, Math.PI / 2, false);
    plateShape.lineTo(0, bore);
    plateShape.absarc(0, 0, bore, Math.PI / 2, -Math.PI / 2, true);
    plateShape.closePath();
  } else {
    plateShape.absarc(0, 0, 1, 0, tau, false);
    const center = new T.Path();
    center.absarc(0, 0, bore, 0, tau, true);
    plateShape.holes.push(center);
  }
  // Clock from +Y toward +Z as in the contact map. The plate extrusion
  // rotates about +Y by 90°, mapping its drawing coordinates to (−z, y).
  const visible = angles.filter((a) => !section || Math.sin(a) < 0);
  for (const a of visible) {
    const path = new T.Path();
    path.absarc(-circle * Math.sin(a), circle * Math.cos(a), drill, 0, tau, true);
    plateShape.holes.push(path);
  }
  const flange = new T.ExtrudeGeometry(plateShape, {
    depth: plate - 0.012,
    curveSegments: 42,
    bevelSize: 0.006,
    bevelThickness: 0.006,
    bevelSegments: 3,
  });
  // Smooth the circular wall between chamfers without rounding the flat faces.
  const { position, normal } = flange.attributes;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      y = position.getY(i);
    const r = Math.hypot(x, y);
    if (Math.abs(normal.getZ(i)) > 0.001 || (section && Math.abs(x) < 0.008)) continue;
    if (Math.abs(r - 1) < 0.01) normal.setXYZ(i, x / r, y / r, 0);
    if (Math.abs(r - bore) < 0.01) normal.setXYZ(i, -x / r, -y / r, 0);
  }
  for (const side of [-1, 1]) {
    const x = (a: number) => side * a;
    add("body", flange, side > 0 ? front + 0.006 : -back + 0.006).rotation.y = Math.PI / 2;
    if (section)
      for (const s of [-1, 1]) {
        const faceShape = new T.Shape(
          [
            [front, bore],
            [front, 1],
            [back, 1],
            [back, bore],
          ].map(([a, r]) => new T.Vector2(x(a), s * r)),
        );
        add("body", new T.ShapeGeometry(faceShape), 0, cut).position.z = 0.0061;
      }
    const fillet = Math.min(0.032, (neck - back) * 0.14);
    turn("body", [
      [x(back), bore],
      [x(back), hub + 0.014],
      [x(back + fillet), hub],
      [x(back + fillet * 1.6), hub - 0.003],
      [x(neck - 0.075), pipe + 0.003],
      [x(neck - 0.05), pipe],
      [x(neck - 0.012), pipe],
      [x(neck), pipe - 0.01],
      [x(neck), bore],
    ]);
    band("pipe", x(neck + 0.16), 0.32, bore, pipe);
    band("pipe", x(neck + 0.16), 0.319, bore - 0.001, bore, dark);
    turn(
      "weld",
      Array.from({ length: 13 }, (_, i) => [
        x(neck + 0.02 * Math.cos((i * Math.PI) / 12)),
        pipe - 0.005 + 0.018 * Math.sin((i * Math.PI) / 12),
      ]),
    );
    band("face", x(seat + raised / 2), raised, bore, face);
    for (const t of [0.11, 0.88]) band("body", x(front + plate * t), 0.006, 1.0061, 1.0065, dark);
    if (exploded)
      for (let i = 1; i < 12; i++) {
        const r = bore + ((face - bore) * i) / 12;
        band("face", x(seat - 0.0006), 0.001, r, r + 0.0025, materials.stud);
      }
  }
  const sealR = face - 0.008;
  band("seal", 0, halfSeal * 2, bore + 0.033, sealR - 0.02);
  band("seal", 0, halfSeal * 2.1, bore + 0.012, bore + 0.033, dark);
  band("seal", 0, halfSeal * 2.1, sealR - 0.02, sealR, materials.seal);
  const showG = d.reference && !!g && g / d.od > bore + 0.033 && g / d.od < sealR - 0.02;
  if (showG) {
    const r = g! / d.od;
    for (const side of [-1, 1]) {
      const ring = new T.TorusGeometry(r, 0.005, 8, 112, section ? Math.PI : tau);
      ring.rotateZ(-Math.PI / 2);
      ring.rotateY(Math.PI / 2);
      add("seal", ring, side * halfSeal, reaction);
    }
  }
  // Studs, chamfered hex nuts, dark washers and thread crests. Share
  // the geometry around the bolt circle, including on the reverse face.
  function hardwareRing(part: Part, geom: T.BufferGeometry, x: number) {
    for (const a of visible) {
      const m = add(part, geom, x);
      m.rotation.z = -Math.PI / 2;
      m.position.y = circle * Math.cos(a);
      m.position.z = circle * Math.sin(a);
    }
  }
  const cylinder = (r: number, w: number, n: number) => new T.CylinderGeometry(r, r, w, n);
  hardwareRing("stud", cylinder(stud * 0.92, 2 * tip, 32), 0);
  const thread = new T.LatheGeometry(
    Array.from({ length: 21 }, (_, i) => new T.Vector2(stud * (i % 2 ? 1 : 0.92), stud * 0.084 * i)),
    32,
  ).toNonIndexed();
  thread.computeVertexNormals();
  const washerGeo = cylinder(Math.min(drill * 1.37, 1 - circle - 0.004), washer, 48);
  const hex = new T.LatheGeometry(
    [
      [0.84, 0],
      [1, 0.1],
      [1, 0.9],
      [0.84, 1],
    ].map(([r, t]) => new T.Vector2(stud * 1.76 * r, t * nut)),
    6,
  ).toNonIndexed();
  hex.computeVertexNormals();
  const flat = cylinder(stud * 1.49, nut, 6);
  for (const side of [-1, 1]) {
    const start = hardware + washer;
    hardwareRing("washer", washerGeo, side * (hardware + washer / 2));
    hardwareRing("nut", hex, side > 0 ? start : -start - nut);
    hardwareRing("nut", flat, side * (start + nut / 2));
    hardwareRing("stud", thread, side > 0 ? tip - stud * 1.68 : -tip);
  }
  return {
    group,
    reach,
    front,
    back,
    showG,
    materials,
    dispose() {
      hatch.dispose();
      for (const geom of geometries) geom.dispose();
      for (const m of [...Object.values(materials), dark, cut, reaction]) m.dispose();
    },
  };
}

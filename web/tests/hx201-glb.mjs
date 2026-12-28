import { BoxGeometry, CylinderGeometry, ExtrudeGeometry, LatheGeometry, Shape, Triangle, Vector2 } from "three";

// Public cooling-water-review fixture. Local mm, Z up, N1 at the origin, +X into HX-201.
// The two top nozzles and hardware are illustrative only. Only N1 connects to a line.
export function hx201Glb() {
  const xyz = [];
  function add(geometry, x, y = 0, z = 0) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    // Convert the template frame to glTF metres, Y up.
    g.translate(x, y, z).rotateX(-Math.PI / 2).scale(.001, .001, .001);
    const pos = g.attributes.position, face = new Triangle();
    for (let i = 0; i < pos.count; i += 3) {
      // Omit collapsed triangles at the poles of the dished heads.
      face.setFromAttributeAndIndices(pos, i, i + 1, i + 2);
      if (face.getArea()) xyz.push(...pos.array.subarray(i * 3, i * 3 + 9));
    }
  }
  const turn = (profile, n) => new LatheGeometry(profile.map(([s, r]) => new Vector2(r, s)), n);
  const axial = (profile, n) => turn(profile, n).rotateZ(-Math.PI / 2);

  // 900 OD × 3200 tangent to tangent, 225 deep heads and 350 projection.
  const centre = 2175;
  const left = Array.from({length: 7}, (_, i) => {
    const a = i * Math.PI / 14;
    return [-1600 - 225 * Math.cos(a), 450 * Math.sin(a)];
  });
  // The joint and its gasket replace the tangent edge. End inside the flange.
  left.push([-1640, 446], [-1640, 495], [-1606, 495], [-1606, 478],
    [-1594, 478], [-1594, 495], [-1560, 495], [-1560, 450],
    [-567, 450], [-562, 462], [-538, 462], [-533, 450]);
  const profile = [...left, ...left.toReversed().map(([s, r]) => [-s, r])];
  add(axial(profile, 36), centre);

  // The register already draws the connecting neck at N1.
  function studs(x, pitchRadius, n, radius, length) {
    for (let i = 0; i < n; i++) {
      const a = 2 * Math.PI * (i + .5) / n;
      add(new CylinderGeometry(radius, radius, length, 6).rotateZ(-Math.PI / 2),
        x, pitchRadius * Math.cos(a), pitchRadius * Math.sin(a));
    }
  }
  for (const sign of [-1, 1]) {
    studs(centre + sign * 1600, 472, 16, 13, 113);
    const top = [[415, 80], [570, 80], [614, 101], [614, 143], [647, 143],
      [647, 100], [654, 100], [654, 69], [420, 69]];
    add(turn(top, 20).rotateX(Math.PI / 2), centre + sign * 1210);

    // Curved saddle, stiffeners and sole plate at the viewer's support stations.
    const x = centre + sign * 992;
    const saddle = new Shape();
    saddle.absarc(0, 0, 444, -3 * Math.PI / 4, -Math.PI / 4, false);
    saddle.lineTo(314, -540).lineTo(-314, -540).closePath();
    add(new ExtrudeGeometry(saddle, {depth: 165, bevelEnabled: false, curveSegments: 8})
      .rotateX(Math.PI / 2).rotateZ(Math.PI / 2), x - 82.5);
    for (const side of [-1, 1]) add(new BoxGeometry(246, 20, 182), x, side * 281, -447);
    add(new BoxGeometry(336, 698, 27), x, 0, -549);
  }
  return glb(xyz);
}

function glb(xyz) {
  if (xyz.length >= 5000 * 9) throw Error("HX-201 exceeds the fixture triangle budget");
  const bin = Buffer.alloc(xyz.length * 4);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  xyz.forEach((v, i) => {
    bin.writeFloatLE(v, 4 * i);
    min[i % 3] = Math.min(min[i % 3], v);
    max[i % 3] = Math.max(max[i % 3], v);
  });
  const doc = JSON.stringify({
    asset: {version: "2.0", generator: "Public HX-201 fixture"},
    scene: 0, scenes: [{nodes: [0]}], nodes: [{name: "HX-201", mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
    accessors: [{bufferView: 0, componentType: 5126, type: "VEC3", count: xyz.length / 3, min, max}],
    bufferViews: [{buffer: 0, byteLength: bin.length, target: 34962}],
    buffers: [{byteLength: bin.length}],
  });
  const json = Buffer.from(doc.padEnd(Math.ceil(doc.length / 4) * 4));
  const out = Buffer.alloc(28 + json.length + bin.length);
  out.write("glTF");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12);
  out.write("JSON", 16);
  json.copy(out, 20);
  out.writeUInt32LE(bin.length, 20 + json.length);
  out.write("BIN\0", 24 + json.length);
  bin.copy(out, 28 + json.length);
  return out;
}

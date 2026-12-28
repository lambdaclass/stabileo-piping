import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { jointModel, jointMaxRadialMm } from '../src/joint-model.ts';

const specs = [
  { kind: 'singleBellows', lengthMm: 600, pipeOdMm: 219.1, bellowsOdMm: 290 },
  { kind: 'singleBellows', lengthMm: 1.5 * 100, pipeOdMm: 100, bellowsOdMm: 105 },
  { kind: 'singleBellows', lengthMm: 12 * 100, pipeOdMm: 100, bellowsOdMm: 200 },
  { kind: 'tiedUniversal', lengthMm: 1800, pipeOdMm: 323.9, bellowsOdMm: 420 },
  { kind: 'tiedUniversal', lengthMm: 1.5 * 100, pipeOdMm: 100, bellowsOdMm: 105 },
  { kind: 'tiedUniversal', lengthMm: 12 * 100, pipeOdMm: 100, bellowsOdMm: 200 },
  { kind: 'tiedUniversal', lengthMm: 1.5 * 100, pipeOdMm: 100, bellowsOdMm: 200 },
];
const label = (s) => `${s.kind} L=${s.lengthMm} pipe=${s.pipeOdMm} bellows=${s.bellowsOdMm}`;

const meshes = (group) => {
  const out = [];
  group.traverse((o) => o.isMesh && out.push(o));
  return out;
};
const byName = (group, name) => {
  const mesh = group.getObjectByName(name);
  assert.ok(mesh, `missing component "${name}"`);
  return mesh;
};
/** Vertex extents of one mesh: x, y, z ranges and radial range about the X axis. */
const extents = (mesh) => {
  const p = mesh.geometry.getAttribute('position');
  const e = { x: [Infinity, -Infinity], y: [Infinity, -Infinity], z: [Infinity, -Infinity], r: [Infinity, -Infinity] };
  for (let i = 0; i < p.count; i++) {
    const v = { x: p.getX(i), y: p.getY(i), z: p.getZ(i) };
    v.r = Math.hypot(v.y, v.z);
    for (const k of ['x', 'y', 'z', 'r']) {
      e[k][0] = Math.min(e[k][0], v[k]);
      e[k][1] = Math.max(e[k][1], v[k]);
    }
  }
  return e;
};
const near = (actual, expected, tol, message) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${message}: ${actual} vs ${expected} (tol ${tol})`);

for (const spec of specs) {
  test(`envelope, axis and radial size — ${label(spec)}`, () => {
    const group = jointModel(spec);
    assert.ok(group instanceof THREE.Group);
    const tol = spec.lengthMm * 1e-5;
    let rMax = 0;
    const box = { x: [Infinity, -Infinity], y: [Infinity, -Infinity], z: [Infinity, -Infinity] };
    for (const mesh of meshes(group)) {
      // Everything is baked into the geometry, so vertices are already in group space.
      assert.ok(mesh.matrix.equals(new THREE.Matrix4()), `${mesh.name} has a local transform`);
      const e = extents(mesh);
      for (const k of ['x', 'y', 'z']) {
        box[k][0] = Math.min(box[k][0], e[k][0]);
        box[k][1] = Math.max(box[k][1], e[k][1]);
      }
      rMax = Math.max(rMax, e.r[1]);
    }
    near(box.x[0], -spec.lengthMm / 2, tol, 'min x');
    near(box.x[1], spec.lengthMm / 2, tol, 'max x');
    near(box.y[0], -box.y[1], tol, 'y symmetric about the axis');
    near(box.z[0], -box.z[1], tol, 'z symmetric about the axis');

    const reported = jointMaxRadialMm(spec);
    assert.equal(group.userData.maxRadialMm, reported);
    assert.ok(rMax <= reported + tol, `geometry radius ${rMax} exceeds reported ${reported}`);
    assert.ok(rMax >= reported * 0.98, `reported radius ${reported} is loose against ${rMax}`);
  });

  test(`meshes are sound — ${label(spec)}`, () => {
    const group = jointModel(spec);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const n = new THREE.Vector3(), vn = new THREE.Vector3(), face = new THREE.Vector3();
    for (const mesh of meshes(group)) {
      const g = mesh.geometry;
      const pos = g.getAttribute('position');
      const nor = g.getAttribute('normal');
      assert.ok(pos.count > 0 && nor && nor.count === pos.count, `${mesh.name} attributes`);
      for (let i = 0; i < pos.count; i++) {
        assert.ok(
          Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)),
          `${mesh.name} has a non-finite vertex`,
        );
        near(vn.fromBufferAttribute(nor, i).length(), 1, 1e-3, `${mesh.name} normal length`);
      }
      // Triangle winding agrees with the shading normals, so front faces point outward.
      const idx = g.getIndex();
      const count = idx ? idx.count : pos.count;
      const at = (i) => (idx ? idx.getX(i) : i);
      let checked = 0;
      for (let i = 0; i < count; i += 3) {
        a.fromBufferAttribute(pos, at(i));
        b.fromBufferAttribute(pos, at(i + 1));
        c.fromBufferAttribute(pos, at(i + 2));
        face.subVectors(b, a).cross(n.subVectors(c, a));
        if (face.length() < 1e-9 * spec.lengthMm ** 2) continue;
        n.set(0, 0, 0);
        for (let k = 0; k < 3; k++) n.add(vn.fromBufferAttribute(nor, at(i + k)));
        assert.ok(face.dot(n) > 0, `${mesh.name} triangle ${i / 3} is wound against its normals`);
        checked++;
      }
      assert.ok(checked > 0, `${mesh.name} has no usable triangles`);
    }
  });

  test(`components and corrugation — ${label(spec)}`, () => {
    const group = jointModel(spec);
    const all = meshes(group);
    const names = all.map((m) => m.name);
    assert.ok(names.every(Boolean), 'every mesh is named');
    assert.equal(new Set(names).size, names.length, 'names are unique');
    const tied = spec.kind === 'tiedUniversal';
    const tol = spec.lengthMm * 1e-5;

    for (const end of ['a', 'b']) {
      const sign = end === 'a' ? -1 : 1;
      const face = extents(byName(group, `flange-face-${end}`));
      near(sign > 0 ? face.x[1] : face.x[0], (sign * spec.lengthMm) / 2, tol, `flange face ${end} on the end plane`);
      const flange = extents(byName(group, `flange-${end}`));
      assert.ok(flange.r[1] > spec.bellowsOdMm / 2, 'flange is wider than the bellows');
      assert.ok(flange.r[0] < spec.pipeOdMm / 2, 'flange is bored');
      byName(group, `neck-${end}`);
    }

    const bellowsNames = tied ? ['bellows-a', 'bellows-b'] : ['bellows'];
    assert.deepEqual(names.filter((nm) => /^bellows(-[ab])?$/.test(nm)).sort(), bellowsNames);
    for (const name of bellowsNames) {
      const mesh = byName(group, name);
      const e = extents(mesh);
      // A real surface of revolution: full diameter in both transverse directions.
      near(e.y[1] - e.y[0], spec.bellowsOdMm, spec.bellowsOdMm * 0.01, `${name} extent in y`);
      near(e.z[1] - e.z[0], spec.bellowsOdMm, spec.bellowsOdMm * 0.01, `${name} extent in z`);
      near(e.r[0], spec.pipeOdMm / 2, tol, `${name} root radius`);
      near(e.r[1], spec.bellowsOdMm / 2, tol, `${name} crest radius`);
      // Count crests along one meridian (the z = 0, y > 0 line).
      const p = mesh.geometry.getAttribute('position');
      const meridian = [];
      for (let i = 0; i < p.count; i++) {
        if (Math.abs(p.getZ(i)) < 1e-6 * spec.bellowsOdMm && p.getY(i) > 0) meridian.push([p.getX(i), p.getY(i)]);
      }
      meridian.sort((u, v) => u[0] - v[0]);
      const profile = meridian.filter((v, i) => i === 0 || v[0] - meridian[i - 1][0] > tol);
      let crests = 0;
      for (let i = 1; i < profile.length - 1; i++) {
        if (profile[i][1] > profile[i - 1][1] && profile[i][1] >= profile[i + 1][1]) crests++;
      }
      assert.equal(crests, group.userData.convolutions, `${name} crest count`);
      assert.ok(crests >= 3, `${name} has at least three convolutions`);
    }

    if (!tied) {
      assert.ok(!names.some((nm) => /^(tie-rod|lug|nut|center-pipe)/.test(nm)), 'single bellows has no tie hardware');
      const e = extents(byName(group, 'bellows'));
      near(e.x[0], -e.x[1], tol, 'single bellows is centred');
      return;
    }

    const bA = extents(byName(group, 'bellows-a'));
    const bB = extents(byName(group, 'bellows-b'));
    assert.ok(bA.x[1] < 0 && bB.x[0] > 0, 'bellows sit either side of the centre');
    near(bA.x[0], -bB.x[1], tol, 'bellows mirrored');
    const centre = extents(byName(group, 'center-pipe'));
    near(centre.x[0], bA.x[1], tol, 'centre pipe starts at bellows a');
    near(centre.x[1], bB.x[0], tol, 'centre pipe ends at bellows b');
    near(centre.r[1], spec.pipeOdMm / 2, tol, 'centre pipe radius');

    assert.equal(names.filter((nm) => nm.startsWith('tie-rod-')).length, 2);
    assert.equal(names.filter((nm) => nm.startsWith('lug-')).length, 4);
    assert.equal(names.filter((nm) => nm.startsWith('nut-')).length, 8);
    for (const [side, sign] of [['pos-y', 1], ['neg-y', -1]]) {
      const rod = extents(byName(group, `tie-rod-${side}`));
      const yMid = (rod.y[0] + rod.y[1]) / 2;
      near(yMid, sign * group.userData.tieRodOffsetMm, tol, `rod ${side} offset`);
      near((rod.z[0] + rod.z[1]) / 2, 0, tol, `rod ${side} lies in the XY plane`);
      assert.ok(Math.min(Math.abs(rod.y[0]), Math.abs(rod.y[1])) > spec.bellowsOdMm / 2, 'rod clears the bellows');
      near(rod.x[0], -rod.x[1], tol, 'rod centred');
      assert.ok(rod.x[1] - rod.x[0] > 0.8 * spec.lengthMm, 'rod runs the full joint');
      assert.ok(rod.x[1] < spec.lengthMm / 2, 'rod stays inside the end planes');
      for (const end of ['a', 'b']) {
        const s = end === 'a' ? -1 : 1;
        const lug = extents(byName(group, `lug-${end}-${side}`));
        const outer = extents(byName(group, `nut-${end}-${side}-outer`));
        const inner = extents(byName(group, `nut-${end}-${side}-inner`));
        assert.ok(lug.y[0] * sign > 0 || lug.y[1] * sign > 0, 'lug on its own side');
        assert.ok(lug.y[0] < yMid && yMid < lug.y[1], 'rod passes through the lug');
        assert.ok(Math.min(Math.abs(lug.y[0]), Math.abs(lug.y[1])) < spec.pipeOdMm / 2, 'lug is rooted in the pipe wall');
        assert.ok(lug.x[0] * s > 0 && Math.abs(lug.x[1 * (s > 0)]) > Math.abs(s > 0 ? bB.x[1] : bA.x[0]), 'lug outboard of bellows');
        // Along the rod from the centre outward: inner nut, lug, outer nut, rod end.
        const out = (e) => (s > 0 ? e.x : [-e.x[1], -e.x[0]]);
        near(out(inner)[1], out(lug)[0], tol, 'inner nut seats on the lug');
        near(out(outer)[0], out(lug)[1], tol, 'outer nut seats on the lug');
        assert.ok(out(outer)[1] < rod.x[1], 'rod protrudes past the outer nut');
        for (const nut of [outer, inner]) {
          near((nut.y[0] + nut.y[1]) / 2, yMid, tol, 'nut is on the rod');
          assert.ok(nut.r[0] > spec.bellowsOdMm / 2, 'nut clears the bellows radially');
        }
      }
    }
  });
}

test('strokes are ignored: the model is always neutral', () => {
  for (const kind of ['singleBellows', 'tiedUniversal']) {
    const spec = { kind, lengthMm: 900, pipeOdMm: 168.3, bellowsOdMm: 230 };
    const neutral = meshes(jointModel(spec));
    const moved = meshes(jointModel({ ...spec, axialMm: 25, lateralMm: -40, angularMrad: 130 }));
    assert.deepEqual(moved.map((m) => m.name), neutral.map((m) => m.name));
    neutral.forEach((mesh, i) => {
      assert.deepEqual(
        moved[i].geometry.getAttribute('position').array,
        mesh.geometry.getAttribute('position').array,
        mesh.name,
      );
    });
  }
});

test('nothing is shared between calls and the group holds only meshes', () => {
  const spec = { kind: 'tiedUniversal', lengthMm: 1500, pipeOdMm: 273, bellowsOdMm: 350 };
  const first = jointModel(spec);
  const second = jointModel(spec);
  assert.notEqual(first, second);
  const a = meshes(first);
  const b = meshes(second);
  const geometries = new Set(a.map((m) => m.geometry));
  const materials = new Set(a.map((m) => m.material));
  assert.equal(geometries.size, a.length, 'one geometry per mesh');
  for (const mesh of b) {
    assert.ok(!geometries.has(mesh.geometry), `${mesh.name} geometry is shared across calls`);
    assert.ok(!materials.has(mesh.material), `${mesh.name} material is shared across calls`);
  }
  // Disposing one model must leave the other usable.
  a.forEach((m) => { m.geometry.dispose(); m.material.dispose(); });
  assert.ok(b.every((m) => m.geometry.getAttribute('position').count > 0));

  first.traverse((o) => {
    if (o === first) return;
    assert.ok(o.isMesh, `unexpected ${o.type} "${o.name}" in the model`);
    assert.equal(o.castShadow, false);
    assert.equal(o.receiveShadow, false);
    assert.equal(o.parent, first, 'flat hierarchy');
  });
  const colour = (name) => first.getObjectByName(name).material.color.getHex();
  assert.notEqual(colour('bellows-a'), colour('center-pipe'));
  assert.notEqual(colour('tie-rod-pos-y'), colour('bellows-a'));
  assert.notEqual(colour('flange-face-a'), colour('flange-a'));
  assert.notEqual(colour('nut-a-pos-y-outer'), colour('lug-a-pos-y'));
});

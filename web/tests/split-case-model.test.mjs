import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { buildSplitCaseModel } from "../src/split-case-model.ts";
import { buildPump, HEX } from "../src/viewer-components.ts";
import { MeshBatch } from "../src/viewer-parts.ts";
import { pumpFrame } from "../src/pump-frame.ts";
import { getPipeOdM } from "../src/pipe-od.ts";

const { network } = JSON.parse(readFileSync(
  new URL("../../docs/examples/cooling-water-p101.json", import.meta.url), "utf8"));
const pump = network.edges.find(e => e.id === 18);
const positions = [pump.from, pump.to].map(id =>
  new THREE.Vector3(...network.nodes.find(n => n.id === id).position));
const od = getPipeOdM(pump.kind.dn);
const radius = 1.15*od + .06;

test("P-101 retains its two directed nozzle paths and flange faces when changing the casing", () => {
  assert.deepEqual([pump.from, pump.to], [19, 20]);
  const { shaftAxis, centerM } = network.stressData.pumps[pump.id];
  assert.deepEqual(shaftAxis, [0, 1, 0]);
  // The drawing frame uses X along the shaft, Y towards suction. Both
  // connections in this public model are on plant X, 450 mm from centre.
  const frame = pumpFrame({ centerM, shaftAxis, nozzles: [
    { position:[0,.45,0], axisGlobal:[-1,0,0] },
    { position:[0,-.45,0], axisGlobal:[1,0,0] },
  ] }, ...positions);
  assert.ok(frame);
  const snapshot = frame.body.clone();
  const draw = split => {
    const profiles = [], faces = [];
    const sink = {
      flangeProfile(key, end) { profiles.push([key, end]); },
      add(_, geo, placement, color) {
        if (color.hex === HEX.gasket && placement && !placement.equals(frame.body))
          faces.push(new THREE.Vector3().setFromMatrixPosition(placement));
        geo.dispose();
      },
    };
    const built = buildPump(sink, frame.body, pump.id, positions[0].distanceTo(positions[1]),
      od, od, od, 24, frame, split);
    assert.deepEqual(profiles, [["edge:18",0], ["edge:18",1]]);
    assert.deepEqual(faces, positions);
    assert.deepEqual(built.flangeCenters, positions);
    assert.deepEqual(built.necks.map(points => points.at(-1)), positions);
    return built;
  };
  const generic = draw(false), split = draw(true);
  assert.deepEqual(split.necks, generic.necks);
  assert.notDeepEqual(split.localBounds, generic.localBounds);
  assert.deepEqual(frame.body, snapshot);
  assert.ok(positions.every(p => !split.bodyBounds.containsPoint(p)));
});

test("The horizontal split, bearings and guarded drive follow the frame and remain pickable at both detail levels", () => {
  for (const seg of [8, 24]) {
    const frame = new THREE.Matrix4().makeRotationZ(.735).setPosition(4.5, -1, 1.1);
    const batch = new MeshBatch(new THREE.MeshStandardMaterial({ vertexColors: true }));
    const parts = [];
    const built = buildSplitCaseModel({
      add(finish, geo, placement, color, key) {
        assert.equal(key, "edge:18");
        assert.equal(placement, frame);
        assert.ok(finish === "paint" || finish === "metal");
        if (color.kind === "edge")
          assert.deepEqual(color, {kind:"edge", edgeId:18, role:"body", modelHex:HEX.pumpCasing});
        geo.computeBoundingBox();
        parts.push({color, box:geo.boundingBox.clone()});
        batch.add(geo, placement, color, key);
      },
    }, frame, pump.id, radius, seg);
    const seam = parts.find(p => p.color.hex === HEX.gasket && p.box.containsPoint(new THREE.Vector3()));
    assert.ok(seam && seam.box.max.z < .04*radius && seam.box.max.x > radius && seam.box.max.y > radius);
    for (const sign of [-1,1]) {
      // A bearing reaches past either end of the casing, along local Y.
      const point = new THREE.Vector3(0, sign*1.4*radius, 0);
      assert.ok(parts.some(p => p.color.kind === "edge" && p.box.containsPoint(point)));
    }
    for (const hex of [HEX.bolt, HEX.couplingGuard, HEX.motor, HEX.baseplate])
      assert.ok(parts.some(p => p.color.hex === hex));
    const mesh = batch.build(false);
    const part = batch.partGeometry("edge:18");
    assert.equal(part.index.count, mesh.geometry.index.count);
    assert.ok(part.attributes.normal.array.every(Number.isFinite));
    assert.ok(part.attributes.position.array.every(Number.isFinite));
    assert.ok(built.bodyBounds.clone().expandByScalar(1e-6).containsBox(mesh.geometry.boundingBox));
    assert.deepEqual(built.bodyBounds, built.localBounds.clone().applyMatrix4(frame));
    part.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

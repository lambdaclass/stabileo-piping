import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { restoreLineSpecs } from "../src/line-spec.ts";
import { equipmentPorts, inspectEquipment, equipmentCsv, layoutEquipment } from "../src/plant-equipment.ts";
import { equipmentMesh } from "../src/plant-equipment-mesh.ts";
import { Vector3 } from "three";

const fixture = () =>
  normalizeBundle(JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url))))
    .network;
const v = {
  nodeId: 1,
  tag: "V-101",
  kind: "vessel",
  dn: 150,
  nozzle: "N1",
  diameterM: 1.4,
  lengthM: 1.4,
  projectionM: 0.35,
};
const hx = {
  nodeId: 18,
  tag: "HX-201",
  kind: "exchanger",
  dn: 150,
  nozzle: "N1",
  diameterM: 0.9,
  lengthM: 3.2,
  projectionM: 0.35,
};
const specs = [v, hx];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " vs " + b);

test("P-101 shell and nozzle orientation follows each terminal independently of run order", () => {
  const net = fixture();
  const copy = structuredClone(net);
  assert.deepEqual([...equipmentPorts(net).keys()], [1, 18]);
  const { placed, errors } = inspectEquipment(net, specs);
  assert.equal(errors.size, 0);
  const vessel = placed.get(1),
    exchange = placed.get(18);
  assert.equal(vessel.axial, false);
  assert.deepEqual(vessel.outward, [1, 0, 0]);
  assert.equal(exchange.axial, true);
  assert.deepEqual(exchange.outward, [-1, 0, 0]);
  close(vessel.centre[0], -1.05);
  close(exchange.centre[0], 18.675);
  assert.deepEqual(copy, net);
  for (const edge of net.edges) [edge.from, edge.to] = [edge.to, edge.from];
  assert.deepEqual(inspectEquipment(net, specs).placed, placed);
});

test("Shell geometry and two heads touch the specified nozzle axis at the projection", () => {
  const net = fixture();
  for (const vertical of [false, true]) {
    if (vertical) {
      net.nodes.find((n) => n.id === 2).position = [0, 0, 2];
      net.nodes.find((n) => n.id === 17).position = [16.5, 4, 3];
    }
    const { placed } = inspectEquipment(net, specs);
    assert.equal(placed.size, 2);
    for (const e of placed.values()) {
      const axis = new Vector3(...e.axis),
        outward = new Vector3(...e.outward);
      close(Math.abs(outward.dot(axis)), e.axial ? 1 : 0);
      const centre = new Vector3(...e.centre),
        face = new Vector3(...e.face);
      const shellReach = e.axial ? e.lengthM / 2 + e.diameterM / 4 : e.diameterM / 2;
      close(centre.distanceTo(face), shellReach + e.projectionM);
      let count = 0;
      const bounds = equipmentMesh(
        {
          add: (_finish, g, f, _c, key) => {
            assert.equal(key, "node:" + e.nodeId);
            const vertices = g.getAttribute("position");
            assert.ok(vertices.count > 0);
            assert.ok([...vertices.array].every(Number.isFinite));
            assert.ok(f.elements.every(Number.isFinite));
            count++;
            g.dispose();
          },
        },
        e,
        "node:" + e.nodeId,
      );
      assert.ok(count >= 8 && bounds.containsPoint(centre) && bounds.containsPoint(face));
    }
  }
});

test("Unsupported ports, changed diameters and stale references block export without hiding valid rows", () => {
  const net = fixture();
  net.plantEquipment = specs;
  net.edges.find((e) => e.id === 1).kind.dn = 100;
  assert.deepEqual([...layoutEquipment(net).keys()], [18]);
  assert.throws(() => equipmentCsv(net, specs), /Confirm/);
  net.nodes.find((n) => n.id === 18).hydraulic = { kind: "tank" };
  assert.equal(layoutEquipment(net).size, 0);
  const sloped = fixture();
  sloped.nodes.find((n) => n.id === 2).position[2] += 0.1;
  sloped.stressData = { sections: { 17: { odM: 0.177, wallM: 0.008, rigidMassKg: 0 } } };
  assert.equal(equipmentPorts(sloped).size, 0);
  assert.throws(() => equipmentCsv(sloped, specs), /pipe end/);
});

test("Equipment register rejects duplicate terminals, unsafe fields and invalid dimensions", () => {
  const net = fixture();
  for (const bad of [
    { ...hx, nodeId: 1 },
    { ...hx, tag: " v-101 " },
    { ...hx, tag: " " },
    { ...hx, nozzle: "x\ny" },
    { ...hx, lengthM: 0.101 },
    { ...hx, diameterM: NaN },
    { ...hx, projectionM: 0 },
    null,
    {},
  ]) {
    assert.throws(() => equipmentCsv(net, [v, bad]));
  }
  assert.equal(inspectEquipment(net, [v, { ...v, tag: "V-102" }]).placed.size, 0);
});

test("Equipment references survive project roundtrip and CSV uses current geometry, line and recorded OD", () => {
  const initial = fixture();
  initial.plantEquipment = [v, { ...hx, tag: '=hello,"x"' }];
  initial.edges[0].lineSpec = { number: "CW-101", service: "Water", pipingClass: "" };
  const saved = JSON.parse(JSON.stringify(initial));
  const net = fixture();
  restoreLineSpecs(saved, net);
  assert.deepEqual(net.plantEquipment, initial.plantEquipment);
  const reloaded = normalizeBundle({ network: saved }).network;
  assert.deepEqual(reloaded.plantEquipment, initial.plantEquipment);
  net.stressData = { sections: { 1: { odM: 0.166, wallM: 0.005 } } };
  net.nodes.find((n) => n.id === 1).position = [-2, 0, 1.1];
  const csv = equipmentCsv(net, net.plantEquipment);
  assert.match(csv, /"CW-101",150,166,1400,1400,350,-2,0,1.1/);
  assert.match(csv, /"'=hello,""x"""/);
  assert.equal(csv.trim().split("\r\n").length, 3);
});

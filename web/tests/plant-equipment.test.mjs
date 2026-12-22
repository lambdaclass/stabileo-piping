import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { restoreLineSpecs } from "../src/line-spec.ts";
import {
  equipmentPorts,
  equipmentShellOwners,
  inspectEquipment,
  equipmentCsv,
  layoutEquipment,
} from "../src/plant-equipment.ts";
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

// N18 ends the line on the left head. Move N1 to the right head and add a
// vertical branch end N101 for a radial nozzle 1 m from mid-length.
const channel = { ...hx, nozzle: "N1" };
const outlet = { ...hx, nodeId: 1, nozzle: "N2" };
const shellSide = { ...hx, nodeId: 101, nozzle: "N3" };
function station() {
  const net = fixture();
  const node = (id) => net.nodes.find((n) => n.id === id);
  const [x, y, z] = node(18).position;
  // Two projections, the straight shell and two D/4 heads.
  const span = 2 * 0.35 + 3.2 + 2 * (0.9 / 4);
  node(1).position = [x + span, y, z];
  node(2).position = [x + span + 2, y, z];
  const top = [x + span / 2 + 1, y, z + 0.45 + 0.35];
  net.nodes.push({ ...structuredClone(node(1)), id: 101, position: top });
  net.nodes.push({ ...structuredClone(node(2)), id: 102, position: [top[0], top[1], top[2] + 2] });
  const run = structuredClone(net.edges.find((e) => e.id === 1));
  net.edges.push({ ...run, id: 101, from: 101, to: 102 });
  return { net, node };
}
function draw(e, drawShell) {
  let parts = 0;
  const sink = {
    add: (_finish, g) => {
      parts++;
      g.dispose();
    },
  };
  const bounds = equipmentMesh(sink, e, "node:" + e.nodeId, drawShell);
  return { parts, bounds };
}

test("Opposed axial and radial nozzles share one located shell in any register order", () => {
  const { net } = station();
  const before = structuredClone(net);
  for (const rows of [
    [channel, outlet, shellSide],
    [shellSide, outlet, channel],
  ]) {
    const { placed, errors } = inspectEquipment(net, rows);
    assert.deepEqual([...errors.values()], []);
    assert.deepEqual(
      [...placed.keys()],
      rows.map((r) => r.nodeId),
    );
    const all = [...placed.values()];
    for (const e of all) {
      assert.deepEqual(e.centre, all[0].centre);
      assert.deepEqual(e.axis, all[0].axis);
      assert.equal(e.shellNodeId, all[0].shellNodeId);
    }
    assert.deepEqual(placed.get(18).outward, [-1, 0, 0]);
    assert.deepEqual(placed.get(1).outward, [1, 0, 0]);
    assert.deepEqual(
      [18, 1, 101].map((id) => placed.get(id).axial),
      [true, true, false],
    );
  }
  assert.deepEqual(net, before);
  const csv = equipmentCsv(net, [channel, outlet, shellSide]);
  assert.equal(csv.trim().split("\r\n").length, 4);
  assert.match(csv, /"HX-201","exchanger","N2",1,1,/);
});

test("A shared shell is drawn once and every nozzle keeps its neck", () => {
  const { net } = station();
  const { placed } = inspectEquipment(net, [channel, outlet, shellSide]);
  const all = [...placed.values()];
  const drawn = all.map((e) => draw(e));
  const neck = draw(all[0], false).parts;
  assert.ok(drawn[0].parts > neck);
  assert.deepEqual(
    drawn.slice(1).map((d) => d.parts),
    [neck, neck],
  );
  all.forEach((e, i) => assert.ok(drawn[i].bounds.containsPoint(new Vector3(...e.face))));
  assert.deepEqual([...equipmentShellOwners(all)], [18]);
  assert.deepEqual([...equipmentShellOwners(all, (id) => id !== 18)], [1]);
  assert.deepEqual([...equipmentShellOwners(inspectEquipment(fixture(), specs).placed.values())], [1, 18]);
});

test("Shared shells reject conflicting data, repeated nozzle IDs and nozzles that do not meet the shell", () => {
  const { net, node } = station();
  const fails = (rows, message, network = net) => {
    assert.throws(() => equipmentCsv(network, rows), message);
    return inspectEquipment(network, rows);
  };
  for (const change of [{ diameterM: 1 }, { lengthM: 3.3 }, { kind: "vessel" }])
    assert.equal(fails([channel, { ...outlet, ...change }], /same equipment type/).placed.size, 0);
  assert.equal(fails([channel, { ...outlet, tag: "hx-201", nozzle: "n1" }], /Duplicate nozzle/).placed.size, 0);
  fails([channel, { ...outlet, nodeId: 18 }], /already has a nozzle/);
  // The locating nozzle stays drawn when only the second one is misplaced.
  assert.deepEqual([...fails([channel, { ...outlet, projectionM: 0.4 }], /50 mm from/).placed.keys()], [18]);
  // Both nozzles stay unresolved until the one that locates the shell is repaired.
  const stale = fails([shellSide, { ...channel, dn: 100 }], /Repair that nozzle first|Confirm/);
  assert.equal(stale.placed.size, 0);

  const [x, y, z] = node(1).position;
  node(1).position = [x, y + 0.0005, z];
  node(2).position[1] += 0.0005;
  assert.equal(inspectEquipment(net, [channel, outlet]).errors.size, 0);
  node(1).position = [x, y + 0.01, z];
  node(2).position[1] = y + 0.01;
  fails([channel, outlet], /10 mm from/);

  const wide = station();
  for (const id of [101, 102]) wide.node(id).position[0] += 0.6;
  fails([channel, shellSide], /between the heads/, wide.net);

  const twin = station();
  for (const id of [101, 102]) twin.net.nodes.push({ ...structuredClone(twin.node(id)), id: id + 100 });
  twin.net.nodes.slice(-2).forEach((n) => (n.position[0] += 0.1));
  twin.net.edges.push({ ...structuredClone(twin.net.edges.at(-1)), id: 201, from: 201, to: 202 });
  fails([channel, shellSide, { ...shellSide, nodeId: 201, nozzle: "N4" }], /overlaps nozzle N3/, twin.net);
});

test("A malformed locating nozzle cannot shift its shared shell to a radial sibling", () => {
  const { net } = station();
  const invalid = { ...channel, limits: { fx: 1, source: "" } };
  const { placed, errors } = inspectEquipment(net, [invalid, shellSide, outlet]);
  assert.equal(placed.size, 0);
  assert.equal(errors.size, 3);
});

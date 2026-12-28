import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Vector3 } from "three";
import { normalizeBundle } from "../src/types.ts";
import { restoreLineSpecs } from "../src/line-spec.ts";
import { equipmentCsv, equipmentShellOwners, equipmentSpec, inspectEquipment } from "../src/plant-equipment.ts";
import { equipmentMesh } from "../src/plant-equipment-mesh.ts";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + " vs " + b);
const base = {
  kind: "compressor", tag: "K-201", diameterM: 1, lengthM: 3, projectionM: .25, dn: 150,
  nodeId: 18, nozzle: "A", compressor: { axisDeg: 0, stationM: 0, direction: "axial-" },
};
const fixture = () => normalizeBundle(JSON.parse(
  readFileSync(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url))
)).network;

test("P-101 N18 anchors the flat end at the declared projection and preserves the declaration", () => {
  const net = fixture();
  net.plantEquipment = [structuredClone(base)];
  const before = structuredClone(net), saved = JSON.parse(JSON.stringify(net));
  const { placed, errors } = inspectEquipment(net, net.plantEquipment);
  assert.equal(errors.size, 0);
  const p = placed.get(18);
  p.face.forEach((v,i) => close(v, [16.5,4,2.1][i]));
  assert.deepEqual(p.outward, [-1,0,0]);
  p.centre.forEach((v,i) => close(v, [18.25,4,2.1][i]));
  assert.deepEqual(net, before);
  const restored = fixture();
  restoreLineSpecs(saved, restored);
  assert.deepEqual(restored.plantEquipment, [base]);
  assert.deepEqual(normalizeBundle({network:saved}).network.plantEquipment, [base]);
  const csv = equipmentCsv(restored, restored.plantEquipment);
  assert.match(csv, /"Compressor axis \(deg\)","Nozzle station \(mm\)","Nozzle direction"/);
  assert.match(csv, /,0,0,"axial-","Layout only\. No nozzle load or capacity check\."/);
  const {compressor, ...ordinary} = base;
  assert.doesNotMatch(equipmentCsv(net, [{...ordinary,kind:"exchanger"}]), /Compressor axis/);
});

// Synthetic pipe terminals around a horizontal machine. The casing axis has
// direction cosines 3/5 and 4/5. No equipment geometry enters the pipe graph.
function machine() {
  const net = { name: "K-201", nodes: [], edges: [] };
  const rows = [];
  const axisDeg = Math.atan2(4, 3) * 180 / Math.PI;
  const add = (direction, stationM, position, outward) => {
    const id = rows.length + 1;
    const hydraulic = {kind:"junction"};
    net.nodes.push({ id, position, hydraulic },
      { id:100+id, position:position.map((x,j) => x + outward[j]), hydraulic });
    net.edges.push({id, from:id, to:100+id, kind:{kind:"pipe",dn:150}});
    rows.push({...base, nodeId:id, nozzle:"N"+id, compressor:{axisDeg,direction,stationM}});
  };
  // Face coordinates computed directly from centre (10,5,2), radius .5 and .25 projection.
  add("axial-", 0, [8.95,3.60,2], [-3,-4,0]);
  add("axial+", 0, [11.05,6.40,2], [3,4,0]);
  add("left", .5, [9.7,5.85,2], [-4,3,0]);
  add("right", -.5, [10.3,4.15,2], [4,-3,0]);
  add("top", -1, [9.4,4.2,2.75], [0,0,1]);
  add("bottom", 1, [10.6,5.8,1.25], [0,0,-1]);
  return {net, rows, add};
}

test("all six directions locate the same centre, regardless of registration and run order", () => {
  const {net, rows} = machine(), before = structuredClone({net,rows});
  const {placed, errors} = inspectEquipment(net, rows);
  assert.deepEqual([...errors], []);
  assert.deepEqual({net,rows}, before);
  for (const [id, e] of placed) {
    assert.equal(e.shellNodeId, 1);
    assert.equal(e.axial, id <= 2);
    e.centre.forEach((v,i) => close(v, [10,5,2][i]));
    e.axis.forEach((v,i) => close(v, [.6,.8,0][i]));
    const alone = inspectEquipment(net, [rows[id-1]]).placed.get(id);
    alone.centre.forEach((v,i) => close(v, e.centre[i]));
  }
  for (const e of net.edges) [e.from,e.to] = [e.to,e.from];
  assert.deepEqual(inspectEquipment(net, rows.reverse()).placed, placed);
  assert.deepEqual(equipmentShellOwners(placed.values(), id => id > 1), new Set([2]));
});

test("missing declarations and ambiguous or stale settings cannot supply a default direction", () => {
  const c = base.compressor;
  for (const compressor of [undefined, null, {}, {...c,axisDeg:"0"}, {...c,axisDeg:-1}, {...c,axisDeg:360},
    {...c,axisDeg:NaN}, {...c,direction:"right?"}, {...c,stationM:Infinity}, {...c,stationM:.01},
    {...c,stationM:null}, {...c,extra:1}])
    assert.throws(() => equipmentSpec({...base,compressor}), /compressor/i);
  assert.throws(() => equipmentSpec({...base, kind:"vessel"}), /compressor/i);
});

test("moved, reoriented or conflicting ports withhold the whole machine and block its export", () => {
  for (const change of [
    ({rows}) => rows[4].compressor.direction = "bottom",
    ({rows}) => rows[4].compressor.axisDeg += 1,
    ({rows}) => rows[3].compressor.stationM = 1.45,
    ({rows}) => rows[2].compressor.stationM += .0011,
    ({rows}) => rows[3].projectionM += .01,
    ({rows}) => rows[3].nozzle = "n1",
    ({net}) => net.nodes.find(n => n.id === 106).position[0] += .02,
    ({net}) => net.edges[2].kind.dn = 100,
    ({add}) => add("top", -.96, [9.424,4.232,2.75], [0,0,1]),
  ]) {
    const m = machine();
    change(m);
    const result = inspectEquipment(m.net,m.rows);
    assert.equal(result.placed.size, 0, String(change));
    assert.equal(result.errors.size, m.rows.length);
    assert.throws(() => equipmentCsv(m.net,m.rows));
  }
  const {net,rows} = machine();
  rows[2].compressor.stationM += .0009;
  assert.equal(inspectEquipment(net, rows).errors.size, 0);
});

test("one bolted casing, flat ends, clear skid centre and a separate neck for every terminal", () => {
  const {net, rows} = machine();
  const {placed} = inspectEquipment(net, rows);
  for (const [id,e] of placed) {
    const key = "node:" + id, centre = new Vector3(...e.centre), axis = new Vector3(...e.axis);
    const stations = [];
    let necks = 0, bolts = 0, rails = 0;
    const bounds = equipmentMesh({add(_finish, g, f, _color, k) {
      assert.equal(k,key);
      const neck = new Vector3().setFromMatrixPosition(f).distanceTo(centre) > 1e-6;
      if (neck) {
        necks++;
        assert.deepEqual(new Vector3().setFromMatrixPosition(f).toArray(), e.face);
        close(new Vector3().setFromMatrixColumn(f,0).dot(new Vector3(...e.outward)),1);
      }
      if (g.type === "CylinderGeometry" && g.parameters.radialSegments === 6) bolts++;
      const p = g.getAttribute("position");
      let rail = false;
      for (let i = 0; i < p.count; i++) {
        const q = new Vector3().fromBufferAttribute(p,i).applyMatrix4(f).sub(centre);
        assert.ok(q.toArray().every(Number.isFinite));
        if (!neck) stations.push(q.dot(axis));
        if (!neck && q.z < -.59) {
          assert.ok(Math.abs(-.8*q.x+.6*q.y) > .5);
          rail = true;
        }
      }
      if (rail) rails++;
      g.dispose();
    }}, e, key);
    assert.ok(bounds.containsPoint(new Vector3(...e.face)));
    assert.ok(necks >= 4);
    if (id === 1) {
      close(Math.max(...stations),1.5);
      close(Math.min(...stations),-1.5);
      assert.equal(bolts,24);
      assert.equal(rails,2);
    } else assert.equal(stations.length,0);
  }
});

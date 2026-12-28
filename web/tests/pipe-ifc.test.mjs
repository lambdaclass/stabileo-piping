import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeIfc } from "../src/pipe-ifc.ts";
import { normalizeBundle } from "../src/types.ts";

const net = normalizeBundle(JSON.parse(readFileSync(
  new URL("../../docs/examples/cooling-water-review.json", import.meta.url), "utf8"))).network;
const project = "demo-cw/22";
const file = (name, text) => {
  if (process.env.PIPE_IFC_EXPORTS) writeFileSync(join(process.env.PIPE_IFC_EXPORTS, name + ".ifc"), text);
};
const guid = (text, type) => [...text.matchAll(new RegExp("=" + type + "\\('([^']+)'", "g"))].map(m => m[1]);

test("public node-to-node axes cover only the requested scope and warn at adjacent bends", () => {
  const original = structuredClone(net);
  const all = pipeIfc(net, project);
  assert.deepEqual(net, original);
  assert.deepEqual(all.exported, [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,19]);
  assert.match(all.text,/Omitted E18 - Pump/);
  assert.deepEqual(all.skipped.at(-1), { id: 18, reason: "Pump" });
  assert.match(all.text, /Selected 19, exported 18, skipped 1/);
  assert.equal(guid(all.text, "IFCPIPESEGMENT").length, 18);
  assert.equal(guid(all.text, "IFCDISTRIBUTIONSYSTEM").length, 2);
  assert.doesNotMatch(all.text, /IFCEXTRUDEDAREASOLID|IFCSWEPTDISKSOLID|IFCQUANTITY|IFCPUMP/);
  const discharge = net.edges.filter(e => e.lineSpec?.number === "CW-102").map(e => e.id);
  const first = [19, 8, 9, 10, 11, 12], second = [13, 14, 15, 16, 17];
  const scope = pipeIfc(net, project, discharge);
  const a = pipeIfc(net, project, first), b = pipeIfc(net, project, second);
  assert.deepEqual(scope.exported, [8,9,10,11,12,13,14,15,16,17,19]);
  assert.deepEqual(a.exported, [8,9,10,11,12,19]);
  assert.deepEqual(b.exported, [13,14,15,16,17]);
  assert.doesNotMatch(scope.text, /CW-101/);
  const single = pipeIfc(net, project, [3]);
  assert.match(single.text, /Node-to-node axis N3 to N4\. Bend vertex at N3\./);
  assert.doesNotMatch(pipeIfc(net, project, [7]).text, /Bend vertex/);
  for (const [name, result] of Object.entries({ all, discharge: scope, spool: a, second: b })) file(name, result.text);
});

test("IFC identifiers survive selection, edits and reordering and separate projects", () => {
  const baseline = pipeIfc(net, project, [3]).text;
  const revised = structuredClone(net);
  revised.name = "Revision 2";
  revised.edges.reverse();
  revised.nodes.find(n => n.id === 4).position = [-2, 1.25, 8];
  const update = pipeIfc(revised, project, [7, 3]).text;
  const other = pipeIfc(net, project + "-different", [3]).text;
  const before = guid(baseline, "IFC[A-Z]+");
  assert.equal(before.length, 7);
  assert.equal(new Set(before).size, 7);
  for (const id of before) {
    assert.match(id, /^[0-3][0-9A-Za-z_$]{21}$/);
    const relation=["IFCRELCONTAINEDINSPATIALSTRUCTURE","IFCRELASSIGNSTOGROUP"]
      .some(type=>guid(baseline,type).includes(id));
    assert.equal(update.includes("'" + id + "'"),!relation);
    assert.ok(!other.includes("'" + id + "'"));
  }
  assert.ok(!baseline.includes(project));
  assert.deepEqual(guid(pipeIfc(net, project, [3, 7]).text, "IFC[A-Z]+"), guid(update, "IFC[A-Z]+"));
  revised.edges.find(e => e.id === 3).lineSpec.number = "New service";
  const moved = pipeIfc(revised, project, [3]).text;
  assert.deepEqual(guid(moved, "IFCPIPESEGMENT"), guid(baseline, "IFCPIPESEGMENT"));
  assert.notDeepEqual(guid(moved, "IFCDISTRIBUTIONSYSTEM"), guid(baseline, "IFCDISTRIBUTIONSYSTEM"));
});

test("off-axis and vertical pipes retain direction, no inferred line, STEP-safe line names", () => {
  const demo = structuredClone(net);
  const points = [[-4, 0.1, 2], [1, -0.9, 5], [1, -0.9, 1]];
  for (const [i, p] of points.entries()) demo.nodes.find(n => n.id === [6, 7, 19][i]).position = p;
  delete demo.edges.find(e => e.id === 7).lineSpec;
  demo.edges.find(e => e.id === 6).lineSpec.number = "Área'B\\水🚿";
  const { text } = pipeIfc(demo, project, [7, 6]);
  assert.match(text, /^([ -~]*\n)+$/);
  assert.equal(guid(text, "IFCDISTRIBUTIONSYSTEM").length, 1);
  assert.equal(guid(text, "IFCRELASSIGNSTOGROUP").length, 1);
  assert.match(text, /rea''B\\X2\\005C\\X0\\/);
  assert.match(text, /IFCCARTESIANPOINT\(\(-4\.,0\.1,2\.\)\)/);
  assert.match(text, /IFCCARTESIANPOINT\(\(5\.,-1\.,3\.\)\)/);
  assert.match(text, /IFCCARTESIANPOINT\(\(0\.,0\.,-4\.\)\)/);
  assert.doesNotMatch(pipeIfc(demo, project, [7]).text, /IFCDISTRIBUTIONSYSTEM|IFCRELASSIGNSTOGROUP/);
  file("oblique", text);
});

test("unsupported spans are listed even when none can be exported", () => {
  const model = structuredClone(net);
  model.stressData = {
    sections: { 3: { rigidMassKg: 0 }, 6: { bendArc: { radiusM: 1 } } },
    inlineComponents: { 7: { kind: "inline" } },
    miterBends: { 10: { joints: 2 } }, ciiReducerMidpoints: [13],
  };
  model.edges.find(e => e.id === 16).kind = { kind: "valve" };
  model.edges.find(e => e.id === 17).strainer = { kind: "y" };
  const result = pipeIfc(model, project, [3, 6, 7, 10, 12, 13, 16, 17]);
  assert.equal(result.text, "");
  assert.deepEqual(result.exported, []);
  assert.deepEqual(result.skipped.map(s => s.reason),
    ["Rigid link", "Bend", "Inline component", "Bend", "Reducer", "Reducer", "Valve", "Strainer"]);
});

test("reject ambiguous selection, geometry errors and malformed assignment", () => {
  for (const key of ["", " ", undefined, "key\n", "k\0ey", "a".repeat(256), "\ud800"])
    assert.throws(() => pipeIfc(net, key), /project key/);
  for (const ids of [[], [3, 3], [3, 123456], ["3"], null])
    assert.throws(() => pipeIfc(net, project, ids), /distinct/);
  for (const edit of [
    n => n.edges.push(n.edges[0]),
    n => n.nodes.push(n.nodes[0]),
    (_, e) => e.from = 999,
    (_, e) => e.kind.bendRadiusM = NaN,
    (_, e) => e.lineSpec.number = "line\nbreak",
    (n, e) => n.nodes.find(node => node.id === e.from).position = [1, 2, Infinity],
    (n, e) => n.nodes.find(node => node.id === e.from).position = [1, 2],
    (_, e) => e.to = e.from,
  ]) {
    const model = structuredClone(net);
    edit(model, model.edges.find(e => e.id === 3));
    assert.throws(() => pipeIfc(model, project, [3]));
  }
});

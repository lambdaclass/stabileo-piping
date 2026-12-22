import test from "node:test";
import assert from "node:assert/strict";
import { bomChangesCsv, compareBom } from "../src/revision-bom.ts";

const network = (...masses) => ({
  nodes: [{id: 1, position: [0, 0, 0]}, {id: 2, position: [1, 0, 0]}],
  edges: masses.map(massKg => ({
    from: 1, to: 2, kind: {kind: "valve", dn: 100, schedule: "40", massKg},
  })),
});
const report = data => ({bom: {fittings: [], valvesAndPumps: [], supports: [], insulation: [], ...data}});
const compare = (a, b) => compareBom(report(a), report(b), network(), network());
const elbow = {
  description: "90 deg LR Elbow", primaryDn: 100, schedule: "40", materialName: "Steel",
  count: 2, unitMassKg: 3.3, totalMassKg: 6.6,
};

test("Fitting totals come from the BOM, including mass changes at constant count", () => {
  const other = {...elbow, description: "72 deg Elbow/Bend"};
  const rows = compare({fittings: [elbow, other]}, {fittings: [other, {...elbow, totalMassKg: 7.8}]});
  assert.equal(rows[0].state, "unchanged");
  assert.equal(rows[1].state, "changed");
  assert.deepEqual(rows[1].quantity, [2, 2, 0]);
  assert.deepEqual(rows[1].massKg, [6.6, 7.8, 1.2]);
  for (const delta of [{primaryDn: 125}, {secondaryDn: 80}, {schedule: "80"}, {materialName: "Alloy"}]) {
    const changed = compare({fittings: [elbow]}, {fittings: [{...elbow, ...delta}]});
    assert.deepEqual(changed.map(r => r.state).sort(), ["added", "removed"]);
  }
});

test("Valves distinguish entered, estimated and mixed masses independently of pump estimates", () => {
  const valve = {kind: "valve", dn: 100, schedule: "40", count: 2, totalMassKg: 52};
  const bom = report({valvesAndPumps: [valve, {...valve, kind: "pump"}]});
  const after = network(25, 0);
  after.edges.push({...after.edges[0], to: 1}); // BOM excludes zero-length equipment.
  const invalid = network(25, 27);
  invalid.nodes[1].position[0] = NaN;
  assert.equal(compareBom(bom, bom, after, invalid)[0].basisAfter, "estimated");
  const [v, p] = compareBom(bom, bom, network(25, 27), after);
  assert.deepEqual([v.basisBefore, v.basisAfter, v.state], ["entered", "mixed", "changed"]);
  assert.deepEqual([p.basisBefore, p.basisAfter, p.state], ["estimated", "estimated", "unchanged"]);
  assert.equal(compareBom(bom, bom, after, network(0, undefined))[0].basisAfter, "estimated");
});

test("Support and missing weights remain unavailable in both display data and CSV", () => {
  const rows = compare({fittings: [elbow]}, {
    fittings: [{...elbow, totalMassKg: null}], supports: [{category: "rest", count: 2}],
  });
  assert.deepEqual(rows[0].massKg, [6.6, null, null]);
  assert.equal(rows[0].state, "changed");
  assert.deepEqual(rows[1].quantity, [0, 2, 2]);
  assert.deepEqual(rows[1].massKg, [null, null, null]);
  const csv = bomChangesCsv(rows).trim().split("\r\n").map(line => line.split(","));
  assert.deepEqual(csv.map(row => row.length), [16, 16, 16]);
  assert.deepEqual(csv[2].slice(8, 11), ["", "", ""]);
});

test("Insulation groups use the engine's hundredths and include length, volume and mass", () => {
  const ins = {thicknessMm: 25, densityKgM3: 120, totalLengthM: 2, volumeM3: 0.08, totalMassKg: 9.6};
  const rows = compare({insulation: [ins]}, {insulation: [
    {...ins, thicknessMm: 25.002, totalLengthM: 1.9, volumeM3: 0.07, totalMassKg: 8.4},
    {...ins, densityKgM3: 140, totalMassKg: 11.2},
  ]});
  const changed = rows.find(r => r.state === "changed");
  assert.deepEqual(changed.quantity, [2, 1.9, -0.1]);
  assert.deepEqual(changed.volumeM3, [0.08, 0.07, -0.01]);
  assert.deepEqual(changed.massKg, [9.6, 8.4, -1.2]);
  assert.deepEqual(rows.find(r => r.state === "added").volumeM3, [0, 0.08, 0.08]);
  assert.match(bomChangesCsv(rows), /,0\.08,0\.07,-0\.01\r\n/);
});

test("BOM CSV quotes embedded delimiters and protects formula-like text without altering negative deltas", () => {
  const fitting = {...elbow, description: ' =X("a",2)', materialName: 'Steel\r\n"alloy"'};
  const csv = bomChangesCsv(compare({fittings: [fitting]}, {}));
  assert.ok(csv.includes('"\' =X(""a"",2)"'));
  assert.ok(csv.includes('Steel\r\n""alloy"""'));
  assert.ok(csv.includes(",2,0,-2,6.6,0,-6.6,"));
});

test("Corrupt or incomplete material lists never imply zero quantities", () => {
  assert.throws(() => compareBom({}, report(), network(), network()), /Incomplete/);
  assert.throws(() => compare({fittings: [elbow, elbow]}, {}), /Ambiguous/);
  assert.throws(() => compare({fittings: [{...elbow, count: -1}]}, {}), /Invalid quantity/);
  assert.throws(() => compare({supports: [{category: "unknown", count: 1}]}, {}), /Unknown support/);
});

test("Dry flange and instrument weights compare separately from pipe stock", () => {
  const flange={kind:"flangeSpan",dn:100,schedule:"80",count:1,totalMassKg:9};
  const instrument={...flange,kind:"inlineSpan",totalMassKg:12};
  const rows=compare({valvesAndPumps:[flange,instrument]}, {valvesAndPumps:[{...flange,totalMassKg:11},instrument]});
  assert.deepEqual(rows.find(r=>r.group.section==="flangeSpan").massKg,[9,11,2]);
  assert.equal(rows.find(r=>r.group.section==="inlineSpan").state,"unchanged");
  assert.ok(rows.every(r=>r.group.basis==="entered"));
});

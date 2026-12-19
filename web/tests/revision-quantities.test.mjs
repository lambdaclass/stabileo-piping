import { test } from "node:test";
import assert from "node:assert/strict";
import { compareQuantities, quantitiesCsv } from "../src/revision-quantities.ts";

function bundle(nodes, edges, extras = {}) {
  return {
    network: {
      version: 1,
      name: "Q-REV",
      installTemperatureC: 21,
      fluid: {},
      materials: extras.materials ?? {},
      conditions: [],
      nodes: nodes.map(([id, position]) => ({
        id,
        position,
        hydraulic: { kind: "junction", demandM3S: 0 },
        support: { kind: "free" },
      })),
      edges,
      obstacles: [],
      ...(extras.stressData ? { stressData: extras.stressData } : {}),
    },
    evaluation: {},
  };
}

function pipe(id, from, to, dn, schedule = "40", material = "a106") {
  return { id, from, to, kind: { kind: "pipe", dn, schedule, roughnessM: 4.5e-5 }, material };
}

const header =
  "DN,Schedule,Material,Material name,State,Runs before,Runs after,Runs delta," +
  "Length before (m),Length after (m),Length delta (m),Mass before (kg),Mass after (kg),Mass delta (kg)\n";

test("runs of the same DN, schedule and material aggregate, and identical revisions stay unchanged", () => {
  const nodes = [[1, [0, 0, 0]], [2, [10, 0, 0]], [3, [18, 0, 0]], [4, [18, 0, 6]]];
  const edges = [pipe(1, 1, 2, 200), pipe(2, 2, 3, 200), pipe(3, 3, 4, 100)];
  const rows = compareQuantities(bundle(nodes, edges), bundle(nodes, edges));

  assert.deepEqual(rows.map((r) => [r.dn, r.runsBefore, r.runsAfter, r.lengthBeforeM]), [
    [100, 1, 1, 6],
    [200, 2, 2, 18],
  ]);
  assert.ok(rows.every((r) => r.state === "unchanged" && r.deltaRuns === 0 && r.deltaLengthM === 0));
  assert.ok(rows.every((r) => r.massBeforeKg === null && r.massAfterKg === null && r.deltaMassKg === null));
});

test("a removed group keeps its baseline length and a new group starts from zero", () => {
  const nodes = [[1, [0, 0, 0]], [2, [10, 0, 0]], [3, [10, 0, 6]], [4, [3, 4, 0]]];
  const before = bundle(nodes, [pipe(1, 1, 2, 200), pipe(2, 2, 3, 250)]);
  const after = bundle(nodes, [pipe(1, 1, 2, 200), pipe(3, 1, 4, 150), pipe(4, 4, 4, 150)]);
  const rows = compareQuantities(before, after);

  const removed = rows.find((r) => r.dn === 250);
  assert.equal(removed.state, "removed");
  assert.deepEqual([removed.runsBefore, removed.runsAfter, removed.deltaRuns], [1, 0, -1]);
  assert.deepEqual([removed.lengthBeforeM, removed.lengthAfterM, removed.deltaLengthM], [6, 0, -6]);

  const added = rows.find((r) => r.dn === 150);
  assert.equal(added.state, "added");
  // The self loop is ignored, so only the 5 m run of the 3-4-5 triangle is counted.
  assert.deepEqual([added.runsBefore, added.runsAfter, added.deltaRuns], [0, 1, 1]);
  assert.deepEqual([added.lengthBeforeM, added.lengthAfterM, added.deltaLengthM], [0, 5, 5]);

  assert.equal(rows.find((r) => r.dn === 200).state, "unchanged");
});

test("a DN change is reported as one removed and one added group", () => {
  const nodes = [[1, [0, 0, 0]], [2, [7.5, 0, 0]]];
  const before = bundle(nodes, [pipe(1, 1, 2, 200)]);
  const after = bundle(nodes, [pipe(1, 1, 2, 150)]);
  const rows = compareQuantities(before, after);

  assert.deepEqual(rows.map((r) => [r.dn, r.state, r.lengthBeforeM, r.lengthAfterM, r.deltaLengthM]), [
    [150, "added", 0, 7.5, 7.5],
    [200, "removed", 7.5, 0, -7.5],
  ]);
});

test("a same-DN reroute changes the length while the run count stays", () => {
  const before = bundle([[1, [0, 0, 0]], [2, [10, 0, 0]]], [pipe(1, 1, 2, 100)]);
  const after = bundle([[1, [0, 0, 0]], [2, [10, 0, 0]], [3, [10, 0, 3]]], [pipe(1, 1, 2, 100), pipe(2, 2, 3, 100)]);
  const [row] = compareQuantities(before, after);

  assert.equal(row.state, "changed");
  assert.deepEqual([row.runsBefore, row.runsAfter, row.deltaRuns], [1, 2, 1]);
  assert.deepEqual([row.lengthBeforeM, row.lengthAfterM, row.deltaLengthM], [10, 13, 3]);
});

test("valves and pumps never contribute a run or a length", () => {
  const nodes = [[1, [0, 0, 0]], [2, [4, 0, 0]], [3, [9, 0, 0]]];
  const before = bundle(nodes, [pipe(1, 1, 2, 100)]);
  const after = bundle(nodes, [
    pipe(1, 1, 2, 100),
    { id: 2, from: 2, to: 3, material: "a106", kind: { kind: "valve", dn: 100, schedule: "40", minorLossK: 0.2 } },
    {
      id: 3,
      from: 2,
      to: 3,
      material: "a106",
      kind: { kind: "pump", dn: 100, schedule: "40", curve: { shutoffHeadM: 40, designFlowM3S: 0.01, designHeadM: 30, npshRequiredM: 2 } },
    },
  ]);
  const rows = compareQuantities(before, after);

  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].runsBefore, rows[0].runsAfter, rows[0].lengthAfterM], [1, 1, 4]);
  assert.equal(rows[0].deltaLengthM, 0);
  assert.equal(rows[0].state, "unchanged");
});

test("mass comes from recorded wall geometry only, and stays null when a run lacks it", () => {
  const nodes = [[1, [0, 0, 0]], [2, [10, 0, 0]], [3, [10, 0, 4]]];
  const materials = { a106: { name: "ASTM A106 Gr. B", densityKgM3: 7850 } };
  const section = { odM: 0.2191, wallM: 0.00818 };
  const sectionMass = (odM, wallM, density, length) => ((Math.PI / 4) * (odM * odM - (odM - 2 * wallM) ** 2) * density) * length;

  const full = bundle(nodes, [pipe(1, 1, 2, 200), pipe(2, 2, 3, 200)], {
    materials,
    stressData: { sections: { "1": section, "2": section } },
  });
  const [measured] = compareQuantities(full, full);
  assert.equal(measured.materialName, "ASTM A106 Gr. B");
  assert.ok(Math.abs(measured.massBeforeKg - sectionMass(0.2191, 0.00818, 7850, 14)) < 1e-3);
  assert.equal(measured.massBeforeKg, measured.massAfterKg);
  assert.equal(measured.deltaMassKg, 0);

  const partial = bundle(nodes, [pipe(1, 1, 2, 200), pipe(2, 2, 3, 200)], {
    materials,
    stressData: { sections: { "1": section } },
  });
  const [unmeasured] = compareQuantities(partial, partial);
  assert.deepEqual([unmeasured.massBeforeKg, unmeasured.massAfterKg, unmeasured.deltaMassKg], [null, null, null]);

  const shorter = bundle(nodes, [pipe(1, 1, 2, 200)], { materials, stressData: { sections: { "1": section } } });
  const [grown] = compareQuantities(shorter, partial);
  assert.ok(Math.abs(grown.massBeforeKg - sectionMass(0.2191, 0.00818, 7850, 10)) < 1e-3);
  assert.equal(grown.massAfterKg, null);
  assert.equal(grown.deltaMassKg, null);
});

test("runs with a missing node or no length are ignored instead of counted", () => {
  const before = bundle([[1, [0, 0, 0]]], [pipe(1, 1, 9, 100), pipe(2, 1, 1, 100)]);
  const after = bundle([[1, [0, 0, 0]], [2, [0, 0, 0.0000001]]], [pipe(1, 1, 2, 100)]);
  assert.deepEqual(compareQuantities(before, after), []);
});

test("duplicate edge IDs refuse to aggregate", () => {
  const nodes = [[1, [0, 0, 0]], [2, [1, 0, 0]]];
  assert.throws(
    () => compareQuantities(bundle(nodes, [pipe(1, 1, 2, 100)]), bundle(nodes, [pipe(1, 1, 2, 100), pipe(1, 2, 1, 100)])),
    /Duplicate edge ID in a revision: 1\./,
  );
});

test("CSV quotes separators and neutralises cells a spreadsheet would run as a formula", () => {
  const dangerous = '=HYPERLINK("http://evil","x")';
  const nodes = [[1, [0, 0, 0]], [2, [10, 0, 0]]];
  const rows = compareQuantities(
    bundle(nodes, [pipe(1, 1, 2, 200, '40, "A"', dangerous)]),
    bundle(nodes, [pipe(1, 1, 2, 200, "plain", "-1+1")]),
  );
  const csv = quantitiesCsv(rows);
  const [head, removed, added] = csv.split("\n");

  assert.equal(head + "\n", header);
  assert.equal(csv.endsWith("\n"), true);
  assert.equal(
    removed,
    `200,"40, ""A""","'=HYPERLINK(""http://evil"",""x"")",,removed,1,0,-1,10.000,0.000,-10.000,,0.000,`,
  );
  assert.equal(added, "200,plain,'-1+1,,added,0,1,1,0.000,10.000,10.000,0.000,,");
  assert.equal(quantitiesCsv([]), header);
});

test("a newline inside a cell stays inside its quoted field", () => {
  const nodes = [[1, [0, 0, 0]], [2, [10, 0, 0]]];
  const csv = quantitiesCsv(
    compareQuantities(
      bundle(nodes, [pipe(1, 1, 2, 200, "line1\nline2")]),
      bundle(nodes, [pipe(1, 1, 2, 200, "line1\nline2")]),
    ),
  );
  assert.equal(csv, header + '200,"line1\nline2",a106,,unchanged,1,1,0,10.000,10.000,0.000,,,\n');
});

test("CSV writes an empty cell for a mass the bundle does not record", () => {
  const nodes = [[1, [0, 0, 0]], [2, [2.5, 0, 0]]];
  const csv = quantitiesCsv(compareQuantities(bundle(nodes, [pipe(1, 1, 2, 80)]), bundle(nodes, [pipe(1, 1, 2, 80)])));
  assert.equal(csv.split("\n")[1], "80,40,a106,,unchanged,1,1,0,2.500,2.500,0.000,,,");
});

test("catalog mass reflects changed density, absent groups and unknown schedules", () => {
  const line = densityKgM3 => bundle([[1,[0,0,0]],[2,[4,0,0]]], [pipe(1,1,2,100)],
    { materials: { a106: { densityKgM3 } } });
  const area = (dn, schedule) => dn === 100 && schedule === "40" ? .001 : undefined;
  const b = line(7800), a = line(7900);
  const [row] = compareQuantities(b, a, area);
  assert.deepEqual([row.state, row.deltaMassKg], ["changed", .4]);
  a.network.edges[0].kind.schedule = "unknown";
  const [removed, added] = compareQuantities(b, a, area);
  assert.equal(removed.deltaMassKg, -31.2);
  assert.equal(added.deltaMassKg, null);
});

test("imported rigid links, including weightless construction elements, are outside bare pipe quantities", () => {
  const nodes = [[1,[0,0,0]],[2,[4,0,0]]];
  const line = bundle(nodes, [pipe(1,1,2,100)], {stressData: {sections: {1: {odM:.11,wallM:.005,rigidMassKg:0}}}});
  assert.deepEqual(compareQuantities(line,line, () => .001), []);
});

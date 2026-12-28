// Invented line, records and stresses. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { populations, impact, namedByProduct, summarize, SCREEN } from "./fitting-coverage.mjs";

const pipe = (from, to, od = 0.2191, delta = [1, 0, 0], extra = {}) => ({ from, to, od, wall: 0.008, delta, plain: true, bend: false, rigid: false, reducer: false, ...extra });
// Catalogue row in mm: large end, smallest small end, length.
const table = [[219.1, 114.3, 152]];
// 1-2-3-4 run with a branch 3-9, a catalogue-length body 4-5 into a smaller pipe 5-6,
// then a body of another length 6-7 back into the large size 7-8, and a rigid 8-10.
const line = () => [
  pipe(1, 2), pipe(2, 3), pipe(3, 4), pipe(3, 9, 0.2191, [0, 1, 0]),
  pipe(4, 5, 0.2191, [0.152, 0, 0]), pipe(5, 6, 0.1683),
  pipe(6, 7, 0.1683, [0.4, 0, 0]), pipe(7, 8), pipe(8, 10, 0.2191, [1, 0, 0], { rigid: true, plain: false }),
];
const record = (type, stated = false) => ({ type, stated });

test("each unresolved node lands in one population, blank apart from typed", () => {
  const p = populations(line(), new Map([[2, record(3)], [8, record(0)], [1, record(0, true)]]), table);
  assert.equal(p.nodes.get(2).group, "typed record, two elements");
  assert.equal(p.nodes.get(2).population, "typed record (branch), two elements");
  assert.equal(p.nodes.get(2).leftAtUnitFactor, true);
  assert.equal(p.nodes.get(8).population, "blank record, empty, two elements");
  assert.equal(p.nodes.get(1).population, "blank record, values entered, one element");
  assert.equal(p.nodes.get(3).population, "no record, three or more elements");
  assert.equal(p.nodes.get(5).population, "size change, catalogue candidate");
  assert.equal(p.nodes.get(7).population, "size change, length outside catalogue");
  assert.equal(p.nodes.has(4), false);
  assert.equal(p.nodes.has(6), false);
});

test("records the importer reads are the control group, not a flag", () => {
  const p = populations(line(), new Map([[3, record(3)], [2, record(11)]]), table);
  assert.equal(p.nodes.get(3).group, "resolved");
  assert.equal(p.nodes.get(2).group, "resolved"); // joint type, read from the joint table
  assert.equal(populations(line(), new Map([[2, record(11, true)]]), table).nodes.get(2).group, "typed record, two elements");
  assert.equal(populations(line(), new Map([[3, record(0)]]), table).nodes.get(3).population, "blank record, empty, three or more elements");
  assert.equal(populations(line(), new Map([[3, record(40)]]), table).nodes.get(3).group, "typed record, not read");
});

test("a record outranks a size change and a REDUCER record settles one", () => {
  const p = populations(line(), new Map([[5, record(0)]]), table);
  assert.equal(p.nodes.get(5).group, "blank record");
  assert.equal(p.nodes.get(5).alsoSizeChange, true);
  const withRecord = line().map((e) => (e.from === 4 ? { ...e, reducer: true, plain: false } : e));
  assert.equal(populations(withRecord, new Map(), table).nodes.has(5), false);
  assert.equal(populations(line(), new Map()).nodes.get(5).population, "size change, catalogue not supplied");
});

test("flagged ends are the pipe ends at the node plus the far end of a measured body", () => {
  const p = populations(line(), new Map([[8, record(0)]]), table);
  assert.deepEqual([...p.ends.keys()].filter((k) => p.ends.get(k).node === 5).sort(), ["4/5", "5/4", "5/6"]);
  assert.equal(p.ends.get("4/5").bodyFarEnd, true);
  assert.deepEqual([...p.ends.keys()].filter((k) => p.ends.get(k).node === 3).sort(), ["3/2", "3/4", "3/9"]);
  // The rigid end at the record node is not a stress end.
  assert.deepEqual([...p.ends.keys()].filter((k) => p.ends.get(k).node === 8), ["8/7"]);
  const s = summarize(p);
  assert.deepEqual([s["size change, catalogue candidate"].nodes, s["size change, catalogue candidate"].ends, s["size change, catalogue candidate"].bodyFarEnds], [1, 3, 1]);
});

const row = (node, to, reference, calculated, quantity = "End S_E") => ({ quantity, node, to, reference: [reference], calculated: [calculated] });
const factor = (node, toward, reported, bending) => ({ node, toward, reported: [reported, reported], bending: [bending, bending] });

test("a passing end with a different factor is counted apart from a matching one", () => {
  const p = populations(line(), new Map([[2, record(3)]]), table);
  const data = { cases: [{
    name: "CASE 3 (EXP) L3=L1-L2", notes: [],
    rows: [
      row(2, 1, 4, 3), // reference intensified, calculated at one, yet inside 1 MPa + 5 %
      row(2, 3, 60, 30), // same factors, a peak
      row(3, 9, 20, 20.5),
      row(1, 2, 10, 10), // outside every population, factor differs
      row(9, 3, 50, 80), // outside every population, peak with equal factors
      row(5, 4, 30, 30, "End S_L"),
    ],
    endFactors: [factor(2, 1, 1.9, 1), factor(2, 3, 1.9, 1.9), factor(3, 9, 1, 2.3), factor(1, 2, 1.4, 1), factor(9, 3, 1, 1)],
  }, { name: "CASE 1 (OPE) W+T1", rows: [row(2, 1, 0, 99)], endFactors: [], notes: [] }] };
  const out = impact(p.ends, data, () => "plain");
  const typed = out.byPopulation["typed record (branch), two elements"].EXP;
  assert.deepEqual([typed.flaggedEndCases, typed.compared, typed.passes, typed.peaks], [2, 2, 1, 1]);
  assert.deepEqual([typed.factorDiffers, typed.passesWithFactorDifference, typed.passesWithReferenceAboveOneAtUnit, typed.peaksWithFactorDifference], [1, 1, 1, 0]);
  assert.equal(typed.worstMpa, -30);
  const tee = out.byPopulation["no record, three or more elements"].EXP;
  assert.deepEqual([tee.flaggedEndCases, tee.compared, tee.notCompared, tee.passesWithFactorDifference], [3, 1, 2, 1]);
  assert.deepEqual([out.unflagged.EXP.compared, out.unflagged.EXP.factorDiffers, out.unflagged.EXP.peaks, out.unflagged.EXP.peaksWithFactorDifference], [2, 1, 1, 0]);
  assert.deepEqual(out.unflaggedFactorDifferences, { plain: 1 });
  assert.equal(out.byPopulation["typed record (branch), two elements"].SUS, undefined);
});

test("sustained rows are screened but their indices are never compared with printed factors", () => {
  const p = populations(line(), new Map(), table);
  const out = impact(p.ends, { cases: [{ name: "CASE 2 (SUS) W+P1", rows: [row(5, 4, 30, 30.4, "End S_L")], endFactors: [factor(5, 4, 1.8, 1)], notes: [] }] });
  const s = out.byPopulation["size change, catalogue candidate"].SUS;
  assert.deepEqual([s.compared, s.passes, s.factorKnown, s.factorDiffers], [1, 1, 0, 0]);
});

test("the screen is the existing one", () => {
  assert.deepEqual({ ...SCREEN }, { relative: 0.05, stressMpa: 1, peakMpa: 10 });
  const p = populations(line(), new Map(), table);
  const one = (ref, calc) => impact(p.ends, { cases: [{ name: "X (EXP)", rows: [row(5, 6, ref, calc)], notes: [] }] }).byPopulation["size change, catalogue candidate"].EXP;
  assert.equal(one(100, 106).passes, 1);
  assert.equal(one(100, 106.1).between, 1);
  assert.equal(one(100, 110.1).peaks, 1);
});

test("product notes are read by code, with pairs, parentheses and model-wide statements", () => {
  const named = namedByProduct({
    notes: [
      "ciiXmlReducerCandidates · XML omits reducer records. B16.9 size changes kept as plain pipe: 4-5 (219 x 168 mm, eccentric), 70-71 (219 x 168 mm)",
      "ciiBranchWithoutBranch · Branch type at a node without a branch pipe (d/D), so none is applied there: 2 (weldingTee), 30 (weldedOnFitting)",
      "ciiXmlIntersectionUntyped · NUMISECT is zero. Confirm the fitting and set its branch type",
      "Node 3: the branch connection is not declared.",
      "options: S_A Eq1a",
    ],
    cases: [{ notes: ["Unverified branch factors at N2, N30. End stresses are for review only."] }],
  });
  assert.deepEqual([...named.get("ciiXmlReducerCandidates").nodes], [4, 5, 70, 71]);
  assert.deepEqual([...named.get("ciiBranchWithoutBranch").nodes], [2, 30]);
  assert.equal(named.get("ciiXmlIntersectionUntyped").modelWide, true);
  assert.deepEqual([...named.get("solver note").nodes], [3]);
  assert.deepEqual([...named.get("case note: unverified branch factors").nodes], [2, 30]);
  const s = summarize(populations(line(), new Map([[2, record(3)]]), table), named);
  assert.deepEqual([s["typed record (branch), two elements"].namedNodes, s["size change, catalogue candidate"].namedNodes], [1, 1]);
  assert.deepEqual([s["size change, length outside catalogue"].namedNodes, s["size change, length outside catalogue"].unnamedNodes], [0, 1]);
});

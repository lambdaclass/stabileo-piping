// Invented line and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { fittings, modulus } from "./fitting-factors.mjs";
import { readRecords, typeClass, importOutcome, declarations, transitions, weldingTeeProbe, referenceCheck } from "./joint-evidence.mjs";

const pipe = (from, to, len = 2, od = 0.2, wall = 0.01, extra = {}) => ({ from, to, delta: [len, 0, 0], od, wall, bend: false, rigid: false, reducer: false, bendNodes: [], bendRadius: null, ...extra });
// 1-2-3 run, short body 3-4 before a smaller pipe, short body 6-7 against a larger rigid 7-8,
// long pipe 9-10 before a smaller one, tee at 12 with branch to 20.
const line = () => [
  pipe(1, 2), pipe(2, 3), pipe(3, 4, 0.18), pipe(4, 5, 2, 0.15, 0.008), pipe(5, 6, 2, 0.15, 0.008),
  pipe(6, 7, 0.2, 0.15, 0.008), pipe(7, 8, 0.3, 0.25, 0.012, { rigid: true }), pipe(8, 9, 2, 0.25, 0.012),
  pipe(9, 10, 3, 0.25, 0.012), pipe(10, 11), pipe(11, 12), pipe(12, 13), pipe(12, 20),
];
const find = (els, a, b) => els.find((e) => e.from === a && e.to === b);

function printed(e, bending, used, Z = [modulus(e), modulus(e)]) {
  const row = { from: e.from, to: e.to, axial: [0, 0], bending: [], torsion: [0, 0], code: [], inPlane: [...used], outPlane: [...used] };
  bending.forEach((mb, k) => { row.bending[k] = used[k] * mb / Z[k]; row.code[k] = row.bending[k]; });
  return { row, moments: bending.map((mb) => [mb, 0, 0]) };
}
const state = (parts) => ({ stresses: parts.map((p) => p.row), moments: new Map(parts.map((p) => [`${p.row.from}>${p.row.to}`, p.moments])) });

test("records are read with the importer's rule for entered values", () => {
  const sif = (attrs) => `<SIF SIF_NUM="1" ${attrs} SUBTYPE="0.000000" NC="0.000000"/>`;
  const el = (from, to, body) => `<PIPINGELEMENT FROM_NODE="${from}" TO_NODE="${to}">${body}</PIPINGELEMENT>`;
  const xml = `<CAESARII XML_TYPE="Input"><PIPINGMODEL>${[
    el(1, 2, sif('NODE="2.0" TYPE="-1.010100" SIF_IN="-1.010100"')),
    el(2, 3, sif('NODE="3.0" TYPE="5.000000" BRANCHNODE="9.0"') + sif('NODE="-1.010100" TYPE="-1.010100"')),
    el(3, 4, sif('NODE="4.0" TYPE="3.000000" SIF_IN="2.5"')),
  ].join("")}</PIPINGMODEL></CAESARII>`;
  const r = readRecords(xml);
  assert.deepEqual([...r.keys()], [2, 3, 4]);
  assert.deepEqual(r.get(2), { type: 0, stated: false });
  assert.deepEqual(r.get(3), { type: 5, stated: false }); // a branch node number is not an entered value
  assert.deepEqual(r.get(4), { type: 3, stated: true });
});

test("the import outcome depends on type and leg count only", () => {
  assert.deepEqual(["blank", "branch", "branch", "other", "joint", "other"], [0, 1, 6, 7, 12, 17].map(typeClass));
  assert.equal(importOutcome({ type: 0, stated: false }, 2).unitFactor, false);
  assert.equal(importOutcome({ type: 0, stated: true }, 2).outcome, "entered value not read");
  assert.equal(importOutcome({ type: 3, stated: false }, 3).outcome, "branch table");
  const two = importOutcome({ type: 3, stated: false }, 2);
  assert.ok(two.unitFactor && /without branch pipe/.test(two.outcome));
  assert.equal(importOutcome({ type: 11, stated: false }, 2).outcome, "joint table");
  assert.ok(importOutcome({ type: 11, stated: true }, 2).unitFactor);
  assert.ok(importOutcome({ type: 8, stated: false }, 2).unitFactor);
});

test("declarations are grouped without node numbers", () => {
  const d = declarations(line(), new Map([[2, { type: 5, stated: false }], [11, { type: 0, stated: false }], [12, { type: 3, stated: false }]]));
  const keys = Object.keys(d);
  assert.equal(keys.length, 3);
  assert.ok(keys.every((k) => !/\b(2|11|12)\b legs/.test(k.replace(/^(2|3\+) legs/, ""))));
  assert.ok(d[keys.find((k) => k.startsWith("2 legs | branch 5"))].leftAtUnitFactor);
  assert.ok(!d[keys.find((k) => k.startsWith("3+ legs | branch 3"))].leftAtUnitFactor);
  assert.ok(!d[keys.find((k) => k.includes("blank"))].leftAtUnitFactor);
});

test("a transition body changes size at exactly one end, against a pipe or a rigid", () => {
  const els = line(), t = transitions(els), of = (a, b) => t.find((x) => x.element === find(els, a, b));
  assert.equal(t.length, 5);
  const a = of(3, 4);
  assert.ok(a.short && a.importerGate && a.ownIsLarge && !a.neighbourRigid && a.node === 4);
  const b = of(6, 7);
  assert.ok(b.short && b.neighbourRigid && !b.ownIsLarge && b.importerGate);
  // The pipe after a body also changes at one end: it is long, and the change is at its near node.
  const c = of(4, 5);
  assert.ok(!c.short && !c.importerGate && c.node === 4);
  assert.ok(!of(9, 10).short && of(9, 10).importerGate);
  assert.equal(of(7, 8), undefined); // rigid elements are never bodies
  assert.equal(of(5, 6), undefined); // same size on both sides
});

test("diameters of one size entered with different last digits are not a size change", () => {
  const els = [pipe(1, 2), pipe(2, 3, 0.18, 0.2001), pipe(3, 4, 2, 0.15, 0.008)];
  const t = transitions(els);
  assert.equal(t.length, 2);
  assert.ok(t.some((x) => x.element === els[1] && x.short && x.node === 3));
});

test("the reference check counts intensified two-leg declarations and transition bodies", () => {
  const els = line(), model = fittings(els, new Set([2, 11, 12]));
  const records = new Map([[2, { type: 3, stated: false }], [11, { type: 0, stated: false }], [12, { type: 3, stated: false }]]);
  const p = weldingTeeProbe(els[0]);
  const c = state([
    printed(find(els, 1, 2), [5000, 5000], [1, p]),      // two-leg welding tee record, probe value in both planes
    printed(find(els, 2, 3), [5000, 5000], [p, 1]),
    printed(find(els, 3, 4), [5000, 5000], [1.6, 1.6]),  // short body, factor at both ends
    printed(find(els, 6, 7), [5000, 5000], [1, 1]),      // short body the reference left plain
    printed(find(els, 9, 10), [5000, 5000], [1, 1]),     // long pipe beside a size change
    printed(find(els, 10, 11), [5000, 5000], [1, 1]),    // empty record
    printed(find(els, 11, 12), [5000, 5000], [1, 2.4]),  // three-leg tee of the same type and section
  ]);
  const r = referenceCheck(model, records, transitions(els), c);
  const tee = r.twoLegDeclarations["branch 3"];
  assert.deepEqual([tee.ends, tee.printedAboveOne, tee.equalPlanes, tee.stressContainsFactor], [2, 2, 2, 2]);
  assert.ok(tee.importLeavesUnitFactor && tee.probeChecked === 2 && Math.abs(tee.probeMedianRatio - 1) < 1e-12);
  assert.deepEqual([r.twoLegDeclarations.blank.ends, r.twoLegDeclarations.blank.printedAboveOne], [2, 0]);
  assert.deepEqual(r.twoLegAgainstThreeLegSameSection, { compared: 1, equalToThreeLeg: 0 });
  assert.deepEqual(r.undeclaredFactors, { endsAboveOne: 2, onShortBody: 2, onLongBody: 0, elsewhere: 0, unequalPlanes: 0 });
  assert.deepEqual([r.shortBodies.bodies, r.shortBodies.factorAboveOneAtBothEnds, r.shortBodies.unitFactor, r.shortBodies.intensifiedOutsideImporterGate], [2, 1, 1, 0]);
  // 9-10 and the pipe after it each change size at one end and are long: neither is intensified.
  assert.deepEqual([r.longBodies.bodies, r.longBodies.unitFactor], [2, 2]);
});

test("a factor on plain pipe is reported as elsewhere, and a stress built on the neighbour's section is seen", () => {
  const els = line(), model = fittings(els), body = find(els, 3, 4), next = find(els, 4, 5);
  const c = state([
    printed(find(els, 1, 2), [5000, 5000], [1, 1.3]),
    printed(body, [5000, 5000], [1.6, 1.6], [modulus(body), modulus(next)]),
  ]);
  const r = referenceCheck(model, new Map(), transitions(els), c);
  assert.deepEqual([r.undeclaredFactors.endsAboveOne, r.undeclaredFactors.onShortBody, r.undeclaredFactors.elsewhere], [3, 2, 1]);
  assert.deepEqual([r.shortBodies.stressContainsFactorOwnSection, r.shortBodies.stressContainsFactorNeighbourSection], [1, 1]);
});

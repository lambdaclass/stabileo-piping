// Invented line, sections and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { modulus } from "./fitting-factors.mjs";
import { gateTable, gate, outsideGate, repoEquation, wallForModulus, endSection, referenceBodies, summarizeReference, trialEnds, summarizeTrial } from "./reducer-audit.mjs";

// An invented table in the importer's syntax: large end, smallest small end, length H.
const SOURCE = "const B169_REDUCERS: [(f64, f64, f64); 2] = [\n    (200.0, 100.0, 150.0),\n    (300.0, 150.0, 200.0),\n];";
const TABLE = gateTable(SOURCE);
const pipe = (from, to, delta, od, wall, extra = {}) => ({ from, to, delta, od, wall, bend: false, rigid: false, reducer: false, plain: true, ...extra });
const BIG = [0.2, 0.01], SMALL = [0.15, 0.008];
// Separate three-element runs: a lead pipe, the body, and what follows it.
const run = (n, bodyDelta, own, follower, extra = {}) => [
  pipe(n + 1, n + 2, [2, 0, 0], ...own), pipe(n + 2, n + 3, bodyDelta, ...own), pipe(n + 3, n + 4, [2, 0, 0], ...follower, extra),
];
const RIGID = { rigid: true, plain: false };
const line = () => [
  ...run(0, [0.15, 0, 0], BIG, SMALL), // candidate
  ...run(10, [0.15, 0, 0], SMALL, BIG, RIGID), // candidate against a larger rigid
  ...run(20, [0.17, 0, 0], BIG, SMALL), // too long
  ...run(30, [0.15, 0, 0], [0.25, 0.01], BIG), // large end not in the table
  ...run(40, [0.15, 0.025, 0], BIG, SMALL), // eccentric, offset of half the diameter difference
  ...run(50, [0.15, 0.01, 0], BIG, SMALL), // an offset that is neither
  pipe(61, 62, [0.3, 0, 0], ...SMALL, RIGID), pipe(62, 63, [0.15, 0, 0], ...BIG), pipe(63, 64, [2, 0, 0], ...BIG), // change at the from end
  ...run(70, [0.15, 0, 0], BIG, SMALL), pipe(73, 75, [0, 2, 0], ...SMALL), // far node is a tee
];
const el = (els, from) => els.find((e) => e.from === from);
const body = (rows, from) => rows.find((g) => g.element.from === from);

test("the gate table is read from the importer source", () => {
  assert.deepEqual(TABLE, [[200, 100, 150], [300, 150, 200]]);
  assert.throws(() => gateTable("const OTHER: [f64; 1] = [1.0];"));
  assert.throws(() => gateTable("const B169_REDUCERS: [(f64, f64, f64); 1] = [(100.0, 200.0, 50.0)];"));
  const real = gateTable(readFileSync(new URL("../../crates/piping-interop/src/caesar_xml.rs", import.meta.url), "utf8"));
  assert.ok(real.length > 10 && real.every((r) => r[0] > r[1]));
});

test("each measured body gets the importer's outcome", () => {
  const rows = gate(line(), TABLE);
  assert.deepEqual(rows.map((g) => [g.element.from, g.outcome]), [
    [2, "candidate"], [12, "candidate"], [22, "length"], [32, "large end not listed"], [42, "candidate"], [52, "offset"],
  ]);
  assert.ok(body(rows, 12).rigidNext && !body(rows, 2).rigidNext);
  assert.ok(body(rows, 2).ownIsLarge && !body(rows, 12).ownIsLarge);
  assert.ok(body(rows, 42).eccentric && !body(rows, 2).eccentric);
});

test("a rigid neighbour neither blocks nor forces a candidate", () => {
  const els = line();
  Object.assign(el(els, 13), { rigid: false, plain: true });
  assert.equal(body(gate(els, TABLE), 12).outcome, "candidate");
  el(els, 12).delta = [0.17, 0, 0];
  el(els, 13).rigid = true;
  assert.equal(body(gate(els, TABLE), 12).outcome, "length");
});

test("a small end below the listed range and the diameter rounding are told apart", () => {
  const els = [pipe(1, 2, [0.15, 0, 0], ...BIG), pipe(2, 3, [2, 0, 0], 0.09, 0.005)];
  assert.equal(gate(els, TABLE)[0].outcome, "small end below listed range");
  els[1].od = 0.20004; // the same size within the importer's rounding: no size change at all
  assert.equal(gate(els, TABLE).length, 0);
});

test("bodies the gate never measures are counted, not listed", () => {
  const els = line(), out = outsideGate(els, gate(els, TABLE));
  assert.deepEqual(out, { "size change at the from end": 1, "far node is a junction or line end": 1 });
});

test("the equation probe reports the range tests it fails", () => {
  const inRange = repoEquation({ od: 0.2, wall: 0.01 }, { od: 0.15, wall: 0.008 });
  assert.deepEqual(inRange.limits, []);
  assert.ok(inRange.factor >= 1 && inRange.factor <= 2);
  assert.deepEqual(repoEquation({ od: 0.2, wall: 0.006 }, { od: 0.15, wall: 0.008 }).limits, ["wallRatio"]);
  assert.deepEqual(repoEquation({ od: 0.06, wall: 0.014 }, { od: 0.048, wall: 0.01 }).limits, ["smallEndSlenderness"]);
  assert.ok(repoEquation({ od: 0.2, wall: 0.01 }, { od: 0.195, wall: 0.01 }).limits.includes("coneAngle"));
  // Scale free: the same shape in other units gives the same factor.
  assert.ok(Math.abs(repoEquation({ od: 200, wall: 10 }, { od: 150, wall: 8 }).factor - inRange.factor) < 1e-12);
});

test("a wall is recovered from a modulus", () => {
  const wall = wallForModulus(0.15, modulus({ od: 0.15, wall: 0.0065 }));
  assert.ok(Math.abs(wall - 0.0065) < 1e-9);
  assert.equal(wallForModulus(0.15, 1), null);
});

// Printed row of a body: bending moment `mb` about y and twist `mt` about the axis at each end,
// with factor `i` on bending only and each end on its own modulus.
function printed(e, i, Z, loads) {
  const row = { from: e.from, to: e.to, axial: [0, 0], bending: [], torsion: [], code: [], inPlane: [i, i], outPlane: [i, i] };
  const L = Math.hypot(...e.delta), axis = e.delta.map((v) => v / L), across = Math.abs(axis[1]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const moments = loads.map(([mb, mt], k) => {
    row.bending[k] = i * mb / Z[k]; row.torsion[k] = mt / (2 * Z[k]); row.code[k] = Math.hypot(row.bending[k], 2 * row.torsion[k]);
    return axis.map((a, j) => a * mt + across[j] * mb);
  });
  return { row, moments };
}
const state = (parts) => ({ stresses: parts.map((p) => p.row), moments: new Map(parts.map((p) => [`${p.row.from}>${p.row.to}`, p.moments])) });

test("each end closes on the section the reference used", () => {
  const els = line(), e = el(els, 2), next = el(els, 3), LOAD = [[40e3, 9e3], [38e3, 9e3]];
  const far = printed(e, 1.5, [modulus(e), modulus(next)], LOAD);
  assert.deepEqual([0, 1].map((k) => endSection(e, next, far.row, far.moments, k).closes), ["own", "next"]);
  assert.ok([0, 1].every((k) => endSection(e, next, far.row, far.moments, k).torsionAgrees));
  const own = printed(e, 1.5, [modulus(e), modulus(e)], LOAD);
  assert.equal(endSection(e, next, own.row, own.moments, 1).closes, "own");
  const lost = printed(e, 1.5, [modulus(e), modulus({ od: next.od, wall: 0.0065 })], LOAD);
  const s = endSection(e, next, lost.row, lost.moments, 1);
  assert.equal(s.closes, "neither");
  assert.ok(s.torsionAgrees && Math.abs(wallForModulus(next.od, s.impliedModulus) - 0.0065) < 1e-8);
  // A torsion stress built on another modulus than the bending is reported, not averaged away.
  lost.row.torsion[1] *= 1.2;
  assert.equal(endSection(e, next, lost.row, lost.moments, 1).torsionAgrees, false);
  const idle = printed(e, 1.5, [modulus(e), modulus(next)], [[10, 0], [10, 0]]);
  assert.equal(endSection(e, next, idle.row, idle.moments, 1).loaded, false);
});

test("an eccentric body is split along its own axis", () => {
  const els = line(), e = el(els, 42), next = el(els, 43);
  const p = printed(e, 1.4, [modulus(e), modulus(next)], [[40e3, 9e3], [40e3, 9e3]]);
  assert.equal(endSection(e, next, p.row, p.moments, 1).closes, "next");
});

test("the reference summary separates section, factor and a wall the export dropped", () => {
  const els = line(), rows = gate(els, TABLE), LOAD = [[40e3, 9e3], [38e3, 9e3]];
  const a = body(rows, 2), b = body(rows, 12), c = body(rows, 42);
  const eq = (g, wall = g.next.wall) => {
    const far = { od: g.next.od, wall }, [l, s] = g.element.od > far.od ? [g.element, far] : [far, g.element];
    return repoEquation(l, s).factor;
  };
  const parts = [
    printed(a.element, eq(a), [modulus(a.element), modulus(a.next)], LOAD), // what this repository computes
    printed(b.element, 1, [modulus(b.element), modulus(b.next)], LOAD), // rigid neighbour, unit factor
    printed(c.element, eq(c, 0.0065), [modulus(c.element), modulus({ od: c.next.od, wall: 0.0065 })], LOAD), // a far wall of its own
  ];
  const bodies = referenceBodies(rows, [state(parts)]);
  const of = (from) => bodies.find((x) => x.element.from === from);
  assert.deepEqual([of(2).state, of(2).toEnd, of(2).equation], ["intensified", "next", "equal"]);
  assert.deepEqual([of(12).state, of(12).toEnd, of(12).equation], ["unit factor", "next", null]);
  assert.deepEqual([of(42).state, of(42).toEnd, of(42).equation, of(42).impliedWall], ["intensified", "neither", "differs", "found, equation then equal"]);
  assert.equal(of(22).state, "not printed");
  const s = summarizeReference(bodies).candidate;
  assert.deepEqual(s.toEndSection, { next: 2, neither: 1 });
  assert.deepEqual(s.toEndSectionRigidNeighbour, { next: 1 });
  assert.deepEqual(s.fromEndSection, { own: 3 });
  assert.equal(s.torsionChecked, s.torsionAgrees);
  assert.ok(!/\d{2,}>\d|"from"|"od"/.test(JSON.stringify(summarizeReference(bodies)))); // aggregated only
});

// Comparison reports as the benchmark writes them, for one candidate and one case.
function reports(e, next, { factor, trialFactor, mb = 40e3 }) {
  const Z = [modulus(e), modulus(next)], nodes = [e.from, e.to];
  const rows = (calc, f, sif) => [
    { quantity: "SIF", node: e.from, to: e.to, reference: [factor], calculated: [sif] },
    ...[0, 1].flatMap((k) => [
      { quantity: "End S_E", node: nodes[k], to: nodes[1 - k], reference: [factor * mb / Z[k] / 1e6], calculated: [f * mb / calc[k] / 1e6] },
      { quantity: "End moment", node: nodes[k], to: nodes[1 - k], reference: [0, mb, 0], calculated: [0, mb, 0] },
    ]),
  ];
  // Base: plain pipe on its own section. Trial: the far half on the next section, factor only at the midpoint.
  return [{ cases: [{ name: "EXP", rows: rows([Z[0], Z[0]], 1, 1) }] }, { cases: [{ name: "EXP", rows: rows(Z, 1, trialFactor) }] }];
}

test("the trial moves the to end by the section ratio and leaves the factor out of both ends", () => {
  const els = line(), g = body(gate(els, TABLE), 12), factor = 1.6;
  const [base, trial] = reports(g.element, g.next, { factor, trialFactor: 1.6 });
  const ends = trialEnds([g], base, trial), s = summarizeTrial(ends);
  assert.equal(ends.length, 2);
  assert.ok(Math.abs(s.fromEnds.medianChange - 1) < 1e-12);
  assert.ok(Math.abs(s.toEnds.medianChange - modulus(g.element) / modulus(g.next)) < 1e-12);
  assert.equal(s.toEnds.changeWithin5PercentOfExpected, 1);
  assert.ok(Math.abs(s.fromEnds.medianMissingOverPrintedFactor - 1) < 1e-12 && Math.abs(s.toEnds.medianMissingOverPrintedFactor - 1) < 1e-12);
  assert.equal(s.toEndsRigidNeighbour.ends, 1);
  assert.equal(s.fromEnds.trialFactorAboveOne, 1);
  assert.deepEqual(s.fromEnds.above10Mpa, { base: 1, trial: 1, trialTimesItsOwnMidpointFactor: 0, trialTimesPrintedBendingFactor: 0 });
});

test("a trial that already carried the factor at its ends would show no missing factor", () => {
  const els = line(), g = body(gate(els, TABLE), 2);
  const [base, trial] = reports(g.element, g.next, { factor: 1.6, trialFactor: 1.6 });
  for (const r of trial.cases[0].rows) if (r.quantity === "End S_E") r.calculated[0] *= 1.6;
  const s = summarizeTrial(trialEnds([g], base, trial));
  assert.ok(Math.abs(s.toEnds.medianMissingOverPrintedFactor - 1 / 1.6) < 1e-12);
  assert.equal(s.toEnds.missingWithin5PercentOfPrintedFactor, 0);
  assert.equal(s.toEnds.above10Mpa.trial, 0);
});

test("cases that do not line up or lack a row are skipped", () => {
  const els = line(), g = body(gate(els, TABLE), 2);
  const [base, trial] = reports(g.element, g.next, { factor: 1.6, trialFactor: 1 });
  trial.cases[0].name = "OTHER";
  assert.equal(trialEnds([g], base, trial).length, 0);
  trial.cases[0].name = "EXP";
  trial.cases[0].rows = trial.cases[0].rows.filter((r) => !(r.quantity === "End moment" && r.node === g.element.to));
  assert.equal(trialEnds([g], base, trial).length, 1);
});

// Invented line, sections and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { modulus } from "./fitting-factors.mjs";
import { repoEquation } from "./reducer-audit.mjs";
import { factors, endStress, midMoment, replay, summarize } from "./reducer-replay.mjs";

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const BIG = { od: 0.2, wall: 0.01 }, SMALL = { od: 0.15, wall: 0.008 }, THICK = { od: 0.06, wall: 0.014 }, THICKER = { od: 0.048, wall: 0.0105 };

test("the factor basis follows the first failing range test", () => {
  const f = factors(BIG, SMALL);
  assert.deepEqual([f.basis, f.limit], ["inRange", null]);
  assert.ok(near(f.applied.bending, repoEquation(BIG, SMALL).factor) && f.applied.torsion >= 1 && f.applied.torsion <= f.applied.bending);
  // A thick small end fails the lower slenderness bound. Its sensitivity stays separate.
  const thick = factors(THICK, THICKER);
  assert.deepEqual([thick.basis, thick.limit, thick.applied], ["smallEndSlenderness", "smallEndSlenderness", thick.unrestricted]);
  assert.equal(factors({...THICK, wall: 0.009}, THICKER).basis, "withheld");
  assert.equal(factors(THICK, {...THICKER, wall: 0.0005}).basis, "withheld");
  assert.ok(thick.tested < 5 && thick.unrestricted.bending >= 1);
  assert.ok(factors({ od: 2, wall: 0.01 }, { od: 1.5, wall: 0.01 }).tested >= 80);
  // A thinner large end is the report-only extrapolation. A wall ratio above the range is not.
  assert.equal(factors({ od: 0.2, wall: 0.006 }, SMALL).basis, "wallRatio");
  assert.deepEqual([factors({ od: 0.2, wall: 0.02 }, SMALL).basis, factors({ od: 0.2, wall: 0.02 }, SMALL).limit], ["withheld", "wallRatio"]);
  assert.equal(factors(BIG, { od: 0.195, wall: 0.01 }).limit, "coneAngle");
});

test("the end stress splits the moment along the axis and intensifies axial with bending", () => {
  const axis = [1, 0, 0], A = Math.PI / 4 * (0.2 ** 2 - 0.18 ** 2), Z = modulus(BIG);
  const s = endStress(BIG, axis, { bending: 1.5, torsion: 1.2 }, [-30, 4, 0], [6, 3, -4]);
  assert.ok(near(s, Math.hypot(1.5 * (30 / A + 5 / Z), 1.2 * 6 / Z) / 1000));
  // The sign of the actions does not matter, the direction of the axis does.
  assert.ok(near(endStress(BIG, axis, { bending: 1, torsion: 1 }, [30, 0, 0], [-6, -3, 4]), endStress(BIG, axis, { bending: 1, torsion: 1 }, [-30, 0, 0], [6, 3, -4])));
  assert.ok(!near(endStress(BIG, [0, 1, 0], { bending: 2, torsion: 1 }, [0, 0, 0], [6, 3, -4]), endStress(BIG, axis, { bending: 2, torsion: 1 }, [0, 0, 0], [6, 3, -4])));
});

// Forces on a body at its two ends in equilibrium, with no load along it.
function equilibrium(axis, length, force, moment) {
  const r = axis.map((v) => v * length), arm = [r[1] * force[2] - r[2] * force[1], r[2] * force[0] - r[0] * force[2], r[0] * force[1] - r[1] * force[0]];
  // At the to end: -force, and the moment that closes the sum about the from end.
  return [[force, moment], [force.map((v) => -v), moment.map((v, k) => -v + arm[k])]];
}

test("both ends give the same moment at mid-length", () => {
  const axis = [0, 0.6, 0.8], [a, b] = equilibrium(axis, 0.3, [3, -40, 12], [5, 2, -7]);
  const fromA = midMoment(axis, 0.3, ...a, 1), fromB = midMoment(axis, 0.3, ...b, -1);
  assert.ok(fromA.every((v, k) => near(v, -fromB[k])));
});

// Comparison reports for one candidate and one case. The reference acts with `refLoad` on the
// sections `refSections` and factor `printed`; the base is plain pipe; the trial has the far
// half on the next section, in-range factors and its own loads.
function reports(e, next, { printed, refSections = [e, next], refLoad, baseLoad = refLoad, trialLoad = refLoad, endTable = false }) {
  const L = Math.hypot(...e.delta), axis = e.delta.map((v) => v / L), nodes = [e.from, e.to], [l, s] = e.od > next.od ? [e, next] : [next, e];
  const ref = equilibrium(axis, L, ...refLoad), base = equilibrium(axis, L, ...baseLoad), trial = equilibrium(axis, L, ...trialLoad);
  const P = { bending: printed, torsion: 1 }, ONE = { bending: 1, torsion: 1 }, f = factors(l, s).applied;
  const rows = (calc, sections, applied = ONE) => [
    { quantity: "SIF", node: e.from, to: e.to, reference: [printed], calculated: [1] },
    ...[0, 1].flatMap((k) => [
      { quantity: "End S_E", node: nodes[k], to: nodes[1 - k], reference: [endStress(refSections[k], axis, P, ...ref[k])], calculated: [endStress(sections[k], axis, applied, ...calc[k])] },
      { quantity: "End force", node: nodes[k], to: nodes[1 - k], reference: ref[k][0], calculated: calc[k][0] },
      { quantity: "End moment", node: nodes[k], to: nodes[1 - k], reference: ref[k][1], calculated: calc[k][1] },
    ]),
  ];
  const reducerEnds = endTable ? [0, 1].map((k) => ({ node: nodes[k], toward: nodes[1 - k], bendingSif: f.bending, torsionSif: f.torsion,
    trialActionsMpa: endStress([e, next][k], axis, f, ...trial[k]), referenceActionsMpa: endStress([e, next][k], axis, f, ...ref[k]) })) : undefined;
  return [{ cases: [{ name: "EXP", rows: rows(base, [e, e]) }] }, { cases: [{ name: "EXP", rows: rows(trial, [e, next], factors(l,s).basis === "inRange" ? f : ONE), reducerEnds }] }];
}
const candidate = (own, far, extra = {}) => ({
  element: { from: 1, to: 2, delta: [0.15, 0, 0], ...own }, next: { from: 2, to: 3, delta: [2, 0, 0], ...far }, eccentric: false, rigidNext: false, ...extra,
});
const LOAD = [[2, 5, -3], [1.5, 4, -6]];

test("both reports are reproduced from their own signed actions and the end table is recomputed", () => {
  const g = candidate(BIG, SMALL), printed = factors(BIG, SMALL).unrestricted.bending;
  const [base, trial] = reports(g.element, g.next, { printed, refLoad: LOAD, trialLoad: [[2, 5.2, -3], [1.5, 4.1, -6.2]], endTable: true });
  const ends = replay([g], base, trial), s = summarize(ends).all;
  assert.equal(ends.length, 2);
  assert.deepEqual(s.replayOfReports, { base: 2, trial: 2 });
  assert.deepEqual(s.replayOfEndTable, { rows: 2, endsWithFactorHere: 2, trialActions: 2, referenceActions: 2, factors: 2 });
  assert.deepEqual(s.basis, { inRange: 1 });
  // The reference actions with the factor it printed reproduce its stress, apart from its unit torsion factor.
  assert.ok(s.againstReference.referenceActionsWithFactor.peakMpa < 0.02 * ends[0].ref);
  assert.deepEqual(s.againstReference.trial, s.againstReference.trialWithFactor);
  assert.deepEqual([s.factorMoves.closer, s.factorMoves.farther], [2, 0]);
  assert.equal(s.equationOverPrintedFactor.within2PerMille, 2);
  // A report whose stress does not follow from its own actions is counted as not reproduced.
  trial.cases[0].rows.find((r) => r.quantity === "End S_E" && r.node === 2).calculated[0] *= 1.01;
  assert.deepEqual(summarize(replay([g], base, trial)).all.replayOfReports, { base: 2, trial: 1 });
});

test("a thick small end has a separate sensitivity and no factor in the ordinary trial", () => {
  const g = candidate(THICK, THICKER), printed = factors(THICK, THICKER).unrestricted.bending;
  const [base, trial] = reports(g.element, g.next, { printed, refLoad: [[0.2, 0.5, -0.3], [0.15, 0.4, -0.6]] });
  const s = summarize(replay([g], base, trial)).all;
  assert.deepEqual([s.basis, s.withheldBy, s.withheldSlenderness], [{ smallEndSlenderness: 1 }, {}, {}]);
  assert.deepEqual(s.againstReference.trialWithFactor, s.againstReference.trialUnrestricted);
  assert.equal(s.replayOfEndTable.endsWithFactorHere, 2);
  assert.ok(s.againstReference.trialUnrestricted.peakMpa < s.againstReference.trial.peakMpa);
  // An offset body outside the range is withheld even where a concentric one is extrapolated.
  const thin = { od: 0.2, wall: 0.006 }, straight = candidate(thin, SMALL), offset = candidate(thin, SMALL, { eccentric: true });
  const pair = (c) => summarize(replay([c], ...reports(c.element, c.next, { printed: 1.2, refLoad: LOAD }))).all;
  assert.deepEqual([pair(straight).basis, pair(offset).basis, pair(offset).withheldBy], [{ wallRatio: 1 }, { withheld: 1 }, { "offset with wallRatio": 1 }]);
});

test("an end whose section the input does not hold is kept apart", () => {
  const g = candidate(BIG, SMALL), dropped = { od: SMALL.od, wall: 0.0065 };
  const [base, trial] = reports(g.element, g.next, { printed: 1.3, refSections: [g.element, dropped], refLoad: LOAD });
  const evidence = [{ element: g.element, fromEnd: "own", toEnd: "neither" }];
  const s = summarize(replay([g], base, trial, evidence));
  assert.deepEqual(s.all.sectionSupported, { true: 1, false: 1 });
  assert.deepEqual([s.sectionSupportedByXml.ends, s.sectionNotSupportedByXml.ends, s.sectionNotSupportedByXml.toEnds ?? null], [1, 1, null]);
  assert.ok(replay([g], base, trial, evidence).find((x) => x.toEnd).sectionSupported === false);
  // Without evidence, and where the reference is unloaded, nothing is claimed either way.
  assert.deepEqual(summarize(replay([g], base, trial)).all.sectionSupported, { null: 2 });
  assert.equal(summarize(replay([g], base, trial)).sectionNotSupportedByXml, null);
  assert.deepEqual(summarize(replay([g], base, trial, [{ element: g.element, fromEnd: "unloaded", toEnd: "both" }])).all.sectionSupported, { unloaded: 1, true: 1 });
});

test("the factor at mid-length is told apart from the factor at the end", () => {
  const g = candidate(BIG, SMALL);
  // A shear force makes the moment vary along the body: the two ends and mid-length differ.
  const [base, trial] = reports(g.element, g.next, { printed: 1.3, refLoad: [[0, 60, 0], [0, 0, 5]] });
  const s = summarize(replay([g], base, trial)).all.midpointOverEnd;
  assert.ok(s.largestDeparture > 0.05 && s.beyond5Percent === 2 && s.largestClosureError < 1e-9);
  // Without shear the moment is constant and nothing separates them.
  const flat = summarize(replay([g], ...reports(g.element, g.next, { printed: 1.3, refLoad: [[7, 0, 0], [1, 0, 5]] }))).all.midpointOverEnd;
  assert.ok(flat.largestDeparture < 1e-12);
});

test("unpaired cases and missing rows are skipped and the summary holds no identifiers", () => {
  const g = candidate(BIG, SMALL), [base, trial] = reports(g.element, g.next, { printed: 1.3, refLoad: LOAD });
  const text = JSON.stringify(summarize(replay([g], base, trial)));
  assert.ok(!/"body"|"from"|"od"|"node"/.test(text));
  trial.cases[0].rows = trial.cases[0].rows.filter((r) => !(r.quantity === "End force" && r.node === 2));
  assert.equal(replay([g], base, trial).length, 1);
  trial.cases[0].name = "OTHER";
  assert.equal(replay([g], base, trial).length, 0);
});

test("only forward thick transitions within 1 mm use the concentric extrapolation", () => {
  for (const [x, y, yes] of [[0.15, 0.0003, true], [0.15, -0.001, true], [0.15, 0.00101, false], [-0.15, 0, false]]) {
    const g = candidate(THICK, THICKER);
    g.element.delta = [x, y, 0];
    const pair = reports(g.element, g.next, { printed: 1, refLoad: [[0.2, 0.5, -0.3], [0.15, 0.4, -0.6]] });
    const ends = replay([g], ...pair);
    assert.equal(ends.length, 2);
    assert.ok(ends.every(e => e.basis === (yes ? "smallEndSlenderness" : "withheld")));
  }
});

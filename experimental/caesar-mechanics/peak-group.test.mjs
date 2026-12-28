// Invented bodies, sections and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { modulus } from "./fitting-factors.mjs";
import { endRule, rules, splitEnd, groupEnds, summarize, margins } from "./peak-group.mjs";

const pipe = (from, to, delta, od, wall) => ({ from, to, delta, od, wall, bend: false, rigid: false, reducer: false, plain: true });
const BODY = pipe(1, 2, [0.15, 0, 0], 0.2, 0.01), NEXT = pipe(2, 3, [1, 0, 0], 0.1, 0.008), FACTOR = 1.5;
const ACT = { force: [2000, 300, 0], moment: [400, 9000, -3000] };
const scaled = (a, s) => ({ force: a.force.map((v) => v * s), moment: a.moment.map((v) => v * s) });
const mpa = (a, cfg) => endRule(a, cfg) / 1e6;
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test("the rule is bending and axial with the factor, torsion without", () => {
  const cfg = { axis: [1, 0, 0], z: 2e-4, area: 5e-3, factor: 2 };
  near(endRule({ force: [0, 0, 0], moment: [0, 300, 400] }, cfg), 2 * 500 / 2e-4);
  near(endRule({ force: [0, 0, 0], moment: [600, 0, 0] }, cfg), 600 / 2e-4);
  near(endRule({ force: [1000, 50, 0], moment: [0, 0, 0] }, cfg), 2 * 1000 / 5e-3);
});

test("the reference section is the own one at the from end and the next one at the to end", () => {
  assert.equal(rules(BODY, NEXT, 0, FACTOR)["reference section and factor"].z, modulus(BODY));
  assert.equal(rules(BODY, NEXT, 1, FACTOR)["reference section and factor"].z, modulus(NEXT));
  assert.equal(rules(BODY, NEXT, 1, FACTOR).plain.z, modulus(BODY));
});

test("equal actions and the plain rule give a pure recovery difference", () => {
  const r = rules(BODY, NEXT, 1, FACTOR), stress = { reference: mpa(ACT, r["reference section and factor"]), calculated: mpa(ACT, r.plain) };
  const s = splitEnd({ body: BODY, next: NEXT, k: 1, factor: FACTOR, stress, reference: ACT, calculated: ACT });
  assert.ok(s.closed);
  near(s.actionMpa, 0);
  near(s.recoveryMpa, s.errorMpa);
  near(s.plainOnReferenceMpa, stress.calculated);
  assert.equal(s.follows, "other section, unit factor");
});

test("the reference rule on other actions gives a pure action difference", () => {
  const cfg = rules(BODY, NEXT, 1, FACTOR)["reference section and factor"], calc = scaled(ACT, 1.4);
  const s = splitEnd({ body: BODY, next: NEXT, k: 1, factor: FACTOR, stress: { reference: mpa(ACT, cfg), calculated: mpa(calc, cfg) }, reference: ACT, calculated: calc });
  near(s.recoveryMpa, 0);
  near(s.actionMpa, 0.4 * mpa(ACT, cfg), 1e-6);
  near(s.momentRatio, 1.4);
  assert.equal(s.follows, "reference section and factor");
});

test("a moved section without the factor is named, and the from end cannot tell sections it never used", () => {
  const to = rules(BODY, NEXT, 1, FACTOR), from = rules(BODY, NEXT, 0, FACTOR);
  const a = splitEnd({ body: BODY, next: NEXT, k: 1, factor: FACTOR, stress: { reference: mpa(ACT, to["reference section and factor"]), calculated: mpa(ACT, to["reference section, unit factor"]) }, reference: ACT, calculated: ACT });
  assert.equal(a.follows, "reference section, unit factor");
  const b = splitEnd({ body: BODY, next: NEXT, k: 0, factor: FACTOR, stress: { reference: mpa(ACT, from["reference section and factor"]), calculated: mpa(ACT, from.plain) }, reference: ACT, calculated: ACT });
  assert.equal(b.follows, "reference section, unit factor");
});

test("an end the reference rule does not rebuild is not split", () => {
  const s = splitEnd({ body: BODY, next: NEXT, k: 1, factor: FACTOR, stress: { reference: 1, calculated: 2 }, reference: ACT, calculated: ACT });
  assert.deepEqual(s, { closed: false });
});

test("opposite parts are counted where the calculated difference hides them", () => {
  const body = { element: BODY, next: NEXT, outcome: "length", factor: FACTOR }, kn = (a) => a.map((v) => v / 1e3);
  const calc = scaled(ACT, 1.5), report = { cases: [{ rows: [] }] };
  for (const k of [0, 1]) {
    const r = rules(BODY, NEXT, k, FACTOR), [node, to] = k ? [2, 1] : [1, 2];
    report.cases[0].rows.push(
      { quantity: "End S_E", node, to, reference: [mpa(ACT, r["reference section and factor"])], calculated: [mpa(calc, r.plain)] },
      { quantity: "End force", node, to, reference: kn(ACT.force), calculated: kn(calc.force) },
      { quantity: "End moment", node, to, reference: kn(ACT.moment), calculated: kn(calc.moment) });
  }
  const ends = groupEnds([body, { ...body, factor: null }], report), s = summarize(ends).length;
  assert.equal(ends.length, 2);
  assert.equal(s.referenceRuleCloses, 2);
  // At the from end 1.5 times the actions with a unit factor equals the 1.5 factor, but for the
  // torsion, which takes no factor: two large parts and almost no calculated difference.
  // Only the to end shows a difference the parts oppose in.
  near(ends[0].errorMpa, 0, 0.1);
  assert.ok(Math.abs(ends[0].actionMpa) > 10 && Math.abs(ends[0].recoveryMpa) > 10);
  assert.equal(s.partsOppose, 1);
  assert.equal(s.aboveLimit.calculated, 1);
  assert.equal(s.aboveLimit.recoveryPartAlone, 2);
  assert.ok(s.peakMpa.recoveryPartAlone > s.peakMpa.calculated);
  near(s.medianMomentRatio, 1.5, 1e-3);
  assert.deepEqual(s.calculationFollows.toEnds, { "other section, unit factor": 1 });
  const json = JSON.stringify(summarize(ends));
  assert.ok(!/"(node|from|to|od|wall)"/.test(json));
});

test("margins are ratios against the table and repeat the gate's offset test", () => {
  const table = [[200, 100, 150]];
  const inline = { element: pipe(1, 2, [0.18, 0, 0], 0.2, 0.01), next: NEXT, outcome: "length" };
  const offset = { element: pipe(4, 5, [0.15, 0.05, 0], 0.2, 0.01), next: pipe(5, 6, [1, 0, 0], 0.1, 0.008), outcome: "candidate" };
  const unlisted = { element: pipe(7, 8, [0.15, 0, 0], 0.5, 0.01), next: NEXT, outcome: "large end not listed" };
  const m = margins([inline, offset, unlisted], table);
  near(m.length.lengthOverTable.max, 1.2);
  assert.equal(m.length.inline, 1);
  assert.equal(m.candidate.offsetIsHalfDifference, 1);
  assert.equal(m["large end not listed"], undefined);
});

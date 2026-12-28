import test from "node:test";
import assert from "node:assert/strict";
import { expansionReview, expansionTable } from "../src/commercial-expansion.ts";

const row = (node, delta) => ({
  node, to: 3 - node, reference: [50], calculated: [50 + delta], quantity: "End S_E",
});
const probe = (node, delta) => ({
  node, toward: 3 - node, referenceMpa: 50, trialActionsMpa: 50 + delta, basis: "smallEndSlenderness",
});
const trial = () => ({
  plainSingleJunction: 3,
  cases: [
    { name: "A", rows: [row(1, -1), row(2, 10)], reducerEnds: [probe(1, -11), probe(2, 1)] },
    { name: "B", rows: [row(1, -12), row(2, 2)], reducerEnds: [probe(1, 4), probe(2, 2)] },
  ],
});

test("expansion review pairs by case and direction and counts new errors even if totals stay constant", () => {
  const base = { cases: [
    { name: "B", rows: [row(2, 0), row(1, 1)] },
    { name: "A", rows: [row(2, 2), row(1, -15)] },
  ] };
  const after = trial(), before = structuredClone(after);
  const review = expansionReview(after, base);
  assert.equal(review.signOff, false);
  assert.equal(review.verdict, null);
  assert.equal(review.baseline.above, 1);
  assert.equal(review.baseline.aboveStressScreen, 1);
  assert.equal(review.trial.aboveStressScreen, 2);
  assert.equal(review.extrapolated.aboveStressScreen, 2);
  for (const m of [review.trial, review.extrapolated]) {
    assert.deepEqual([m.ends, m.above, m.newlyAbove, m.noLongerAbove], [4, 1, 1, 1]);
  }
  assert.equal(review.trial.peakMpa, 12);
  assert.equal(review.extrapolated.peakMpa, 11);
  assert.ok(Math.abs(review.trial.rmsMpa - Math.sqrt(249 / 4)) < 1e-10);
  assert.deepEqual(after, before);
});

test("withhold the baseline on changed coverage, reference or missing solve", () => {
  for (const base of [undefined, trial()]) {
    if (base) base.cases[0].rows.pop();
    const s = expansionReview(trial(), base);
    assert.equal(s.baseline, undefined);
    assert.equal(expansionTable(s)[1][3], "—");
  }
  const base = trial();
  base.cases[0].rows[0].reference[0] += 1;
  assert.equal(expansionReview(trial(), base).baseline, undefined);
});

test("an extrapolation cannot override a section conflict or use printed stress as the calculated value", () => {
  const r = trial();
  r.cases[0].reducerEnds[0].sectionConflict = true;
  r.cases[0].reducerEnds[1].referenceMpa = 12;
  r.cases[1].reducerEnds[0].trialActionsMpa = NaN;
  r.cases[1].reducerEnds[1].eccentric = true;
  const s = expansionReview(r);
  assert.equal(s.withheld, 4);
  assert.equal(s.extrapolated, undefined);
  assert.equal(s.trial.above, 1);
  r.cases[0].reducerEnds = [probe(1, 2), probe(1, 1)];
  assert.throws(() => expansionReview(r), /Ambiguous/);
  r.cases[0].rows.push(row(1, 4));
  assert.throws(() => expansionReview(r), /Ambiguous/);
});

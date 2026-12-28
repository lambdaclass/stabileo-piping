import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, singleJunction, sustainedReview } from "./transition-trial.mjs";

function reports() {
  const row = (node, to, quantity, error) => ({ node, to, quantity, reference: [20], calculated: [20+error] });
  const base = { cases: [{name: "EXP", fittingChecks: [[2,3,"untypedJunction"]],
    rows: [row(1,2,"End S_E",30), row(2,1,"End S_E",-5), row(2,3,"End S_E",12)]},
    {name:"SUS", rows:[row(1,2,"End S_L",10)]}] };
  const trial = structuredClone(base);
  trial.splitTransitions = [[1,2]];
  trial.cases[0].rows[0].calculated = [18];
  trial.cases[1].rows[0].calculated = [31];
  return [base, trial];
}

test("Tracks the opposite end, changed peak location and an adverse sustained result separately", () => {
  const [base, trial] = reports();
  trial.cases.reverse();
  const r = summarize(base, trial);
  assert.equal(r.expansion.selected.ends, 2);
  assert.equal(r.expansion.selected.split.peakMpa, 5);
  assert.equal(r.expansion.all.split.peakMpa, 12);
  assert.deepEqual(r.expansion.remaining, {untypedJunction: 1});
  assert.equal(r.sustained.all.intact.above10Mpa, 0);
  assert.equal(r.sustained.all.split.above10Mpa, 1);
  assert.equal(r.signOff, false);
  assert.equal(r.verdict, null);
});

test("Never compares different populations, reference values, missing or duplicate end results", () => {
  for (const edit of [r => r.pop(), r => r.push(r[0]), r => r[0].reference[0]++,
    r => r[0].to++, r => r[0].calculated.pop(), r => r[0].calculated[0] = NaN]) {
    const [a, b] = reports();
    edit(b.cases[0].rows);
    assert.throws(() => summarize(a,b));
  }
  const [a,b] = reports();
  assert.throws(() => summarize(b,a));
});

test("the isolated junction trial keeps both splits and checks the full set of end stresses", () => {
  const [a, b] = reports();
  a.splitTransitions = [[1,2]];
  b.plainSingleJunction = 2;
  const s = singleJunction(a, b);
  assert.equal(s.signOff, false);
  assert.equal(s.expansion.atJunction.ends, 2);
  assert.equal(s.expansion.all.ends, 3);
  assert.equal(s.sustained.all.newlyAbove10, 1);
  for (const change of [
    r => r.cases[0].rows.pop(), r => r.cases[1].rows[0].reference[0]++,
    r => r.splitTransitions.push([3,4]), r => r.plainSingleJunction = 80,
    r => delete r.plainSingleJunction,
  ]) {
    const c = structuredClone(b);
    change(c);
    assert.throws(() => singleJunction(a, c));
  }
});

test("Sustained review groups only the same case and directed end above the screen", () => {
  const [, trial] = reports();
  const sus = trial.cases[1];
  sus.rows.push({ ...sus.rows[0], node: 2, to: 1 }, { ...sus.rows[0], node: 3, calculated: [30] });
  sus.reducerLimits = [[1,2,"wallRatio"], [1,2,"wallRatio"], [3,2,"coneAngle"]];
  sus.expansionSectionConflicts = [[1,2]];
  trial.cases[0].reducerLimits = [[2,1,"smallEndSlenderness"]];
  assert.deepEqual(sustainedReview(trial), { ends: 3, above10Mpa: {
    "expansionSectionConflict+wallRatio": { ends: 1, peakMpa: 11 },
    other: { ends: 1, peakMpa: 11 },
  } });
  sus.rows.push(sus.rows[0]);
  assert.throws(() => sustainedReview(trial), /ambiguous/);
});

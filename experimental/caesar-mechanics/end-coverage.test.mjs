import test from "node:test";
import assert from "node:assert/strict";
import { coverage } from "./end-coverage.mjs";

const row = (quantity, node, to, reference, calculated) => ({ quantity, node, to, reference, calculated });
const force = (n, to, a = [0, 0, 0], b = a) => row("End force", n, to, a, b);
const moment = (n, to, a = [0, 0, 0], b = a) => row("End moment", n, to, a, b);
const stress = (q, n, to, a = 0, b = a) => row(q, n, to, [a], [b]);
const entry = (name, rows, unmatched = [], notes = []) => ({ name, rows, unmatched, notes });
const one = (...args) => coverage({ cases: [entry(...args)] }).cases[0];
const SUS = "CASE 8 (SUS) W+P1", EXP = "CASE 9 (EXP) L9=L2-L8", OPE = "CASE 2 (OPE) W+T1+P1";

test("errors are norms of signed differences, so a reversed vector is not a match", () => {
  const c = one(OPE, [force(1, 2, [3, 4, 0], [-3, -4, 0]), force(2, 1, [1, 1, 1])]);
  assert.equal(c.quantities["End force"].max, 10);
  assert.equal(c.quantities["End force"].rms, Math.sqrt(50));
  assert.equal(c.quantities["End moment"].max, null);
  assert.equal(c.quantities["End moment"].rms, null);
});

test("directed ends stay separate and a pair needs both of them", () => {
  const c = one(OPE, [force(1, 2), force(2, 1), force(2, 3), force(10, 9), force(9, 10), force(5, 5)]);
  assert.equal(c.uniqueEnds, 6);
  assert.equal(c.uniquePairs, 2);
  assert.equal(c.quantities["End force"].completePairs, 2);
});

test("joint coverage intersects the same ends instead of taking the smallest count", () => {
  const c = one(SUS, [force(1, 2), force(2, 1), force(2, 3), moment(1, 2), moment(2, 1), moment(3, 2),
    stress("End S_L", 1, 2), stress("End S_L", 2, 3), stress("End S_L", 3, 2)]);
  assert.deepEqual(c.forceAndMoment, { ends: 2, completePairs: 1 });
  assert.deepEqual(c.forceMomentAndStress, { stress: "End S_L", ends: 1, completePairs: 0 });
});

test("every copy of a duplicate is excluded, even identical ones", () => {
  const c = one(OPE, [force(1, 2, [9, 0, 0], [0, 0, 0]), force(1, 2, [9, 0, 0], [0, 0, 0]), force(2, 1)]);
  const q = c.quantities["End force"];
  assert.equal(q.ends, 1);
  assert.equal(q.completePairs, 0);
  assert.equal(q.max, 0);
  assert.equal(q.duplicateRows, 2);
  assert.deepEqual(q.omitted, { total: 1, noRow: 0, duplicateEnds: 1, invalidEnds: 0 });
});

test("declared omissions, absent rows and invalid values are counted, never read as zero", () => {
  const c = one(EXP, [force(1, 2), moment(1, 2, [null, 0, 0]), stress("End S_E", 1, 2, 5, 2),
    row("End force", 7, null, [0, 0, 0], [0, 0, 0]), row("End torque", 1, 2, [0], [0])],
  ["End N4 toward N5 · no unique coincident member end in both results.", "End of something", "Run 1–2"]);
  assert.equal(c.uniqueEnds, 2);
  assert.equal(c.declaredOmissions, 1);
  assert.equal(c.unreadOmissions, 1);
  assert.equal(c.unknownEndRows, 1);
  assert.equal(c.quantities["End force"].rowsWithoutEnd, 1);
  assert.deepEqual(c.quantities["End force"].omitted, { total: 1, noRow: 1, duplicateEnds: 0, invalidEnds: 0 });
  assert.deepEqual(c.quantities["End moment"].omitted, { total: 2, noRow: 1, duplicateEnds: 0, invalidEnds: 1 });
  assert.equal(c.quantities["End S_E"].max, 3);
  assert.equal(c.forceMomentAndStress.ends, 0);
});

test("missing end stresses are flagged and do not become a match", () => {
  const r = coverage({ cases: [entry(SUS, [force(1, 2), moment(1, 2)]), entry(OPE, [force(1, 2), moment(1, 2)])] });
  assert.deepEqual(r.present, { "End force": true, "End moment": true, "End S_L": false, "End S_E": false });
  assert.deepEqual(r.cases[0].forceMomentAndStress, { stress: "End S_L", ends: 0, completePairs: 0 });
  assert.equal(r.cases[1].forceMomentAndStress, null);
  assert.deepEqual(r.allCases.forceMomentAndStress, { eligibleEnds: 1, ends: 0, completePairs: 0 });
});

test("Alt-SUS is labelled, expects no end stress, and stress omissions are read", () => {
  const c = one("CASE 3 (Alt-SUS) W+P1", [], ["End S_L N1 toward N2 · withheld", "End N1 toward N2 · withheld"]);
  assert.equal(c.kind, "ALT-SUS");
  assert.equal(c.forceMomentAndStress, null);
  assert.equal(c.declaredOmissions, 1);
  assert.equal(c.unreadOmissions, 0);
});

test("pooled RMS weights ends, not cases, and repeated case names are not merged", () => {
  const r = coverage({ cases: [
    entry(OPE, [force(1, 2, [0, 0, 0], [6, 0, 0])]),
    entry(OPE, [force(1, 2), force(2, 1), force(2, 3)]),
    entry(OPE, [], [], ["Skipped · hydrotest"]),
  ] });
  assert.equal(r.allCases.quantities["End force"].rms, 3);
  assert.equal(r.allCases.quantities["End force"].max, 6);
  assert.equal(r.allCases.endCases, 4);
  assert.equal(r.allCases.casesWithEnds, 2);
  assert.equal(r.repeatedCaseNames, 2);
  assert.equal(r.cases[2].skipped, true);
});

test("the report carries no names, node numbers, positions or notes", () => {
  const text = JSON.stringify(coverage({
    nodes: [[987001, [987.25, 0, 0]]], notes: ["SECRET note"],
    cases: [entry("CASE 1 (SECRET) SECRET", [force(987001, 987002)],
      ["End N987002 toward N987003 · SECRET", "End SECRET"], ["SECRET"])],
  }));
  assert.doesNotMatch(text, /SECRET|987/);
});

test("Missing reasons partition the denominator and keep private identifiers out", () => {
  const c = entry(EXP, [force(41,42), moment(41,42), stress("End S_E",41,42), stress("End S_E",42,41)],
    ["End N55 toward N56 · stress · the two conditions have different stress factors.",
     "End N56 toward N55 · stress · secret name."]);
  c.unstressedEnds = [[53,54]];
  const result = coverage({cases:[c]});
  assert.deepEqual(result.allCases.missing,{noPrintedStressOrSif:1,differentFactors:1,otherStressOmission:1,missingActions:1});
  assert.equal(result.allCases.forceMomentAndStress.eligibleEnds,5);
  assert.doesNotMatch(JSON.stringify(result),/secret name|N55/);
});

test("Only directed ends with both a rigid match and a missing printed stress count as unstressed rigid", () => {
  const c = entry(EXP, [force(1,2), force(2,1)]);
  c.unstressedEnds = [[1,2],[2,1]];
  c.unstressedRigidEnds = [[1,2],[9,8]];
  const { missing } = coverage({cases:[c]}).allCases;
  assert.deepEqual(missing, {unstressedRigid:1, noPrintedStressOrSif:1});
});

import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS, outliers, caseInfo, expand, signedEnd, sourceCase, restraints, errorStatics, gapTravel, locate,
  indexCase, study, summarize, onlySelected, response } from "./action-outliers.mjs";

// All data are invented: one straight line 1-2-3-4 along X with supports at 1, 3 and 4, and a
// separate line 5-6. Forces in kN, moments in kN·m, travel in mm.
const edges = [[1, 2], [2, 3], [3, 4], [5, 6]];
const tag = (node, type, extra = "") => `<RESTRAINT NODE="${node}" TYPE="${type}.000000" GAP="-1.0101" FRIC_COEF="-1.0101" CNODE="-1.0101" XCOSINE="1.000000" YCOSINE="0.000000" ZCOSINE="0.000000" ${extra}/>`;
const withAttr = (t, k, v) => t.replace(new RegExp(`${k}="[^"]*"`), `${k}="${v}"`);
const input = `<UNITS><LENGTH LABEL="mm." FACTOR="25.4"/></UNITS>` + [tag(1, 1), withAttr(tag(3, 7), "GAP", "5.000000"),
  withAttr(tag(4, 17), "FRIC_COEF", "0.300000"), withAttr(withAttr(tag(2, 31), "GAP", "1.000000"), "FRIC_COEF", "900.000000"),
  withAttr(tag(6, 2), "CNODE", "2.000000"), tag(0, 1)].join("");
const row = (quantity, node, to, reference, calculated) => ({ quantity, node, to, reference, calculated });
// An axial force error `e` carried from the support at 3 to the anchor at 1.
const line = (e, m = 0) => [
  row("End force", 1, 2, [-4, 0, 0], [-4 - e, 0, 0]), row("End force", 2, 1, [4, 0, 0], [4 + e, 0, 0]),
  row("End force", 2, 3, [-4, 0, 0], [-4 - e, 0, 0]), row("End force", 3, 2, [4, 0, 0], [4 + e, 0, 0]),
  row("End force", 3, 4, [0, 0, 0], [0, 0, 0]), row("End force", 4, 3, [0, 0, 0], [0, 0, 0]),
  ...[[1, 2], [2, 1], [2, 3], [3, 2], [3, 4], [4, 3]].map(([a, b]) => row("End moment", a, b, [0, 2, 0], [0, 2 + m, 0])),
];
const operating = (e, travel) => ({ name: "CASE 2 (OPE) W+T1+P1", notes: [], unmatched: [], rows: [...line(e),
  row("Force", 1, null, [4, 0, 0], [4 + e, 0, 0]), row("Force", 3, null, [-4, 0, 0], [-4 - e, 0, 0]), row("Force", 4, null, [0, 0, 0], [0, 0, 0]),
  row("Translation", 3, null, [5, 0, 0], [travel, 0, 0]), row("Translation", 4, null, [9, 0, 0], [9, 0, 0])] });
const sustained = { name: "CASE 3 (SUS) W+P1", notes: [], unmatched: [], rows: [...line(0),
  row("Force", 1, null, [4, 0, 0], [4, 0, 0]), row("Force", 3, null, [-4, 0, 0], [-4, 0, 0]),
  row("Translation", 3, null, [0, 0, 0], [0, 0, 0])] };
const range = (e, stress) => ({ name: "CASE 4 (EXP) L4=L2-L3", notes: [], unmatched: [], rows: [
  ...line(e).map(r => r.quantity === "End force" ? { ...r, reference: [0, 0, 0], calculated: r.calculated.map((v, i) => v - r.reference[i]) } : { ...r, reference: [0, 0, 0], calculated: [0, 0, 0] }),
  row("End S_E", 1, 2, [20], [20 + stress]), row("End S_E", 2, 3, [20], [20 + stress]), row("End S_E", 3, 4, [20], [21])] });
const compared = (e = 2.5, travel = 0, stress = 30) => ({ edges, cases: [operating(e, travel), sustained, range(e, stress)] });

test("selection needs a stress difference above the filter and an action error at or above one", () => {
  assert.equal(outliers(range(2.5, 30)).length, 2);
  assert.equal(outliers(range(0.9, 30)).length, 0); // matched actions belong to the other study
  assert.equal(outliers(range(2.5, 9)).length, 0);
  const moment = range(0.2, 30);
  for (const r of moment.rows) if (r.quantity === "End moment") r.calculated = [0, LIMITS.momentKnm, 0];
  assert.equal(outliers(moment).length, 2);
});

test("case names give kind, generic terms and nested signed ranges", () => {
  assert.deepEqual(caseInfo("CASE 2 (OPE) W+D1+T1+P1"), { number: 2, kind: "OPE", range: null, label: "OPE W+D+T+P" });
  assert.deepEqual(caseInfo("CASE 13 (EXP) L13=L10-L12").range, [10, 12]);
  assert.equal(caseInfo("not a case"), null);
  const infos = new Map(["CASE 2 (OPE) W+T1", "CASE 6 (OPE) W+T3", "CASE 8 (SUS) W", "CASE 10 (EXP) L10=L2-L8", "CASE 12 (EXP) L12=L6-L8",
    "CASE 13 (EXP) L13=L10-L12", "CASE 14 (EXP) L14=L2-L99"].map(n => [caseInfo(n).number, caseInfo(n)]));
  assert.deepEqual([...expand(infos, 13)], [[2, 1], [6, -1]]); // the shared sustained case cancels
  assert.equal(expand(infos, 14), null);
});

test("the range error is split over its basic cases and the identity is checked", () => {
  const data = compared(), infos = new Map(data.cases.map(c => [caseInfo(c.name).number, caseInfo(c.name)]));
  const indexed = new Map(data.cases.map(c => [caseInfo(c.name).number, indexCase(c)]));
  const [end] = outliers(data.cases[2]), got = sourceCase(end, infos.get(4), infos, indexed);
  assert.equal(got.closes, true);
  assert.equal(got.dominant.number, 2);
  assert.ok(got.share > 0.99 && Math.abs(Math.hypot(...got.dominant.force) - 2.5) < 1e-12);
  indexed.get(2)["End force"].get("1>2").calculated = [0, 0, 0];
  assert.equal(sourceCase(end, infos.get(4), infos, indexed).closes, false);
  indexed.get(3)["End moment"].delete("1>2");
  assert.equal(sourceCase(end, infos.get(4), infos, indexed), null);
});

test("a reversed sign and a swapped member are detected and a transmitted error is neither", () => {
  const end = (force, moment) => ({ node: 1, to: 2, force: row("End force", 1, 2, [3, 0, 0], force), moment: row("End moment", 1, 2, [0, 2, 0], moment) });
  const far = (rf, rm, cf, cm) => ({ "End force": new Map([["2>1", row("End force", 2, 1, rf, cf)]]), "End moment": new Map([["2>1", row("End moment", 2, 1, rm, cm)]]) });
  assert.deepEqual(signedEnd(end([-3, 0, 0], [0, -2, 0]), far([9, 0, 0], [0, 9, 0], [0, 0, 0], [0, 0, 0])), { flipped: true, swapped: false });
  assert.deepEqual(signedEnd(end([7, 0, 0], [0, 5, 0]), far([7, 0, 0], [0, 5, 0], [3, 0, 0], [0, 2, 0])), { flipped: false, swapped: true });
  // One end matching the other by chance is not a swap: the member must match both ways.
  assert.deepEqual(signedEnd(end([7, 0, 0], [0, 5, 0]), far([9, 0, 0], [0, 9, 0], [3, 0, 0], [0, 2, 0])), { flipped: false, swapped: false });
  assert.deepEqual(signedEnd(end([5.5, 0, 0], [0, 2, 0]), far([-3, 0, 0], [0, 2, 0], [-5.5, 0, 0], [0, 2, 0])), { flipped: false, swapped: false });
});

test("restraint records keep gap, friction, two-slope and connecting node apart", () => {
  const all = restraints(input);
  assert.equal(all.length, 5); // the record without a node is dropped
  assert.deepEqual(all.map(r => [r.node, r.gap, r.friction, r.twoSlope, r.cnode]),
    [[1, null, false, false, null], [3, 5, false, false, null], [4, null, true, false, null], [2, null, false, true, null], [6, null, false, false, 2]]);
});

test("error statics finds the bodies that feed the error and names their restraints", () => {
  const got = errorStatics(operating(2.5, 0), edges, restraints(input));
  // Node 2 is tied to node 6, whose line has no compared end, so that body is left out.
  assert.equal(got.bodies, 3);
  assert.equal(got.referenceCloses, 3);
  assert.equal(got.errorCloses, 3);
  assert.deepEqual(got.sources, { "plain restraint": 1, gap: 1 });
  assert.equal(got.sourcesBalanced, 2);
  assert.ok(Math.abs(got.sourceKn.peak - 2.5) < 1e-12);
  const clean = errorStatics(operating(0, 5), edges, restraints(input));
  assert.deepEqual(clean.sources, {});
  // A force error with no reaction behind it does not close: that would point at loads.
  const loose = operating(2.5, 0);
  loose.rows = loose.rows.filter(r => !(r.quantity === "Force" && r.node === 3));
  const open = errorStatics(loose, edges, []);
  assert.equal(open.errorCloses, open.bodies - 1);
  assert.deepEqual(open.sources, { "no restraint": 2 });
});

test("gap travel separates a gap that is used from one the calculation never opens", () => {
  const supports = restraints(input);
  const held = gapTravel(operating(2.5, 0), supports);
  assert.equal(held.restraints, 1); // friction and two-slope records are not gaps
  assert.deepEqual(held.states, { "reference at gap, calculation held at zero": 1 });
  assert.deepEqual([...held.held], [3]);
  assert.ok(Math.abs(held.heldReactionErrorKn.peak - 2.5) < 1e-12);
  const used = gapTravel(operating(0, 5), supports);
  assert.deepEqual(used.states, { "reference at gap, calculation at gap": 1 });
  assert.equal(used.held.size, 0);
  assert.deepEqual(gapTravel(operating(0, 3), supports).states, { "reference at gap, calculation inside gap": 1 });
  assert.deepEqual(gapTravel(sustained, supports).states, { "reference held at zero, calculation held at zero": 1 });
});

test("ends are located by line and by elements and ties to the held restraint", () => {
  const ends = [{ node: 1 }, { node: 4 }, { node: 5 }], supports = restraints(input);
  assert.deepEqual(locate(ends, edges, new Set([3])), [{ sameLine: true, hops: 2 }, { sameLine: true, hops: 1 }, { sameLine: false, hops: null }]);
  // The tie from 6 to 2 reaches the other line without making it the same line.
  assert.deepEqual(locate(ends, edges, new Set([3]), supports)[2], { sameLine: false, hops: 3 });
  assert.deepEqual(locate(ends, edges, new Set()), ends.map(() => ({ sameLine: false, hops: null })));
});

test("the study ties selection, source case, statics, gap and place together without identities", () => {
  const one = study(input, compared()), total = summarize([one, study(input, compared(0, 5, 30))]);
  assert.equal(one.ends, 2);
  assert.equal(total.ends, 2);
  assert.deepEqual(total.quantity, { S_E: 2 });
  assert.deepEqual(total.filters, { "force only": 2 });
  assert.deepEqual(total.signedEnd, { flipped: 0, swapped: 0 });
  assert.equal(total.range.identityCloses, 2);
  assert.deepEqual(total.range.dominant, { "OPE W+T+P": 2 });
  assert.deepEqual(total.statics["OPE W+T+P (dominant)"].sources, { "plain restraint": 1, gap: 1 });
  assert.deepEqual(total.statics["OPE W+T+P"].sources, {}); // the pair without the error is the control
  assert.deepEqual(total.gaps["OPE W+T+P (dominant)"].states, { "reference at gap, calculation held at zero": 1 });
  assert.deepEqual(total.gaps["OPE W+T+P"].states, { "reference at gap, calculation at gap": 1 });
  assert.deepEqual([total.place.ends, total.place.endsOnHeldLine, total.place.endHops.peak, total.place.compared], [2, 2, 2, 3]);
  assert.deepEqual(total.gapSupports, { gapped: 2, neverUsed: 1 });
  const text = JSON.stringify(total);
  assert.ok(!text.includes("CASE") && !text.includes("selected") && !/"(node|to|key)"/.test(text));
});

test("gap travel is skipped when the length unit is not the one the rows use", () => {
  const got = study(input.replace('LABEL="mm."', 'LABEL="in."'), compared());
  assert.deepEqual(got.gaps, {});
  assert.equal(got.place.endsWithoutHeld, 2);
});

test("the selected ends can be followed into another solve and into the recovery split", () => {
  const base = compared(), one = study(input, base);
  // Only the selecting case keeps rows: force, moment and stress of its two ends.
  assert.deepEqual(onlySelected(base, one.selected).cases.map(c => c.rows.length), [0, 0, 6]);
  const same = response(one.selected, base);
  assert.deepEqual([same.outliers, same.stillSelected, same.forceKn.median], [2, 2, 2.5]);
  const better = response(one.selected, compared(0.2, 5, 30));
  assert.equal(better.stillSelected, 0);
  assert.ok(Math.abs(better.forceKn.peak - 0.2) < 1e-12);
});

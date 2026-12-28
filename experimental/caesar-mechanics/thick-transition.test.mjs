// Invented line, sections and loads. No value here comes from a real export.
import test from "node:test";
import assert from "node:assert/strict";
import { factors, endStress } from "./reducer-replay.mjs";
import { LIMITS, cause, decompose, ends, group, actionEffects } from "./thick-transition.mjs";

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const UNIT = { bending: 1, torsion: 1 };
// A thick pair (small-end diameter over wall below 5) and a pair inside every range test.
const THICK = { od: 0.06, wall: 0.014 }, THICKER = { od: 0.048, wall: 0.0105 };
const BIG = { od: 0.2, wall: 0.01 }, SMALL = { od: 0.15, wall: 0.008 };
const body = (large, small, delta, nextDelta = [0.3, 0, 0], from = 7001) => ({
  outcome: "candidate", eccentric: false, rigidNext: false,
  element: { ...large, from, to: from + 1, delta }, next: { ...small, from: from + 1, to: from + 2, delta: nextDelta },
});

test("the cause comes from sections and axes alone", () => {
  assert.equal(factors(THICK, THICKER).limit, "smallEndSlenderness");
  const straight = cause(body(THICK, THICKER, [0.08, 0, 0]));
  assert.deepEqual([straight.label, straight.thick, straight.offset, straight.skew], ["thick", true, false, false]);
  assert.equal(cause(body(BIG, SMALL, [0.15, 0, 0])).label, "inRange");
  // Half a millimetre across: concentric for the importer's 1 mm tolerance, yet not collinear.
  const skew = cause(body(THICK, THICKER, [0.08, 0.0005, 0]));
  assert.deepEqual([skew.label, skew.offset, skew.skew], ["thick", false, true]);
  // Above the tolerance it is an offset, whatever the equation range says.
  const off = cause(body(THICK, THICKER, [0.08, 0.006, 0]));
  assert.deepEqual([off.label, off.offset, off.skew], ["thickAndOffset", true, false]);
  assert.equal(cause(body(BIG, SMALL, [0.15, 0.025, 0])).label, "offset");
  assert.equal(cause({ ...body(BIG, SMALL, [0.15, 0, 0]), eccentric: true }).offset, true);
  // The tolerance is the boundary, exclusive.
  assert.equal(cause(body(THICK, THICKER, [0.08, LIMITS.offsetMm / 1e3, 0])).offset, false);
  // The body may be the small end: the range tests still see large then small.
  assert.equal(cause(body(THICKER, THICK, [0.08, 0, 0])).label, "thick");
  assert.equal(cause(body(THICK, THICKER, [-0.08, 0, 0])).reversed, true);
  // The unrestricted equation is carried for the control and stays within its clamp.
  assert.ok(straight.equation.bending >= 1 && straight.equation.bending <= 2);
});

test("the four terms add up to the error exactly", () => {
  const axis = [1, 0, 0], calc = { force: [3, -1, 0.5], moment: [0.2, 1.4, -0.9] }, ref = { force: [3.2, -1.1, 0.4], moment: [0.25, 1.5, -1] };
  const reported = endStress(THICKER, axis, UNIT, calc.force, calc.moment), reference = endStress(THICKER, axis, { bending: 1.6, torsion: 1 }, ref.force, ref.moment) + 0.03;
  const t = decompose({ section: THICKER, axis, printed: 1.6, calc, ref, reported, reference });
  assert.ok(near(t.replay + t.factor + t.actions + t.closure, t.error, 1e-12));
  assert.ok(near(t.replay, 0, 1e-12) && near(t.closure, -0.03, 1e-9) && t.factor < 0);
  // Identical actions leave no actions term, a unit printed factor no factor term.
  const same = decompose({ section: THICKER, axis, printed: 1.6, calc, ref: calc, reported, reference });
  assert.ok(near(same.actions, 0, 1e-12));
  assert.ok(near(decompose({ section: THICKER, axis, printed: 1, calc, ref, reported, reference }).factor, 0, 1e-12));
  // A wrong section shows in the replay term, not in the factor.
  const wrong = decompose({ section: THICK, axis, printed: 1.6, calc, ref, reported, reference });
  assert.ok(Math.abs(wrong.replay) > 1 && near(wrong.replay + wrong.factor + wrong.actions + wrong.closure, wrong.error, 1e-12));
  // A report that already applies the printed factor has no factor term left.
  const applied = { bending: 1.6, torsion: 1 }, own = endStress(THICKER, axis, applied, calc.force, calc.moment);
  const done = decompose({ section: THICKER, axis, printed: 1.6, applied, calc, ref, reported: own, reference });
  assert.ok(near(done.factor, 0, 1e-12) && near(done.replay, 0, 1e-12));
});

// A synthetic report: the calculation applies no factor; the reference applies `printed` at both ends.
function report(g, { printed, scale = 1, calcScale = 1, reason = "sizeChange", table = true, reported = null, drop = null }) {
  const { element: e, next } = g, sections = [e, next], L = Math.hypot(...e.delta), axis = e.delta.map((v) => v / L);
  const rows = [], endFactors = [], fittingChecks = [], reducerEnds = [];
  [[e.from, e.to], [e.to, e.from]].forEach(([node, to], k) => {
    const ref = { force: [2 * scale, 0.4 * scale, 0], moment: [0.05 * scale, (k ? -1 : 1) * 0.9 * scale, 0.3 * scale] };
    const calc = { force: ref.force.map((v) => v * calcScale), moment: ref.moment.map((v) => v * calcScale) };
    rows.push({ quantity: "End S_E", node, to, reference: [endStress(sections[k], axis, { bending: printed[0], torsion: 1 }, ref.force, ref.moment)], calculated: [endStress(sections[k], axis, UNIT, calc.force, calc.moment)] });
    if (drop !== "force") rows.push({ quantity: "End force", node, to, reference: ref.force, calculated: calc.force });
    rows.push({ quantity: "End moment", node, to, reference: ref.moment, calculated: calc.moment });
    if (drop !== "factor") endFactors.push({ node, toward: to, reported: reported ?? printed, bending: [1, 1], axial: 1, torsion: 1 });
    fittingChecks.push([node, to, reason]);
    if (table) reducerEnds.push({ node, toward: to });
  });
  return { cases: [{ name: "synthetic expansion", rows, endFactors, fittingChecks, reducerEnds }, { name: "no expansion rows", rows: [] }] };
}

test("an omitted factor is attributed to the factor term at both ends", () => {
  const g = body(THICK, THICKER, [0.08, 0, 0]), printed = cause(g).equation.bending;
  const list = ends([g], report(g, { printed: [printed, printed], scale: 2 }));
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((x) => x.side).sort(), ["large", "small"]);
  for (const x of list) {
    assert.ok(near(x.terms.replay, 0, 1e-12) && near(x.terms.actions, 0, 1e-12) && near(x.terms.closure, 0, 1e-9));
    assert.ok(near(x.terms.factor, x.error, 1e-9) && x.error < 0 && x.equationMatchesPrinted && near(x.withPrinted, 0, 1e-9));
  }
  const s = group(list);
  assert.equal(s.above10, list.filter((x) => Math.abs(x.error) > 10).length);
  assert.ok(s.above10 >= 1 && s.underestimates === s.above10 && s.factorOmitted === 2 && s.equationMatchesPrinted === 2);
  assert.deepEqual(s.terms.dominantAbove10, { factor: s.above10 });
  assert.ok(near(s.terms.medianFactorShareAbove10, 1, 1e-9));
  assert.deepEqual([s.controlPrintedFactor.improved, s.controlPrintedFactor.worsened, s.controlPrintedFactor.above10After], [2, 0, 0]);
  assert.deepEqual([s.controlEquation.improved, s.controlEquation.worsened, s.controlEquation.newlyAbove10], [2, 0, 0]);
});

test("the adverse control counts ends a factor would make worse", () => {
  // The reference printed unity here. Applying the equation anyway overshoots every end.
  const g = body(THICK, THICKER, [0.08, 0, 0]);
  const s = group(ends([g], report(g, { printed: [1, 1], scale: 2 })));
  assert.equal(s.above10, 0);
  assert.deepEqual([s.controlEquation.improved, s.controlEquation.worsened], [0, 2]);
  assert.ok(s.controlEquation.newlyAbove10 >= 1 && s.controlEquation.worstWorseningMpa > 10 && s.equationMatchesPrinted === 0);
  assert.deepEqual([s.controlPrintedFactor.improved, s.controlPrintedFactor.worsened, s.controlPrintedFactor.unchanged], [0, 0, 2]);
  // Calculated actions well above the reference: the factor turns a small error into an overshoot.
  const over = group(ends([g], report(g, { printed: [1.2, 1.2], calcScale: 1.5, scale: 2 })));
  assert.deepEqual([over.controlPrintedFactor.worsened, over.controlPrintedFactor.signFlips], [2, 0]);
  // A printed factor just above unity: the larger equation factor flips an underestimate into an overestimate.
  const flip = group(ends([g], report(g, { printed: [1.05, 1.05], scale: 2 })));
  assert.ok(flip.controlEquation.signFlips >= 1 && flip.controlPrintedFactor.signFlips === 0);
});

test("actions differences stay in their own term and can keep an end above the peak", () => {
  const g = body(THICK, THICKER, [0.08, 0, 0]), p = cause(g).equation.bending;
  const list = ends([g], report(g, { printed: [p, p], calcScale: 0.85, scale: 2 }));
  for (const x of list) assert.ok(x.terms.actions < 0 && near(x.terms.replay + x.terms.factor + x.terms.actions + x.terms.closure, x.error, 1e-12) && near(x.withPrinted, x.terms.actions, 1e-9));
  const s = group(list);
  assert.ok(s.controlPrintedFactor.improved === 2 && s.controlPrintedFactor.above10After >= 1 && s.terms.minFactorShareAbove10 < 1);
});

test("skew within tolerance explains an end missing from the supplemental table", () => {
  const straight = body(THICK, THICKER, [0.08, 0, 0], [0.3, 0, 0], 7001), skew = body(THICK, THICKER, [0.08, 0.0005, 0], [0.3, 0, 0], 7101);
  const p = cause(straight).equation.bending;
  const merged = { cases: [{ name: "synthetic expansion", ...["rows", "endFactors", "fittingChecks", "reducerEnds"].reduce((o, k) => ({ ...o,
    [k]: [...report(straight, { printed: [p, p], scale: 2 }).cases[0][k], ...report(skew, { printed: [p, p], scale: 2, table: false }).cases[0][k]] }), {}) }] };
  const list = ends([straight, skew], merged), hot = list.filter((x) => Math.abs(x.error) > LIMITS.peakMpa);
  assert.ok(hot.length >= 2 && hot.every((x) => x.thick && !x.offset && x.skew === !x.table));
  const s = group(list);
  assert.deepEqual([s.bodies, s.skewWithinTolerance, s.inSupplementalTable], [2, hot.filter((x) => x.skew).length, hot.filter((x) => x.table).length]);
  // The skew body is replayed along its own chord and still closes.
  assert.ok(list.every((x) => near(x.terms.replay, 0, 1e-12)));
});

test("ends without evidence are withheld, never guessed", () => {
  const g = body(THICK, THICKER, [0.08, 0, 0]);
  const w = (opts) => ends([g], report(g, { printed: [1.5, 1.5], ...opts })).map((x) => x.withheld);
  assert.deepEqual(w({ reported: [1.5, 1.1] }), ["anisotropicFactor", "anisotropicFactor"]);
  assert.deepEqual(w({ drop: "force" }), ["actions", "actions"]);
  assert.deepEqual(w({ drop: "factor" }), ["printedFactor", "printedFactor"]);
  const s = group(ends([g], report(g, { printed: [1.5, 1.5], drop: "force" })));
  assert.deepEqual([s.ends, s.withheld, s.terms], [2, { actions: 2 }, null]);
  // A body of zero length has no axis and yields nothing.
  assert.equal(ends([body(THICK, THICKER, [0, 0, 0])], report(g, { printed: [1.5, 1.5] })).length, 0);
});

test("aggregates carry no node numbers or sections", () => {
  const g = body(THICK, THICKER, [0.08, 0, 0], [0.3, 0, 0], 987654), p = cause(g).equation.bending;
  const text = JSON.stringify(group(ends([g], report(g, { printed: [p, p], scale: 2 }))));
  assert.ok(!text.includes("98765") && !text.includes("\"od\"") && !text.includes("synthetic expansion"));
});

test("one-at-a-time action changes separate twist from bending on an oblique chord", () => {
  const axis = [0.6, 0.8, 0], ref = { force: [2, 1, 3], moment: [2, 0.4, 1] };
  const equation = factors(THICK, THICKER).unrestricted;
  for (const [name, force, moment] of [
    ["bendingMpa", ref.force, [2.8, -0.2, 2]],
    ["torsionMpa", ref.force, [2.6, 1.2, 1]],
    ["axialMpa", [7, 4, 5], ref.moment],
  ]) {
    const result = actionEffects(THICK, axis, equation, { force, moment }, ref);
    assert.ok(Math.abs(result.combinedMpa) > 1e-3);
    assert.ok(near(result[name], result.combinedMpa));
    for (const key of ["bendingMpa", "torsionMpa", "axialMpa"])
      if (key !== name) assert.ok(near(result[key], 0));
  }
});

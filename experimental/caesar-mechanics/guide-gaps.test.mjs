import test from "node:test";
import assert from "node:assert/strict";
import { compareGaps } from "./guide-gaps.mjs";

function pair() {
  const run = (trial, values) => ({
    bilateralGuides: trial ? [{ node: 40 }] : undefined,
    vertical: "Y",
    bilinear: true,
    cases: [
      {
        name: "Private example",
        rows: values.flatMap(([stress, f, m], i) => {
          const row = (quantity, calculated) => ({
            node: i + 1,
            to: i + 2,
            quantity,
            calculated,
            reference: calculated.map(() => 0),
          });
          return [row("End S_E", [stress]), row("End force", [f, 0, 0]), row("End moment", [0, m, 0])];
        }),
      },
    ],
  });
  return [
    run(false, [
      [30, 1, 0],
      [-20, 0, -2],
      [10, 4, 0],
    ]),
    run(true, [
      [3, 1, 0],
      [14, 1, 0],
      [51, 3, 0],
    ]),
  ];
}

test("Freeze the base ends, count new errors separately and keep signed differences", () => {
  const [a, b] = pair();
  b.cases[0].rows.reverse();
  const r = compareGaps(a, b);
  assert.deepEqual([r.matched, r.initial, r.retained, r.added, r.final], [3, 2, 1, 1, 2]);
  assert.equal(r.base.stressMpa.median, 25);
  assert.equal(r.trial.stressMpa.median, 8.5);
  assert.equal(r.trial.stressMpa.peak, 14);
  assert.equal(r.trial.initialGroupAboveStress, 1);
  assert.equal(r.trial.totalAboveStress, 2);
  assert.equal(r.verdict, null);
  assert.equal(r.signOff, false);
  assert.doesNotMatch(JSON.stringify(r), /Private example/);
});

test("Missing or different endpoints cannot be mistaken for improvements", () => {
  for (const change of [
    (x) => (x.bilateralGuides = []),
    (x) => (x.bilinear = false),
    (x) => (x.vertical = "Z"),
    (x) => x.cases[0].rows.pop(),
    (x) => (x.cases[0].rows[0].reference[0] = 1),
    (x) => (x.cases[0].rows[1].calculated[0] = Infinity),
    (x) => (x.cases[0].rows[2].node = 50),
    (x) => x.cases[0].rows.push(x.cases[0].rows[0]),
    (x) => x.cases.push(x.cases[0]),
  ]) {
    const [a, b] = pair();
    change(b);
    assert.throws(() => compareGaps(a, b));
  }
});

test("RMS and peak cover expansion even when no end crosses both filters", () => {
  const [a, b] = pair();
  for (const report of [a, b]) {
    const rows = report.cases[0].rows;
    rows[6].quantity = "End S_L";
    for (const r of rows) if (!r.quantity.startsWith("End S_")) r.calculated.fill(0);
  }
  const r = compareGaps(a, b);
  assert.equal(r.initial, 0);
  assert.equal(r.trial.stressMpa.peak, null);
  assert.equal(r.base.allExpansionMpa.count, 2);
  assert.equal(r.base.allExpansionMpa.rms, Math.sqrt(650));
  assert.equal(r.trial.allExpansionMpa.peak, 14);
  assert.equal(r.trial.allExpansionMpa.rms, Math.sqrt(102.5));
});

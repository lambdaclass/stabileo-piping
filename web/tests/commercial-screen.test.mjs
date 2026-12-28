import test from "node:test";
import assert from "node:assert/strict";
import { endCsv, stressReview } from "../src/commercial-ends.ts";
import { screenReport } from "../src/commercial-screen.ts";

const sample = (rows, extra = {}) => ({
  name: "CASE 3 (EXP) L1-L2",
  notes: [],
  unmatched: [],
  rows,
  ...extra,
});
const end = (node, to, f = [0, 0, 0], m = [0, 0, 0], s = 0) => [
  { node, to, quantity: "End force", reference: [0, 0, 0], calculated: f },
  { node, to, quantity: "End moment", reference: [0, 0, 0], calculated: m },
  { node, to, quantity: "End S_E", reference: [0], calculated: [s] },
];

test("End ratios take signed vector differences, include floors, and flag strictly above one", () => {
  const reverse = end(1, 2, [-3, -4, 0], [0, 0, 0.2], -1);
  reverse[0].reference = [3, 4, 0];
  const c = sample([...reverse, ...end(2, 1, [0.1, 0, 0], [0, 0.1, 0], 1)]);
  const s = screenReport({ cases: [c] });
  assert.deepEqual(s.totals, {
    ends: 2,
    complete: 2,
    within: 1,
    flagged: 1,
    force: 1,
    moment: 1,
    stress: 0,
    rigid: 0,
    otherMissing: 0,
    pending: 0,
  });
  const r = stressReview(c).find((x) => x.node === 1).screen;
  assert.equal(r.ratio, 10 / (0.1 + 0.05 * 5));
  assert.equal(r.driver, "force");
  assert.equal(s.cases[0].peak, r.ratio);
  assert.equal(s.status, "hold");
  assert.equal(s.signOff, false);
  assert.equal(s.verdict, null);
});

test("Duplicate, missing and rigid rows partition the observed ends without inventing opposite ends", () => {
  const rows = end(4, 5);
  const c = sample([...rows, rows[0], ...end(2, 1).slice(2)], {
    pendingBranchSifs: { 2: "Unverified" },
    unstressedEnds: [
      [7, 8],
      [8, 7],
    ],
    unstressedRigidEnds: [
      [7, 8],
      [4, 5],
      [99, 98],
    ],
    unmatched: ["End N6 toward N3 · stress · Missing section."],
  });
  const s = screenReport({ cases: [c, sample([], { name: "CASE 4 (OPE) W" })] });
  assert.equal(s.cases.length, 1);
  assert.equal(s.cases[0].peak, null);
  assert.deepEqual(s.totals, {
    ends: 5,
    complete: 0,
    within: 0,
    flagged: 0,
    force: 0,
    moment: 0,
    stress: 0,
    rigid: 1,
    otherMissing: 4,
    pending: 1,
  });
  assert.equal(s.cases[0].missing["Duplicate at this end"], 1);
  assert.equal(s.cases[0].missing["Missing section."], 1);
  assert.equal(s.cases[0].missing["Missing end actions"], 1);
});

test("CSV uses the same end screen independent of user thresholds, without masking pending declarations", () => {
  const rows = end(2, 1, undefined, undefined, 25);
  rows[2].reference = [20];
  const c = sample(rows, { pendingBranchSifs: { 2: "Unverified" } });
  const r = { cases: [c], vertical: "Z", inputSha256: "a", outputSha256: "b", synthetic: true };
  assert.equal(screenReport(r).totals.pending, 1);
  for (const tol of [1, 100]) {
    const csv = endCsv(r, c, { "End S_E": tol });
    const lines = csv.trim().split(/\r?\n/);
    assert.match(lines[0], /End screen v1 \(ratio\)/);
    assert.match(
      lines.find((l) => l.includes('"End S_E"') && l.includes(",2,1,")),
      /"Unverified","Expansion",2.5,"stress","",""$/,
    );
  }
});

test("Withheld sustained cases stay separate from installed results and a zero-error end has no driver", () => {
  const c = sample(end(1, 2).slice(0, 2), {
    name: "CASE 2 (SUS) W+P1",
    notes: ["End stresses withheld for this case."],
  });
  const s = screenReport({ cases: [c, sample([])] });
  assert.equal(s.cases[0].basis, "Stress withheld");
  assert.equal(s.totals.complete, 0);
  assert.equal(s.cases[1].counts.ends, 0);
  assert.equal(stressReview(sample(end(1, 2)))[0].screen.driver, null);
  assert.throws(() => screenReport({ cases: [sample(end(1, 2, [NaN, 0, 0]))] }), /finite/);
});

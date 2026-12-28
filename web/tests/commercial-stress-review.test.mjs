import test from "node:test";
import assert from "node:assert/strict";
import { endCsv, stressQuantity, stressReview } from "../src/commercial-ends.ts";

const row = (node, to, quantity, calculated) => ({
  node,
  to,
  quantity,
  reference: calculated.map(() => 0),
  calculated,
});
const end = (node, to, s, f, m) => [
  row(node, to, "End S_E", [s]),
  row(node, to, "End force", f),
  row(node, to, "End moment", m),
];
const model = (rows) => ({ name: "CASE 5 (EXP) L5=L2-L1", rows, unmatched: [], notes: [] });

test("Stress review keeps sign, uses same-end vector norms and strict investigation thresholds", () => {
  const c = model([
    ...end(2, 1, -20, [0.8, 0.8, 0], [0, 0, 0]),
    ...end(1, 2, 11, [0.3, -0.4, 0], [0, 0, 0.99]),
    ...end(3, 4, 10, [0, 0, 0], [0, 0, 0]),
    ...end(4, 3, 11, [0, 0, 0], [0, 1, 0]),
  ]);
  const review = stressReview(c);
  assert.deepEqual(
    review.map((x) => [x.node, x.delta, x.focused]),
    [
      [2, -20, false],
      [1, 11, true],
      [4, 11, false],
      [3, 10, false],
    ],
  );
  assert.equal(review[1].df, 0.5);
  assert.equal(review[0].dm, 0);
  assert.equal(stressQuantity({ ...c, name: "CASE 7 (Alt-SUS) W+P1" }), undefined);
  assert.equal(stressReview({ ...c, name: "CASE 1 (OPE) W+T1+P1" }).length, 0);
});
test("Stress review never promotes a partial, duplicated or unprinted record", () => {
  const c = model([
    ...end(1, 2, 24, [0, 0, 0], [0, 0, 0]).slice(0, 2),
    ...end(2, 1, 12, [0, 0, 0], [0, 0, 0]),
    row(2, 1, "End force", [0, 0, 0]),
    row(3, 4, "End moment", [1, 2, 3]),
    row(4, 3, "End force", [0, 0, 0]),
  ]);
  c.unmatched = ["End N4 toward N3 · stress · different stress factors."];
  c.unstressedEnds = [[3, 4]];
  const review = stressReview(c);
  assert.deepEqual(
    review.map((x) => x.reason),
    ["Missing end actions", "Duplicate at this end", "No printed stress or SIF", "different stress factors."],
  );
  assert.ok(review.every((x) => !x.focused));
  assert.equal(review[0].dm, null);
  assert.equal(review[1].df, null);
  assert.equal(review[2].delta, null);
});
test("Far tangent metadata follows the directed end through to the CSV", () => {
  const c = model([...end(2, 1, 14, [0, 0, 0], [0, 0, 0]), ...end(1, 2, 8, [0, 0, 0], [0, 0, 0])]);
  c.tangentEnds = [[2, 1]];
  assert.deepEqual(
    stressReview(c).map((x) => x.tangent),
    [true, false],
  );
  const csv = endCsv({ vertical: "Y", inputSha256: "a", outputSha256: "b" }, c, {});
  assert.match(csv, /,2,1,"End S_E".*"Bend far tangent"/);
  assert.match(csv, /,1,2,"End S_E".*"Node"/);
});
test("An omitted end without actions does not invent its opposite", () => {
  const c = model([]);
  c.unstressedEnds = [[1, 2]];
  c.unmatched = ["End N7 toward N8 · no unique coincident member end in both results."];
  assert.deepEqual(
    stressReview(c).map((x) => x.node),
    [1, 7],
  );
});

test("fitting flags are directional and remain visible at zero stress without changing the numeric screen", () => {
  const c = model([...end(1, 2, 0, [0, 0, 0], [0, 0, 0]), ...end(2, 1, 0, [0, 0, 0], [0, 0, 0])]);
  c.fittingChecks = [[1, 2, "untypedJunction"]];
  c.reducerEnds = [{ node: 2, toward: 1, sectionConflict: true }];
  const [a, b] = stressReview(c);
  assert.equal(a.fitting, "Junction type missing");
  assert.equal(b.fitting, "Check reducer · section conflict");
  assert.equal(a.screen.ratio, 0);
  const csv = endCsv({ vertical: "Y", inputSha256: "x", outputSha256: "y" }, c, {});
  assert.match(csv, /1,2,"End S_E".*Junction type missing/);
  assert.match(csv, /2,1,"End S_E".*section conflict/);
});

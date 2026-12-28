import assert from "node:assert/strict";
import test from "node:test";
import { receiverClock } from "../src/receiver-clock.ts";
import { placedHistory, placementReview } from "../src/receiver-placement.ts";

const load = {
  nodeId: 5,
  timesS: [0.25, 0.75, 1.5],
  forceKn: [
    [1, 2, 3],
    [-4, 3, 0],
    [1, 0, 0],
  ],
  momentKnm: [
    [4, 5, 6],
    [0, 0, 0],
    [-1, 0, 0],
  ],
};
const place = { nodeId: 8, rotationZDeg: 90, receiverToSupportM: [1, 2, 3] };
const zero = { nodeId: 10, rotationZDeg: 0, receiverToSupportM: [0, 0, 0] };

test("map a load to the receiving node with the arm directed from node to seat", () => {
  const before = structuredClone(load);
  const rows = placedHistory(load, place);
  // +90 degrees about Z. F = (2,-1,-3), free couple = (5,-4,-6), r cross F = (-3,9,-5).
  assert.deepEqual(rows[0], [0.25, 2, -1, -3, 2, 5, -11]);
  assert.deepEqual(rows[1], [0.75, 3, 4, 0, -12, 9, -2]);
  assert.deepEqual(rows[2], [1.5, 0, -1, 0, 3, 1, -1]);
  assert.deepEqual(load, before);
  assert.deepEqual(placementReview(load, zero, 2, 11).metrics, receiverClock(load, 2, 11).metrics);
  for (const angle of [180, -180])
    assert.deepEqual(placedHistory(load, { ...zero, rotationZDeg: angle })[0], [0.25, 1, 2, -3, 4, 5, -6]);
  assert.deepEqual(placedHistory(load, { ...zero, rotationZDeg: -90 })[0], [0.25, -2, 1, -3, -5, 4, -6]);
});

test("moment about a third point and force magnitude survive an oblique placement", () => {
  // cos=3/5, sin=4/5. Compute the resultant about the origin twice.
  const mapped = placedHistory(load, { ...place, rotationZDeg: (Math.atan2(4, 3) * 180) / Math.PI });
  const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
  const turn = ([x, y, z]) => [(4 * y - 3 * x) / 5, -(4 * x + 3 * y) / 5, -z];
  const at = (origin, f, m) => cross(origin, f).map((v, i) => v + m[i]);
  mapped.forEach(([time, ...v], i) => {
    assert.equal(time, load.timesS[i]);
    const f = v.slice(0, 3),
      m = v.slice(3);
    const expect = at([9, 3, 1], turn(load.forceKn[i]), turn(load.momentKnm[i]));
    at([8, 1, -2], f, m).forEach((n, j) => assert.ok(Math.abs(n - expect[j]) < 1e-12));
    assert.ok(Math.abs(Math.hypot(...f) - Math.hypot(...load.forceKn[i])) < 1e-12);
  });
});

test("compute the governing mapped instant after applying each sample's own force arm", () => {
  const report = placementReview(load, place, 2, 8);
  assert.equal(report.metrics[1].source.timeS, 0.75);
  assert.equal(report.metrics[1].receiver.timeS, 0.75);
  assert.deepEqual(report.metrics[1].source.components, [3, 4, 0, -12, 9, -2]);
  assert.equal(report.metrics[5].source.value, -12);
  assert.equal(report.metrics[7].source.value, -11);
  assert.equal(report.metrics[7].source.timeS, 0.25);
  assert.equal(receiverClock(load, 2, 8).metrics[1].source.timeS, 0.25);
  const cancel = placedHistory(
    {
      ...load,
      forceKn: [[0, 3, 0], ...load.forceKn.slice(1)],
      momentKnm: [[0, 0, -3], ...load.momentKnm.slice(1)],
    },
    { ...zero, receiverToSupportM: [1, 0, 0] },
  );
  assert.deepEqual(cancel[0], [0.25, 0, -3, 0, 0, 0, 0]);
});

test("an invalid placement, overflow or incomplete source cannot produce a review", () => {
  for (const nodeId of [0, -1, 0.1, NaN, 2 ** 31, "8"])
    assert.throws(() => placementReview(load, { ...place, nodeId }, 2, 8));
  for (const rotationZDeg of [Infinity, 180.1, -181, NaN])
    assert.throws(() => placedHistory(load, { ...place, rotationZDeg }));
  for (const receiverToSupportM of [
    [0, 0],
    [1e308, 0, 0],
    [0, Infinity, 1],
    [3, 2, NaN],
  ])
    assert.throws(() => placementReview(load, { ...place, receiverToSupportM }, 2, 8));
  for (const forceKn of [
    [],
    [
      [0, 0, 0],
      [0, NaN, 1],
      [0, 0, 0],
    ],
  ])
    assert.throws(() => placementReview({ ...load, forceKn }, place, 2, 8));
  assert.throws(() => placementReview({ ...load, timesS: [0.2, 0.1, 0.8] }, place, 2, 8));
});

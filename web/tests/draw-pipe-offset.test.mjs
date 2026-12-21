import assert from "node:assert/strict";
import { test } from "node:test";
import { offsetAxes, offsetRun } from "../src/draw-pipe-offset.ts";

test("Slide a run by adjusting both adjacent lengths, keeping the other stations fixed", () => {
  const points = [
    [2, -4, 1],
    [2, -4, 5],
    [2, 4, 5],
    [2, 4, -1],
    [6, 4, -1],
  ];
  const original = structuredClone(points);
  assert.deepEqual(offsetAxes(points, 1), ["X", "Z"]);
  const start = { points, run: 1, axis: "Z" };
  const lifted = offsetRun(start, 2.5);
  assert.deepEqual(lifted.points, [points[0], [2, -4, 7.5], [2, 4, 7.5], points[3], points[4]]);
  assert.deepEqual(offsetRun(lifted, -2.5), start);
  assert.deepEqual(points, original);
  assert.throws(() => offsetRun({ ...start, axis: "Y" }, 3), /perpendicular/);
});

test("Add one or two connectors when the selected run meets a fixed end or a different axis", () => {
  const start = {
    points: [
      [0, 0, 0],
      [4, 0, 0],
    ],
    run: 0,
    axis: "Y",
  };
  const offset = offsetRun(start, -2);
  assert.deepEqual(offset.points, [
    [0, 0, 0],
    [0, -2, 0],
    [4, -2, 0],
    [4, 0, 0],
  ]);
  assert.equal(offset.run, 1);
  const raised = offsetRun({ ...offset, axis: "Z" }, 3);
  assert.deepEqual(raised.points, [
    [0, 0, 0],
    [0, -2, 0],
    [0, -2, 3],
    [4, -2, 3],
    [4, -2, 0],
    [4, 0, 0],
  ]);
  assert.equal(raised.run, 2);
  assert.deepEqual(offsetRun({ ...offset, run: 0, axis: "X" }, 1).points, [
    [0, 0, 0],
    [1, 0, 0],
    [1, -2, 0],
    [4, -2, 0],
    [4, 0, 0],
  ]);
  assert.deepEqual(offsetRun(start, 0), start);
});

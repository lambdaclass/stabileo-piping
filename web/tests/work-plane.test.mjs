import assert from "node:assert/strict";
import { test } from "node:test";
import {
  workPlane, toLocal, toPlant, toLocalVector, toPlantVector, constrainDisplacement, setLocalCoordinate,
} from "../src/work-plane.ts";

function near(actual, expected, tolerance = 1e-12) {
  assert.equal(actual.length, 3);
  for (let i = 0; i < 3; i++)
    assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance, `${actual} differs from ${expected}`);
}
const add = (p, q) => p.map((x, i) => x + q[i]);
const length = d => Math.hypot(...d);
const tilted = () => workPlane([13, -4, 7], [14, -3, 8], [16, -3, 9]);

test("translated XY, vertical and negative directions use the specified positive half-plane", () => {
  const origin = [12, -5, 1];
  const xy = workPlane(origin, [20, -5, 1], [-13, 2, 1]);
  assert.deepEqual(xy, { origin, u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] });
  origin[0] = 0;
  assert.deepEqual(toLocal(xy, [20, 4, -1]), [8, 9, -2]);
  assert.deepEqual(toPlant(xy, [8, 9, -2]), [20, 4, -1]);
  const xz = workPlane([0, 0, 0], [3, 0, 0], [2, 0, 3]);
  assert.deepEqual(toPlant(xz, [1, 2, 3]), [1, -3, 2]);
  const reversed = workPlane([0, 0, 0], [0, 0, -3], [0, -2, 9]);
  assert.deepEqual(reversed.n, [-1, 0, 0]);
  assert.deepEqual(toLocal(reversed, [1, 2, 3]), [-3, -2, -1]);
});

test("oblique basis is orthonormal and signed N survives position and vector round trips", () => {
  const f = tilted();
  near(f.u, [1, 1, 1].map(x => x / Math.sqrt(3)));
  near(f.v, [1, -1, 0].map(x => x / Math.sqrt(2)));
  near(f.n, [1, 1, -2].map(x => x / Math.sqrt(6)));
  near(toLocal(f, [16, -3, 9]), [2 * Math.sqrt(3), Math.sqrt(2), 0]);
  for (const q of [[-1, 3, 0], [0, 0, -2], [2.37, -1.4, 7.025]]) {
    near(toLocal(f, toPlant(f, q)), q);
    near(toPlant(f, toLocal(f, q)), q);
    near(toLocalVector(f, toPlantVector(f, q)), q);
    near(toPlantVector(f, toLocalVector(f, q)), q);
    near(toPlant(f, q), add(f.origin, toPlantVector(f, q)));
    assert.ok(Math.abs(length(q) - length(toPlantVector(f, q))) < 1e-12);
  }
});

test("constrained moves keep the starting N, including off-plane points, without changing the input", () => {
  const f = tilted();
  const start = toPlant(f, [-8, 2, 5]);
  const delta = Object.freeze(toPlantVector(f, [2, -4, 17]));
  const move = constrainDisplacement(f, delta);
  near(toLocal(f, add(start, move)), [-6, -2, 5]);
  assert.deepEqual(constrainDisplacement(f, move), move);
  assert.deepEqual(constrainDisplacement(f, f.n), [0, 0, 0]);
  assert.deepEqual(constrainDisplacement(f, [0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(constrainDisplacement(workPlane([3, 4, 5], [4, 4, 5], [3, 4, 6]), [7, 8, -9]), [7, 0, -9]);
});

test("a single-coordinate edit moves only along its local axis and repeating it is idempotent", () => {
  const f = tilted();
  const q = [1 / 3, -Math.PI, Math.SQRT2];
  const start = Object.freeze(toPlant(f, q));
  for (const axis of [0, 1, 2]) {
    const expected = [...q];
    expected[axis] = -2.781;
    let moved = setLocalCoordinate(f, start, axis, expected[axis]);
    near(toLocal(f, moved), expected);
    const once = [...moved];
    for (let i = 0; i < 1000; i++) moved = setLocalCoordinate(f, moved, axis, expected[axis]);
    assert.deepEqual(moved, once);
    assert.deepEqual(setLocalCoordinate(f, start, axis, toLocal(f, start)[axis]), start);
  }
  // Plant Z is unrelated to U here. Preserve every bit, including a tiny nonzero elevation.
  const flat = workPlane([30, 50, 7], [31, 51, 7], [29, 51, 7]);
  const p = [31.1, 50.7, 1e-23];
  assert.equal(setLocalCoordinate(flat, p, 0, 4)[2], p[2]);
});

test("large plant coordinates keep a millimetre edit and the local leg dimensions", () => {
  const origin = [463512.01, 6172015.95, -5.5];
  const f = workPlane(origin, add(origin, [4, 3, 0]), add(origin, [0, 2, 4]));
  const p = toPlant(f, [10, -2, 0.7]);
  const moved = setLocalCoordinate(f, p, 0, 10.001);
  near(toLocal(f, moved), [10.001, -2, 0.7], 2e-9);
  assert.deepEqual(setLocalCoordinate(f, moved, 0, 10.001), moved);
  near(toPlantVector(f, [0.001, 0, 0]), [0.0008, 0.0006, 0]);
});

test("reject duplicate, almost parallel, malformed, singular or non-finite definitions and edits", () => {
  const o = [0, 0, 0], x = [1, 0, 0], y = [0, 1, 0];
  for (const [a, b] of [[o, y], [x, o], [x, x], [x, [-2, 0, 0]], [x, [1e6, 0.001, 0]],
    [[1e-12, 0, 0], y], [x, [1, 1e-12, 0]], [[1, 2], y], [x, [1, , 3]]])
    assert.throws(() => workPlane(o, a, b));
  const f = tilted();
  for (const bad of [null, [], [1, 2, 3, 4], ["1", 0, 0], [NaN, 0, 0], [0, Infinity, 0]]) {
    assert.throws(() => workPlane(bad, x, y));
    assert.throws(() => toPlant(f, bad));
    assert.throws(() => toLocal(f, bad));
    assert.throws(() => constrainDisplacement(f, bad));
  }
  assert.throws(() => setLocalCoordinate(f, x, 3, 1));
  assert.throws(() => setLocalCoordinate(f, x, 1, NaN));
  assert.throws(() => toPlant({ ...f, n: f.n.map(v => -v) }, x));
  assert.throws(() => toLocal({ ...f, u: f.v }, y));
  const large = workPlane([1e308, 0, 0], [1.1e308, 0, 0], [1e308, 1e308, 0]);
  assert.throws(() => toPlant(large, [1e308, 0, 0]));
});

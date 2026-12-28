import { test } from "node:test";
import assert from "node:assert/strict";
import {
  walkKeys, walkAt, walkState, walkFromPose, walkPose, turnWalk, walkStep,
} from "../src/walk.ts";

const keys = (...codes) => new Set(codes);
const close = (actual, expected, tolerance = 1e-10) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} differs from ${expected}`);
function near(a, b) {
  assert.equal(a.length, 3);
  a.forEach((x, i) => close(x, b[i]));
}
const advance = (start, held, intervals, speed, rate) =>
  intervals.reduce((state, ms) => walkStep(state, held, ms, speed, rate), start);

test("eye coordinates are absolute, floor stations add exactly one eye height, and yaw follows +Z", () => {
  const feet = [12, -4, -1.5];
  const view = walkAt(feet, 1.75);
  assert.deepEqual(walkPose(view, 3), { eye: [12, -4, 0.25], target: [15, -4, 0.25], orthographic: false, zoom: 1 });
  assert.deepEqual(walkPose(turnWalk(view, 90, 0)).target, [12, -3, 0.25]);
  assert.deepEqual(walkPose(turnWalk(view, -90, 0)).target, [12, -5, 0.25]);
  assert.deepEqual(walkPose(turnWalk(view, 180, 0)).target, [11, -4, 0.25]);
  near(walkPose(walkState([0, 0, 2], 45, 30), 2).target, [Math.sqrt(1.5), Math.sqrt(1.5), 3]);
  assert.deepEqual(feet, [12, -4, -1.5]);
  assert.deepEqual(view.eye, [12, -4, 0.25]);
});

test("perspective pose round trip, wrapped yaw and safe pitch near the vertical", () => {
  const eye = [16, -18, 13], aim = [-3, 7, 1.5];
  const state = walkFromPose(eye, aim);
  const pose = walkPose(state, Math.hypot(...eye.map((x, i) => aim[i] - x)));
  near(pose.target, aim);
  pose.eye[0] = 777;
  eye[1] = 333;
  assert.deepEqual(state.eye, [16, -18, 13]);
  assert.equal(walkState([0, 0, 0], -730).yawDeg, -10);
  assert.equal(turnWalk(walkState([0, 0, 0], 179), 12, 0).yawDeg, -169);
  for (const sign of [-1, 1]) {
    const vertical = walkFromPose([0, 0, 0], [0, 0, sign]);
    assert.equal(vertical.yawDeg, 0);
    assert.equal(vertical.pitchDeg, sign * 89);
    const { target } = walkPose(turnWalk(vertical, 0, sign * 500));
    assert.ok(target[0] > 0 && target[2] * sign > 0.99);
    close(Math.hypot(...target), 1);
  }
});

test("WASD move on the horizontal plane at the commanded speed even while looking up or down", () => {
  for (const pitch of [-89, 0, 89]) {
    const start = walkState([10, 5, 1.65], 90, pitch);
    for (const [code, expected] of [
      ["KeyW", [10, 5.25, 1.65]], ["KeyS", [10, 4.75, 1.65]],
      ["KeyD", [10.25, 5, 1.65]], ["KeyA", [9.75, 5, 1.65]],
    ]) {
      assert.ok(walkKeys.has(code));
      assert.deepEqual(walkStep(start, keys(code), 125, 2).eye, expected);
    }
    const diagonal = walkStep(start, keys("KeyW", "KeyD"), 125, 2);
    close(Math.hypot(diagonal.eye[0] - 10, diagonal.eye[1] - 5), 0.25);
    assert.equal(diagonal.eye[2], start.eye[2]);
    assert.deepEqual(start.eye, [10, 5, 1.65]);
  }
});

test("one second of simultaneous turning and walking is a quarter circle at all display rates", () => {
  const state = walkState([0, 0, 1.7]);
  const intervals = [4, 10, 30, 60, 144].map(fps => Array(fps).fill(1000 / fps));
  intervals.push([25, 100, 75, 50, 210, 40, 150, 25, 100, 25, 200]);
  for (const times of intervals) {
    const arc = advance(state, keys("KeyW", "ArrowLeft", "ArrowUp"), times, 2, 90);
    near(arc.eye, [4 / Math.PI, 4 / Math.PI, 1.7]);
    close(arc.yawDeg, 90);
    close(arc.pitchDeg, 89);
    const right = advance(state, keys("KeyW", "ArrowRight", "ArrowDown"), times, 2, 90);
    near(right.eye, [4 / Math.PI, -4 / Math.PI, 1.7]);
    close(right.yawDeg, -90);
    close(right.pitchDeg, -89);
    near(advance(state, keys("KeyW", "KeyA"), times).eye, [1.5 / Math.SQRT2, 1.5 / Math.SQRT2, 1.7]);
  }
});

test("turning through the yaw wrap preserves strafing, frame rate independence and distance", () => {
  const start = walkState([3, -2, 6], 170, -30);
  const held = keys("KeyD", "KeyW", "ArrowLeft");
  const coarse = advance(start, held, [200, 200], 3, 125);
  const fine = advance(start, held, Array(48).fill(1000 / 120), 3, 125);
  near(coarse.eye, fine.eye);
  close(fine.yawDeg, -140);
  assert.ok(Math.hypot(coarse.eye[0] - 3, coarse.eye[1] + 2) < 1.2);
  assert.equal(coarse.pitchDeg, -30);
});

test("opposite inputs, stale frames and paused time cannot move or turn the camera", () => {
  const start = walkState([8, 9, 1.6], -45, 15);
  const both = keys("KeyW", "ArrowRight");
  assert.equal(walkStep(start, walkKeys, 100), start);
  assert.equal(walkStep(start, keys("Escape", "ShiftLeft"), 100), start);
  assert.equal(walkStep(start, keys(), 100), start);
  for (const ms of [0, -10, 251, 60000, NaN, Infinity]) assert.equal(walkStep(start, both, ms), start);
  const resumed = advance(start, both, [60000, 16]);
  assert.deepEqual(resumed, walkStep(start, both, 16));
  assert.equal(walkStep(start, both, 100, 0, 0), start);
});

test("invalid coordinates and ambiguous or non-finite camera settings are rejected", () => {
  const start = walkState([0, 0, 0]);
  for (const eye of [[0, 1], [1, 2, 3, 4], [1, , 2], [0, NaN, 1], [Infinity, 0, 0]])
    assert.throws(() => walkState(eye));
  assert.throws(() => walkFromPose(start.eye, start.eye));
  assert.throws(() => walkState(start.eye, NaN));
  assert.throws(() => turnWalk(start, 0, Infinity));
  for (const bad of [0, -2, Infinity, NaN]) {
    assert.throws(() => walkAt(start.eye, bad));
    assert.throws(() => walkPose(start, bad));
  }
  assert.throws(() => walkStep(start, keys("KeyW"), 16, -3));
  assert.throws(() => walkStep(start, keys("KeyW"), 16, 2, NaN));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { assess } from "./assess.mjs";
import { optionFrame, seatOption } from "./scenario.mjs";
import { movingPipe, bearingActions } from "./moving-pipe.mjs";

const baseline = await assess({ frameText: optionFrame(seatOption()) });
const seats = baseline.supports.filter((s) => s.role === "steel");
const still = () => Object.fromEntries(seats.map((s) => [s.node, [0, 0, 0]]));
const near = (a, b, tol, label = "") => assert.ok(Math.abs(a - b) <= tol, label + " " + a + " vs " + b);
const MU = 0.3;
const zero = movingPipe(seats, still());
const forces = (r) => [0, 1, 2].map((k) => Object.values(r.actions).reduce((sum, a) => sum + a[k], 0));

function checkState(r) {
  assert.equal(Object.keys(r.actions).length, 27);
  assert.equal(Object.keys(r.openings).length, 20);
  // The pipe weight does not depend on seat motion.
  forces(r).forEach((v, k) => near(v, forces(zero)[k], 1e-4, "total force " + k));
  for (const s of seats) {
    const [x, y, z] = r.actions[s.node];
    assert.ok(z <= 1e-9, "N" + s.node + " pulls the pipe down");
    if (r.openings[s.node] > 0) near(z, 0, 1e-9, "open N" + s.node);
    if (s.node !== 12) assert.ok(Math.hypot(x, y) <= MU * -z + 1e-3, "N" + s.node + " exceeds friction");
  }
}

test("zero motion reproduces every baseline operating action", () => {
  assert.equal(baseline.supports.length, 27);
  for (const s of baseline.supports)
    zero.actions[s.node].forEach((v, k) => near(v, s.loads.OPE[k], 1e-9, "N" + s.node));
  assert.deepEqual(zero.warnings, baseline.pipeWarnings);
  // Lifted seats are exactly the baseline seats without vertical load.
  const lifted = seats.filter((s) => zero.openings[s.node] > 0).map((s) => s.node);
  assert.deepEqual(
    lifted,
    seats.filter((s) => Math.abs(s.loads.OPE[2]) < 1e-9).map((s) => s.node),
  );
  assert.deepEqual(lifted, [10, 30, 48]);
  checkState(zero);
});

test("the N12 guide pushes when moved towards the pipe and releases when moved away", () => {
  const towards = movingPipe(seats, { ...still(), 12: [0, 0.002, 0] });
  const away = movingPipe(seats, { ...still(), 12: [0, -0.002, 0] });
  checkState(towards);
  checkState(away);
  const friction = (r) => MU * -r.actions[12][2] + 1e-3;
  const lateral = (r) => Math.hypot(...r.actions[12].slice(0, 2));
  assert.ok(lateral(towards) > friction(towards) + 0.1, "guide face carries load beyond friction");
  assert.ok(lateral(away) <= friction(away), "only friction remains after release");
});

test("openings follow the moved seat and a raised seat picks up load", () => {
  const down = movingPipe(seats, { ...still(), 30: [0, 0, -0.001] });
  checkState(down);
  near(down.openings[30], zero.openings[30] + 0.001, 1e-9);
  for (const id of Object.keys(zero.actions))
    zero.actions[id].forEach((v, k) => near(down.actions[id][k], v, 1e-6, "N" + id));
  const up = movingPipe(seats, { ...still(), 30: [0, 0, 0.002] });
  checkState(up);
  assert.equal(up.openings[30], 0);
  assert.ok(up.actions[30][2] < -0.01);
});

test("simultaneous motion of all seats settles, repeats and does not leak between calls", (t) => {
  const motion = Object.fromEntries(
    seats.map((s, i) => [s.node, [1e-3 * ((i % 3) - 1), 1e-3 * (i % 2), -1e-3 * (1 + (i % 4))]]),
  );
  const start = performance.now();
  const moved = movingPipe(seats, motion);
  t.diagnostic("one evaluation: " + (performance.now() - start).toFixed(0) + " ms");
  checkState(moved);
  assert.notDeepEqual(moved.openings, zero.openings);
  assert.deepEqual(movingPipe(seats, motion), moved);
  assert.deepEqual(movingPipe(seats, still()), zero);
  // A micrometre perturbation must not jump to another friction state.
  const nudge = movingPipe(seats, Object.fromEntries(seats.map((s) => [s.node, [0, 0, s.node % 2 ? 1e-6 : -1e-6]])));
  checkState(nudge);
  const jump = Math.max(
    ...Object.keys(zero.actions).flatMap((id) => zero.actions[id].map((v, k) => Math.abs(nudge.actions[id][k] - v))),
  );
  t.diagnostic("largest action change for 1 um: " + jump.toExponential(2) + " kN or kN·m");
  assert.ok(jump < 0.05, "jump " + jump);
});

test("incomplete or foreign input is refused", () => {
  const { 12: _, ...missing } = still();
  assert.throws(() => movingPipe(seats, missing), /N12 needs three finite/);
  assert.throws(() => movingPipe(seats), /motion is missing/);
  for (const bad of [[0, 0], [0, NaN, 0], [0, 0, Infinity], [0, 0, "0"], null])
    assert.throws(() => movingPipe(seats, { ...still(), 12: bad }), /N12 needs three finite/);
  assert.throws(() => movingPipe(seats, { ...still(), 1: [0, 0, 0] }), /N1, which is not a steel seat/);
  assert.throws(() => movingPipe(seats.slice(1), still()), /20 steel seats/);
  assert.throws(() => movingPipe([...seats.slice(1), seats[1]], still()), /distinct steel seat/);
  assert.throws(() => movingPipe(baseline.supports, still()), /20 steel seats/);
  assert.throws(
    () =>
      movingPipe(
        seats.map((s) => ({ ...s, positionM: [0, 0, 0] })),
        still(),
      ),
    /station position/,
  );
});

test("N12 lateral reaction keeps the unidirectional guide force separate from bearing friction", () => {
  const { normalKn, frictionKn, guideYKn } = zero.contacts[12];
  assert.ok(guideYKn < 0);
  near(zero.actions[12][1], frictionKn[1] + guideYKn, 1e-6, "lateral reconstruction");
  near(Math.hypot(...frictionKn), normalKn * 0.3, 1e-6, "friction limit on the base");
  const base = {
    normal: [0, 0, 1],
    frictionCoefficient: 0.3,
    frictionAxes: [
      [1, 0, 0],
      [0, 1, 0],
    ],
    operating: { status: "closed", normalKn: 1, frictionKn: [0, 0.25] },
  };
  const side = (y, v) => ({
    normal: [0, y, 0],
    operating: { normalKn: v, frictionKn: [0, 0], status: v ? "closed" : "open" },
  });
  const run = (a, b, net) => bearingActions([base, side(1, a), side(-1, b)], 12, "closed", [0, net, -1]);
  near(run(0.1, 0, 0.15).guideYKn, -0.1, 1e-12);
  assert.throws(() => run(0.1, 0, 0.35), /Inconsistent/);
  assert.throws(() => run(0.1, 0.1, 0.25), /Inconsistent/);
  // A lateral stop can conceal excess base friction in the net resultant.
  base.operating.frictionKn = [0, 0.35];
  assert.throws(() => run(0.1, 0, 0.25), /Inconsistent/);
});

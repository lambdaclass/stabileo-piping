import { test } from "node:test";
import assert from "node:assert/strict";
import { runFeedback } from "./feedback.mjs";
import { feedbackView } from "./feedback-view.mjs";
import { iterateSeats } from "./feedback-iteration.mjs";

test("A cantilever seat and opposing elastic pipe reach the closed-form reaction", () => {
  // End translation under a vertical load F is -F L³/(3EI).
  // Pipe preload P is reduced by the downward seat movement.
  const k = (3 * 2e8 * 0.00004) / 3 ** 3,
    pipe = 2000,
    preload = 4;
  const r = iterateSeats([0], ([z]) => {
    const force = -preload - pipe * z;
    return { forces: [force], moments: [0], next: [force / k] };
  });
  assert.ok(Math.abs(r.final.next[0] + preload / (k + pipe)) < 1e-12);
  assert.ok(Math.abs(r.final.forces[0] + (k * preload) / (k + pipe)) < 1e-8);
});

test("A small displacement alone cannot override a failed replay or inconsistent loads", () => {
  for (const field of ["forces", "moments"]) {
    let n = 0;
    assert.throws(
      () => iterateSeats([0], () => ({ next: [0], forces: [0], moments: [0], [field]: [++n] }), { maxSteps: 5 }),
      /Failed to verify/,
    );
  }
  assert.throws(() => iterateSeats([0], () => ({ next: [0], forces: [1], moments: [NaN] })), /Invalid coupled/);
  assert.throws(
    () => iterateSeats([0], ([z]) => ({ next: [z + 1], forces: [1], moments: [0] }), { maxSteps: 5 }),
    /Failed to verify/,
  );
});

test("The HX-201 operating solution transfers the changed load to the other supports", async () => {
  const r = await runFeedback();
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.equal(r.seats.length, 20);
  assert.equal(r.outsideSteel.length, 7);
  assert.deepEqual(
    r.seats.filter((s) => s.initialOpeningM > 1e-9).map((s) => s.node),
    [10, 30, 48],
  );
  assert.deepEqual(r.equilibrium.openNodes, [10, 30]);
  assert.ok(
    r.replay.motionResidualM <= 1e-9 && r.replay.forceResidualKn <= 1e-6 && r.replay.momentResidualKnm <= 1e-6,
  );
  assert.ok(r.structural.equilibrium.maxComponentResidual < 1e-6);
  assert.ok(r.structural.checks.refinedMeshMm < 1e-5);
  const byId = (id) => [...r.seats, ...r.outsideSteel].find((s) => s.node === id);
  for (const s of r.seats) {
    s.motionM.forEach((v, i) => assert.ok(Math.abs(v - s.imposedM[i]) < 1e-9));
    assert.deepEqual(
      r.structural.capacity.shoes.results.find((q) => q.node === s.node).pipeAction,
      s.finalKn.map((v) => (v === 0 ? 0 : v)),
    );
  }
  const n = byId(31);
  assert.ok(Math.abs(n.finalKn[2] + 2.1237) < 1e-4);
  assert.ok(Math.abs(Math.hypot(...n.motionM) * 1000 - 1.1115) < 1e-4);
  assert.ok(Math.abs(byId(48).finalKn[2] + 0.0698) < 1e-4);
  assert.ok(Math.abs(byId(17).finalKn[2] - byId(17).initialKn[2] + 0.459) < 0.001);
  const html = feedbackView(r);
  assert.ok(html.includes("HX-201 IN") && html.includes("N48") && html.includes("On hold"));
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
});

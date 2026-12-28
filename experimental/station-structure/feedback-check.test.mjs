import { test } from "node:test";
import assert from "node:assert/strict";
import { assess } from "./assess.mjs";
import { optionFrame, seatOption } from "./scenario.mjs";
import { checkFeedback, FEEDBACK_TOLERANCE } from "./feedback-check.mjs";

const { supports } = await assess({ frameText: optionFrame(seatOption()) });
const at = (node) => supports.find((s) => s.node === node);
const baseline = () => ({
  actions: Object.fromEntries(supports.map((s) => [s.node, [...s.loads.OPE]])),
  openings: Object.fromEntries(supports.filter((s) => s.role === "steel").map((s) => [s.node, 0])),
});
const run = (change = () => {}) => {
  const d = baseline();
  change(d.actions, d.openings);
  return checkFeedback(supports, d.actions, d.openings);
};
const rejects = (change, message) => assert.throws(() => run(change), message);

// Add an action at one node and its exact opposite, with couple, at an anchor.
// The totals stay unchanged, so only a contact law can object.
function exchange(actions, node, delta, anchor = 1) {
  const [x, y, z] = at(node).positionM.map((v, i) => v - at(anchor).positionM[i]);
  const [fx, fy, fz] = delta;
  const about = [y * fz - z * fy, z * fx - x * fz, x * fy - y * fx];
  delta.forEach((v, i) => {
    actions[node][i] += v;
    actions[anchor][i] -= v;
    actions[anchor][i + 3] -= about[i];
  });
}

test("the real baseline has zero change and obeys contact", () => {
  const r = run();
  assert.equal(r.forceResidualKn, 0);
  assert.equal(r.momentResidualKnm, 0);
  assert.equal(r.contacts.length, 22);
  assert.ok(r.maxFrictionExcessKn < 1e-7);
  assert.deepEqual(r.zeroLoadNodes, [10, 30, 48]);
  assert.deepEqual(r.openNodes, []);
  assert.equal(r.maxForceChange.kn, 0);
});

test("a balanced redistribution passes and is reported", () => {
  const r = run((a) => exchange(a, 53, [0, 0, -0.5]));
  assert.ok(r.forceResidualKn < 1e-12 && r.momentResidualKnm < 1e-12);
  assert.ok(Math.abs(r.maxForceChange.kn - 0.5) < 1e-12);
  assert.equal(r.maxMomentChange.node, 1);
});

test("lost force and lost moment are caught separately", () => {
  for (let i = 0; i < 3; i++) rejects((a) => (a[1][i] += 1e-3), /total force/);
  for (let i = 3; i < 6; i++) rejects((a) => (a[1][i] += 1e-3), /total moment/);
  // Equal and opposite forces at two places keep the force total only.
  rejects((a) => {
    a[53][2] -= 0.1;
    a[54][2] += 0.1;
  }, /total moment/);
  // Omitting the transfer couple at the anchor is the same kind of error.
  rejects((a) => {
    a[53][2] -= 0.1;
    a[1][2] += 0.1;
  }, /total moment/);
});

test("the balance limits accept noise and reject ten times the limit", () => {
  const { forceKn, momentKnm } = FEEDBACK_TOLERANCE;
  assert.ok(run((a) => (a[1][0] += forceKn / 10)).forceResidualKn > 0);
  assert.ok(run((a) => (a[1][3] += momentKnm / 10)).momentResidualKnm > 0);
  rejects((a) => (a[1][0] += forceKn * 10), /total force/);
  rejects((a) => (a[1][3] += momentKnm * 10), /total moment/);
});

test("rests cannot exceed friction, pull down or carry moment, even in balance", () => {
  // N3 is on steel and N4 on equipment. Both already slide.
  for (const node of [3, 4]) {
    const sign = Math.sign(at(node).loads.OPE[0]);
    rejects((a) => exchange(a, node, [sign * 0.01, 0, 0]), /exceeds friction/);
    rejects((a) => exchange(a, node, [0, 0, 5]), /one-way/);
  }
  rejects((a) => {
    a[53][5] += 0.01;
    a[1][5] -= 0.01;
  }, /without a rotational restraint/);
  // Friction is limited by the resultant, not by each component.
  rejects((a) => {
    const [fx, fy, fz] = a[53];
    exchange(a, 53, [-0.25 * fz - fx, -0.25 * fz - fy, 0]);
  }, /exceeds friction/);
});

test("an open seat carries no vertical load or friction", () => {
  assert.deepEqual(run((a, o) => (o[10] = 0.002)).openNodes, [10]);
  rejects((a, o) => (o[53] = 0.002), /open but carries/);
  rejects((a, o) => {
    o[10] = 0.002;
    exchange(a, 10, [0.01, 0, 0]);
  }, /exceeds friction/);
  // A real lift-off: unload the seat completely, then open it.
  const r = run((a, o) => {
    exchange(a, 53, at(53).loads.OPE.slice(0, 3).map((v) => -v));
    o[53] = 0.001;
  });
  assert.deepEqual(r.openNodes, [53]);
});

test("the N12 stop may carry lateral force but not axial force", () => {
  const [fx, fy, fz] = at(12).loads.OPE;
  const base = run().guide;
  assert.ok(Math.hypot(fx, fy) > 0.3 * -fz, "the baseline must need the stop");
  assert.ok(Math.abs(base.minimumStopForceKn - (Math.abs(fy) - Math.sqrt((0.3 * fz) ** 2 - fx ** 2))) < 1e-12);
  const pushed = run((a) => exchange(a, 12, [0, -2, 0])).guide;
  assert.ok(Math.abs(pushed.minimumStopForceKn - base.minimumStopForceKn - 2) < 1e-9);
  rejects((a) => exchange(a, 12, [0.2, 0, 0]), /N12 axial/);
  rejects((a) => exchange(a, 12, [0, 0, 5]), /one-way/);
  // Lifted from the seat, it may still touch a side stop.
  const lifted = run((a, o) => {
    exchange(a, 12, [-fx, 0, -fz]);
    o[12] = 0.001;
  }).guide;
  assert.equal(lifted.state, "open");
  assert.ok(Math.abs(lifted.minimumStopForceKn - Math.abs(fy)) < 1e-12);
});

test("incomplete or invalid data is refused", () => {
  rejects((a) => delete a[4], /Missing: 4/);
  rejects((a) => (a[999] = [0, 0, 0, 0, 0, 0]), /Unexpected: 999/);
  rejects((a) => a[3].pop(), /six finite/);
  rejects((a) => (a[3] = new Array(6)), /six finite/);
  for (const bad of [NaN, Infinity, "0", null]) rejects((a) => (a[3][0] = bad), /six finite/);
  rejects((a, o) => delete o[3], /openings nodes differ/);
  rejects((a, o) => (o[4] = 0), /openings nodes differ/);
  for (const bad of [-1e-6, NaN, "0", null]) rejects((a, o) => (o[3] = bad), /finite opening/);
  const { actions, openings } = baseline();
  assert.throws(() => checkFeedback(supports.slice(1), actions, openings), /27/);
  assert.throws(() => checkFeedback([...supports.slice(1), supports[1]], actions, openings), /repeated/);
  const changed = (node, patch) => supports.map((s) => (s.node === node ? { ...s, ...patch } : s));
  assert.throws(() => checkFeedback(changed(3, { type: "spring" }), actions, openings), /unreviewed type/);
  assert.throws(() => checkFeedback(changed(3, { type: "guide" }), actions, openings), /only guide/);
  assert.throws(() => checkFeedback(changed(3, { role: "equipment" }), actions, openings), /20 steel/);
  assert.throws(() => checkFeedback(changed(3, { loads: {} }), actions, openings), /invalid position or OPE/);
});

test("inputs are not changed", () => {
  const d = baseline();
  const before = structuredClone([supports, d]);
  checkFeedback(supports, d.actions, d.openings);
  assert.deepEqual([supports, d], before);
});

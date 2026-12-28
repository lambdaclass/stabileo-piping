import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { change, command, factorial, linearStretch, moves, solve, variant } from "./diagnose.mjs";

const example = (name) => JSON.parse(readFileSync(new URL(`../../docs/examples/${name}.json`, import.meta.url))).network;
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const L = 2, K1 = 2000, K2 = 1, FY = 1;

/** Cantilever turning about Z on a two-slope stop, with a lateral movement at the tip. */
function swing(lift) {
  const net = example("stop-reversal");
  net.nodes[0].support.k_rot_knm_rad = [0, 0, K1];
  net.nodes[1].support = { kind: "flexible", k_trans_kn_m: [0, 0, 0], k_rot_knm_rad: [0, 0, 0] };
  net.stressData = {
    fixedDofs: { 1: [true, true, true, true, true, false], 2: [false, true, false, false, false, false] },
    bilinearStops: { 1: [{ dof: 5, yieldLoad: FY, secondStiffness: K2 }] },
    cases: { OPE1: { movements: { 2: [null, lift, null, null, null, null] } } },
  };
  return net;
}
const base = (r) => r.result.displacements.find((d) => d.nodeId === 1).ope.rotationRad[2];

test("torque control follows T/K1 and then the second slope", () => {
  const net = example("stop-reversal");
  const [k1, k2] = [false, true].map((bilinear) => solve(net, "OPE1", { bilinear }));
  const rx = (r) => r.result.displacements.find((d) => d.nodeId === 1).ope.rotationRad[0];
  near(rx(k1), 3 / 2000, 1e-12);
  near(rx(k2), 1 / 2000 + (3 - 1) / 100, 1e-10);
  near(change(k1, k2).rotationDeg, 0.019 * 180 / Math.PI, 1e-8);
});

test("imposed movement on a yielded stop matches compatibility and equilibrium", () => {
  const lift = 0.5, net = swing(lift);
  const [k1, k2] = [false, true].map((bilinear) => solve(net, "OPE1", { bilinear }));
  // lift = phi L + c M. The pipe flexibility c comes from the K1 solve alone.
  const c = (lift - base(k1) * L) / (K1 * base(k1));
  const knee = FY / K1;
  near(base(k2), (lift - c * (FY - K2 * knee)) / (L + c * K2), 1e-7);
  assert.ok(k1.metrics.maxForceOverYield > 10 && k2.metrics.maxForceOverYield < 1.3);
  // The yielded stop lets the pipe swing almost as a rigid link.
  // The small weight sag is part of the transverse motion too.
  const sag = k2.result.displacements.find((d) => d.nodeId === 2).ope.translationM[2];
  near(k2.metrics.chordPercent, 100 * linearStretch(Math.hypot(lift, sag) / L), 1e-9);
  assert.ok(k2.metrics.edgeRotationDeg < k1.metrics.edgeRotationDeg / 10);
});

test("holding the movement removes the effect and leaves the input untouched", () => {
  const net = swing(0.5), before = structuredClone(net);
  const { runs, effects } = factorial(net, "OPE1");
  assert.deepEqual(net, before);
  assert.equal(runs["K1-K2/held/friction"].stopsAtYield, 0);
  assert.equal(runs["K1-K2/movement/friction"].stopsAtYield, 1);
  near(effects["stop law | held/friction"].translationMm, 0, 1e-9);
  near(effects["friction | K1-K2, movement"].translationMm, 0, 1e-9);
  assert.deepEqual(variant(net, "OPE1", { movement: 0 }).stressData.cases.OPE1.movements[2], [null, 0, null, null, null, null]);
  assert.equal(moves(variant(net, "OPE1", { movement: 0 }), "OPE1"), false);
});

test("friction control: a small lateral load sticks and moves only without friction", () => {
  const net = example("frame-rotation");
  net.nodes[1].support = { kind: "rest", friction: 0.3 };
  net.stressData.cases = { OPE1: { loads: { 2: [0, 0.02, 0, 0, 0, 0] } } };
  const y = (friction) => solve(net, "OPE1", { friction }).result.displacements.find((d) => d.nodeId === 2).ope.translationM[1];
  assert.ok(y(false) > 1e-5);
  assert.ok(Math.abs(y(true)) < y(false) / 50);
});

test("pure bending gives the size of the large-rotation error", () => {
  const r = command({ command: "reviewLargeRotation", network: example("frame-rotation"), conditionId: "OPE1", increments: 16, divisions: 32 });
  const tip = r.nodes.find((n) => n.nodeId === 2);
  const theta = 2 * tip.linearM[1] / L; // linear tip = L theta / 2
  near(tip.translationM[0], L * (Math.sin(theta) / theta - 1), 2e-3);
  near(tip.translationM[1], L * (1 - Math.cos(theta)) / theta, 2e-3);
});

test("prescribed lift closes against a yielding hinge about the displaced lever arm", () => {
  const result = command({ command: "reviewLargeRotation", network: swing(0.5), conditionId: "OPE1", increments: 4, divisions: 4 });
  const stop = result.stops[0], lift = result.translations[0];
  const tip = result.nodes.find(n => n.nodeId === 2);
  assert.equal(stop.dof, 5);
  assert.equal(stop.branch, 1);
  assert.equal(stop.linearBranch, 1);
  near(stop.travel, Math.asin(0.5 / L), 0.002);
  near(stop.reaction, -(FY + K2 * (stop.travel - FY / K1)), 1e-7);
  near(lift.reactionKn * (L + tip.translationM[0]), -stop.reaction, 2e-6);
  near(lift.residualM, 0, 6e-10);
});

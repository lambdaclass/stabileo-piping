import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { change, command, solve } from "./diagnose.mjs";
import { branchNetwork, contactReport, faces, jitter, path, review, trace, withFriction, withStiffness } from "./contact-trace.mjs";

const example = (name) => JSON.parse(readFileSync(new URL(`../../docs/examples/${name}.json`, import.meta.url))).network;
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

/** A two-slope hinge at the base, a friction rest at mid-length and a lateral movement at the tip. */
function hingeOnRest(lift, rigid) {
  const net = example("stop-reversal"), [base, tip] = net.nodes, [edge] = net.edges;
  const middle = { ...structuredClone(tip), id: 3, name: "Rest", position: [1, 0, 0], support: { kind: "rest", friction: 0.3 } };
  net.nodes = [base, middle, tip];
  net.edges = [{ ...edge, to: 3 }, { ...structuredClone(edge), id: 2, from: 3 }];
  base.support.k_rot_knm_rad = [0, 0, rigid ? 1e9 : 2000];
  tip.support = { kind: "flexible", k_trans_kn_m: [0, 0, 0], k_rot_knm_rad: [0, 0, 0] };
  net.stressData = {
    fixedDofs: { 1: [true, true, true, true, true, rigid], 2: [false, true, false, false, false, false] },
    bilinearStops: { 1: [{ dof: 5, yieldLoad: 1, secondStiffness: 1 }] },
    cases: { OPE1: { movements: { 2: [null, lift, null, null, null, null] } } },
  };
  return net;
}

test("the engine's messages separate an unfinished iteration from a failed final check", () => {
  const check = "OPE: Contact not converged: gap(s) [4, 7] violate the contact conditions on the final solution (normal 0.00e0 kN, friction 2.50e-6 kN).";
  const iteration = "OPE: Contact not converged: the contact solve did not reach tolerance 1.0e-7 m in 90 iterations.";
  assert.deepEqual(contactReport([check]), { failure: "final check", gaps: [4, 7], normalKn: 0, frictionKn: 2.5e-6, searchCutShort: false });
  assert.equal(contactReport([iteration, check]).failure, "iteration");
  assert.equal(contactReport([check.replace("OPE", "SUS")]).failure, null);
  assert.equal(contactReport([]).failure, null);
});

for (const rigid of [false, true]) for (const sign of [1, -1])
  test(`the replay ends on the engine's two-slope solution (${rigid ? "rigid" : "elastic"} stop, ${sign > 0 ? "+" : "-"}Y)`, () => {
    const net = hingeOnRest(sign * 0.3, rigid), before = structuredClone(net);
    const replay = trace(net, "OPE1"), native = solve(net, "OPE1", { bilinear: true });
    assert.equal(replay.outcome, "settled");
    assert.deepEqual(replay.passes.map((p) => p.released), [0, 1]);
    const d = change(replay, native);
    near(d.translationMm, 0, 1e-6);
    near(d.rotationDeg, 0, 1e-6);
    assert.deepEqual(net, before);
  });

test("a stop below yield stays on its initial stiffness", () => {
  const r = trace(hingeOnRest(1e-5, false), "OPE1");
  assert.equal(r.outcome, "settled");
  assert.deepEqual(r.passes.map((p) => p.released), [0]);
});

test("a released stop becomes the second slope plus the slider force", () => {
  const net = hingeOnRest(0.3, false);
  const stop = { id: 1, dof: 5, k2: 1, slider: 0.9995 };
  const out = branchNetwork(net, "OPE1", [stop], [1]);
  assert.equal(out.stressData.bilinearStops, undefined);
  assert.equal(out.nodes[0].support.k_rot_knm_rad[2], 1);
  assert.deepEqual(out.stressData.cases.OPE1.loads[1], [0, 0, 0, 0, 0, -0.9995]);
  assert.equal(net.stressData.cases.OPE1.loads, undefined);
});

test("a dragged rest reports a vertical bearing at its friction limit", () => {
  const r = trace(hingeOnRest(0.3, false), "OPE1");
  const [face] = faces(r.net, [1], { normalKn: 0, frictionKn: 2e-6 }, r.result);
  assert.equal(face.face, "vertical bearing");
  assert.equal(face.status, "closed");
  assert.equal(face.frictionAxes, 2);
  near(face.frictionUse, 1, 1e-5);
  near(face.residualOverLimit, 2e-6 / (1e-6 * Math.max(1, face.normalKn)), 1e-9);
  assert.ok(face.nodeMovementMm > 100 && face.nodeMovementMm < 200);
  assert.ok(!/nodeId|position|tag/i.test(JSON.stringify(face)));
});

test("a well-conditioned solve passes at every small change", () => {
  const net = trace(hingeOnRest(0.3, false), "OPE1").net, before = structuredClone(net), rows = jitter(net, "OPE1");
  assert.equal(rows.length, 8);
  assert.ok(rows.every((r) => r.failure === null));
  assert.deepEqual(net, before);
});

test("friction and stiffness factors scale copies only", () => {
  const net = hingeOnRest(0.3, false), before = structuredClone(net);
  assert.equal(withFriction(withFriction(net, "OPE1", 0.5), "OPE1", 0.5).stressData.cases.OPE1.frictionMultiplier, 0.25);
  assert.equal(withStiffness(net, 2).materials.a106.eAmbientMpa, 2 * before.materials.a106.eAmbientMpa);
  assert.deepEqual(net, before);
});

test("the load path reports completion and hides the text of other refusals", () => {
  assert.deepEqual(path(hingeOnRest(0.3, false), "OPE1", 2), { stepsPerLeg: 2, outcome: "completed", steps: 5 });
  assert.deepEqual(path(hingeOnRest(0.3, false), "OPE1", 33), { stepsPerLeg: 33, outcome: "refused" });
});

test("a converged review has no failed face to describe", () => {
  const r = review(hingeOnRest(0.3, false), "OPE1", { steps: [2], friction: [0.5] });
  assert.equal(r.outcome, "settled");
  assert.deepEqual([r.faces, r.jitter], [[], []]);
  assert.equal(r.friction[0].outcome, "settled");
});

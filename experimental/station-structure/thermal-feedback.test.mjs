import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { thermalPath } from "./thermal-path.mjs";
import { thermalFeedback, THERMAL_FEEDBACK_SCHEMA } from "./thermal-feedback.mjs";

const script = fileURLToPath(new URL("./thermal-feedback.mjs", import.meta.url));
// Start every study together. Each test awaits the one it needs.
const study = thermalFeedback({ stepsPerLeg: 8 });
const fixedSeats = thermalPath({ stepsPerLeg: 8 });
const cli = promisify(execFile)(process.execPath, [script, "--json", "--steps", "3", "--cycles", "1"], { maxBuffer: 1 << 26 });
for (const p of [study, fixedSeats, cli]) p.catch(() => {});
const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, label + ": " + a + " vs " + b);
const row = (step, node) => step.supports.find((s) => s.node === node);

test("the coupled path covers installation and two cycles, on hold and JSON-safe", async () => {
  const r = await study;
  assert.equal(r.schema, THERMAL_FEEDBACK_SCHEMA);
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.equal(r.synthetic, true);
  assert.equal(r.coupling.flexibleSeats, 20);
  assert.equal(r.steps.length, 33);
  assert.deepEqual([0, 4, 8, 16, 24, 32].map((i) => r.steps[i].factor), [0, 0.5, 1, 0, 1, 0]);
  assert.deepEqual([0, 1, 8, 9, 16, 17].map((i) => r.steps[i].leg), ["installation", "heating", "heating", "cooling", "cooling", "heating"]);
  assert.ok(r.limitations.length && r.warnings.length);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test("every step balances the pipe weight and obeys contact, friction and seat motion", async () => {
  const r = await study;
  for (const step of r.steps) {
    const total = Array(6).fill(0);
    for (const { node, type, role, mu, positionM: [x, y, z] } of r.supports) {
      const s = row(step, node), name = "step " + step.index + " N" + node;
      const [fx, fy, fz, mx, my, mz] = s.actionKn;
      [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx].forEach((v, k) => (total[k] += v));
      if (type === "anchor") continue;
      const shear = Math.hypot(...s.frictionKn);
      assert.ok(s.normalKn >= -1e-6 && shear <= mu * s.normalKn + 1e-6, name);
      if (s.state === "open") assert.ok(s.openingM > 0 && fz === 0 && shear === 0, name);
      if (s.state === "slide") near(shear, mu * s.normalKn, 1e-6, name);
      assert.equal(s.seatMotionM !== null, role === "steel", name);
      s.relativeM.forEach((v, k) => near(s.pipeMotionM[k] - (s.seatMotionM?.[k] ?? 0), v, 1e-7, name + " compatibility"));
    }
    total.forEach((v, k) => near(v, r.referenceWrench[k], k < 3 ? 1e-5 : 1e-4, "step " + step.index + " component " + k));
  }
});

test("the separate numerical checks pass", async () => {
  const r = await study;
  assert.deepEqual(r.checks.map((c) => c.id), ["engineResidual", "frictionMemory", "compatibility", "steelMotion", "steelModel", "anchorForce", "anchorMoment", "totalForce", "totalMoment"]);
  for (const c of r.checks) assert.ok(c.passed && c.value <= c.limit, c.id);
});

test("friction memory leaves a different cold state and separates heating from cooling", async () => {
  const r = await study;
  assert.equal(r.memory.firstReturn[0].node, 31);
  near(r.memory.firstReturn[0].differenceKn, 1.727, 0.02, "N31 first cold return");
  assert.equal(r.memory.halfHeating[0].node, 28);
  near(r.memory.halfHeating[0].differenceKn, 2.115, 0.02, "N28 half strain");
  assert.ok(r.memory.lastCycleKn > 0.1 && r.memory.lastCycleKn < 0.5);
  // The dissipated work can only grow, and grows again in the second cycle.
  r.steps.slice(1).forEach((s, i) => assert.ok(s.slidingWorkJ >= r.steps[i].slidingWorkJ));
  assert.ok(r.steps[32].slidingWorkJ > r.steps[16].slidingWorkJ + 1);
});

test("the steel moves and changes the support actions", async () => {
  const r = await study;
  assert.equal(r.summary.peakSeatMotion.node, 51);
  near(r.summary.peakSeatMotion.magnitudeM, 0.00378, 0.00001, "peak seat motion");
  assert.equal(r.summary.hotSeatEffect.node, 31);
  near(r.summary.hotSeatEffect.differenceKn, 0.609, 0.02, "N31 hot seat effect");
  // N48 lifts with fixed seats. On moving steel it stays loaded.
  assert.deepEqual(r.events.map((e) => [e.cycle, e.leg, e.node, e.event].join(" ")),
    ["1 heating 30 lift", "1 cooling 30 reseat", "2 heating 30 lift", "2 cooling 30 reseat"]);
});

test("with fixed seats this solver agrees with the separate fixed-seat study", async () => {
  const [r, fixed] = [await study, await fixedSeats];
  for (const { state, step, supports } of r.seatEffect)
    for (const { node, fixedSeatKn } of supports)
      fixedSeatKn.forEach((v, k) =>
        // Installed shear depends on the assumed shear stiffness, which differs. Vertical loads do not.
        (state === "installed" && k < 2) || near(v, row(fixed.steps[step], node).actionKn[k], 0.05, state + " N" + node + " axis " + k));
});

test("the CLI writes the JSON record and bad inputs are refused", async () => {
  const r = JSON.parse((await cli).stdout);
  assert.equal(r.schema, THERMAL_FEEDBACK_SCHEMA);
  assert.deepEqual(r.path, { stepsPerLeg: 3, cycles: 1, steps: 7 });
  assert.equal(r.memory.halfHeating, null);
  assert.equal(r.memory.lastCycleKn, null);
  await assert.rejects(promisify(execFile)(process.execPath, [script, "--unknown"]), /Usage/);
  for (const bad of [{ stepsPerLeg: 1 }, { stepsPerLeg: 33 }, { stepsPerLeg: 2.5 }, { stepsPerLeg: NaN }, { cycles: 0 }, { cycles: 5 }])
    await assert.rejects(thermalFeedback(bad), /Thermal feedback/);
});

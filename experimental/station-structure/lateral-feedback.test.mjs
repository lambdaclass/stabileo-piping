import { test } from "node:test";
import assert from "node:assert/strict";
import { lateralFeedback } from "./lateral-feedback.mjs";

test("Reject invalid steel action directions before solving a coupled case", async () => {
  await assert.rejects(lateralFeedback("Wind", "Z"), /signed horizontal/);
});
test("Wind loads the steel directly while pipe contact and seat motion are iterated", async () => {
  const r = await lateralFeedback("Wind", "-X");
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.ok(
    r.replay.forceResidualKn <= 1e-6 &&
      r.replay.momentResidualKnm <= 1e-6 &&
      r.replay.motionResidualM <= 1e-9,
  );
  assert.ok(r.steel.equilibrium.maxComponentResidual <= 1e-6);
  assert.ok(r.pipeEquilibrium.forceResidualKn <= 1e-5 && r.pipeEquilibrium.momentResidualKnm <= 1e-4);
  assert.ok(r.pipeEquilibrium.applied[0] < 0);
  assert.equal(Object.keys(r.steelLateral).length, 130);
  assert.ok(Object.values(r.steelLateral).reduce((s, e) => s + e.action[0], 0) < 0);
  assert.equal(r.supports.length, 27);
  assert.equal(r.supports.filter((s) => s.motionM).length, 20);
  assert.deepEqual(r.finalOpen, [10, 30]);
  assert.ok(Math.abs(r.supports.find((s) => s.node === 31).after[2] + 0.77723) < 1e-4);
  for (const s of r.supports.filter((s) => s.motionM))
    assert.ok(s.motionM.every((x, i) => Math.abs(x - s.imposedM[i]) <= 1e-9));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { ASSUMED_STIFFNESS, SCHEMA, checkStiffness, flexibleBases } from "./flexible-bases.mjs";

const peak = (v) => Math.max(...v.map(Math.abs));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, a + " is not within " + tol + " of " + b);

test("Only finite positive springs and known cases are accepted", async () => {
  assert.equal(checkStiffness(ASSUMED_STIFFNESS, 2).pump.translationKnM, 2 * ASSUMED_STIFFNESS.pump.translationKnM);
  for (const factor of [0, -1, NaN, Infinity, "1"]) assert.throws(() => checkStiffness(ASSUMED_STIFFNESS, factor), /factor/);
  for (const name of Object.keys(ASSUMED_STIFFNESS)) {
    for (const v of [0, -1, NaN, Infinity, undefined])
      assert.throws(() => checkStiffness({ ...ASSUMED_STIFFNESS, [name]: { translationKnM: 1, rotationKnmRad: v } }), /finite and positive/);
    assert.throws(() => checkStiffness({ ...ASSUMED_STIFFNESS, [name]: { translationKnM: 1 } }), /needs/);
    assert.throws(() => checkStiffness({ ...ASSUMED_STIFFNESS, [name]: undefined }), /needs/);
  }
  assert.throws(() => checkStiffness({ pump: ASSUMED_STIFFNESS.pump }), /Give pump/);
  for (const cases of [[], ["rigid"], ["other"], ["both", "both"]]) await assert.rejects(flexibleBases({ cases }), /Choose from/);
});

// The engine runs in worker threads, so the two studies below can overlap.
test("HX-201 flexible supports", { concurrency: true }, async (t) => {
  await Promise.all([
    t.test("assumed springs move load while every case stays in equilibrium", async () => {
      const r = await flexibleBases();
      assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
      assert.equal(r.schema, SCHEMA);
      assert.deepEqual([r.status, r.verdict, r.synthetic, r.stiffness.basis], ["hold", null, true, "assumed"]);
      assert.deepEqual(r.cases.map((c) => c.id), ["rigid", "equipment", "bases", "both"]);
      assert.ok(r.holds.length && r.warnings.some((w) => /other support equilibria/.test(w)) && r.warnings.some((w) => /invented/.test(w)));
      const total = (c) => [0, 1, 2].map((i) => c.supports.reduce((s, q) => s + q.actionKn[i], 0));
      const at = (id, node) => r.cases.find((c) => c.id === id).supports.find((s) => s.node === node);
      for (const c of r.cases) {
        assert.equal(c.supports.length, 27);
        assert.equal(c.steelBases.length, 47);
        total(c).forEach((v, i) => near(v, total(r.cases[0])[i], 1e-5));
        assert.ok(peak([...c.checks.steelLinearResidual, ...c.checks.steelSecondOrderForceResidualKn]) < 1e-6);
        assert.ok(c.convergence.motionResidualM <= 1e-9 && c.convergence.forceResidualKn <= 1e-6);
        // Hooke's law for each equipment spring, from the published numbers.
        for (const node of [4, 5, 6, 7, 17, 46]) {
          const s = at(c.id, node), k = r.stiffness.applied[node < 10 ? "pump" : "exchanger"];
          s.movementM.forEach((u, i) => near(c.flexibleEquipment ? u * k.translationKnM : u, c.flexibleEquipment ? s.actionKn[i] : 0, 1e-5));
          if (c.flexibleEquipment) s.rotationRad.forEach((u, i) => near(u * k.rotationKnmRad, s.actionKn[i + 3], 1e-5));
        }
        assert.deepEqual(at(c.id, 1).movementM, [0, 0, 0]);
      }
      // The rigid reference is the published moving-support study.
      near(at("rigid", 31).actionKn[2], -2.1237, 1e-4);
      near(at("rigid", 48).actionKn[2], -0.0698, 1e-4);
      near(r.groupTotalsKn.rigid.steel[2], -40.354, 1e-3);
      near(at("equipment", 6).actionKn[2] - at("rigid", 6).actionKn[2], 0.5242, 1e-3);
      near(at("bases", 17).actionKn[2], -0.733, 1e-3);
      near(at("both", 17).actionKn[2], 0.178, 1e-3);
      for (const c of r.comparison)
        for (const i of [0, 1, 2]) near(Object.values(c.groupChangeKn).reduce((s, v) => s + v[i], 0), 0, 1e-5);
    }),
    t.test("very stiff springs recover the rigid reference", async () => {
      const r = await flexibleBases({ factor: 1e5, cases: ["both"] });
      assert.deepEqual(r.cases.map((c) => c.id), ["rigid", "both"]);
      assert.ok(r.comparison[0].largestForceChange.value < 0.005);
      assert.ok(r.comparison[0].largestMomentChange.value < 0.005);
    }),
  ]);
});

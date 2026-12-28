import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCATIONS, readStiffnessEvidence } from "../src/station-stiffness.ts";
import { checkStiffnessScope, checkSpringRanges } from "../src/station-ranges.ts";
const read = (p) => JSON.parse(readFileSync(new URL("../../" + p, import.meta.url), "utf8"));
const evidence = readStiffnessEvidence(read("docs/examples/industrial-station.stiffness.json"));
const zero = (node) => ({ node, actionKn: [0, 0, 0, 0, 0, 0] });
const trial = () => ({
  id: "both",
  flexibleSteelBases: true,
  flexibleEquipment: true,
  supports: [...LOCATIONS.pump.translation, ...LOCATIONS.exchanger.translation].map(zero),
  steelBases: LOCATIONS.steelBase.translation.map(zero),
});
test("Scope must name both source revisions, including the unmodified steel", () => {
  const { sources } = read("experimental/station-structure/hx201-steel.scenario.json");
  checkStiffnessScope(evidence, sources);
  for (const part of ["network", "frame"]) {
    assert.throws(
      () => checkStiffnessScope(evidence, { ...sources, [part]: { sha256: "0".repeat(64) } }),
      /different/,
    );
  }
});
test("Spring review checks both directions using forces on each spring, including unsampled bases", () => {
  const r = trial(),
    group = evidence.groups;
  const at = (id) => r.supports.find((s) => s.node === id).actionKn;
  at(4)[3] = 1e6; // A pump rest has no rotational spring.
  at(5)[4] = group.pump.rotation.checkedRange.positive;
  at(17)[1] = group.exchanger.translation.checkedRange.negative;
  const base = r.steelBases.find((s) => s.node === group.steelBase.rotation.untestedNodes[0]);
  base.actionKn[3] = -group.steelBase.rotation.checkedRange.positive;
  assert.deepEqual(checkSpringRanges(evidence, [r]), []);
  at(5)[4] += 0.01;
  at(17)[1] -= 0.01;
  base.actionKn[3] -= 0.01;
  assert.deepEqual(
    checkSpringRanges(evidence, [r]).map((a) => [a.node, a.component, Math.sign(a.load)]),
    [
      [5, "My", 1],
      [17, "Fy", -1],
      [base.node, "Mx", 1],
    ],
  );
  r.flexibleEquipment = false;
  assert.equal(checkSpringRanges(evidence, [r]).length, 1);
  r.flexibleSteelBases = false;
  assert.deepEqual(checkSpringRanges(evidence, [r]), []);
});
test("A missing or nonfinite action cannot be reported as covered", () => {
  const r = trial();
  r.steelBases.pop();
  assert.throws(() => checkSpringRanges(evidence, [r]), /Incomplete/);
  r.supports[0].actionKn[0] = NaN;
  assert.throws(() => checkSpringRanges(evidence, [r]), /N4/);
});

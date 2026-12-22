import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { parseBreaks, planBasis, readPlans, replacePlan } from "../src/line-plan.ts";
import { lineSchedule, lineGroups } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";
import { spoolLengths } from "../src/spool-lengths.ts";

const net = normalizeBundle(
  JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-review.json", import.meta.url), "utf8")),
).network;
const schedule = (network) =>
  lineGroups(lineSchedule(network, () => undefined)).find((g) => g.number === "CW-102").schedule;
const basis = (network) => planBasis(network, schedule(network));
const ends = { run: 8, fromMm: 10, toMm: 5, source: "D-01" };
const plan = { line: "CW-102", basis: basis(net), breaks: [13], allowances: [ends] };

test("plans round-trip without changing pipe geometry or retaining mutable form objects", () => {
  const input = structuredClone(plan);
  const edited = replacePlan(net, input);
  input.allowances[0].fromMm = 5000;
  const reopened = normalizeBundle({ network: JSON.parse(JSON.stringify(edited)) }).network;
  assert.deepEqual(reopened.linePlans, [plan]);
  assert.equal(basis(reopened), plan.basis);
  assert.equal(net.linePlans, undefined);
  assert.deepEqual(replacePlan(edited, { ...plan, breaks: [], allowances: [] }), net);
});
test("geometry or terminal changes invalidate the plan, independent pressure and load limits do not", () => {
  const copy = structuredClone(net);
  copy.conditions[0].pressurePa = 501000;
  copy.plantEquipment.at(-1).limits = { source: "Test", fx: 1 };
  assert.equal(basis(copy), plan.basis);
  copy.plantEquipment.at(-1).projectionM += 0.1;
  assert.notEqual(basis(copy), plan.basis);
  const moved = structuredClone(net);
  moved.nodes.find((n) => n.id === 13).position[0] += 0.15;
  assert.notEqual(basis(moved), plan.basis);
  assert.throws(() => spoolLengths(moved, schedule(net), []), /Refresh/);
});
test("saved line plans reject ambiguous identities, duplicates, invalid end values and missing references", () => {
  for (const data of [
    [plan, plan],
    [{ ...plan, line: " CW-102" }],
    [{ ...plan, basis: "partial" }],
    [{ ...plan, breaks: [13, 13] }],
    [{ ...plan, allowances: [ends, ends] }],
  ])
    assert.throws(() => readPlans(data));
  for (const bad of [{ source: " " }, { fromMm: -1 }, { toMm: NaN }, { toMm: undefined }])
    assert.throws(() => readPlans([{ ...plan, allowances: [{ ...ends, ...bad }] }]));
  assert.deepEqual(parseBreaks("N13, n15 16"), [13, 15, 16]);
  for (const bad of ["E9", "1.25", "0x1", "N123456789123456789"]) assert.throws(() => parseBreaks(bad));
});
test("a planning split at a bend retains the same end deductions on both sides", () => {
  const line = schedule(net);
  const whole = spoolLengths(net, line, [ends]);
  const parts = planSpools(net, line, [9]);
  assert.equal(parts.length, 2);
  for (const p of parts)
    for (const row of spoolLengths(net, p.line, [ends]).slice(1))
      assert.deepEqual(
        row,
        whole.find((r) => r[0] === row[0]),
      );
  assert.equal(whole.find((r) => r[0] === "E8")[15], "656");
});

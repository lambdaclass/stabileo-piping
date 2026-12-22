import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { compareWire } from "../src/import-audit-roundtrip.ts";
import { setStopRate, verifyStopRates } from "../src/line-stop-input.ts";
import { pruneStressData } from "../src/stress-data.ts";
import { planBasis } from "../src/line-plan.ts";
import { lineSchedule } from "../src/line-schedule.ts";
const example = JSON.parse(
  readFileSync(new URL("../../experimental/pressure-review/stop-audit/repro/long-run.json", import.meta.url)),
);
test("Explicit stop stiffness survives JSON and lost or mismatched values remain visible", () => {
  const { network: net } = normalizeBundle(example);
  const before = structuredClone(net);
  setStopRate(net, 2, "250000,5");
  assert.equal(net.stressData.lineStopStiffnessKnM[2], 250000.5);
  assert.deepEqual(
    normalizeBundle(JSON.parse(JSON.stringify({ network: net }))).network.stressData,
    net.stressData,
  );
  const changes = compareWire(toWasmNetwork(net), toWasmNetwork(before)).changes;
  assert.ok(changes.some((c) => c.field === "Axial stop stiffness · kN/m" && c.before === 250000.5));
  for (const input of ["0", "-10", "3e333", "0x2", "abc", "1.2.3"])
    assert.throws(() => setStopRate(net, 2, input), /positive/);
  assert.throws(() => setStopRate(net, 1, "2"), /stop/);
  assert.equal(net.stressData.lineStopStiffnessKnM[2], 250000.5);
  setStopRate(net, 2, "");
  assert.deepEqual(net, before);
});
test("Reject stale keys on import and prune deleted node data during editing", () => {
  const { network: net } = normalizeBundle(example);
  for (const bad of [{ 5: 1 }, { 1: 100 }, { "02": 1 }, { 2: 0 }, { 2: "25" }, { 2: Infinity }, null, []]) {
    net.stressData.lineStopStiffnessKnM = bad;
    assert.throws(() => normalizeBundle({ network: net }), /stiffness|line stop/);
  }
  net.stressData.lineStopStiffnessKnM = { 2: 300 };
  net.nodes.pop();
  pruneStressData(net);
  assert.equal(net.stressData.lineStopStiffnessKnM[2], undefined);
});

test("An older WASM cannot silently discard an explicit rate", () => {
  const { network: net } = normalizeBundle(example);
  const before = structuredClone(net);
  setStopRate(net, 2, "100000");
  verifyStopRates(toWasmNetwork(net), net);
  assert.throws(() => verifyStopRates(toWasmNetwork(net), before), /did not retain/);
});

test("The stop rate is a load input and does not invalidate a spool plan", () => {
  const { network } = normalizeBundle(structuredClone(example));
  const basis = () =>
    planBasis(
      network,
      lineSchedule(network, () => undefined),
    );
  const before = basis();
  setStopRate(network, 2, "250000");
  assert.equal(basis(), before);
});

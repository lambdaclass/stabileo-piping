// The structural time history of a surge event through the wasm module the page loads.
// Needs web/src/wasm (npm run build:wasm).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import init, { execute_command_json } from "../src/wasm/piping_wasm.js";

const damper = { nodeId: 13, axis: [1, 0, 1], dampingNsM: 10000, deadbandMS: 0 };
const peak = (xs) => xs.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
let network;

function run(request) {
  const response = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(response.status, "ok", response.error);
  return response.data;
}

function solve(modes, minReaches, dampers = [damper], net = network) {
  const data = run({
    command: "analyzeSurge",
    network: net,
    event: { kind: "valveClosure", edgeId: 11, closureTimeS: 0.05 },
    options: { minReaches, durationS: 0.2 },
    stress: { timeHistory: true, dynamicLoadFactor: 0, modes, dampers },
  });
  assert.equal(data.occasionalStress, undefined);
  const h = data.structuralHistory;
  assert.ok(Array.isArray(h.verificationIssues));
  assert.equal(h.verified, h.verificationIssues.length === 0);
  for (const edge of h.edgePeaks) assert.equal(edge.passed, h.verified && edge.ratio <= 1);
  assert.equal(h.timesS.length, data.steps + 1);
  assert.equal(h.governingRatio.length, h.timesS.length);
  assert.equal(h.damperForcesN.length, dampers.length);
  assert.equal(peak(h.governingRatio), peak(h.edgePeaks.map((e) => e.ratio)));
  assert.ok(h.supportPeaks.some((s) => peak(s.forceKn) > 0));
  for (const f of h.damperForcesN) assert.equal(f.length, data.steps);
  return h;
}

before(async () => {
  const binary = new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url);
  await init({ module_or_path: readFileSync(binary) });
  network = run({ command: "loadExample", name: "pump-to-vessel" });
});

test("a damper acts only above its velocity deadband", () => {
  const bare = solve(20, 16, []);
  const idle = solve(20, 16, [{ ...damper, deadbandMS: 1e6 }]);
  assert.deepEqual(idle.maxDisplacementM, bare.maxDisplacementM);
  assert.equal(peak(idle.damperForcesN[0]), 0);
  const active = solve(20, 16);
  assert.ok(peak(active.damperForcesN[0]) > 0);
  assert.notDeepEqual(active.maxDisplacementM, bare.maxDisplacementM);
});

test("peaks hold under more modes and a coarser time step", () => {
  const base = solve(20, 16);
  assert.ok(base.reducedModes > 0 && base.reducedModes < 20);
  for (const h of [solve(40, 16), solve(20, 8)]) {
    for (const key of ["maxDisplacementM", "governingRatio"]) {
      assert.ok(Math.abs(peak(h[key]) / peak(base[key]) - 1) < 0.02, key);
    }
    assert.ok(Math.abs(peak(h.damperForcesN[0]) / peak(base.damperForcesN[0]) - 1) < 0.05);
  }
});

test("the model's own snubbers hold the pipe in the time history", () => {
  const held = structuredClone(network);
  held.stressData = { ...held.stressData, snubbers: { 13: [{ direction: [1, 0, 0] }] } };
  const free = solve(20, 16, []);
  const snubbed = solve(20, 16, [], held);
  const reaction = snubbed.supportPeaks.find((s) => s.nodeId === 13);
  assert.ok(Math.abs(reaction.forceKn[0]) > 0);
  assert.notEqual(peak(snubbed.maxDisplacementM), peak(free.maxDisplacementM));
});

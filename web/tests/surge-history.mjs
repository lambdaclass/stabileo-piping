// Run with node after npm run build:wasm. Exercise the actual browser module.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import init, { execute_command_json } from "../src/wasm/piping_wasm.js";

const binary = new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url);
await init({ module_or_path: readFileSync(binary) });
function run(request) {
  const response = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(response.status, "ok", response.error);
  return response.data;
}
const network = run({ command: "loadExample", name: "pump-to-vessel" });
const event = { kind: "valveClosure", edgeId: 11, closureTimeS: 0.05 };
const device = { nodeId: 13, axis: [1, 0, 1], dampingNsM: 10000, deadbandMS: 0 };
const peak = xs => xs.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
function solve(modes, minReaches, snubbers = [device]) {
  const data = run({
    command: "analyzeSurge", network, event,
    options: { minReaches, durationS: 0.2 },
    stress: { timeHistory: true, dynamicLoadFactor: 0, modes, snubbers },
  });
  assert.equal(data.occasionalStress, undefined);
  const h = data.structuralHistory;
  assert.equal(h.timesS.length, data.steps + 1);
  assert.equal(h.governingRatio.length, h.timesS.length);
  assert.equal(h.snubberForcesN.length, snubbers.length);
  assert.equal(peak(h.governingRatio), peak(h.edgePeaks.map(e => e.ratio)));
  assert.ok(h.supportPeaks.some(s => peak(s.forceKn) > 0));
  for (const f of h.snubberForcesN) assert.equal(f.length, data.steps);
  return h;
}
const bare = solve(20, 16, []);
const lockedOut = solve(20, 16, [{ ...device, deadbandMS: 1e6 }]);
assert.deepEqual(lockedOut.maxDisplacementM, bare.maxDisplacementM);
assert.equal(peak(lockedOut.snubberForcesN[0]), 0);
const base = solve(20, 16);
assert.ok(peak(base.snubberForcesN[0]) > 0);
assert.notDeepEqual(base.maxDisplacementM, bare.maxDisplacementM);
assert.ok(base.reducedModes > 0 && base.reducedModes < 20);
const finer = solve(40, 16);
const coarser = solve(20, 8);
for (const h of [finer, coarser]) {
  for (const key of ["maxDisplacementM", "governingRatio"]) {
    assert.ok(Math.abs(peak(h[key]) / peak(base[key]) - 1) < 0.02, key);
  }
  assert.ok(Math.abs(peak(h.snubberForcesN[0]) / peak(base.snubberForcesN[0]) - 1) < 0.05);
}
console.log("Surge time history passed WASM checks for load recovery, deadband and refinement.");

// node web/tests/sustained-reference.mjs CONTROL_DIR CANDIDATE_DIR
// Run the same static check in both engines. Keep the failure and ambiguous
// cases in the comparison, including all warnings and verification fields.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const paths = process.argv.slice(2).map(p => resolve(p));
assert.equal(paths.length, 2, "Provide two wasm-pack directories");
assert.notEqual(...paths);
const solvers = [];
for (const dir of paths) {
  const { initSync, execute_command_json } = await import(pathToFileURL(resolve(dir, "piping_wasm.js")).href);
  initSync({ module: readFileSync(resolve(dir, "piping_wasm_bg.wasm")) });
  solvers.push(request => JSON.parse(execute_command_json(request)));
}
const names = [
  "pressure-contact", "pressure-tee-lift", "pressure-tee", "pressure-rests", "pressure-three-rests",
  "pressure-double-tee", "pressure-bend", "pressure-guide", "pressure-elbow", "pressure-3d",
  "cooling-water-p101", "cooling-water-review", "industrial-station", "rotation-three-stops",
  "rotation-eight-shoes", "twin-pump-station", "twin-pump-station-table5", "rack-bays", "rack-near-lift",
  "guide-friction-ambiguity", "guide-friction-retry", "guide-friction-boundary",
];
const totals = { responses:0, contact:0, unconverged:0, passed:0, distinctHeld:0 };
for (const name of names) {
  const doc = JSON.parse(readFileSync(new URL("../../docs/examples/" + name + ".json", import.meta.url)));
  // Other example commands use their own options. Only the network is shared.
  const options = doc.command === "solveStress" ? doc.options : {};
  for (const certifyLinear of [false, true]) {
    const request = JSON.stringify({ command:"solveStress", network:doc.network ?? doc, options:{ ...options, certifyLinear } });
    const [control, candidate] = solvers.map(solve => solve(request));
    assert.equal(control.status, "ok", name);
    assert.deepEqual(candidate, control, name + " · certifyLinear=" + certifyLinear);
    const r = control.data;
    totals.responses++;
    if (r.usedNonlinearContact) totals.contact++;
    if (!r.converged) totals.unconverged++;
    if (r.passed) totals.passed++;
    if (r.conditionReactions?.some(c=>c.reactions.some(row=>row.susHeldForceKn))) totals.distinctHeld++;
  }
}
assert.ok(Object.values(totals).every(n=>n>0) && totals.passed<totals.responses);
console.log(totals);

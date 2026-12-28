// Geometry replay must keep the same source layout checks as stress replay.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, import_text_and_solve_json, caesar_geometry_reference,
  compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });

for (const [path, run] of [
  ["import", src => import_text_and_solve_json(src)],
  ["geometry", src => caesar_geometry_reference(src, output)],
  ["benchmark", src => compare_caesar_exports(src, output, false)],
  ["trial", src => compare_caesar_trial(src, output, '{"frictionless":true}')],
]) test(path + " · an absent or nonpositive pipe endpoint cannot create node zero", () => {
  const complete = JSON.parse(run(input));
  assert.equal(complete.status, "ok", complete.message);
  for (const key of ["FROM_NODE", "TO_NODE"]) {
    for (const value of [null, "0", "-20", "-1.010100"]) {
      const src = input.replace(key + '="20"', value === null ? "" : key + '="' + value + '"');
      assert.notEqual(src, input);
      const r = JSON.parse(run(src));
      assert.equal(r.status, "error", key + "=" + value);
      assert.equal(r.data, undefined);
      assert.match(r.message, /ELEMENTS.*FROM_NODE\/TO_NODE/);
    }
  }
});

test("geometry replay still supplies source job warnings after checking the input", () => {
  const read = src => JSON.parse(caesar_geometry_reference(src, output));
  const complete = read(input);
  const anonymous = read(input.replace(' JOBNAME="DEMO"', ""));
  assert.equal(anonymous.status, "ok", anonymous.message);
  assert.equal(complete.data.jobUnknown, false);
  assert.equal(anonymous.data.jobUnknown, true);
  assert.deepEqual(anonymous.data.cases, complete.data.cases);
});

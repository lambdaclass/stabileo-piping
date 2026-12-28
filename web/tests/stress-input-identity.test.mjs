import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, import_text_and_solve_with_options_json } from "../src/wasm/piping_wasm.js";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});

test("stress inputs remain identifiable across WASM commands and coupled evaluations", () => {
  const text = readFileSync(new URL("../../docs/examples/rack-restraints.json",import.meta.url),"utf8");
  const {network} = JSON.parse(text);
  const solve = (options={}) => {
    const response = JSON.parse(execute_command_json(JSON.stringify({command:"solveStress",network,options})));
    assert.equal(response.status,"ok");
    return response.data;
  };
  const baseline = solve();
  const coupled = JSON.parse(import_text_and_solve_with_options_json(text,"{}")).data;
  assert.ok(baseline.networkFingerprint && baseline.optionsFingerprint);
  assert.equal(coupled.evaluation.stress.networkFingerprint,baseline.networkFingerprint);
  assert.ok(coupled.evaluation.stress.optionsFingerprint);
  assert.match(coupled.report,/Design Check:\*\* PASS/);
  const evidence = solve({recordEndActions:true});
  assert.equal(evidence.networkFingerprint,baseline.networkFingerprint);
  assert.notEqual(evidence.optionsFingerprint,baseline.optionsFingerprint);
  assert.equal(evidence.maxRatio,baseline.maxRatio);
  network.conditions[0].temperatureC = 350;
  const changed = solve();
  assert.notEqual(changed.networkFingerprint,baseline.networkFingerprint);
  assert.equal(changed.optionsFingerprint,baseline.optionsFingerprint);
});

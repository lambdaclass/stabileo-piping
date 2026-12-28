import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compare_caesar_exports, compare_caesar_trial, initSync } from "../src/wasm/piping_wasm.js";
import { allowableCoverage, coverageNotes, exportReport } from "../src/commercial-benchmark.ts";
import { printable } from "../src/commercial-benchmark-print.ts";
import { changes } from "../src/commercial-trial.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map(key =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + key + ".XML", import.meta.url), "utf8"));
const revised = output.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="1"')
    .replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, "")
    .replace('ALLOWABLE_STRESS FROM="138" TO="138"', 'ALLOWABLE_STRESS FROM="138" TO="0"')
    .replace('ALLOWABLE_STRESS FROM="138" TO="138"', 'ALLOWABLE_STRESS FROM="0" TO="0"');
function run(text, trial = false) {
  const result = JSON.parse(trial ? compare_caesar_trial(input, text, '{"frictionless":true}') :
    compare_caesar_exports(input, text, false));
  assert.equal(result.status, "ok");
  return { ...result.data, inputSha256:"test", outputSha256:"test", version:"fixture", synthetic:true };
}

test("an omitted row with a consistent counter is visible even when every exported row pairs", () => {
  const r = run(output);
  assert.ok(r.cases.every(c => !coverageNotes(c).length));
  assert.deepEqual(allowableCoverage(r.cases), {full:14, partial:0, absent:0});
  for (const trial of [false,true]) {
    const report = run(revised, trial);
    assert.deepEqual(report.cases.map(c=>c.rows.length), [46,82,83,0]);
    assert.match(coverageNotes(report.cases[0]).join(" "), /RESTRAINT_REPORT .*Only in L2 .*N80/);
    assert.deepEqual(report.cases[1].missingAllowables, [["S_h",20,30,2]]);
    assert.deepEqual(allowableCoverage(report.cases), {full:12, partial:1, absent:1});
    assert.equal(changes(report,report)[1].changes.find(c=>c.quantity==="S_h").common, 5);
  }
});

test("a partial minimum stays inspectable but cannot dominate the peak or cross a tolerance", () => {
  const r = run(revised.replace('ALLOWABLE_STRESS FROM="138" TO="0"', 'ALLOWABLE_STRESS FROM="1" TO="0"'));
  const partial = exportReport(r, {S_h:0}).cases[1].rows.find(x=>x.partialEnds);
  assert.deepEqual(partial.partialEnds, [1,2]);
  assert.equal(partial.error, 137);
  assert.equal(partial.above, null);
  const html = printable(r, {S_h:0});
  assert.match(html, /5 full \+ 1 partial<\/td><td>N30–N40/);
  assert.match(html, /N20–N30 · 0 of 2 positive ends/);
});

test("no peak for entirely partial references or invented rows for absent S_A", () => {
  const replace = n => run(output.replaceAll('ALLOWABLE_STRESS FROM="207" TO="207"',
    'ALLOWABLE_STRESS FROM="' + n + '" TO="0"'));
  const partial = replace(207);
  assert.match(printable(partial, {S_A:0}), /7 partial.*No complete reference minimum/);
  assert.deepEqual(allowableCoverage(partial.cases), {full:7, partial:7, absent:0});
  const empty = replace(0);
  assert.deepEqual(allowableCoverage(empty.cases), {full:7, partial:0, absent:7});
  assert.ok(!empty.cases[2].rows.some(x=>x.quantity==="S_A"));
  assert.equal(empty.cases[2].rows.filter(x=>x.quantity==="S_E").length, 7);
});

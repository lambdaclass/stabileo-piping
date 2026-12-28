import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, caesar_geometry_reference, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { readOutput } from "../src/rotation-pair.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const demo = (part) => read("../../docs/examples/commercial-review/DEMO_" + part + ".XML").toString();
const input = demo("INPUT");
const output = demo("OUTPUT");
const geometry = (text) => JSON.parse(caesar_geometry_reference(input, text));
const stress = (text) => JSON.parse(compare_caesar_exports(input, text, false));
const trial = (text) => JSON.parse(compare_caesar_trial(input, text, "{}"));
function reject(xml, reason) {
  assert.notEqual(xml, output);
  for (const run of [geometry, stress, trial]) {
    const result = run(xml);
    assert.equal(result.status, "error", run.name);
    assert.equal(result.data, undefined);
    assert.match(result.message, reason, run.name);
  }
}

for (const [report, attr, from, to] of [
  ["DISPLACEMENT_REPORT", "NUM_NODES", 'DX="1.8000"', 'DX="1.8001"'],
  ["RESTRAINT_REPORT", "NUM_RESTRAINTS", 'FX="1500"', 'FX="1501"'],
  ["STRESS_REPORT", "NUM_ELEMENTS", 'CODE="B31.3"', 'CODE="other"'],
  ["GLOBAL_FORCE_REPORT", "NUM_ELEMENTS", 'FX="-1500.000"', 'FX="1500.000"'],
]) {
  const block = output.match(new RegExp("<" + report + " [^]+?</" + report + ">"))[0];
  const metric = report === "DISPLACEMENT_REPORT" || report === "RESTRAINT_REPORT";
  const repeated = (copy) => output.replace(block, block + "\n" + copy);
  test(report + " copies must agree even in a trial or geometry replay", () => {
    const different = block.replace(from, to);
    assert.notEqual(different, block);
    reject(repeated(different), /conflicting copies/);
    const same = repeated(block);
    if (metric) {
      assert.deepEqual(readOutput(same), readOutput(output));
      assert.throws(() => readOutput(repeated(different)), /conflicting copies/);
    }
    const first = stress(output).data;
    const result = stress(same).data;
    assert.deepEqual(result.cases, first.cases);
    assert.ok(result.notes.some((s) => s.includes("repeats the reports of 1 case")));
    assert.deepEqual(geometry(same).data, { ...geometry(output).data, repeatedCases: 1 });
  });
  test(report + " declared row count is checked when supplied", () => {
    const count = new RegExp(attr + '="[0-9]+"');
    for (const value of [0, 123, -1, "bad"]) {
      const broken = output.replace(block, block.replace(count, attr + '="' + value + '"'));
      reject(broken, new RegExp(attr));
      if (metric) assert.throws(() => readOutput(broken), new RegExp(attr));
    }
    const withoutCount = output.replace(block, block.replace(count, ""));
    if (metric) assert.deepEqual(readOutput(withoutCount), readOutput(output));
    assert.deepEqual(stress(withoutCount).data.cases, stress(output).data.cases);
  });
}

test("Checked geometry rows preserve the reference reader's signed metric vectors and repeated restraints at a node", () => {
  const row = output.match(/<RESTRAINT NODE=[^]+?<\/RESTRAINT>/)[0];
  const xml = output.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="3"')
    .replace(row, row + row.replace('FX="1500"', 'FX="-70"'));
  const reference = readOutput(xml);
  const checked = geometry(xml);
  assert.equal(checked.status, "ok", checked.message);
  const cases = checked.data.cases.map((c) => ({ ...c, motion: new Map(c.motion) }));
  assert.equal(cases[0].restraints.length, 3);
  assert.deepEqual(cases[0].restraints.map((r) => r.node), [10, 10, 80]);
  assert.deepEqual(cases, reference);
});

test("Geometry refuses mixed units, mismatched conversion factors and two jobs", () => {
  for (const [from, to] of [
    ['UNITS="deg."', 'UNITS="rad."'],
    ['UNITS="mm."', 'UNITS="cm."'],
    ['CNVCON="25.4"', 'CNVCON="2.54"'],
    ['UNITS="N."', 'UNITS="kN."'],
    ['CNVCON="4.448222"', 'CNVCON="0.004448222"'],
    ['JOBNAME="DEMO"', 'JOBNAME="ELSEWHERE"'],
  ]) {
    const xml = output.replace(from, to);
    assert.notEqual(xml, output);
    const result = geometry(xml);
    assert.equal(result.status, "error", from);
    assert.match(result.message, /Geometry comparison requires|JOBNAME/);
  }
});

test("Missing job identity stays visible in the geometry review", () => {
  assert.equal(geometry(output).data.jobUnknown, false);
  assert.equal(geometry(output.replace('JOBNAME="DEMO"', '')).data.jobUnknown, true);
});

test("Unsupported tables cannot create phantom cases or suppress a checked case", () => {
  const extra = '<OTHER_REPORT LOADCASE="CASE 1 (HYD) OTHER"/>';
  const xml = output.replace("<DISPLACEMENT_REPORT", extra + "<DISPLACEMENT_REPORT");
  assert.deepEqual(stress(xml).data.cases, stress(output).data.cases);
  assert.deepEqual(geometry(xml), geometry(output));
  reject(output.replace("CASE 2 (SUS)", "CASE 1 (SUS)"), /same case number/);
});

test("known output units must agree with the scale applied to each reported quantity", () => {
  for (const [from, to, key] of [
    ['CNVCON="25.4"', 'CNVCON="2.54"', "TRANSLATIONS"],
    ['CNVCON="4.448222"', 'CNVCON="0.004448222"', "FORCES"],
    ['<MOMENTS MX=', '<MOMENTS UNITS="kN.m." MX=', "MOMENTS"],
    ['STRESS_CNVCON="0.006895"', 'STRESS_UNITS=" MPa" STRESS_CNVCON="6.894757"', "STRESS_CNVCON"],
    ['FORCE_CNVCON="4.448222"', 'FORCE_CNVCON="0.004448222"', "FORCE_CNVCON"],
    ['MOMENT_CNVCON="0.112985"', 'MOMENT_CNVCON="0.000113"', "MOMENT_CNVCON"],
    ['FORCE="N."', 'FORCE="N.m."', "FORCE_CNVCON"],
  ]) {
    const xml = output.replace(from,to);
    assert.notEqual(xml,output);
    for (const run of [stress,trial]) {
      const result = run(xml);
      assert.equal(result.status,"error");
      assert.equal(result.data,undefined);
      assert.match(result.message,/conflicts with/);
      assert.ok(result.message.includes(key),result.message);
    }
    assert.equal(geometry(xml).status,"error");
  }
});

test("the printed force in N or kN produces the same full comparisons", () => {
  const converted = output.replace('UNITS="N." FX="1500" FY="-1700" FZ="0" CNVCON="4.448222"',
    'UNITS=" kN. " FX="1.5" FY="-1.7" FZ="0" CNVCON="0.004448222"');
  assert.notEqual(converted,output);
  for (const run of [stress,trial]) {
    const original = run(output);
    assert.equal(original.status,"ok");
    assert.equal(original.data.cases[0].rows.find(r=>r.node===10 && r.quantity==="Force").reference[0],1.5);
    assert.deepEqual(run(converted),original);
    assert.deepEqual(run(output.replace('STRESS_CNVCON=', 'STRESS_UNITS=" MPa" STRESS_CNVCON=')),original);
  }
  // Geometry replay has a narrower metric-only input contract.
  assert.equal(geometry(converted).status,"error");
});

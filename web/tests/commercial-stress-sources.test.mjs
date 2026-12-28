import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { active, input, motions, output, positions, stresses } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const paths = {
  base: (src, xml) => compare_caesar_exports(src, xml, false),
  trial: (src, xml) => compare_caesar_trial(src, xml, JSON.stringify({ frictionless: true })),
};
const at = (d, n) => d.cases.find(c => c.name.startsWith("CASE " + n + " "));
const motion = output.match(motions).find(t => t.includes("CASE 3 "));
const full = stresses.find(t => t.includes("CASE 3 "));
const compact = active.match(/<STRESS_REPORT [^]*?<\/STRESS_REPORT>/g).find(t => t.includes("CASE 3 "));
function fifth(label, table = "") {
  return (motion + table).replaceAll("CASE 3 (EXP) L3=L1-L2", "CASE 5 " + label);
}

for (const [path, call] of Object.entries(paths)) {
  function compare(xml, src = input) {
    const result = JSON.parse(call(src, xml));
    assert.equal(result.status, "ok", result.message);
    return result.data;
  }

  test(path + " · an EXP motion source alone cannot supply stress stations or coverage", () => {
    for (const [label, count] of [["(EXP) W+T1+P1", 16], ["(EXP) L5=L2-L1", 44]]) {
      const expected = compare(positions(active, fifth(label))[0]);
      assert.equal(at(expected, 5).rows.length, count);
      for (const xml of positions(active, fifth(label, full))) {
        const actual = compare(xml);
        assert.deepEqual(at(actual, 5).rows, at(expected, 5).rows);
        assert.match(at(actual, 5).notes.join(" "), /No corresponding stress comparison/);
        assert.match(at(actual, 5).notes.join(" "), /End stresses withheld/);
        for (const n of [1, 2, 3]) {
          assert.equal(at(actual, n).rows.length, at(expected, n).rows.length, "L" + n);
          assert.deepEqual(at(actual, n), at(expected, n));
        }
        assert.deepEqual(actual.replayBasis, expected.replayBasis);
      }
    }
  });

  test(path + " · an unmatched EXP stress CODE cannot choose the bend options", () => {
    const bend = '<BEND RADIUS="381" TYPE="-1.010100" ANGLE1="-1.010100" NODE1="-1.010100" ANGLE2="-1.010100" NODE2="-1.010100" ANGLE3="-1.010100" NODE3="-1.010100" NUM_MITER="-1.010100" FITTINGTHICKNESS="-1.010100" KFACTOR="-1.010100"/>';
    const src = input.replace(/<PIPINGELEMENT FROM_NODE="20" TO_NODE="30"[^>]*>/, x => x + bend);
    assert.notEqual(src, input);
    const label = "(EXP) W+T1+P1";
    const add = code => positions(active, fifth(label, compact.replace('CODE="B31.3"', 'CODE="' + code + '"')))[0];
    const expected = compare(positions(active, fifth(label))[0], src);
    const actual = compare(add("B31.3 -2022"), src);
    const force = d => at(d, 1).rows.find(r => r.quantity === "Force" && r.node === 10).calculated;
    const eligible = compare(active.replace('CODE="B31.3"', 'CODE="B31.3 -2022"'), src);
    assert.notDeepEqual(force(eligible), force(expected));
    assert.deepEqual(force(actual), force(expected));
    assert.deepEqual(actual.replayBasis.bends, expected.replayBasis.bends);
    const bad = JSON.parse(call(src, add("B31.1")));
    assert.equal(bad.status, "error");
    assert.match(bad.message, /Unsupported stress CODE/);
  });

  test(path + " · supported run and end-only sources retain their stress stations", () => {
    for (const [label, end, run] of [
      ["(EXP) L5=L1-L2", "End S_E", true],
      ["(EXP) L5=L3-L3", "End S_E", false],
      ["(SUS) W+T1+P1", "End S_L", false],
    ]) {
      const actual = compare(positions(active, fifth(label, full))[0]);
      const rows = at(actual, 5).rows;
      assert.equal(rows.filter(r => r.quantity === end).length, 14);
      assert.equal(rows.some(r => r.quantity === end.slice(4)), run);
      assert.ok(actual.replayBasis.bends.undatedCases.includes(5));
      assert.equal(at(actual, 2).rows.length, 73);
    }
  });
}

test("OPE stress reports cannot pick an edition and active conflicting editions still block replay", () => {
  for (const call of Object.values(paths)) {
    const own = compact.replace('CODE="B31.3"', 'CODE="B31.3 -2022"');
    for (const label of ["(OPE) W+T1+P1","(EXP) W+T1+P1"]) {
      const xml = positions(active, fifth(label, own))[0];
      const actual = JSON.parse(call(input, xml));
      assert.equal(actual.status, "ok", actual.message);
      assert.deepEqual(actual.data.replayBasis.bends.undatedCases,[2,3]);
      assert.deepEqual(actual.data.replayBasis.bends.declaredCases,[]);
      assert.ok(at(actual.data, 5).rows.some(row=>row.quantity==="Translation"));
      const mixed = xml.replace('CODE="B31.3"', 'CODE="B31.3 -2018"');
      const refused = JSON.parse(call(input,mixed));
      assert.equal(refused.status,"error");
      assert.match(refused.message,/Conflicting B31.3 editions/);
    }
  }
});

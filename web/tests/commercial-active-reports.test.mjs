import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";

import { input, output, active, extra, foreign, motions, positions, skipped, stresses } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const paths = {
  base: xml => compare_caesar_exports(input, xml, false),
  trial: xml => compare_caesar_trial(input, xml, JSON.stringify({frictionless:true})),
};
const at = (d,n) => d.cases.find(c => c.name.startsWith("CASE " + n + " "));

function sameComparedCases(expected, actual) {
  assert.equal(actual.status,"ok",actual.message);
  assert.deepEqual(at(actual.data,5).loadGaps,["D1 absent"]);
  assert.deepEqual(at(actual.data,5).rows,[]);
  assert.deepEqual(actual.data.replayBasis,expected.replayBasis);
  for (const n of [1,2,3]) {
    assert.equal(at(actual.data,n).rows.length, at(expected,n).rows.length, "L" + n + " row count");
    assert.deepEqual(at(actual.data,n),at(expected,n));
  }
}

for (const [path,call] of Object.entries(paths)) {
  const run = xml=>JSON.parse(call(xml));
  test(path+" · skipped motion cannot establish common nodes with a different output",()=>{
    const other = output.replace(motions,foreign);
    for (const xml of [other,...positions(other,extra)]) {
      const result=run(xml);
      assert.equal(result.status,"error");
      assert.match(result.message,/share no displacement nodes/);
    }
  });
  test(path+" · skipped foreign motion cannot veto a report with no active motion",()=>{
    const fixed=output.replace(motions,"");
    const expected=run(fixed).data;
    assert.equal(expected.cases.flatMap(c=>c.rows).length,166);
    for(const xml of [fixed.replace("<RESTRAINT_REPORT", foreign(extra)+"<RESTRAINT_REPORT"),
                      fixed.replace("</PIPINGMODEL>", foreign(extra)+"</PIPINGMODEL>")])
      sameComparedCases(expected,run(xml));
  });
  test(path+" · skipped stress stations cannot split a compared run or supply its coverage reference",()=>{
    const expected=run(active).data;
    assert.equal(expected.cases.flatMap(c=>c.rows).length,204);
    for(const xml of positions(active,skipped(stresses[0]))) sameComparedCases(expected,run(xml));
  });
}

test("Alt-SUS supplies stress stations but cannot establish displacement compatibility", () => {
  const alt = output.replaceAll("CASE 2 (SUS)", "CASE 2 (Alt-SUS)");
  const wrong = alt.replace(motions, t => t.includes("(Alt-SUS)") ? t : foreign(t));
  for (const call of Object.values(paths)) {
    const result = JSON.parse(call(wrong));
    assert.equal(result.status, "error");
    assert.match(result.message, /share no displacement nodes/);
    const held = at(JSON.parse(call(alt)).data, 2);
    assert.equal(held.rows.filter(row => row.quantity === "S_L").length, 7);
    assert.match(held.notes.join(" "), /stress only/);
    // A stress-only table with the file's only motion rows must not turn
    // the post-solve check into a rejection of otherwise usable stresses.
    const onlyHeld = alt.replace(motions, t => t.includes("(Alt-SUS)") ? t : "");
    const report = JSON.parse(call(onlyHeld));
    assert.equal(report.status, "ok", report.message);
    assert.deepEqual(at(report.data, 2).rows, held.rows);
    assert(!report.data.cases.some(c => c.rows.some(r => r.quantity === "Translation")));
  }
});

test("a skipped malformed table is still rejected at import", () => {
  const bad = skipped(stresses[0]).replace('NUM_ELEMENTS="7"', 'NUM_ELEMENTS="6"');
  for (const call of Object.values(paths)) {
    const result = JSON.parse(call(positions(active,bad)[0]));
    assert.equal(result.status, "error");
    assert.match(result.message, /NUM_ELEMENTS|count/i);
  }
});

test("skipped action and restraint reports cannot supply a larger coverage baseline", () => {
  function duplicate(table, row, count, before) {
    return skipped(table).replace(count, count.replace(/\d+/, n=>String(Number(n)+1)))
      .replace(before, row+before);
  }
  const restraints = output.match(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g)[1];
  const forces = output.match(/<GLOBAL_FORCE_REPORT [^]*?<\/GLOBAL_FORCE_REPORT>/g)[1];
  const extra = duplicate(restraints, restraints.match(/<RESTRAINT NODE[^]*?<\/RESTRAINT>/)[0]
    .replace('NODE="10"', 'NODE="91"'), 'NUM_RESTRAINTS="2"', '</RESTRAINT_REPORT>') +
    duplicate(forces, forces.match(/<ELEMENT [^]*?<\/ELEMENT>/)[0]
      .replace('FROM_NODE="10"', 'FROM_NODE="91"'), 'NUM_ELEMENTS="7"', '</GLOBAL_FORCE_REPORT>');
  for (const call of Object.values(paths)) {
    const expected = JSON.parse(call(output)).data;
    for (const xml of positions(output,extra)) sameComparedCases(expected,JSON.parse(call(xml)));
  }
});

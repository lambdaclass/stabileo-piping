// The public DEMO has synthetic stresses. Lower the printed value to expose
// any reconstruction, keeping the same forces and the same incoming leg.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const withBend = input.replace(/<PIPINGELEMENT FROM_NODE="20"[^>]+>/,
  tag => tag + '<BEND RADIUS="381" NODE1="91" ANGLE1="45"/>');
const xml = output.replaceAll('<NODE NUMBER="50">', '<NODE NUMBER="91">')
  .replace('CODE_STRESS FROM="16" TO="16"', 'CODE_STRESS FROM="1" TO="1"');

for (const [path, run] of [
  ["benchmark", src => compare_caesar_exports(src, xml, false)],
  ["trial", src => compare_caesar_trial(src, xml, '{"frictionless":true}')],
]) {
  function check(outlet, matched, hasMotion) {
    const src = withBend.replace('DELTA_Y="2000"', 'DELTA_Y="' + outlet + '"');
    const r = JSON.parse(run(src));
    assert.equal(r.status, "ok", r.message);
    const sus = r.data.cases[1];
    assert.equal(sus.rows.some(q => q.node === 91 && q.quantity === "Translation"), hasMotion);
    assert.equal((sus.tangentEnds ?? []).some(([n, other]) => n === 30 && other === 20), matched);
    const row = sus.rows.find(q => q.quantity === "S_L" && q.node === 20 && q.to === 30);
    const rebuilt = sus.notes.some(n => n.includes("near-tangent stress rebuilt by statics on 20-30"));
    assert.equal(rebuilt, matched, "outlet " + outlet + " mm");
    if (matched) {
      assert.ok(row.reference[0] > 1);
    } else {
      assert.equal(row.reference[0], 1);
      assert.ok(sus.notes.some(n => n.includes("near-tangent stress of 20-30 not rebuilt")));
    }
  }
  test(path + " · no near-tangent reconstruction at a straight fallback", () => {
    check(300, false, false);
  });
  test(path + " · a physical station survives a mismatch in tangent distance", () => {
    check(380, false, true);
    check(382, false, true);
  });
  test(path + " · the matching welded and virtual bends still contribute", () => {
    check(381, true, true);
    check(390, true, true);
    check(2000, true, true);
  });
}

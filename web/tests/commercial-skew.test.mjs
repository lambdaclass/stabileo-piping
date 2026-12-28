// Synthetic changes to the public DEMO. The two anchor rows alone would select Z.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";
import { withSusReactions, guideAt20 } from "./commercial-reaction-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const sus = output.match(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g).find(t => t.includes("CASE 2 "));
const z = output.replace(sus, sus.replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"'));
const skew = '<RESTRAINT NODE="20" TYPE="2" XCOSINE="0.70710678" YCOSINE="0.70710678" ZCOSINE="0"/>';
const add = (xml, rows) => xml.replace("</PIPINGELEMENT>", rows + "</PIPINGELEMENT>");
const diagonal = input.replace('DELTA_Y="0"', 'DELTA_Y="2500"');
const at = (r, n) => r.cases.find(c => c.name.startsWith("CASE " + n + " "));

for (const [name, run] of [
  ["benchmark", (src, xml) => compare_caesar_exports(src, xml, false)],
  ["trial", (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}')],
]) {
  function compare(src, xml) {
    const r = JSON.parse(run(src, xml));
    assert.equal(r.status, "ok", r.message);
    return r.data;
  }

  for (const [label, src] of [
    ["direction", add(input, skew)],
    ["guide", add(diagonal, '<RESTRAINT NODE="20" TYPE="9"/>')],
    ["limit stop", add(diagonal, '<RESTRAINT NODE="20" TYPE="10"/>')],
  ]) test(name + " · a skipped " + label + " cannot silently change the vertical axis", () => {
    const fallback = compare(src, output.replace(sus, ""));
    const actual = compare(src, z);
    assert.match(actual.notes.join(" "), /ciiSkewed .*20.*skipped/);
    assert.deepEqual(actual.replayBasis.gravity, []);
    assert.equal(actual.vertical, fallback.vertical);
    assert.match(actual.notes.join(" "), /Gravity inference withheld for L2.*coverage.*ciiSkewed/);
    assert.deepEqual(at(actual, 1).rows, at(fallback, 1).rows);
    assert.deepEqual(at(actual, 2).rows.filter(r => r.quantity === "Force").map(r => r.node), [10, 80]);
  });

  test(name + " · a cardinal direction with its own reaction still permits inference", () => {
    const aligned = add(input, '<RESTRAINT NODE="20" TYPE="2" YCOSINE="1"/>');
    const actual = compare(aligned, withSusReactions(z, [[20, "Rigid Y", 0, 0, 0]]));
    assert.equal(actual.replayBasis.gravity[0].axis, "Z");
    assert.doesNotMatch(actual.notes.join(" "), /ciiSkewed/);
  });
}

test("the bilateral guide trial needs complete support placement at other nodes too", () => {
  const guides = [[2, 0, 1, 0, -1.0101, 0.3], [7, 0, 0, 1, 4, 0], [10, 1, 0, 0, 3, 0]]
    .map(([type, x, y, z, gap, mu]) =>
      `<RESTRAINT NODE="20" TYPE="${type}" STIFFNESS="-1.0101" GAP="${gap}" FRIC_COEF="${mu}" CNODE="-1.0101" XCOSINE="${x}" YCOSINE="${y}" ZCOSINE="${z}"/>`)
    .join("");
  const xml = withSusReactions(output, guideAt20);
  const run = rows => JSON.parse(compare_caesar_trial(add(input, rows), xml, '{"bilateralGuides":true}'));
  const complete = run(guides);
  assert.equal(complete.status, "ok", complete.message);
  const rejected = run(guides + skew.replace('NODE="20"', 'NODE="30"'));
  assert.equal(rejected.status, "error");
  assert.match(rejected.message, /skipped restraint/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_trial, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { guideTable } from "../src/commercial-benchmark.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });

const file = (name) =>
  readFileSync(
    new URL("../../docs/examples/commercial-review/DEMO_" + name + ".XML", import.meta.url),
    "utf8",
  );
const demo = file("INPUT"),
  output = file("OUTPUT");
const rows = [
  [2, 0, 1, 0, -1.0101, 0.3],
  [7, 0, 0, 1, 4, 0],
  [10, 1, 0, 0, 3, 0],
].map(
  ([type, x, y, z, gap, mu]) =>
    `<RESTRAINT NODE="20" TYPE="${type}" STIFFNESS="-1.0101" GAP="${gap}" FRIC_COEF="${mu}" CNODE="-1.0101" XCOSINE="${x}" YCOSINE="${y}" ZCOSINE="${z}"/>`,
);
const model = (rs) => demo.replace("</PIPINGELEMENT>", rs.join("\n") + "</PIPINGELEMENT>");
const xml = model(rows);
function trial(src, ref = output, settings = {}) {
  return JSON.parse(compare_caesar_trial(src, ref, JSON.stringify({ bilateralGuides: true, ...settings })));
}

test("Two-way gap replay uses input axes, ignores reference travel and leaves the base unchanged", () => {
  const base = compare_caesar_exports(xml, output, false);
  assert.equal(JSON.parse(base).data.bilateralGuides, undefined);
  const run = trial(xml);
  assert.equal(run.status, "ok", run.message);
  assert.deepEqual(run.data.bilateralGuides, [
    { node: 20, sideMm: 4, axialMm: 3, friction: 0.3, side: [0, 0, 1], axial: [1, 0, 0] },
  ]);
  const table = guideTable(run.data, run.data.cases[0]);
  assert.deepEqual(table[1].slice(0, 4), ["N20", "Guide", "4.0000", "-0.5000"]);
  assert.deepEqual(table[2].slice(0, 4), ["N20", "Axial stop", "3.0000", "1.8000"]);
  assert.ok(+table[1][4] < -1 && +table[2][4] > 1);
  for (const row of table.slice(1)) assert.ok(Math.abs(+row[2] - Math.abs(+row[4]) - row[5]) < 0.00011);
  const changed = trial(xml, output.replace('DX="1.8000"', 'DX="99"'));
  const calculated = (r) => r.data.cases.flatMap((c) => c.rows.map((x) => x.calculated));
  assert.deepEqual(calculated(changed), calculated(run));
  assert.notDeepEqual(calculated(trial(xml, output, { frictionless: true })), calculated(run));
  assert.equal(compare_caesar_exports(xml, output, false), base);
  assert.deepEqual(trial(xml, output, { bilateralGuides: false }), JSON.parse(base));
});

test("Closing the axial gap limits travel independently of guide clearance", () => {
  const short = trial(xml.replace('GAP="3"', 'GAP="0.5"'));
  assert.equal(short.status, "ok", short.message);
  const table = guideTable(short.data, short.data.cases[0]);
  assert.equal(table[1][2], "4.0000");
  assert.equal(table[2][2], "0.5000");
  assert.ok(+table[2][4] >= 0.5 && +table[2][4] < 0.6);
  assert.ok(+table[2][5] <= 0);
});

test("A missing or ambiguous bearing never falls back to the locked translations", () => {
  for (const bad of [
    demo,
    model([...rows, rows[2]]),
    model(rows.slice(0, 2)),
    xml.replace('GAP="3"', 'GAP="0"'),
    xml.replace('GAP="4"', 'GAP="-2"'),
    xml.replace('GAP="-1.0101"', 'GAP="1"'),
    xml.replace('FRIC_COEF="0.3"', ""),
    xml.replace('FRIC_COEF="0"', 'FRIC_COEF="0.1"'),
    xml.replace('TYPE="7"', 'TYPE="9"'),
    xml.replace('XCOSINE="1"', 'XCOSINE="0"'),
    xml.replace('ZCOSINE="1"', 'ZCOSINE="-0.7"'),
    xml.replace('CNODE="-1.0101"', 'CNODE="30"'),
    xml.replace('STIFFNESS="-1.0101"', 'STIFFNESS="100"'),
    xml.replace('STIFFNESS="-1.0101"', 'STIFFNESS="oops"'),
    xml.replace('DELTA_Y="0"', 'DELTA_Y="1"'),
  ])
    assert.equal(trial(bad).status, "error");
});

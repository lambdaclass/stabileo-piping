import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { printable } from "../src/commercial-benchmark-print.ts";
import { exportReport } from "../src/commercial-benchmark.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map(k =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + k + ".XML", import.meta.url), "utf8"),
);
const compare = (model, reports) => {
  const r = JSON.parse(compare_caesar_exports(model, reports, false));
  assert.equal(r.status, "ok", r.message);
  return r.data;
};

// A vertical riser grows upwards. Its horizontal leg lifts off a frictionless
// one-way seat at 220 °C, but stays on it at 21 °C. Both use P1.
// Only the output stations matter here. Printed reference stresses are invented.
const rest = '<RESTRAINT NUM="1" NODE="30" TYPE="17" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.000000" CNODE="-1.010100"/>';
const [first, second] = input.match(/<PIPINGELEMENT [^]+?<\/PIPINGELEMENT>/g);
const model = input.replace(/<PIPINGELEMENT [^]+?<UNITS>/,
  first.replace('DELTA_X="2500" DELTA_Y="0"', 'DELTA_X="0" DELTA_Y="3000"') +
  second.replace("</PIPINGELEMENT>", rest + "</PIPINGELEMENT>") + "<UNITS>",
).replaceAll('0.007833', '0.007850').replace('NUMELT="7"', 'NUMELT="2"').replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="220" TEMP_EXP_C2="21"');
const [a, b] = output.match(/<ELEMENT [^]+?<\/ELEMENT>/g);
const table = label => '<STRESS_REPORT NUM_ELEMENTS="2" LOADCASE="CASE ' + label +
  '" CODE="B31.3">' + a + b + "</STRESS_REPORT>";
const reports = output.slice(0, output.indexOf("<DISPLACEMENT_REPORT")) +
  output.match(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/)[0]
    .replace("CASE 2", "CASE 9").replace('NODE="80"', 'NODE="30"') +
  ["4 (Alt-SUS) W+P1", "1 (OPE) W+T1+P1", "2 (Alt-SUS) W+P1", "3 (OPE) W+T2+P1", "9 (SUS) W+P1"]
    .map(table).join("") + "</PIPINGMODEL></CAESARII>";
const at = (r, n) => r.cases.find(c => c.name.startsWith("CASE " + n + " "));
const stresses = (r, n) => at(r, n).rows.filter(x => x.quantity === "S_L").map(x => x.calculated[0]);

test("Alt-SUS follows the previous numbered operating state even with shared pressure and shuffled XML", () => {
  const r = compare(model, reports);
  const lifted = compare(model.replace(rest, ""), reports);
  assert.equal(stresses(r, 2).length, 2);
  assert.deepEqual(stresses(r, 2), stresses(lifted, 9));
  // The unloaded seat leaves the 1.5 m horizontal leg in cantilever.
  // Independent section statics, closed ends at 1 MPa, empty pipe.
  const D = 0.1683, d = D - 2 * 0.00711;
  const area = Math.PI / 4 * (D ** 2 - d ** 2);
  const Z = Math.PI / 32 * (D ** 4 - d ** 4) / D;
  const weight = 7850 * 9.80665 * area;
  const expected = d ** 2 / (D ** 2 - d ** 2) + weight * 1.5 ** 2 / (2 * Z) / 1e6;
  assert.ok(Math.abs(stresses(r, 2)[1] - expected) < 1e-7);
  assert.deepEqual(stresses(r, 4), stresses(r, 9));
  assert.ok(stresses(r, 2)[1] - stresses(r, 4)[1] > 2);
  assert.match(at(r, 4).notes.join(" "), /OPE L3/);
  const reversed = compare(model, reports.replace("W+T1+P1", "W+T2+P1").replace("3 (OPE) W+T2", "3 (OPE) W+T1"));
  assert.deepEqual(stresses(reversed, 2), stresses(r, 4));
  assert.deepEqual(stresses(reversed, 4), stresses(r, 2));
});

test("an alternate case never supplies forces, displacements or a load combination operand", () => {
  const r = compare(input, output.replaceAll("CASE 2 (SUS)", "CASE 2 (Alt-SUS)"));
  const alt = at(r, 2);
  assert.deepEqual([...new Set(alt.rows.map(x => x.quantity))].sort(), ["SIF", "S_L", "S_h"]);
  assert.equal(at(r, 3).rows.length, 0);
  assert.match(at(r, 3).notes.join(" "), /not compared/);
  assert.match(alt.notes.join(" "), /stress only/);
  const full = { ...r, inputSha256: "a", outputSha256: "b", version: "test", synthetic: true };
  const exported = exportReport(full, {});
  assert.equal(exported.status, "hold");
  assert.equal(exported.verdict, null);
  assert.match(at(exported, 2).notes.join(" "), /OPE L1/);
  assert.match(printable(full, {}), /Friction and lateral gaps settle again/);
});

test("Alt-SUS refuses incompatible or missing predecessors and unsupported terms", () => {
  for (const text of [
    reports.replace("1 (OPE)", "7 (OPE)"),
    reports.replace("1 (OPE)", "1 (OCC)"),
    reports.replace("1 (OPE) W+", "1 (OPE) W+F1+"),
    ...["W+P2", "W+P1+H", "W+P1+D1", "W+P1+F2", "W+T1+P1", "W+W+P1", "WW+HP", "L2=L1-L9"]
      .map(s => reports.replace("2 (Alt-SUS) W+P1", "2 (Alt-SUS) " + s)),
  ]) {
    const r = compare(model, text);
    assert.equal(at(r, 2).rows.length, 0);
    assert.match(at(r, 2).notes.join(" "), /Skipped.*Alt-SUS/);
    assert.equal(stresses(r, 4).length, 2);
  }
});

test("EXP subtracts one installed SUS from each named operating case, regardless of XML order", () => {
  const combinations = table("10 (EXP) L10=L1-L9") + table("11 (EXP) L11=L3-L9");
  const xml = reports.replace("</PIPINGMODEL>", combinations + "</PIPINGMODEL>");
  const r = compare(model, xml);
  const exp = (result, n) => at(result, n).rows.filter(x => x.quantity === "S_E").map(x => x.calculated[0]);
  assert.equal(exp(r, 10).length, 2);
  assert.equal(exp(r, 11).length, 2);
  assert.notDeepEqual(exp(r, 10), exp(r, 11));
  assert.match(at(r, 11).notes.join(" "), /signed operating minus installed/);
  // The vectors for a single OPE/SUS pair must agree with the shared-SUS replay.
  for (const [slot, n] of [[1, 10], [2, 11]]) {
    const only = xml.replace(/<STRESS_REPORT[^]+?<\/STRESS_REPORT>/g, "")
      .replace("</PIPINGMODEL>", table("1 (OPE) W+T" + slot + "+P1") + table("9 (SUS) W+P1")
        + table("10 (EXP) L10=L1-L9") + "</PIPINGMODEL>");
    assert.deepEqual(exp(r, n), exp(compare(model, only), 10));
  }
  const swapped = xml.replace(table("1 (OPE) W+T1+P1"), "")
    .replace("</PIPINGMODEL>", table("1 (OPE) W+T1+P1") + "</PIPINGMODEL>");
  for (const n of [10, 11]) assert.deepEqual(exp(compare(model, swapped), n), exp(r, n));
  const otherPressure = compare(model.replaceAll('PRESSURE1="1000"', 'PRESSURE1="1000" PRESSURE2="2000"'),
    xml.replace("W+T2+P1", "W+T2+P2"));
  assert.equal(exp(otherPressure, 11).length, 0);
  assert.deepEqual(exp(otherPressure, 10), exp(r, 10));
});

test("a shared SUS range agrees with independent section statics at the two physical ends", () => {
  const source = input.replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="85" TEMP_EXP_C2="140"');
  const ope = output.match(/<GLOBAL_FORCE_REPORT [^]+?<\/GLOBAL_FORCE_REPORT>/)[0];
  const range = output.match(/<STRESS_REPORT [^>]+CASE 3 [^]+?<\/STRESS_REPORT>/)[0];
  const xml = output.replace("</PIPINGMODEL>",
    ope.replace("CASE 1", "CASE 5").replace("T1", "T2") +
    range.replace("CASE 3", "CASE 6").replace("L3=L1-L2", "L6=L5-L2") + "</PIPINGMODEL>");
  const r = compare(source, xml);
  const force = (n, c, q) => at(r, c).rows.find(x => x.quantity === q && x.node === n && x.to === 30-n).calculated;
  const delta = (n, q) => force(n, 5, q).map((v, i) => v - force(n, 2, q)[i]);
  const d = 168.3, bore = d - 2 * 7.11;
  const area = Math.PI * (d ** 2 - bore ** 2) / 4;
  const z = Math.PI * (d ** 4 - bore ** 4) / (32 * d);
  const byEnd = [10, 20].map(n => {
    const [fx] = delta(n, "End force");
    const [mx, my, mz] = delta(n, "End moment");
    return Math.hypot(Math.abs(fx)*1000/area + Math.hypot(my, mz)*1e6/z, mx*1e6/z);
  });
  for (const [i,n] of [10,20].entries()) {
    assert.ok(Math.abs(force(n,6,"End S_E")[0]-byEnd[i])<1e-6);
  }
  assert.ok(Math.abs(force(10, 6, "S_E")[0] - Math.max(...byEnd)) < 1e-6);
});

test("A difference of expansion ranges cancels the shared installed state before section stress", () => {
  const source = input.replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="85" TEMP_EXP_C2="140"');
  const ope = output.match(/<GLOBAL_FORCE_REPORT [^]+?<\/GLOBAL_FORCE_REPORT>/)[0];
  const range = output.match(/<STRESS_REPORT [^>]+CASE 3 [^]+?<\/STRESS_REPORT>/)[0];
  const report = (n, a, b) =>
    range.replace("CASE 3", "CASE " + n).replace("L3=L1-L2", "L" + n + "=L" + a + "-L" + b);
  const xml = output.replace("</PIPINGMODEL>", ope.replace("CASE 1", "CASE 5").replace("T1", "T2") +
    report(6, 5, 2) + report(7, 6, 3) + report(8, 5, 1) + "</PIPINGMODEL>");
  const r = compare(source, xml);
  for (const quantity of ["End force", "End moment", "End S_E"]) {
    const rows = n => at(r, n).rows.filter(row => row.quantity === quantity);
    const direct = rows(8);
    assert.equal(direct.length, 14);
    assert.equal(rows(7).length, 14);
    for (const x of rows(7)) {
      const y = direct.find(d => d.node === x.node && d.to === x.to);
      assert.ok(x.calculated.every((v, i) => Math.abs(v - y.calculated[i]) < 1e-7));
    }
  }
});

import { printable } from "../src/commercial-benchmark-print.ts";
import { warningGroup } from "../src/import-warnings.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { difference, summary, exportReport } from "../src/commercial-benchmark.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map((x) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + x + ".XML", import.meta.url), "utf8"),
);
const run = (a = input, b = output, bilinear = false) => JSON.parse(compare_caesar_exports(a, b, bilinear));
test("Vector error retains the direction change, negative scalar deltas and unset thresholds", () => {
  const row = { quantity: "Force", reference: [1, 2, 3], calculated: [-1, -2, -3] };
  const diff = difference(row, {});
  assert.deepEqual(diff.delta, [-2, -4, -6]);
  assert.equal(diff.error, Math.hypot(2, 4, 6));
  assert.equal(diff.above, null);
  assert.equal(difference(row, { Force: diff.error }).above, false);
  assert.equal(difference(row, { Force: 0 }).above, true);
  assert.deepEqual(difference({ quantity: "S_E", reference: [20], calculated: [13] }, { S_E: 6 }), {
    delta: [-7],
    error: 7,
    above: true,
  });
  for (const reference of [[null, 0, 0], [NaN, 0, 0], [1], []])
    assert.throws(() => difference({ ...row, reference }, {}));
  assert.throws(() => difference(row, { Force: -2 }));
});
test("Paired replay in WASM reproduces the synthetic fixture and explicitly skips hydrotest", () => {
  const { data: r, status } = run();
  assert.equal(status, "ok");
  assert.deepEqual(summary(r), { rows: 214, skipped: 1, unmatched: 0 });
  assert.equal(r.nodes.length, 8);
  assert.equal(r.edges.length, 7);
  const report = exportReport(r, { Translation: 0.5 });
  assert.equal(report.status, "hold");
  assert.equal(report.verdict, null);
  assert.match(report.cases[3].notes.join(" "), /WW\+HP/);
  const node = report.cases[0].rows.find((x) => x.node === 40 && x.quantity === "Translation");
  assert.ok(Math.abs(node.error - 8.556) < 0.001);
  assert.ok(node.above);
  assert.ok(Math.abs(node.delta[1] + 6.018) < 0.001);
  const stress = report.cases[2].rows.find((x) => x.node === 70 && x.to === 80 && x.quantity === "S_E");
  assert.ok(Math.abs(stress.delta[0] + 33.879) < 0.001);
  assert.equal(stress.above, null);
  assert.equal(run(input, output, true).data.bilinear, false);
});
test("Mismatch, bad units, missing components and duplicate nodes are never treated as zero", () => {
  for (const [ref, reason] of [
    [output.replace('JOBNAME="DEMO"', 'JOBNAME="OTHER"'), /JOBNAME/],
    [output.replace('DX="0.0000"', ""), /DX/],
    [output.replace('UNITS="deg."', 'UNITS="turn"'), /deg or rad/],
    [output.replace('NUMBER="20"', 'NUMBER="10"'), /duplicate/],
    [output.replace('NUMBER="20"', 'NUMBER="10.5"'), /NUMBER/],
    [output.replace('CNVCON="25.4"', 'CNVCON="-1"'), /positive/],
    [output.replace('DY="-0.4000"', 'DY="NaN"'), /DY/],
    [output.replace('LOADCASE="CASE 1 (OPE) W+T1+P1"', ""), /LOADCASE/],
    [output.replaceAll("CASE 2 (SUS)", "CASE 1 (SUS)"), /number/],
    [output.replace(/NUMBER="(\d+)"/g, 'NUMBER="99$1"'), /share no displacement/],
    [input, /output export/],
  ]) {
    const result = run(input, ref);
    assert.equal(result.status, "error", String(reason));
    assert.match(result.message, reason);
    assert.equal(result.data, undefined);
  }
});
test("Internal job extensions may differ. Unmatched and absent data stay visible", () => {
  const replay = run(
    input.replace('JOBNAME="DEMO"', 'JOBNAME="DEMO._A"'),
    output.replace('JOBNAME="DEMO"', 'JOBNAME="demo._B"').replace('NUMBER="20"', 'NUMBER="999"'),
  );
  assert.equal(replay.status, "ok");
  assert.deepEqual(replay.data.cases[0].unmatched, ["Motion N999"]);
  assert.equal(summary(replay.data).rows, 212);
  assert.match(run(input, output.replace('JOBNAME="DEMO"', "")).data.notes.join(" "), /JOBNAME/);
});

test("Printable summary escapes report labels, retains diagnostics and records missing fitting evidence", () => {
  const r = run().data;
  r.cases[0].name = "<script>alert(1)</script>";
  r.notes.push("<img src=x>");
  const html = printable(
    { ...r, inputSha256: "abc", outputSha256: "def", version: "fixture", synthetic: true },
    { Translation: 0.5 },
  );
  assert.ok(!html.includes("<script>") && !html.includes("<img"));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Skipped cases 1/);
  assert.match(html, /Invented reference/);
  for (const code of ["ciiXmlBranchNode", "ciiXmlIntersectionUntyped", "ciiXmlSifEmpty"])
    assert.equal(warningGroup(code), "Omissions");
});
test("Member actions balance terminal restraints and preserve signed operating minus sustained components", () => {
  const [ope, sus, exp] = run().data.cases;
  for (const [end, reaction] of [
    ["End force", "Force"],
    ["End moment", "Moment"],
  ]) {
    for (const current of [ope, sus, exp]) {
      for (const node of [10, 80]) {
        const vector = (q) => current.rows.find((r) => r.node === node && r.quantity === q).calculated;
        vector(end).forEach((x, i) => assert.ok(Math.abs(x + vector(reaction)[i]) < 1e-6));
      }
    }
    const ends = exp.rows.filter((r) => r.quantity === end);
    assert.equal(ends.length, 14);
    for (const row of ends) {
      const find = (c) => c.rows.find((r) => r.node === row.node && r.to === row.to && r.quantity === end);
      for (const field of ["calculated", "reference"]) {
        row[field].forEach((x, i) =>
          assert.ok(Math.abs(x - find(ope)[field][i] + find(sus)[field][i]) < 1e-8),
        );
      }
    }
  }
});
test("An incomplete or ambiguous global force report cannot silently supply an end action", () => {
  const missing = run(input, output.replace('<FROM FX="-1500.000"', "<FROM"));
  assert.equal(missing.status, "error");
  assert.match(missing.message, /FX/);
  const duplicate = output.replace('<GLOBAL_FORCE_REPORT NUM_ELEMENTS="7"', '<GLOBAL_FORCE_REPORT NUM_ELEMENTS="8"')
      .replace(/(<GLOBAL_FORCE_REPORT[^>]*>\s*)(<ELEMENT [^\n]+)/, "$1$2\n$2");
  const [ope, sus, exp] = run(input, duplicate).data.cases;
  for (const current of [ope, exp]) {
    assert.ok(current.unmatched.some((s) => s.startsWith("End N10 toward N20")));
    assert.ok(!current.rows.some((r) => ["End force", "End moment"].includes(r.quantity) && r.node === 10));
  }
  // The separate, unique stress report remains usable.
  const end = c => c.rows.find(r => r.quantity === "End S_E" && r.node === 10);
  assert.ok(end(exp));
  assert.deepEqual(end(exp), end(run().data.cases[2]));
  assert.equal(sus.unmatched.length, 0);
});

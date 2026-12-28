import { download, open } from "./workbench.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compare_caesar_exports, compare_caesar_trial, initSync } from "../src/wasm/piping_wasm.js";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const [input, output] = ["INPUT", "OUTPUT"].map(part =>
  read("../../docs/examples/commercial-review/DEMO_" + part + ".XML").toString());
const paths = {
  base: (a, b) => compare_caesar_exports(a, b, false),
  trial: (a, b) => compare_caesar_trial(a, b, JSON.stringify({ frictionless: true })),
};
const at = (r, n) => r.cases.find(c => c.name.startsWith("CASE " + n + " "));

// L6 and L7 print only displacements. Their signed member actions need all four operands.
const model = input.replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="85" TEMP_EXP_C2="125"');
const block = (kind, n) =>
  output.match(new RegExp("<" + kind + "_REPORT [^>]*CASE " + n + " [^]+?</" + kind + "_REPORT>"))[0];
const primary = (block("DISPLACEMENT", 1) + block("GLOBAL_FORCE", 1))
  .replaceAll("CASE 1", "CASE 5").replaceAll("W+T1+P1", "W+T2+P1")
  .replace('FX="-1500.000"', 'FX="-2500.000"');
const diff = (n, a, b) => block("DISPLACEMENT", 3).replace("CASE 3", "CASE " + n)
  .replace("L3=L1-L2", "L" + n + "=L" + a + "-L" + b);
const sixth = diff(6, 5, 2), seventh = diff(7, 6, 3);

for (const [name, run] of Object.entries(paths)) {
  function compare(...blocks) {
    const text = output.replace("</PIPINGMODEL>", blocks.join("\n") + "</PIPINGMODEL>");
    const r = JSON.parse(run(model, text));
    assert.equal(r.status, "ok", r.message);
    return r.data;
  }

  test(name + " · partial reports can precede operands without changing signed differences or display order", () => {
    const forward = compare(primary, sixth, seventh);
    const reverse = compare(seventh, sixth, primary);
    assert.deepEqual(reverse.cases.map(c => Number(c.name.split(" ")[1])), [1, 2, 3, 4, 7, 6, 5]);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.deepEqual(at(reverse, n), at(forward, n));
    const rows = at(reverse, 7).rows;
    assert.equal(rows.filter(r => r.quantity === "End force").length, 14);
    assert.equal(rows.find(r => r.quantity === "End force" && r.node === 10).reference[0], -1);
    const dx = n => at(reverse, n).rows.find(r => r.quantity === "Translation" && r.node === 20).calculated[0];
    assert.ok(Math.abs(dx(7) - (dx(5) - dx(2) - (dx(1) - dx(2)))) < 1e-10);
    assert.ok(Math.abs(dx(7)) > 1);
  });

  test(name + " · unresolved, cyclic and over-depth differences supply no rows or operands", () => {
    const valid = compare(primary, sixth, seventh);
    const chain = Array.from({ length: 9 }, (_, i) => diff(20 + i, i ? 19 + i : 1, 2)).reverse();
    const r = compare(diff(12, 11, 3), diff(11, 10, 1), diff(10, 11, 2), diff(13, 13, 1),
      diff(15, 14, 1), diff(14, 99, 2), ...chain, seventh, sixth, primary);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.deepEqual(at(r, n), at(valid, n));
    for (const n of [10, 11, 12, 13, 14, 15, 28]) assert.equal(at(r, n).rows.length, 0);
    for (const n of [10, 11, 12, 13]) assert.match(at(r, n).notes.join(" "), /cyclic/i);
    assert.match(at(r, 14).notes.join(" "), /L99 or L2 not compared/);
    assert.match(at(r, 15).notes.join(" "), /L14 or L1 not compared/);
    assert.ok(at(r, 27).rows.length > 0);
    assert.match(at(r, 28).notes.join(" "), /exceeds eight levels/);
  });
}

test("nested signed differences keep the printed operands on screen, in JSON and in print", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1510, height: 1140 });
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  const box = p.locator("#commercial-benchmark");
  const reversed = output.replace("</PIPINGMODEL>", [seventh, sixth, primary, "</PIPINGMODEL>"].join("\n"));
  for (const [key, content] of [["input", model], ["output", reversed]]) {
    await box.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "text/xml", buffer: Buffer.from(content),
    });
  }
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  await box.locator(".cb-current").waitFor();
  await box.locator("[data-case]").selectOption("4");
  assert.match(await box.locator("[data-case] option:checked").innerText(), /CASE 7/);
  await box.locator("[data-quantity]").selectOption("End force");
  const note = /L6 minus L3.*[+]L5 -L2 -L1 [+]L2/;
  assert.match(await box.locator(".cb-end-note").innerText(), note);
  assert.equal(await box.locator(".cb-list tbody tr").count(), 14);
  if (process.env.CASE_SHOTS) await box.screenshot({ path: process.env.CASE_SHOTS + "/signed.png" });
  const report = JSON.parse(await download(p, () => box.locator("[data-json]").click()));
  const row = at(report, 7).rows.find(r => r.node === 10 && r.quantity === "End force");
  assert.equal(row.reference[0], -1);
  assert.match(at(report, 7).notes.join(" "), note);
  assert.equal(report.verdict, null);
  const html = await download(p, () => box.locator("[data-html]").click());
  assert.match(html, note);
});

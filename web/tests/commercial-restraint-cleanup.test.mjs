// Synthetic edits of the public DEMO. No external model required.
import test from "node:test";
import { open, download } from "./workbench.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial, import_text_and_solve_json } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";
import { withSusReactions } from "./commercial-reaction-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const sus = output.match(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g).find(t => t.includes("CASE 2 "));
const verticalZ = output.replace(sus, sus.replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"'));

function add(from, dx, types, rigid = false) {
  const tag = input.match(/<PIPINGELEMENT FROM_NODE="10"[^>]+>/)[0]
    .replace('FROM_NODE="10" TO_NODE="20" DELTA_X="2500"',
      'FROM_NODE="' + from + '" TO_NODE="100" DELTA_X="' + dx + '"');
  const supports = types.map(type => '<RESTRAINT NODE="100" TYPE="' + type + '"/>').join("");
  const extra = tag + supports + (rigid ? '<RIGID WEIGHT="1" TYPE="Flange Pair"/>' : "") + "</PIPINGELEMENT>";
  return input.replace('NUMELT="7"', 'NUMELT="8"').replace("<UNITS>", extra + "<UNITS>");
}

function ok(json) {
  const r = JSON.parse(json);
  assert.equal(r.status, "ok", r.message);
  return r.data;
}
const imported = src => ok(import_text_and_solve_json(src));
const skipped = d => d.warnings.filter(w => w.code === "ciiRestraintSkipped").map(w => w.message);

test("cleanup identifies the lost declaration and its merged target, not a surviving alias", () => {
  const orphan = imported(add(90, 0, [0]));
  assert.ok(orphan.warnings.some(w => w.code === "degenerateEdge"));
  assert.match(skipped(orphan).join(" "), /N100 ANC.*N90.*geometry cleanup/);
  const joined = imported(add(20, 0, [2]));
  assert.deepEqual(skipped(joined), []);
  assert.ok(joined.network.stressData.fixedDofs[20].some(Boolean));
  assert.deepEqual(skipped(imported(add(90, 0, []))), []);
});

test("ground support details cannot disappear silently with the last short rigid element", () => {
  // A rigid element bypasses the straight-pipe alias rule. The 0.005 mm stub is
  // deleted only after the importer has assembled the support at N100.
  for (const [types, keys] of [[[9, 10, 17], ["guideStops"]], [[1, 17, 6], ["fixedDofs", "oneWayDofs"]],
    [[31], ["bilinearStops"]]]) {
    const live = imported(add(20, 500, types, true));
    assert.deepEqual(skipped(live), []);
    for (const key of keys) assert.ok(Object.hasOwn(live.network.stressData[key], 100), key);
    const lost = imported(add(20, 0.005, types, true));
    assert.ok(!lost.network.nodes.some(n => n.id === 100));
    assert.equal(skipped(lost).length, types.length);
    for (const text of skipped(lost)) assert.match(text, /N100 .*lost target N100/);
  }
  const hanger = add(90, 0, []).replace("</PIPINGELEMENT><UNITS>",
    '<HANGER NODE="100" NUM_HGR="1" COLD_LOAD="1000" HOT_LOAD="1000"/></PIPINGELEMENT><UNITS>');
  assert.match(skipped(imported(hanger)).join(" "), /N100 HANGER.*N90/);
});

for (const [name, run] of [
  ["benchmark", (src, xml) => compare_caesar_exports(src, xml, false)],
  ["trial", (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}')],
]) test(name + " · a dropped anchor cannot silently change gravity even if its reaction is also absent", () => {
  const src = add(90, 0, [0]);
  const fallback = ok(run(input, output.replace(sus, "")));
  assert.equal(ok(run(add(90, 0, []), verticalZ)).replayBasis.gravity[0].axis, "Z");
  for (const reported of [false, true]) {
    const xml = reported ? withSusReactions(verticalZ, [[100, "Rigid ANC", 0, 0, 0]]) : verticalZ;
    const result = ok(run(src, xml));
    assert.deepEqual(result.replayBasis.gravity, []);
    assert.equal(result.vertical, fallback.vertical);
    assert.match(result.notes.join(" "), /Gravity inference withheld for L2.*ciiRestraintSkipped/);
    const c = result.cases.find(item => item.name.startsWith("CASE 2 "));
    assert.deepEqual(c.rows.filter(r => r.quantity === "Force").map(r => r.node), [10, 80]);
    assert.equal(c.unmatched.includes("Restraint N100"), reported);
  }
});

function linked(from, node, other, type) {
  return add(from, 0.005, [type], true).replace(
    '<RESTRAINT NODE="100" TYPE="' + type + '"/>',
    '<RESTRAINT NODE="' + node + '" TYPE="' + type + '" CNODE="' + other + '"/>'
  );
}

test("an orphaned CNODE anchor does not select gravity and a live merged alias is retained", () => {
  for (const [node, other] of [[90,100], [100,90]]) {
    const orphan = linked(90, node, other, 0);
    assert.match(skipped(imported(orphan)).join(" "), /ANC.*lost target.*geometry cleanup/);
    assert.deepEqual(ok(compare_caesar_exports(orphan, verticalZ, false)).replayBasis.gravity, []);
  }
  for (const [a,b] of [[20,100], [100,20]]) {
    const data = imported(linked(20, a, b, 0));
    assert.deepEqual(skipped(data), []);
    assert.ok(data.warnings.some(w => w.code === "ciiJoined"));
  }
});

test("a disappearing second endpoint cannot turn a partial link into a free end", () => {
  for (const [node, other] of [[20,100], [100,20]]) {
    const src = linked(20, node, other, 1);
    for (const raw of [import_text_and_solve_json(src), compare_caesar_exports(src, verticalZ, false)]) {
      const r = JSON.parse(raw);
      assert.equal(r.status, "error");
      assert.match(r.message, /CNODE.*N20.*N100.*lost node N100.*geometry cleanup/);
    }
  }
});

test("an unresolved connector treated as grounded cannot supply gravity", () => {
  const src = input.replace('CNODE="-1.010100"', 'CNODE="999"');
  assert.ok(imported(src).warnings.some(w => w.code === "ciiConnected"));
  for (const raw of [compare_caesar_exports(src, verticalZ, false),
                     compare_caesar_trial(src, verticalZ, '{"frictionless":true}')]) {
    const r = ok(raw);
    assert.deepEqual(r.replayBasis.gravity, []);
    assert.match(r.notes.join(" "), /Gravity inference withheld for L2.*ciiConnected/);
  }
});


test("review, JSON and print show the assumed axis and the missing support", async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1480, height: 1080 });
  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const box = page.locator("#commercial-benchmark");
  for (const [key, xml] of Object.entries({ input: add(90, 0, [0]), output: verticalZ })) {
    await box.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "text/xml", buffer: Buffer.from(xml),
    });
  }
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  const panel = box.locator(".cb-replay[open]");
  const text = await panel.innerText({ timeout: 10000 });
  assert.match(text, /Y-up assumed/);
  assert.match(text, /N100 ANC.*lost target N90 during geometry cleanup/);
  assert.match(text, /Gravity inference withheld for L2.*ciiRestraintSkipped/);
  await box.locator("[data-case]").selectOption("1");
  if (process.env.CLEANUP_SHOTS) await page.screenshot({ path: process.env.CLEANUP_SHOTS + "/axis.png" });
  const report = JSON.parse(await download(page, () => box.locator("[data-json]").click()));
  assert.equal(report.status, "hold");
  assert.equal(report.verdict, null);
  assert.deepEqual(report.replayBasis.gravity, []);
  assert.equal(report.vertical, "Y");
  const html = await download(page, () => box.locator("[data-html]").click());
  for (const evidence of [report.notes.join(" "), html]) {
    assert.match(evidence, /N100 ANC.*lost target N90 during geometry cleanup/);
    assert.match(evidence, /Gravity inference withheld for L2.*ciiRestraintSkipped/);
  }
  assert.match(html, /Y-up assumed/);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { download, open } from "./workbench.mjs";

test("coverage links identify missing supports and partial reference minima in screen, print and JSON", async t => {
  const p = await open(t);
  await p.setViewportSize({width: 1450, height: 1100});
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  const box = p.locator("#commercial-benchmark");
  const demo = name => new URL("../../docs/examples/commercial-review/DEMO_" + name + ".XML", import.meta.url);
  const output = await readFile(demo("OUTPUT"), "utf8");
  const revised = output.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="1"')
    .replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, "")
    .replace('ALLOWABLE_STRESS FROM="138" TO="138"', 'ALLOWABLE_STRESS FROM="138" TO="0"')
    .replace('ALLOWABLE_STRESS FROM="138" TO="138"', 'ALLOWABLE_STRESS FROM="0" TO="0"');
  await box.locator("[data-input]").setInputFiles({name:"DEMO_INPUT.XML", mimeType:"text/xml", buffer:await readFile(demo("INPUT"))});
  await box.locator("[data-output]").setInputFiles({name:"DEMO_OUTPUT.XML", mimeType:"text/xml", buffer:Buffer.from(revised)});
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  const review = box.locator(".cb-coverage");
  await review.waitFor();
  assert.match(await review.innerText(), /RESTRAINT_REPORT .*N80/);
  await review.getByRole("button", {name:/CASE 2/}).click();
  await box.locator("[data-quantity]").selectOption("S_h");
  await box.locator("[data-limit]").fill("0");
  await box.locator(".cb-allowables summary").click();
  assert.match(await box.locator(".cb-status").innerText(), /6 of 6 locations · 1 partial · 0 above tolerance/);
  assert.match(await box.locator(".cb-list").innerText(), /Partial 1\/2/);
  const details = await box.locator(".cb-allowables").innerText();
  assert.match(details, /N10–N20 · 1 of 2 positive ends/);
  assert.match(details, /N20–N30 · 0 of 2 positive ends/);
  const report = JSON.parse(await download(p, ()=>box.locator("[data-json]").click()));
  assert.deepEqual(report.coverage.allowables, {full:12, partial:1, absent:1});
  assert.equal(report.cases[1].rows.find(row=>row.partialEnds).above, null);
  assert.equal(report.verdict, null);
  const html = await download(p, ()=>box.locator("[data-html]").click());
  assert.match(html, /5 full \+ 1 partial/);
  assert.match(html, /N20–N30 · 0 of 2 positive ends/);
  assert.match(html, /RESTRAINT_REPORT .*N80/);
  await review.getByRole("button", {name:/CASE 1/}).click();
  assert.equal(await box.locator(".cb-allowables").count(), 0);
});

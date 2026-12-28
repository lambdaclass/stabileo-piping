import assert from "node:assert/strict";
import test from "node:test";
import { download, open } from "./workbench.mjs";
import { input, active, positions, skipped, stresses } from "./commercial-active-fixture.mjs";

test("a skipped stress table cannot remove ten comparisons from the screen or downloads", async t => {
  const page = await open(t);
  await page.setViewportSize({width: 1450, height: 1100});
  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const box = page.locator("#commercial-benchmark");
  const output = positions(active, skipped(stresses[0]))[1];
  for (const [key, xml] of Object.entries({input, output})) {
    await box.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "text/xml", buffer: Buffer.from(xml),
    });
  }
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  const gaps = box.locator(".cb-load-gaps");
  await gaps.waitFor();
  assert.match(await gaps.innerText(), /D1 absent/);
  assert.match(await box.locator(".cb-summary").innerText(), /204/);
  assert.equal(await box.locator(".cb-coverage").count(), 0);
  await box.locator("[data-case]").selectOption("1");
  await box.locator("[data-quantity]").selectOption("S_L");
  await box.locator("[data-limit]").fill("0");
  assert.match(await box.locator(".cb-status").innerText(), /6 of 6 locations/);
  if (process.env.CAESAR_SHOTS) await page.screenshot({path:process.env.CAESAR_SHOTS+"/active-stations.png"});
  const report = JSON.parse(await download(page, () => box.locator("[data-json]").click()));
  assert.equal(report.status, "hold");
  assert.equal(report.verdict, null);
  assert.equal(report.coverage.rows, 204);
  assert.deepEqual(report.cases.map(c => c.rows.length), [48, 78, 78, 0, 0]);
  assert.deepEqual(report.cases[4].loadGaps, ["D1 absent"]);
  const html = await download(page, () => box.locator("[data-html]").click());
  assert.match(html, /Comparisons 204 .*Skipped cases 2/);
  assert.match(html, /D1 absent/);
  assert.match(html, /ON HOLD/);
});

test("an expansion label with motion only keeps its translations without selecting a bend code", async t => {
  const page = await open(t);
  await page.setViewportSize({width:1500, height:1190});
  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const box = page.locator("#commercial-benchmark");
  const {output, motions} = await import("./commercial-active-fixture.mjs");
  const extra = (output.match(motions)[2]+stresses[1])
    .replaceAll("CASE 3 (EXP) L3=L1-L2","CASE 5 (EXP) W+T1+P1")
    .replace('CODE="B31.3"','CODE="B31.3 -2022"');
  const xml = positions(active, extra)[1];
  for (const [key, text] of Object.entries({input,output:xml})) {
    await box.locator("[data-"+key+"]").setInputFiles({
      name:"DEMO_"+key.toUpperCase()+".XML",mimeType:"application/xml",buffer:Buffer.from(text),
    });
  }
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  await box.locator(".cb-current").waitFor();
  await box.locator("[data-case]").selectOption("4");
  assert.match(await box.locator(".cb-summary").innerText(),/220/);
  const basis = box.locator(".cb-replay");
  await basis.locator("summary").click();
  assert.match(await basis.innerText(),/Default bend options/);
  assert.equal(await box.locator(".cb-coverage").count(),0);
  assert.match(await box.locator(".cb-status").innerText(), /8 of 8 locations/);
  const report = JSON.parse(await download(page,()=>box.locator("[data-json]").click()));
  assert.deepEqual(report.cases.map(c=>c.rows.length),[48,78,78,0,16]);
  assert.deepEqual(report.replayBasis.bends.undatedCases,[2,3]);
  assert.match(report.cases[4].notes.join(" "),/End stresses withheld/);
  assert.equal(report.verdict,null);
  const html = await download(page,()=>box.locator("[data-html]").click());
  assert.match(html,/Comparisons 220/);
  assert.match(html,/End stresses withheld/);
  if (process.env.CAESAR_SHOTS) await page.screenshot({path:process.env.CAESAR_SHOTS+"/motion-source.png"});
});

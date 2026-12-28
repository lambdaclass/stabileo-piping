import assert from "node:assert/strict";
import { test } from "node:test";
import { open, save, download } from "./workbench.mjs";

const settled = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
const report = ["btn-export-md","btn-export-html","btn-report-csv","btn-report-csv-all","btn-report-print","btn-export-offline","btn-solve"];
const cases = [
  ["pressure", "#op-press", "", n=>n.conditions[0].pressurePa/1e5, 16],
  ["negative pressure", "#op-press", "-5", n=>n.conditions[0].pressurePa/1e5, 0],
  ["temperature", "#op-temp", "", n=>n.conditions[0].temperatureC, 160],
  ["installation temperature", "#op-install", "", n=>n.installTemperatureC, -2],
  ["allowance", "#op-corrosion", "-1", n=> (n.stressData?.corrosionAllowanceM??0)*1000, 1.245],
];

for (const [label,field,bad,value,next] of cases) {
  test("invalid " + label + " hides old results and can be corrected or discarded", async t => {
    const p = await open(t);
    await p.setViewportSize({width:1550,height:990});
    await p.click("#tab-button-cases");
    const before = await save(p);
    const box = p.locator(field);
    await box.fill(bad);
    assert.equal(await box.getAttribute("aria-invalid"), "true");
    await p.waitForTimeout(400); // past the live calculation debounce
    assert.equal(await p.locator("#design-error").isVisible(),true);
    assert.equal(await p.locator("#governing-condition").textContent(),"");
    assert.ok(await box.evaluate(el=>el===document.activeElement));
    for(const id of report) assert.equal(await p.isDisabled("#"+id),true,id);
    if(process.env.CONDITIONS_OUT && label === "negative pressure") {
      await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
      await p.screenshot({path:process.env.CONDITIONS_OUT+"/08-invalid.png"});
    }
    const draft = JSON.parse(await download(p,()=>p.evaluate(()=>document.querySelector("#btn-save").click())));
    assert.deepEqual(draft.network,before.network);
    assert.ok(!draft.evaluation && !draft.report && !draft.calculationRecord);
    if (label === "negative pressure") await box.press("Escape");
    else await box.blur();
    await settled(p);
    assert.equal(await box.inputValue(),String(value(before.network)));
    assert.equal(await p.locator("#design-error").isVisible(),false);
    assert.equal(await p.isEnabled("#btn-undo"),false);
    assert.deepEqual(await save(p),before);
    await box.fill(bad);
    await box.fill(String(next));
    await settled(p);
    assert.equal(await box.getAttribute("aria-invalid"),null);
    assert.equal(value((await save(p)).network),next);
    await p.click("#btn-undo");
    await p.waitForFunction(([id,old])=>document.querySelector(id).value===old,[field,String(value(before.network))]);
    await settled(p);
    assert.equal((await save(p)).report,before.report);
    await p.reload();
    await settled(p);
    assert.deepEqual((await save(p)).network,before.network);
  });
}

test("design inputs and the conditions table share the vacuum and temperature limits", async t => {
  const p = await open(t);
  await p.click("#tab-button-cases");
  const pressure = p.locator("#op-press");
  const temperature = p.locator("#op-temp");
  for (const [box, bad] of [[pressure, "-1.01326"], [pressure, "1e305"], [temperature, "-273.15"]]) {
    await box.fill(bad);
    assert.equal(await box.getAttribute("aria-invalid"), "true");
    assert.equal(await p.isDisabled("#btn-solve"), true);
    await box.press("Escape");
    await settled(p);
  }
  await pressure.fill("-0.5");
  await settled(p);
  assert.equal((await save(p)).network.conditions[0].pressurePa, -50000);
  const cell = id => p.locator('#cases-table [data-cond="0"][data-field="' + id + '"]');
  for (const [id, raw] of [["p","-1.01326"], ["p","1e305"], ["t","-273.15"], ["n","9007199254740993"]]) {
    const before = await save(p);
    await cell(id).fill(raw);
    await cell(id).press("Enter");
    assert.deepEqual((await save(p)).network, before.network);
  }
  await cell("p").fill("-1.01325");
  await cell("p").press("Enter");
  await settled(p);
  assert.equal(await pressure.inputValue(), "-1.01325");
  assert.equal((await save(p)).network.conditions[0].pressurePa, -101325);
});

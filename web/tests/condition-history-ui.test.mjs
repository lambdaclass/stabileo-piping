import assert from "node:assert/strict";
import {test} from "node:test";
import {open, save, download} from "./workbench.mjs";

const cell = (p, field) => p.locator('#cases-table [data-cond="0"][data-field="' + field + '"]');
const ready = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
const saveFocused = p => download(p,()=>p.evaluate(()=>document.querySelector("#btn-save").click())).then(JSON.parse);
const renamed = "Hot water transfer 02";
async function start(t) {
  const p=await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({width:1550,height:990});
  await p.click("#tab-button-cases");
  return p;
}
async function capture(p, name) {
  if (!process.env.HISTORY_SHOTS) return;
  await p.locator("#toast-stack .toast").evaluateAll(items=>items.forEach(item=>item.click()));
  await p.mouse.move(2,2);
  await p.screenshot({path:process.env.HISTORY_SHOTS+"/"+name+".png"});
}

test("rename updates the report, creates one revision and persists across reload, undo and redo", async t => {
  const p=await start(t);
  const before=await save(p);
  const name=cell(p,"name");
  await name.fill(renamed);
  await p.waitForTimeout(370);
  for (const button of ["btn-solve","btn-export-md","btn-report-csv","btn-report-print"])
    assert.equal(await p.isDisabled("#"+button),true,button);
  assert.equal((await saveFocused(p)).evaluation,undefined);
  await name.press("Enter");
  await ready(p);
  assert.equal(await p.textContent("#governing-condition"),"Stress result · "+renamed);
  const after=await save(p);
  assert.equal(after.network.conditions[0].name,renamed);
  await p.click("#deliverables-toggle");
  const report=await download(p,()=>p.click("#btn-export-md"));
  assert.ok(report.includes(renamed));
  assert.ok(!report.includes(before.network.conditions[0].name));
  assert.ok(after.report.includes(renamed) && !after.report.includes(before.network.conditions[0].name));
  await capture(p,"08-renamed");
  await p.reload();
  await ready(p);
  await p.click("#btn-history");
  await p.locator("#edit-history").getByText("Rename condition OPE1",{exact:true}).waitFor();
  await capture(p,"09-history");
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,before.network);
  assert.equal(await p.isEnabled("#btn-undo"),false);
  await p.click("#btn-redo");
  await ready(p);
  assert.equal((await save(p)).report,after.report);
});

test("cancel or discard names without a revision and keep consecutive Tab edits", async t => {
  const p=await start(t);
  const before=await save(p);
  const name=cell(p,"name");
  for (const [value,key] of [["","Enter"],["Temporary","Escape"]]) {
    await name.fill(value);
    await name.press(key);
    await ready(p);
    assert.equal(await name.inputValue(),before.network.conditions[0].name);
    assert.equal(await p.isEnabled("#btn-undo"),false);
  }
  await name.fill(renamed);
  await name.press("Tab");
  for (const [field,value] of [["t","210"],["p","12.5"],["n","777"]]) {
    assert.ok(await cell(p,field).evaluate(el=>el===document.activeElement),field);
    await p.keyboard.type(value);
    await p.keyboard.press("Tab");
  }
  await ready(p);
  const result=await save(p);
  assert.deepEqual(result.network.conditions[0],{...before.network.conditions[0],name:renamed,
    temperatureC:210,pressurePa:1250000,cycles:777});
  assert.ok(result.report.includes(renamed));
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,before.network);
});

test("a preview cannot rename or change the available conditions", async t => {
  const p=await start(t);
  await p.route("**/*.wasm",route=>route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  await p.click("#tab-button-cases");
  assert.equal(await cell(p,"name").isEditable(),false);
  assert.equal(await cell(p,"t").isEditable(),false);
  assert.equal(await p.isDisabled("#btn-add-condition"),true);
  assert.equal(await p.locator("[data-remove-cond]").count(),0);
});

test("Tab keeps the next cell focused when the previous edit finishes solving", async t => {
  const p=await start(t);
  await cell(p,"name").fill(renamed);
  await cell(p,"name").press("Tab");
  await ready(p);
  assert.ok(await cell(p,"t").evaluate(el=>el===document.activeElement));
  await p.keyboard.type("145");
  await p.keyboard.press("Tab");
  await ready(p);
  assert.ok(await cell(p,"p").evaluate(el=>el===document.activeElement));
  assert.equal((await save(p)).network.conditions[0].temperatureC,145);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { open, save, download } from "./workbench.mjs";
import { checkRecord } from "../src/calculation-record.ts";

function upload(p, project, name) {
  return p.setInputFiles("#file-upload", { name:name+".json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify(project)) });
}
async function load(p, project, name) {
  await upload(p, project, name);
  await p.waitForFunction(file => document.querySelector("#toast-stack").textContent.includes(file),name+".json");
}
async function results(p) {
  await p.locator("#btn-show-results").evaluate(b=>b.click());
  return p.locator("#stress-verdict").textContent();
}
async function capture(p, file) {
  if (!process.env.RECORD_SHOTS) return;
  await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
  await p.mouse.move(2,2);
  await p.screenshot({path:process.env.RECORD_SHOTS+"/"+file+".png"});
}
async function preview(p) {
  await p.route("**/*.wasm", route=>route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
}
const model = JSON.parse(await readFile(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
async function rack(p) {
  await load(p, model, "rack-source");
  const saved = await save(p);
  assert.equal(saved.network.conditions[0].temperatureC,81);
  assert.equal(saved.evaluation.designVerdict,"pass");
  assert.ok(saved.evaluation.stress.maxRatio < 0.24);
  assert.ok(await checkRecord(saved));
  return saved;
}

test("live imports recompute temperature, geometry and load changes, offline imports never pair them with old results", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1530,height:986});
  const saved = await rack(p);
  const variants = {};
  for (const [name,edit] of Object.entries({
    "rack-350C": n => n.conditions[0].temperatureC = 350,
    "moved-rack": n => n.nodes.find(node=>node.id===3).position[0] += 4,
    "loaded-rack": n => n.nodes.find(node=>node.id===3).externalLoadKn = [0,0,-60,0,0,0],
  })) {
    const v = variants[name] = structuredClone(saved);
    edit(v.network);
    await load(p,v,name);
    assert.match(await results(p), /Design FAIL/);
    const updated = await save(p);
    assert.equal(updated.evaluation.designVerdict,"fail");
    assert.notEqual(updated.calculationRecord.sha256, saved.calculationRecord.sha256);
    assert.ok(await checkRecord(updated));
    if (name==="rack-350C") {
      assert.ok(updated.evaluation.stress.maxRatio > 2.13);
      await capture(p,"04-recalculated");
    }
  }
  await preview(p);
  await load(p,saved,"original");
  assert.match(await results(p),/Design PASS/);
  assert.equal(await p.isDisabled("#btn-export-html"),true);
  assert.equal(await p.isEnabled("#btn-export-md"),true);
  const copy = await save(p);
  assert.deepEqual(copy.calculationRecord,saved.calculationRecord);
  assert.deepEqual(copy.evaluation,saved.evaluation);
  assert.ok(await checkRecord(copy));
  for (const [name,v] of Object.entries(variants)) {
    await upload(p,v,name);
    const dialog = p.locator("#calculation-mismatch");
    await dialog.waitFor();
    assert.equal(await p.locator("#mismatch-file").textContent(),name+".json");
    assert.equal(await p.inputValue("#op-temp"),"81");
    if (name==="rack-350C") await capture(p,"03-mismatch");
    await p.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.deepEqual((await save(p)).calculationRecord,saved.calculationRecord);
  }
});

test("a legacy calculation can be inspected without approving or reissuing it", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1530,height:986});
  const old = await rack(p);
  delete old.calculationRecord;
  delete old.solvedBy;
  old.network.conditions[0].temperatureC = 350;
  await preview(p);
  await load(p,old,"archived-rack");
  const verdict = await results(p);
  assert.match(verdict,/Design INCOMPLETE/);
  assert.match(verdict,/no link to these inputs/);
  await capture(p,"05-legacy");
  assert.equal(await p.isDisabled("#btn-export-md"),true);
  await p.click("[data-result-grid=reports]");
  const csv = await download(p,()=>p.click("#btn-report-csv-all"));
  assert.match(csv,/no link to these inputs/);
  assert.doesNotMatch(csv,/\bPASS\b/);
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  const printed = await p.locator("#print-root").textContent();
  assert.match(printed,/Design INCOMPLETE/);
  assert.doesNotMatch(printed,/\bPASS\b/);
  const draft = await save(p);
  for(const key of ["calculationRecord","solvedBy","evaluation","report"])
    assert.ok(!(key in draft),key);
  assert.equal(draft.network.conditions[0].temperatureC,350);
});

test("Save captures one solve even if an edit starts while the file is being written", async t=>{
  const p = await open(t);
  const example = await save(p);
  assert.equal(example.solvedBy.kind,"example");
  const first = JSON.parse(await download(p,()=>p.evaluate(()=>{
    document.querySelector("#btn-save").click();
    const temp = document.querySelector("#op-temp");
    temp.value="102";
    temp.dispatchEvent(new Event("input"));
  })));
  assert.deepEqual(first,example);
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const edited = await save(p);
  assert.equal(edited.solvedBy.kind,"evaluate");
  assert.equal(edited.solvedBy.constraints.hydraulicOptions.includeLossDetails,true);
  assert.equal(edited.network.conditions[0].temperatureC,102);
  assert.ok(await checkRecord(edited));
  assert.notEqual(edited.calculationRecord.sha256,first.calculationRecord.sha256);
});

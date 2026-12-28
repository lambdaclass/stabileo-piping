import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const storageKey = "stabileo-piping.autosave.v1";
const stored = p => p.evaluate(key=>localStorage.getItem(key),storageKey);
const ready = p => p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
const hold = p => p.route("**/worksheet-solve.worker-*.js",r=>r.fulfill({
  contentType:"application/javascript",body:'self.onmessage=()=>self.postMessage({stage:"solving"});'
}),{times:1});

test("stopping recovery keeps the exact autosave downloadable and a reload retries it",async t=>{
  const p=await open(t);
  await p.setInputFiles('#file-upload','../docs/examples/industrial-station.json');
  await p.locator('#network-title').filter({hasText:"HX-201"}).waitFor();
  const first=await stored(p);
  assert.match(JSON.parse(first).network.name,/HX-201/);
  await hold(p);
  await p.reload();
  await p.getByRole('button',{name:'Stop recovery'}).click();
  await ready(p);
  assert.match(await p.innerText('#autosave-reason'),/Recovery stopped/);
  assert.equal(await stored(p),first);
  assert.equal(await download(p,()=>p.click("#download-recovery")),first);
  await p.reload();
  await ready(p);
  assert.match(await p.innerText('#network-title'),/HX-201/);
  assert.ok(await p.isHidden('#autosave-warning'));
  assert.deepEqual(JSON.parse(await stored(p)).history,JSON.parse(first).history);
});

test("stopped plant edits keep a draft without results and stopped undo leaves the revision unchanged",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  const network=line(200,20);
  await p.setInputFiles('#file-upload',{name:"plant.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.locator('#network-title').filter({hasText:network.name}).waitFor();
  await ready(p);
  const before=await stored(p);
  const temperature=network.conditions[0].temperatureC+4;
  await hold(p);
  await p.locator('#op-temp').evaluate((field,v)=>{
    field.value=String(v);
    field.dispatchEvent(new Event('input'));
  },temperature);
  await p.locator('#edit-solve').getByText("Solving model…").waitFor();
  await p.keyboard.press("Escape");
  await p.locator('#edit-solve').waitFor({state:'detached'});
  assert.equal(await stored(p),before);
  assert.ok(await p.isDisabled("#btn-export-md"));
  const draft=await save(p);
  assert.equal(draft.network.conditions[0].temperatureC,temperature);
  assert.equal(draft.evaluation,undefined);
  assert.equal(draft.report,undefined);
  await p.click('#btn-solve');
  await ready(p);
  const after=await stored(p);
  assert.equal(JSON.parse(after).network.conditions[0].temperatureC,temperature);
  await hold(p);
  await p.click('#btn-undo');
  await p.getByRole('button',{name:"Keep current revision"}).click();
  assert.equal(await stored(p),after);
  assert.ok(await p.isDisabled("#btn-redo"));
  await p.click('#btn-undo');
  await p.waitForSelector('#btn-redo:enabled',{state:"attached"});
  assert.equal(JSON.parse(await stored(p)).network.conditions[0].temperatureC,network.conditions[0].temperatureC);
  await p.click('#btn-redo');
  await p.waitForSelector('#btn-redo:disabled',{state:"attached"});
  assert.equal(JSON.parse(await stored(p)).network.conditions[0].temperatureC,temperature);
});

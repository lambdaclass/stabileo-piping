import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, save, download } from "./workbench.mjs";

const rack = await readFile("../experimental/structure-exchange/braced.stabileo.txt","utf8");
const review = "#transfer-summary";
const placed = "#btn-report-stabileo";
async function supports(p, text=rack) {
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","supportLoads");
  await p.setInputFiles("#stabileo-model-file",{name:"rack.txt",mimeType:"text/plain",buffer:Buffer.from(text)});
  await p.waitForSelector("#save-support-links:enabled");
}
async function project(t) {
  const p=await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1540,height:980});
  await p.setInputFiles("#file-upload","../docs/examples/rack-braced.json");
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent.startsWith("Braced rack"));
  await supports(p);
  return p;
}

const compare = (p, text) => p.setInputFiles("#support-links-file",{
  name:"links.json",mimeType:"application/json",buffer:Buffer.from(text)
});
const capture = async(p,name)=>{
  if (!process.env.LINK_SHOTS) return;
  await p.locator(".toast:visible").first().waitFor({state:"hidden"});
  await p.evaluate(async()=>{for (let i=0;i<5;i++) await new Promise(requestAnimationFrame);});
  await p.screenshot({path:process.env.LINK_SHOTS+"/"+name+".png"});
};

test("four saved attachments survive reopening and identify a 1 mm move at the same node",async t=>{
  const p=await project(t);
  const before=await save(p);
  const raw=await download(p,()=>p.click("#save-support-links"));
  const record=JSON.parse(raw);
  assert.equal(record.format,"piping-support-links/v1");
  assert.deepEqual(record.conditions[0].supports.map(s=>s.target.modelNodeId),[101,102,103,104]);
  assert.doesNotMatch(raw,/rack.txt|stabileo-model|materialId|nodal3d|loads|fragment|mergedModel|warnings/);
  await p.locator(review).filter({hasText:"4 compared"}).waitFor();
  assert.deepEqual((await save(p)).network,before.network);
  await capture(p,"links");
  const moved=structuredClone(before.network);
  moved.name = "Braced rack – N2 moved";
  moved.nodes.find(n=>n.id===2).position[0]+=0.001;
  await p.setInputFiles("#file-upload",{name:"moved.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:moved}))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,moved.name);
  await supports(p);
  assert.ok(await p.isHidden("#clear-support-links"));
  await compare(p,raw);
  await p.locator(review).filter({hasText:"1 changed link"}).waitFor();
  assert.ok(await p.isDisabled(placed));
  assert.ok(await p.isDisabled("#save-support-links"));
  assert.ok(await p.isEnabled("#btn-report-sheet-json"));
  const table=p.locator("#report-body table").first();
  assert.match(await table.innerText(),/N2.*node 102.*node 102.*1, 0, 0.*Pipe moved/);
  const csv=await download(p,()=>p.click("#btn-report-csv"));
  assert.match(csv,/Pipe moved/);
  assert.match(csv,/Structural downloads on hold/);
  await capture(p,"moved");
  await p.click("#btn-structure-exchange");
  await p.locator("#structure-exchange [role=alert]").filter({hasText:"transfer availability"}).waitFor();
  await p.keyboard.press("Escape");
  await p.click("#clear-support-links");
  await p.waitForSelector(placed+":enabled");
  assert.doesNotMatch(await p.innerText("#report-body"),/Pipe moved/);
});

test("same file name cannot hide a new rack, invalid records stay on hold and edits disable downloads",async t=>{
  const p=await project(t);
  const raw=await download(p,()=>p.click("#save-support-links"));
  await p.fill("#stabileo-dx","0.001");
  assert.ok(await p.isDisabled(placed));
  await p.locator(review).filter({hasText:"Placement changed"}).waitFor();
  await p.fill("#stabileo-dx","0");
  await p.waitForSelector(placed+":enabled");
  await p.setInputFiles("#stabileo-model-file",{name:"rack.txt",mimeType:"text/plain",buffer:Buffer.from(rack+"\n# Revision B\n")});
  await p.locator(review).filter({hasText:"Structural file changed"}).waitFor();
  assert.ok(await p.isDisabled(placed));
  await compare(p,raw.replace('"nodeId": 1','"nodeId": 7'));
  await p.locator(review).filter({hasText:"Invalid support links"}).waitFor();
  assert.ok(await p.isDisabled(placed));
  await compare(p,raw);
  await p.locator(review).filter({hasText:"Structural file changed"}).waitFor();
  await p.click("#btn-stabileo-model-clear");
  await p.locator(review).filter({hasText:"Load the structural model"}).waitFor();
  assert.ok(await p.isDisabled(placed));
  await p.setInputFiles("#stabileo-model-file",{name:"rack.txt",mimeType:"text/plain",buffer:Buffer.from(rack)});
  await p.waitForSelector(placed+":enabled");
  await p.click("#tab-button-cases");
  await p.fill("#op-press","-5");
  for (const id of [placed,"#btn-report-sheet-json","#save-support-links","#load-support-links"])
    assert.ok(await p.isDisabled(id));
  await p.press("#op-press","Escape");
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","supportLoads");
  await p.locator(review).filter({hasText:"4 compared"}).waitFor();
  await p.waitForSelector(placed+":enabled");
});

test("a late file read cannot override a newer comparison or restore one after Clear", async t=>{
  const p=await project(t);
  const raw=await download(p,()=>p.click("#save-support-links"));
  await p.evaluate(()=>{
    const original=File.prototype.text;
    File.prototype.text=function() {
      if(this.name!=="slow.json") return original.call(this);
      return new Promise(resolve=>{ window.finishLinks=()=>resolve("invalid"); });
    };
  });
  for (const clear of [false,true]) {
    await p.setInputFiles("#support-links-file",{name:"slow.json",mimeType:"application/json",buffer:Buffer.from(raw)});
    await p.locator(review).filter({hasText:"Reading support links"}).waitFor();
    assert.ok(await p.isDisabled(placed));
    if (clear) await p.click("#clear-support-links");
    else await compare(p,raw);
    await p.waitForSelector(placed+":enabled");
    await p.evaluate(()=>window.finishLinks());
    await p.evaluate(()=>new Promise(requestAnimationFrame));
    assert.equal(await p.isHidden("#clear-support-links"),clear);
    assert.ok(await p.isEnabled(placed));
    assert.doesNotMatch(await p.innerText(review),/Invalid/);
  }
});

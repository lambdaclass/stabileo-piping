import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { open, save } from "./workbench.mjs";
import { checkRecord } from "../src/calculation-record.ts";

const {network} = JSON.parse(await readFile(new URL("../../docs/examples/rotation-bend.json", import.meta.url)));
network.edges[1].kind.bend_radius_m = null;
const moment = [0,0,0,0,0,80];
const project = (name, actions) => ({network:{...network,name,stressData:{cases:{OPE1:actions}}}});
const upload = (page, doc, name) => page.setInputFiles("#file-upload", {
  name:name+".json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(doc)),
});
async function load(page, doc, name) {
  await upload(page, doc, name);
  await page.waitForFunction(file => document.querySelector("#toast-stack").textContent.includes(file), name+".json");
  assert.equal(await page.locator("#network-title").textContent(),doc.network.name);
}
async function rejected(page,doc,name,reason) {
  await upload(page,doc,name);
  const toast=page.locator("#toast-stack .toast").filter({hasText:"Import Error"}).last();
  await toast.waitFor();
  const msg=await toast.innerText();
  assert.match(msg,reason);
  if (process.env.TARGET_SHOTS && name==="missing")
    await page.screenshot({path:process.env.TARGET_SHOTS+"/missing.png"});
  await toast.click();
}

test("an end moment survives Save and reopen, bad targets keep the current calculation intact", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1430,height:920});
  await load(p,project("Cantilever · 80 kN·m",{loads:{"03":moment}}),"tip");
  const file=await save(p);
  assert.ok(await checkRecord(file));
  assert.deepEqual(file.network.stressData.cases.OPE1.loads,{3:moment});
  assert.equal(file.evaluation.designVerdict,"fail");
  assert.ok(file.evaluation.stress.maxRatio>7);
  assert.ok(file.evaluation.stress.reactions.find(r=>r.nodeId===1).opeMomentKnm[2]<-79);
  await load(p,project("Unloaded",{}),"without");
  assert.ok((await save(p)).evaluation.stress.maxRatio<1);
  await load(p,file,"reopened");
  await p.locator("#btn-show-results").evaluate(b=>b.click());
  assert.match(await p.locator("#stress-verdict").innerText(),/Design FAIL/i);
  for (const [name,actions,reason] of [
    ["missing",{loads:{4:moment}},/OPE1.*N4/],
    ["collision",{loads:{3:moment.map(()=>0),"03":moment}},/Duplicate.*N3/],
    ["motion",{movements:{4:[null,null,0,null,null,null]}},/OPE1.*N4/],
  ]) {
    await rejected(p,project(name,actions),name,reason);
    const kept=await save(p);
    assert.deepEqual(kept.network,file.network);
    assert.deepEqual(kept.evaluation,file.evaluation);
    assert.ok(await checkRecord(kept));
  }
  await p.route("**/*.wasm",r=>r.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  await load(p,file,"preview");
  const invalid=structuredClone(file);
  delete invalid.calculationRecord;
  invalid.network.stressData.cases.OPE1.loads={4:moment};
  await rejected(p,invalid,"offline",/OPE1.*N4/);
  assert.deepEqual((await save(p)).calculationRecord,file.calculationRecord);
});

test("a zero guide stop stays on N3 and an absent N4 cannot replace the solved project", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1430,height:920});
  const doc=structuredClone(project("Guide with axial stop · 280 °C", {}));
  const n=doc.network;
  n.nodes[1].position=[.5,0,0];
  n.nodes[2].position=[.5,.5,0];
  n.nodes[2].support={kind:"guide",clearance_m:0,friction:0};
  Object.assign(n.conditions[0],{temperatureC:280,cycles:7000});
  n.stressData={guideStops:{3:0}};
  await load(p,doc,"guide");
  const saved=await save(p);
  assert.ok(await checkRecord(saved));
  assert.equal(saved.evaluation.designVerdict,"fail");
  assert.ok(saved.evaluation.stress.maxRatio>1);
  assert.deepEqual(saved.network.stressData.guideStops,{3:0});
  await p.locator("#btn-show-results").evaluate(b=>b.click());
  n.name="Missing support";
  n.stressData={guideStops:{4:0}};
  await upload(p,doc,"unknown");
  const toast=p.locator("#toast-stack .toast").filter({hasText:"Import Error"}).last();
  await toast.waitFor();
  assert.match(await toast.innerText(),/guideStops.*N4/i);
  assert.doesNotMatch(await toast.innerText(),/"network"|"conditions"/);
  assert.match(await p.locator("#stress-verdict").innerText(),/Design FAIL/i);
  if(process.env.TARGET_SHOTS) await p.screenshot({path:process.env.TARGET_SHOTS+"/guide-stop.png"});
  const kept=await save(p);
  assert.deepEqual(kept.network,saved.network);
  assert.deepEqual(kept.evaluation,saved.evaluation);
  assert.ok(await checkRecord(kept));
});

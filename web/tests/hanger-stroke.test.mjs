import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";
import { stroke, margin, readStroke, saveStroke, strokeKey } from "../src/hanger-stroke.ts";

const row = {nodeId:3,conditionId:"HOT",travelM:.003,warning:""};
const limit = stroke(.003,.005,"Sheet rev 2",row);
const revision = "e".repeat(64);

test("compare before rounding, keep installed datum and both directions",()=>{
  assert.equal(margin(row).status,"Limits missing");
  assert.equal(margin({...row,warning:"Unverified."},limit).status,"Travel unavailable");
  assert.equal(margin({...row,conditionId:"COLD"},limit).status,"Limits missing");
  assert.deepEqual(margin(row,limit),{upM:0,downM:.008,tone:"warn",status:"At upper stop"});
  assert.equal(margin({...row,travelM:-.005},limit).status,"At lower stop");
  assert.equal(margin({...row,travelM:.0030000001},limit).tone,"fail");
  assert.equal(margin({...row,travelM:-.0050000001},limit).status,"Down travel exceeded");
  assert.equal(margin({...row,travelM:0},stroke(0,0,"Drawing",row)).status,"At both stops");
  for (const v of [NaN,Infinity,-.001]) assert.throws(()=>stroke(.001,v,"Source",row));
  assert.throws(()=>stroke(.001,.002,"  ",row));
});

test("stroke import is atomic and keyed to the exact network and installed spring case",()=>{
  const map=new Map([[strokeKey(row),limit]]);
  const text=saveStroke(revision,map);
  assert.deepEqual(readStroke(text,revision,[row]),map);
  assert.throws(()=>readStroke(text,revision,[]));
  assert.throws(()=>readStroke(text,revision,[{...row,warning:"Unverified."}]));
  for (const edit of [
    d=>d.limits.push(d.limits[0]),d=>d.limits[0].upM=null,d=>d.limits[0].downM=-2,
    d=>d.limits[0].conditionId="OTHER",d=>d.limits[0].source="",d=>d.limits[0].extra=1,
    d=>d.datum="heldSUS",d=>d.networkSha256="b".repeat(64),d=>d.limits=[],
  ]) {
    const doc=JSON.parse(text);
    edit(doc);
    assert.throws(()=>readStroke(JSON.stringify(doc),revision,[row]));
  }
});

test("rack hanger travel, preview, limits, undo, revision file, units, CSV and print agree",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(12000);
  await p.setViewportSize({width:1480,height:1480});
  const rack="../docs/examples/rack-restraints.json";
  await p.setInputFiles("#file-upload",rack);
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","hangers");
  await p.click('[data-layout="table"]');
  const panel=p.locator("#hanger-stroke");
  const report=p.locator("#report-body");
  const status=panel.locator('[role=status]');
  const click=name=>panel.getByRole("button",{name,exact:true}).click();
  const fill=(name,value)=>panel.locator('[name="'+name+'"]').fill(value);
  const csv=(id="btn-report-csv")=>download(p,()=>p.click("#"+id));
  const shot=async name=>{
    if (!process.env.GROUP_SHOTS) return;
    await p.locator("#reports-result-grid").screenshot({path:join(process.env.GROUP_SHOTS,name+".png")});
  };
  assert.match(await report.innerText(),/Limits missing/);
  assert.match(await status.innerText(),/0\.57784 mm/);
  await fill("up","1");
  await click("Apply limits");
  assert.match(await status.innerText(),/Enter both/);
  await fill("down","2.5");
  await fill("source","Example A · test");
  assert.match(await status.innerText(),/Preview only.*0\.42216 mm.*3\.0778 mm/);
  assert.match(await report.innerText(),/Limits missing/);
  await panel.locator('[name=source]').press("Enter");
  assert.match(await report.innerText(),/Inside stated stroke/);
  await shot("spring");
  const saved=await download(p,()=>click("Save limits"));
  const data=JSON.parse(saved);
  assert.equal(data.limits[0].upM,.001);
  const first=await csv();
  assert.match(first,/Inside stated stroke,Example A/);
  assert.ok((await csv("btn-report-csv-all")).includes(first.trim()));
  await fill("up","0.5");
  await click("Apply limits");
  assert.match(await status.innerText(),/Up travel exceeded.*-0\.07784/);
  await shot("spring-stop");
  assert.match(await csv(),/Up travel exceeded/);
  await p.evaluate(()=>{window.print=()=>window.dispatchEvent(new Event("afterprint"));});
  await p.click("#btn-report-print");
  assert.match(await p.locator("#print-root").textContent(),/Up travel exceeded/);
  await click("Undo limits");
  assert.equal(await csv(),first);
  await click("Redo limits");
  assert.match(await csv(),/Up travel exceeded/);
  await click("Clear");
  assert.match(await report.innerText(),/Limits missing/);
  const restore=(text)=>panel.locator('[type=file]').setInputFiles({name:"stroke.json",mimeType:"application/json",buffer:Buffer.from(text)});
  await restore(saved);
  await status.filter({hasText:"Inside stated stroke"}).waitFor();
  assert.equal(await csv(),first);
  await restore(saved.replace(data.networkSha256,"a".repeat(64)));
  await status.filter({hasText:"different model revision"}).waitFor();
  assert.equal(await csv(),first);
  await p.click("#btn-units");
  assert.match(await csv(),/Up remaining \(in\)/);
  assert.match(await status.innerText(),/0\.02275 in/);
  await p.click("#btn-units");
  assert.equal(await csv(),first);
  await p.setInputFiles("#file-upload","../docs/examples/rack-bays.json");
  await p.waitForFunction(()=>!document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select","hangers");
  assert.ok(await panel.isHidden());
  assert.doesNotMatch(await csv(),/Example A/);
});

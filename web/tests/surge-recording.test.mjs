import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { execute_command_json, initSync } from "../src/wasm/piping_wasm.js";
import { captureSurgeSettings, resolveSurgeRun } from "../src/surge-trace.ts";
import { supportRecords } from "../src/surge-support.ts";
import { download, open } from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function command(payload) {
  const reply=JSON.parse(execute_command_json(JSON.stringify(payload)));
  assert.equal(reply.status,"ok",reply.message);
  return reply.data;
}
const event={kind:"valveClosure",edgeId:11,closureTimeS:.05};
const options={durationS:.1,minReaches:4,maxHistoryPoints:5,historyNodes:[17,13,1]};
const stress={timeHistory:true,modes:8,dynamicLoadFactor:0,recordProbeMotion:true,recordSupportHistory:true,dampers:[]};
const free={nodeId:13,quantity:"supportHistory",reason:"noReaction"};
function solve(snubber=false) {
  const network=command({command:"loadExample",name:"pump-to-vessel"});
  if (snubber) network.stressData={...network.stressData,snubbers:{13:[{direction:[1,0,0]}]}};
  const request=captureSurgeSettings(event,options,stress,snubber ? [17,13,1] : [17,1]);
  const data=command({command:"analyzeSurge",network,event,options,stress});
  return {request,data};
}
const mixed=solve();
const records=({request,data})=>supportRecords(data,data.structuralHistory,request.requested_supports);
const resolve=({request,data})=>resolveSurgeRun(request,data).resolved;

test("a free bend probe keeps its motion and leaves both requested reactions intact",()=>{
  const sample=structuredClone(mixed), h=sample.data.structuralHistory;
  assert.equal(h.probeMotion.find(p=>p.nodeId===13).point,"bendMidpoint");
  assert.deepEqual(h.recordingOmissions,[free]);
  const saved=resolve(sample);
  assert.deepEqual(records(sample).support_histories.map(r=>r.node_id).sort((a,b)=>a-b),[1,17]);
  h.recordingOmissions[0].nodeId=1;
  assert.deepEqual(saved.recordingOmissions,[free]);
});

test("a snubber on the same free node produces its own reaction",()=>{
  const sample=solve(true), h=sample.data.structuralHistory;
  assert.equal(h.recordingOmissions,undefined);
  assert.equal(records(sample).support_histories.length,3);
  resolve(sample);
  h.recordingOmissions=[free];
  assert.throws(()=>resolve(sample));
});

test("a legacy run keeps its hashes without inventing reasons for missing series",()=>{
  const sample=structuredClone(mixed), h=sample.data.structuralHistory;
  delete h.recordingOmissions;
  assert.equal(resolve(sample).recordingOmissions,undefined);
  assert.deepEqual(records(sample),records(mixed));
  h.supportHistory.pop();
  assert.deepEqual(records(sample),{support_histories:[],support_history_error:true});
});

test("omissions are unique per node and quantity, and preserve independent evidence",()=>{
  const sample=structuredClone(mixed), h=sample.data.structuralHistory;
  const lostMotion={nodeId:13,quantity:"probeMotion",reason:"stationUnavailable"};
  h.probeMotion=h.probeMotion.filter(p=>p.nodeId!==13);
  h.recordingOmissions=[lostMotion,free];
  assert.deepEqual(resolve(sample).recordingOmissions,[lostMotion,free]);
  assert.deepEqual(records(sample),records(mixed));
  const lostLoad={nodeId:17,quantity:"supportHistory",reason:"incompleteHistory"};
  h.supportHistory=h.supportHistory.filter(row=>row.nodeId!==17);
  h.recordingOmissions.push(lostLoad);
  assert.deepEqual(resolve(sample).recordingOmissions,[lostMotion,free,lostLoad]);
  assert.deepEqual(records(sample),{support_histories:[],support_history_error:true});
});

test("a malformed or contradictory recording claim cannot become a run record",()=>{
  for (const mutate of [
    h=>h.recordingOmissions=null,
    h=>h.recordingOmissions=[],
    h=>h.recordingOmissions[0].reason="sampleLimit",
    (h,r)=>{ r.settings.stress.recordProbeMotion=false; },
    (h,r)=>{ r.settings.options.historyNodes=[17,13]; },
    h=>{ h.supportHistory=h.supportHistory.filter(s=>s.nodeId!==1);
      h.recordingOmissions.push({...free,nodeId:1}); },
    h=>h.recordingOmissions=free,
    h=>h.recordingOmissions.push({...free}),
    h=>h.recordingOmissions.push({...free,reason:"incompleteHistory"}),
    h=>h.recordingOmissions[0].nodeId=5, // in the network but outside this request
    h=>h.recordingOmissions[0].nodeId="13",
    h=>h.recordingOmissions[0].quantity="supportPeaks",
    h=>h.recordingOmissions[0].reason="stationUnavailable",
    h=>h.recordingOmissions[0].reason="nonFiniteMotion",
    h=>h.recordingOmissions[0].reason="unknown",
    h=>h.recordingOmissions.push({...free,nodeId:1}), // a saved reaction
    h=>h.recordingOmissions.push({nodeId:13,quantity:"probeMotion",reason:"stationUnavailable"}),
    h=>h.recordingOmissions.push({nodeId:13,quantity:"probeMotion",reason:"nonFiniteMotion"}),
    h=>h.recordingOmissions.push({nodeId:13,quantity:"probeMotion",reason:"noReaction"}),
    (h,r)=>{ delete h.supportHistory; delete r.settings.stress.recordSupportHistory; r.requested_supports=[]; },
  ]) {
    const sample=structuredClone(mixed), h=sample.data.structuralHistory;
    h.recordingOmissions=[{...free}];
    mutate(h,sample.request);
    assert.throws(()=>resolve(sample),String(mutate));
  }
});

test("the exported run identifies the free probe separately from the two recorded supports",async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1290,height:2050});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","valve:11");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for (const [key,value] of Object.entries({duration:.1,tc:.05,dlf:0,modes:8,reaches:4,points:5,probes:"17,13,1"}))
    await page.fill("#surge-"+key,String(value));
  await page.click(".surge-form button[type=submit]");
  const get=name=>download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const record=JSON.parse(await get("Export run record JSON"));
  assert.deepEqual(record.resolved.recordingOmissions,[free]);
  assert.match(await page.locator(".surge-trace .recording-note").innerText(),/N13 .*Probe only/);
  assert.equal(await page.locator(".recording-note.trace-warning").count(),0);
  assert.deepEqual(record.requested_supports,[17,1]);
  assert.equal(record.support_history_error,undefined);
  assert.deepEqual(record.support_histories.map(r=>r.node_id).sort((a,b)=>a-b),[1,17]);
  for (const row of record.support_histories) {
    assert.equal(row.rows,record.resolved.steps);
    assert.match(row.on_pipe_sha256,/^[a-f0-9]{64}$/);
  }
  const panel=page.locator(".surge-support");
  assert.deepEqual(await panel.getByLabel("Recorded support").locator("option").evaluateAll(opts=>
    opts.map(opt=>Number(opt.value))),[17,1]);
  for (const id of [17,1]) {
    await panel.getByLabel("Recorded support").selectOption(String(id));
    const csv=await get("Export support history CSV");
    const [header,...rows]=csv.trim().split(/\r?\n/);
    const keys=header.split(",");
    assert.equal(rows.length,record.resolved.steps);
    for(const [i,r] of rows.entries()){
      const values=r.split(",");
      assert.equal(values[0],String(id));
      assert.equal(values[keys.indexOf("run_id")],record.run_id);
      const dt=record.resolved.timeStepS;
      assert.equal(Number(values[2]),(i*dt+(i+1)*dt)/2);
      assert.ok(values.slice(3,9).every(x=>x.length && Number.isFinite(Number(x))));
    }
  }
  if(process.env.REACTION_SHOTS){
    const shot=async (loc,file)=>loc.screenshot({path:process.env.REACTION_SHOTS+"/"+file+".png"});
    await shot(page.locator(".surge-trace"),"mixed-probes");
    await panel.getByLabel("Recorded support").selectOption("17");
    await panel.getByRole("button",{name:/Peak \|F\|/}).click();
    await shot(panel,"signed-support");
  }
  await page.getByLabel("Timeline head probe").selectOption("13");
  assert.match(await get("Export timeline CSV"),/,bendMidpoint,/);
  assert.deepEqual(JSON.parse(await get("Export run record JSON")),record);
});

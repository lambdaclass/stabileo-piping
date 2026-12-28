import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {initSync,execute_command_json} from "../src/wasm/piping_wasm.js";
import {captureSurgeSettings,resolveSurgeRun} from "../src/surge-trace.ts";
import {modalReview} from "../src/surge-refinement.ts";
import {open,download} from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function command(payload) {
  const response=JSON.parse(execute_command_json(JSON.stringify(payload)));
  assert.equal(response.status,"ok",response.message);
  return response.data;
}
const network=command({command:"loadExample",name:"pump-to-vessel"});
const event={kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1,speedRpm:1480}};
const trace={revision:"a".repeat(64),condition:network.conditions[0].id,event:event.kind,edge:event.edgeId,run:"1".repeat(32)};
const repeat={...trace,run:"2".repeat(32)};
function solve(modes, historyNodes=[5,7,17], record=true) {
  const options={durationS:.2,minReaches:4,historyNodes,maxHistoryPoints:100,demandModel:"orifice",fluidBulkModulusPa:2190000000};
  const stress={timeHistory:true,dynamicLoadFactor:0,modes,recordProbeMotion:true,
    ...(record ? {recordSupportHistory:true} : {}),damping:.03,dampers:[]};
  const data=command({command:"analyzeSurge",network,event,options,stress});
  const submission=captureSurgeSettings(event,options,stress,record ? historyNodes.filter(id=>id!==13) : []);
  return {data,run:resolveSurgeRun(submission,data)};
}
const a=solve(2), b=solve(4);
const compare=(x,y)=>modalReview(x.data,y.data,x.run,trace,repeat);

test("force and moment changes use separate signed simultaneous maxima at each selected support",()=>{
  const reversed=structuredClone(b);
  reversed.data.structuralHistory.supportHistory.reverse();
  const result=compare(a,reversed);
  assert.deepEqual(result.runs.map(r=>r.resolved.retainedModes),[2,4]);
  assert.deepEqual(result.runs.map(r=>r.resolved.modalMass), [a.data.structuralHistory.modalMass,b.data.structuralHistory.modalMass]);
  assert.deepEqual(result.runs.map(r=>r.resolved.meshRefinement),
    [a.data.structuralHistory.meshRefinement,b.data.structuralHistory.meshRefinement]);
  assert.deepEqual(result.runs.map(r=>r.resolved.modalDiagnostics),
    [a.data.structuralHistory.modalDiagnostics,b.data.structuralHistory.modalDiagnostics]);
  assert.notDeepEqual(a.run.resolved.modalMass,b.run.resolved.modalMass);
  assert.equal(a.run.resolved.modalMass.target,.9);
  assert.ok(result.runs.every(r=>!r.issues && r.supports==="review"));
  assert.equal(result.samples,471);
  assert.equal(a.data.historyTimesS.length,119);
  assert.deepEqual(result.reactions.changes.map(r=>r.nodeId),[5,7,17]);
  for(const {nodeId,intervals,forceKn,momentKnm} of result.reactions.changes) {
    assert.equal(intervals,470);
    const [p,q]=[a,b].map(r=>r.data.structuralHistory.supportHistory.find(s=>s.nodeId===nodeId));
    for (const [key,peak] of Object.entries({forceKn,momentKnm})) {
      const i=p.timesS.indexOf(peak.timeS);
      assert.equal(q.timesS[i],peak.timeS);
      assert.deepEqual([peak.original,peak.second],[p[key][i],q[key][i]]);
      assert.deepEqual(peak.delta,q[key][i].map((v,k)=>v-p[key][i][k]));
      const magnitudes=p[key].map((u,j)=>Math.hypot(...u.map((v,k)=>v-q[key][j][k])));
      assert.equal(peak.magnitude,Math.max(...magnitudes));
      assert.equal(i,magnitudes.indexOf(peak.magnitude));
    }
  }
  const n=result.reactions.changes[2];
  assert.notEqual(n.momentKnm.timeS,n.forceKn.timeS);
  assert.deepEqual(n.momentKnm.delta.map(v=>+v.toFixed(6)),[-.010852,-.109676,-.070299]);
  const peak=r=>Math.hypot(...r.data.structuralHistory.supportMomentPeaks.find(p=>p.nodeId===17).momentKnm);
  assert.ok(Math.abs(peak(a)-peak(b))<.006*peak(b));
  assert.ok(n.momentKnm.magnitude>.56*peak(b));
});

test("motion-only bend probes and unrequested histories stay out of the support table",()=>{
  const ids=[5,13,17];
  const res=compare(solve(2,ids),solve(4,ids));
  assert.equal(res.probes.find(p=>p.id===13).point,"bendMidpoint");
  assert.deepEqual(res.reactions.changes.map(r=>r.nodeId),[5,17]);
  assert.deepEqual(compare(solve(2,ids,false),solve(4,ids,false)).reactions.changes,[]);
  const longer=compare(solve(16),solve(32));
  assert.ok(longer.reactions.changes[2].forceKn.timeS>longer.runs[0].resolved.durationS);
});

test("missing records on either side, including a common omission, cannot be reported as a small change",()=>{
  for(const mutate of [
    h=>delete h.supportHistory,
    h=>h.supportHistory.pop(),
    h=>h.supportHistory.push(h.supportHistory[0]),
    h=>h.supportHistory[0].timesS[1]+=1e-8,
    h=>h.supportHistory[1].forceKn[2][0]=null,
    h=>h.supportHistory[1].momentKnm[2].pop(),
    h=>h.supportModeCheck="withinThreshold",
    h=>h.supportPeaks[0].timeS=0,
  ]) {
    for(const sides of [[0],[1],[0,1]]) {
      const pair=structuredClone([a,b]);
      for (const i of sides) mutate(pair[i].data.structuralHistory);
      assert.throws(()=>compare(...pair),/support|midpoint|verdict|peak/i);
    }
  }
  for(const mutation of [{run:trace.run},{revision:"b".repeat(64)},{condition:"other"},{edge:5}])
    assert.throws(()=>modalReview(a.data,b.data,a.run,trace,{...repeat,...mutation}),/identities/);
  const wrong=structuredClone(b);
  wrong.data.event.inertia.speedRpm++;
  assert.throws(()=>compare(a,wrong),/event/);
  assert.throws(()=>compare(a,solve(8)),/retained/);
  const changed=structuredClone(b);
  changed.data.columnSeparation={timeS:0};
  assert.throws(()=>compare(a,changed),/separation/);
  const bad=structuredClone(a);
  bad.run.requested_supports=[5,5,17];
  assert.throws(()=>compare(bad,b),/support/);
});

test("export two identified solves, preserving all original downloads and clearing the comparison on edit",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1490,height:1280});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","pump:4");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for(const [key,v] of Object.entries({duration:.2,wr2:1,rpm:1480,dlf:0,modes:2,reaches:4,probes:"5,7,17",points:100}))
    await page.fill("#surge-"+key,String(v));
  await page.click(".surge-form button[type=submit]");
  const get=name=>download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const record=JSON.parse(await get("Export run record JSON"));
  const support=await get("Export support history CSV");
  const area=page.locator(".surge-refine");
  await area.getByRole("button",{name:"Compare with 4 modes"}).click();
  const json=JSON.parse(await get("Export mode comparison JSON"));
  assert.equal(json.verdict,null);
  const [first,second]=json.runs;
  assert.deepEqual(first.resolved.modalMass,record.resolved.modalMass);
  assert.deepEqual(first.resolved.modalMass,a.run.resolved.modalMass);
  assert.deepEqual(second.resolved.modalMass,b.run.resolved.modalMass);
  assert.match(await area.innerText(),/Cumulative modal mass/);
  assert.match(await page.locator(".surge-timeline .st-scope").innerText(),/Review modal mass/);
  assert.match(await page.locator(".surge-support").innerText(),/below 90% target/);
  assert.equal(first.trace.run,record.run_id);
  assert.equal(first.trace.revision,record.network_sha256);
  assert.notEqual(first.trace.run,second.trace.run);
  assert.equal(first.trace.revision,second.trace.revision);
  assert.deepEqual(first.settings,record.settings);
  assert.deepEqual(second.settings,{...record.settings,stress:{...record.settings.stress,modes:4}});
  assert.deepEqual(first.requested_supports,[5,7,17]);
  assert.deepEqual(json.reactions,compare(a,b).reactions);
  assert.match(await area.innerText(),/470 interval midpoints/);
  assert.match(await area.innerText(),/0.13072 kN·m at 0.11997 s/);
  assert.equal(await get("Export support history CSV"),support);
  assert.deepEqual(JSON.parse(await get("Export run record JSON")),record);
  if (process.env.NAV_SHOTS) {
    await page.setViewportSize({width:1300,height:2000});
    await area.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await area.screenshot({path:process.env.NAV_SHOTS+"/refine.png"});
  }
  await page.fill("#surge-wr2","2");
  assert.equal(await area.count(),0);
});

test("support evidence covers all peaks even without recorded support histories",()=>{
  for(const modes of [1,2,4]) {
    const {data,run}=solve(modes,[13],false);
    const h=data.structuralHistory;
    assert.equal(run.requested_supports.length,0);
    assert.equal(run.resolved.reactingSupports,h.supportPeaks.length);
    assert.ok(run.resolved.reactingSupports>1);
    assert.equal(run.resolved.supportModeCheck,modes===1?"notCompared":"review");
    const submission={settings:run.settings,requested_supports:[]};
    const check=()=>resolveSurgeRun(submission,data);
    h.supportModeCheck="withinThreshold";
    assert.throws(check,/verdict/);
    h.supportModeCheck="notCompared";
    h.supportPeaks=[];
    assert.throws(check,/support/);
    h.supportMomentPeaks=[];
    h.supportSensitivity=[];
    const empty=check();
    assert.equal(empty.resolved.reactingSupports,0);
    assert.equal(empty.resolved.supportModeCheck,"noSupports");
  }
});

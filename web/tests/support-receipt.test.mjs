import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSupportComparison, supportHistoryCsv, supportRecords } from "../src/surge-support.ts";

function solve() {
  const row={nodeId:5,timesS:[.25,.75,2],forceKn:[[3,-4,0],[0,1,0],[0,-2,0]],
    momentKnm:[[0,0,1],[0,-1,0],[2,-2,-3]]};
  const peak=(nodeId,i)=>({nodeId,timeS:row.timesS[i],forceKn:[...row.forceKn[i]],momentKnm:[...row.momentKnm[i]]});
  // A zero difference would have peaked at the first midpoint, not .75.
  const delta=v=>({timeS:.75,full:[...v],reduced:[1/32,v[1],v[2]],magnitude:1/32,sensitive:false});
  // Only N5 was recorded. The modal verdict also covers N7.
  const supports=[5,7];
  return {timesS:[0,.5,1,3],supportHistory:[row],governingRatio:[0,.5,.7,.8],
    supportPeaks:supports.map(n=>peak(n,0)),supportMomentPeaks:supports.map(n=>peak(n,2)),
    frequenciesHz:[5,12],reducedModes:1,supportModeCheck:"withinThreshold",
    supportSensitivity:supports.map(nodeId=>({nodeId,forceSensitive:false,momentSensitive:false,
      reducedForcePeak:peak(nodeId,0),reducedMomentPeak:peak(nodeId,2),
      forceDifference:delta(row.forceKn[1]),momentDifference:delta(row.momentKnm[1])}))};
}
const receipt=h=>supportRecords({history:[{nodeId:5}]},h);

test("reject stale modal samples and incomplete checks before recording the digest",()=>{
  for (const edit of [
    h=>h.supportHistory[0].forceKn[1][1]*=-1,
    h=>h.supportHistory[0].momentKnm[1][1]*=-1,
    h=>h.supportSensitivity[0].forceDifference.timeS=2,
    h=>h.supportSensitivity[0].momentDifference.timeS=.5,
    h=>h.supportSensitivity[0].forceSensitive=true,
    h=>h.supportSensitivity[1].momentDifference.sensitive=true,
    h=>delete h.supportSensitivity[1].momentSensitive,
    h=>h.supportSensitivity.shift(),
    h=>h.supportSensitivity.pop(),
    h=>h.supportMomentPeaks[1].nodeId=9,
    h=>h.supportSensitivity[1].nodeId=5,
    h=>h.reducedModes=0,
    h=>h.reducedModes=2,
    h=>h.frequenciesHz[1]=null,
    h=>h.governingRatio.pop(),
    h=>h.governingRatio[1]=null
  ]) {
    const h=solve();
    edit(h);
    assert.deepEqual(receipt(h),{support_histories:[],support_history_error:true},String(edit));
  }
});

test("keep consistent review and unpaired modal results available for inspection",()=>{
  const h=solve();
  const [base]=receipt(h).support_histories;
  assert.equal(base.load_mode_check,"withinThreshold");
  const reduced=h.supportSensitivity[1];
  reduced.momentSensitive=true;
  reduced.reducedMomentPeak.momentKnm=[2,-2,-2];
  reduced.momentDifference={timeS:2,full:[2,-2,-3],reduced:[2,-2,-2],magnitude:1,sensitive:true};
  h.supportModeCheck="review";
  assert.deepEqual(receipt(h).support_histories,[{...base,load_mode_check:"review"}]);
  h.supportSensitivity=[];
  h.reducedModes=0;
  h.supportModeCheck="notCompared";
  assert.deepEqual(receipt(h).support_histories,[{...base,load_mode_check:"notCompared"}]);
});

test("a request for two histories cannot leave a usable digest for just the first",()=>{
  const h=solve(), data={history:[{nodeId:5},{nodeId:7},{nodeId:13}]};
  const withheld={support_histories:[],support_history_error:true};
  for (const requested of [[5,7],[7],[5,5],[]]) assert.deepEqual(supportRecords(data,h,requested),withheld);
  assert.deepEqual(supportRecords(data,h,[5]),receipt(h));
  delete h.supportHistory;
  assert.deepEqual(supportRecords(data,h,[5]),withheld);
  assert.deepEqual(supportRecords(data,h,[]),{});
});

test("check complete and reduced peaks plus synchronized vectors on unrecorded supports too",()=>{
  for (const edit of [
    s=>s.reducedForcePeak.forceKn=[1,2,1],
    s=>s.reducedMomentPeak.momentKnm=[1,1,0],
    s=>s.reducedForcePeak.nodeId=2,
    s=>s.reducedMomentPeak.forceKn=[1,2],
    s=>s.reducedForcePeak.timeS=.5,
    s=>s.forceDifference.timeS=0,
    s=>s.forceDifference.magnitude=1,
    s=>s.momentDifference.reduced=[0,null,0],
    s=>s.forceDifference.full=s.forceDifference.reduced=[12,0,0],
    s=>s.momentDifference.full=s.momentDifference.reduced=[9,0,0],
    s=>s.forceDifference.timeS=.25,
    s=>s.forceDifference.sensitive=undefined,
  ]) {
    const h=solve();
    edit(h.supportSensitivity[1]);
    assert.throws(()=>checkSupportComparison(h,new Map()),Error,String(edit));
    assert.equal(receipt(h).support_history_error,true,String(edit));
  }
});

test("three kN simultaneous error cannot retain a clean receipt or CSV just because peaks agree",()=>{
  const h=solve(), row=h.supportHistory[0];
  row.forceKn[0]=[10,0,0];
  row.forceKn[1]=[5,0,0];
  h.supportPeaks[0].forceKn=row.forceKn[0];
  const s=h.supportSensitivity[0];
  s.reducedForcePeak.forceKn=row.forceKn[0];
  s.forceDifference={timeS:.75,full:[5,0,0],reduced:[2,0,0],magnitude:3,sensitive:false};
  const csv=()=>supportHistoryCsv(row,"onPipe",{structuralHistory:h},
    {run:"a".repeat(32),revision:"b".repeat(64),condition:"C1",event:"valveClosure",edge:3});
  assert.equal(receipt(h).support_history_error,true);
  assert.doesNotMatch(csv(),/withinThreshold/);
  s.forceDifference.sensitive=true;
  h.supportModeCheck="review";
  assert.equal(receipt(h).support_histories[0].load_mode_check,"review");
  assert.match(csv(),/,review,/);
});

test("exact 5 percent ties, exact absolute floor and zero stay below the strict trigger",()=>{
  for (const [full,delta] of [[5,.25],[1e-6,1e-6],[0,0]]) {
    const h=solve(), s=h.supportSensitivity[1];
    h.supportPeaks[1].forceKn=[full,0,0];
    h.supportMomentPeaks[1].forceKn=[0,0,0];
    s.reducedForcePeak.forceKn=[full-delta,0,0];
    s.reducedMomentPeak.forceKn=[0,0,0];
    s.forceDifference={timeS:.25,full:[full,0,0],reduced:[full-delta,0,0],magnitude:delta,sensitive:false};
    assert.equal(receipt(h).support_histories[0].load_mode_check,"withinThreshold");
  }
});

test("the workbench refuses inconsistent peaks before offering a comparison or a download",async()=>{
  const { PipingEngine }=await import("../src/engine.ts");
  const { readFileSync }=await import("node:fs");
  const { normalizeBundle }=await import("../src/types.ts");
  const engine=new PipingEngine();
  const { network }=normalizeBundle(JSON.parse(readFileSync("../docs/examples/cooling-water-straight.json")));
  const h=solve();
  engine.runCommand=async()=>({structuralHistory:h});
  const run=()=>engine.analyzeSurge(network,{kind:"pumpTrip",edgeId:7},
    {historyNodes:[5],freezeLiquid:false},{timeHistory:true,recordSupportHistory:true});
  delete network.fluid.propertyModel;
  await run();
  h.supportSensitivity[1].forceDifference.reduced=[0,-2,0];
  h.supportSensitivity[1].forceDifference.magnitude=3;
  await assert.rejects(run,/sensitivity at N7/);
  delete h.supportHistory;
  await assert.rejects(run,/sensitivity at N7/);
});

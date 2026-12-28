import { test } from "node:test";
import assert from "node:assert/strict";
import { refineTimeGrid } from "../src/surge-grid.ts";
import { open, download } from "./workbench.mjs";

function grid(n,split) {
  const steps = Math.ceil(.95*n);
  const timesS=Array.from({length:steps+1},(_,i)=>i/n);
  const value=t=>t>.95 ? 100 : t;
  return {
    timeStepS:1/n, durationS:.95, steps, pipes:[{reaches:n+1},{reaches:n-1}], maxWaveSpeedAdjustment:1/n,
    historyTimesS:[0,timesS.at(-1)],history:[{nodeId:5,headM:[1,2]}],
    columnSeparation:split===undefined?undefined:{timeS:split,edgeId:3},
    structuralHistory:{
      timesS, frequenciesHz:[10,12], governingRatio:timesS.map(value),
      maxDisplacementM:timesS.map(t=>value(t)*.001), verified:true, verificationIssues:[], reducedModes:1, reducedPeakRatio:.4,
      probeMotion:[{nodeId:5,point:"node",translationM:timesS.map(t=>[0,-.003*value(t),.004*value(t)])}],
    },
  };
}
test("use each grid's structural peaks through the requested duration, excluding the ceiling sample",async()=>{
  const a=grid(4),calls=[];
  const report=await refineTimeGrid(a,4,async n=>{calls.push(n);return grid(n);},()=>true);
  assert.deepEqual(calls,[8,16]);
  assert.deepEqual(a,grid(4));
  assert.equal(report.reviewOnly,true);
  assert.deepEqual(report.runs.map(g=>g.shortest),[3,7,15]);
  assert.deepEqual(report.runs.map(g=>g.totalReaches),[8,16,32]);
  assert.deepEqual(report.runs.map(g=>g.samples),[4,8,16]);
  assert.deepEqual(report.metrics[0].peaks.map(p=>p.timeS),[.75,.875,.9375]);
  assert.deepEqual(report.metrics[1].peaks.map(p=>p.value),[.75,.875,.9375]);
  assert.equal(report.metrics[2].peaks[2].value,4.6875);
  assert.equal(report.metrics[0].changes[1].relative,1/15);
  assert.equal(report.includingCavities,undefined);
  assert.equal(report.separationMismatch,false);
});
test("clip all series strictly before earliest separation and withhold the long comparison on disagreement",async()=>{
  for (const all of [false,true]) {
    const report=await refineTimeGrid(grid(4,all ? .75 : undefined),4,async n=>grid(n,n === 16 ? .5 : .625),()=>true);
    assert.equal(report.beforeSeparationS,.5);
    assert.deepEqual(report.runs.map(g=>g.samples),[2,4,8]);
    assert.deepEqual(report.metrics[0].peaks.map(p=>p.timeS),[.25,.375,.4375]);
    assert.equal(report.separationMismatch,!all);
    assert.equal(report.includingCavities?.metrics[0].peaks[0].value,all ? .75 : undefined);
  }
  for (const edgeId of [4,undefined]) {
    const result=await refineTimeGrid(grid(4,.75),4,async n=>{
      const data=grid(n,.5);
      data.columnSeparation.edgeId=edgeId;
      return data;
    },()=>true);
    assert.equal(result.separationMismatch,true);
    assert.equal(result.includingCavities,undefined);
  }
  await assert.rejects(refineTimeGrid(grid(4,0),4,async n=>grid(n),()=>true),/Too few/);
});
test("a zero denominator or stopped comparison cannot be mistaken for identical peaks",async()=>{
  const result=await refineTimeGrid(grid(4),4,async n=>{
    const data=grid(n);
    if(n===16) data.structuralHistory.governingRatio.fill(0);
    data.structuralHistory.maxDisplacementM.fill(0);
    return data;
  },()=>true);
  assert.equal(result.metrics[0].changes[1].relative,null);
  assert.equal(result.metrics[1].changes[1].relative,0);
  let calls=0;
  assert.equal(await refineTimeGrid(grid(4),4,async n=>{calls++; return grid(n);},()=>calls===0),undefined);
  assert.equal(calls,1);
});
test("reject duplicate steps, missing samples and incompatible histories before another solve",async()=>{
  for (const [edit,reason] of [
    [()=>grid(4),/did not decrease/],
    [g=>{g.structuralHistory.timesS[3]+=.001;},/Incomplete grid/],
    [g=>{g.durationS=.8;},/duration/],
    [g=>{g.structuralHistory.frequenciesHz[1]=13;},/modes/],
    [g=>{g.structuralHistory.probeMotion[0].point="bendMidpoint";},/locations/],
    [g=>{g.structuralHistory.maxDisplacementM.pop();},/Incomplete/],
    [g=>{g.columnSeparation={timeS:NaN};},/onset/],
    [g=>{g.steps--;},/Incomplete/],
  ]) {
    let calls=0;
    await assert.rejects(refineTimeGrid(grid(4),4,async n=>{calls++;const g=grid(n);return edit(g)??g;},()=>true),reason);
    assert.equal(calls,1);
  }
});
test("Water Hammer compares the captured event on demand and keeps its original timeline",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(35000);
  await p.setViewportSize({width:1290,height:2050});
  await p.locator("#btn-open-surge").evaluate(b=>b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event","valve:11");
  await p.check("#surge-history");
  for (const [name,v] of Object.entries({duration:.2,tc:.05,dlf:0,modes:8,reaches:4,points:100,probes:"10,11,13"}))
    await p.fill("#surge-"+name,String(v));
  await p.click(".surge-form button[type=submit]");
  const area=p.locator(".surge-grid");
  const save=()=>download(p,()=>p.getByRole("button",{name:"Export timeline CSV"}).click());
  const before=await save();
  assert.equal(await area.locator("table").count(),0);
  await area.getByRole("button",{name:"Compare three grids"}).click();
  await p.waitForFunction(()=>document.querySelector(".surge-grid button")?.disabled===false);
  const text=await area.innerText();
  assert.match(text,/Before column separation/);
  assert.match(text,/N13 · bend midpoint/);
  assert.equal(await p.inputValue("#surge-reaches"),"4");
  assert.equal(await save(),before);
  const report=JSON.parse(await download(p,()=>area.getByRole("button",{name:"Export grid JSON"}).click()));
  assert.ok(before.includes(report.original.run));
  assert.equal(report.settings.event.edgeId,11);
  assert.deepEqual(report.runs.map(r=>r.shortest),[4,8,13]);
  assert.deepEqual(report.runs.map(r=>r.totalReaches),[72,155,256]);
  assert.ok(Math.abs(report.beforeSeparationS-.04777294)<1e-8);
  assert.ok(report.metrics.every(m=>m.peaks.every(p=>p.timeS<report.beforeSeparationS)));
  assert.deepEqual(report.includingCavities.samples.map(s=>s.count),[470,1009,1659]);
  assert.equal(report.runs[2].modes,8);
  assert.deepEqual(report.runs.map(r=>r.separationEdge),[12,12,12]);
  assert.deepEqual(report.runs.map(r=>r.collapses),[698,1719,4662]);
  assert.equal(report.includingCavities.metrics.length,5);
  if(process.env.NAV_SHOTS) await area.screenshot({path:process.env.NAV_SHOTS+"/time-grid.png"});
  await area.locator("summary").first().click();
  if(process.env.NAV_SHOTS) await area.locator("details").first().screenshot({path:process.env.NAV_SHOTS+"/grid-full.png"});
  await p.fill("#surge-tc","0.1");
  assert.equal(await area.count(),0);
});

test("use the midpoint clock up to first separation and reject a lost support record",async()=>{
  const run=n=>{
    const g=grid(n,.42),h=g.structuralHistory;
    const timesS=h.timesS.slice(1).map((t,i)=>(t+h.timesS[i])/2);
    const forceKn=timesS.map(t=>[0,-t,0]),momentKnm=timesS.map(t=>[0,0,t-1]);
    h.supportHistory=[{nodeId:5,timesS,forceKn,momentKnm}];
    const peak=i=>({nodeId:5,timeS:timesS.at(i),forceKn:forceKn.at(i),momentKnm:momentKnm.at(i)});
    h.supportPeaks=[peak(-1)];h.supportMomentPeaks=[peak(0)];
    return g;
  };
  const report=await refineTimeGrid(run(4),4,async n=>run(n),()=>true);
  assert.equal(report.metrics.at(-2).peaks[0].timeS,.375);
  assert.equal(report.metrics.at(-1).peaks[0].timeS,.125);
  assert.equal(report.includingCavities.metrics.at(-2).peaks[0].timeS,.875);
  assert.equal(JSON.stringify(report).includes("reactions"),false);
  await assert.rejects(refineTimeGrid(run(4),4,async n=>grid(n,.42),()=>true),/missing/);
});

test("the same missing support on all grids cannot disappear from a comparison",async()=>{
  const original={requested_supports:[5],settings:{options:{historyNodes:[5]},stress:{
    recordSupportHistory:true,recordProbeMotion:true}}};
  let called=false;
  await assert.rejects(refineTimeGrid(grid(4),4,async n=>{called=true;return grid(n);},()=>true,original),
    /Missing requested support history at N5/);
  assert.equal(called,false);
});

test("missing motion keeps hydraulic and network metrics and the reason at every grid",async()=>{
  const request={requested_supports:[],settings:{options:{historyNodes:[5]},stress:{recordProbeMotion:true}}};
  const lost={nodeId:5,quantity:"probeMotion",reason:"stationUnavailable"};
  function withoutMotion(n){
    const d=grid(n);
    delete d.structuralHistory.probeMotion;
    d.structuralHistory.recordingOmissions=[lost];
    return d;
  }
  const report=await refineTimeGrid(withoutMotion(4),4,async n=>withoutMotion(n),()=>true,request);
  for(const r of report.runs) {
    assert.deepEqual(r.missingMotionNodes,[5]);
    assert.deepEqual(r.recordingOmissions,[lost]);
  }
  assert.deepEqual(report.metrics.map(m=>m.label),["Stress ratio","Network motion"]);
});

test("each time grid keeps its own modal diagnostics",async()=>{
  const solve=n=>{
    const result=grid(n);
    if(n!==4) result.structuralHistory.meshRefinement={limitedEdgeIds:[],targetHz:n+12,highestHz:12};
    if(n!==4) result.structuralHistory.modalDiagnostics={
      nullModeCount:n===8?1:0,finiteSpectrumReported:n===16,solver:[]};
    return result;
  };
  const report=await refineTimeGrid(solve(4),4,async n=>solve(n),()=>true);
  assert.deepEqual(report.runs.map(r=>r.meshRefinement?.targetHz),[undefined,20,28]);
  assert.deepEqual(report.runs.map(r=>r.modalDiagnostics),[null,
    {nullModeCount:1,finiteSpectrumReported:false,solver:[]},
    {nullModeCount:0,finiteSpectrumReported:true,solver:[]}]);
});

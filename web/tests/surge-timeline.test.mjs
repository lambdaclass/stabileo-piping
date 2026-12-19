import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import init, { execute_command_json } from "../src/wasm/piping_wasm.js";
import { nearestStep, plotIndices, surgeTimeline, timelineCsv } from "../src/surge-timeline.ts";

const hydro = {
  historyTimesS:[0,2,4,5],
  history:[{nodeId:1,headM:[10,0,20,30]},{nodeId:2,headM:[10,-1,5,6]}],
};
const structure = {
  timesS:[0,1,2,3,4,5],
  maxDisplacementM:[0,0.007,0.002,0,0,0],
  governingRatio:[0.1,0.3,0.4,1.3,0.1,0.1],
};

test("time labels and missing probe readings survive structural peaks and the shorter final interval",()=>{
  const model=surgeTimeline(hydro,structure);
  assert.deepEqual(model.probeSteps,[0,2,4,5]);
  assert.deepEqual([...model.probeIndex],[0,-1,1,-1,2,3]);
  const rows=timelineCsv(model,0,false,"spanMeshLimit").trim().split("\r\n");
  assert.equal(rows.length,7);
  assert.equal(rows[2],"1,1,,false,0.007,0.3,false,spanMeshLimit");
  assert.equal(rows[3],"2,1,0,true,0.002,0.4,false,spanMeshLimit");
  assert.equal(rows[4],"3,1,,false,0,1.3,false,spanMeshLimit");
  assert.equal(rows[6],"5,1,30,true,0,0.1,false,spanMeshLimit");
  assert.equal(nearestStep(hydro.historyTimesS,3),1);
  assert.equal(nearestStep(hydro.historyTimesS,4.7),3);
  assert.equal(nearestStep(hydro.historyTimesS,-3),0);
  assert.equal(nearestStep(hydro.historyTimesS,15),3);
});

test("reject mismatched time grids, duplicates, partial or nonfinite arrays",()=>{
  for(const historyTimesS of [[0,1.001,4,5],[0,2,2,5],[0,2,5,4],[0,1,2,4],[0,NaN,4,5]]) {
    assert.equal(surgeTimeline({...hydro,historyTimesS},structure),undefined);
  }
  for(const history of [[],[...hydro.history,hydro.history[0]],[{nodeId:4,headM:[1,2]}],[{nodeId:4,headM:[1,2,3,Infinity]}]]) {
    assert.equal(surgeTimeline({...hydro,history},structure),undefined);
  }
  assert.equal(surgeTimeline(hydro,{...structure,maxDisplacementM:[0]}),undefined);
  assert.equal(surgeTimeline(hydro,{...structure,governingRatio:[0,0,0,0,NaN,0]}),undefined);
});

test("motion joins by node on a nonuniform grid, even between heads, with no invented missing probe",()=>{
  const clock = {...structure,timesS:[0,0.3,2,3.9,4,5]};
  const motion = {nodeId:2,point:"bendMidpoint",translationM:clock.timesS.map(()=>[0,0,0])};
  motion.translationM[1] = [0.003,-0.004,0];
  const model = surgeTimeline(hydro,{...clock,probeMotion:[motion]});
  assert.equal(model.probes[0].motion,undefined);
  assert.equal(model.probes[1].motion,motion);
  assert.equal(timelineCsv(model,0,true,""),timelineCsv(surgeTimeline(hydro,clock),0,true,""));
  const csv = timelineCsv(model,1,true,"").split("\r\n");
  assert.match(csv[0],/probe_point,probe_ux_m,probe_uy_m,probe_uz_m,probe_displacement_m$/);
  assert.equal(csv[2],"0.3,2,,false,0.007,0.3,true,,bendMidpoint,0.003,-0.004,0,0.005");
  const malformed = [[0,0],[0,0,0,0],[0,null,0],[0,NaN,0],[0,0,1e308]];
  for (const probeMotion of [null,[null],[motion,motion],[{...motion,nodeId:3}],[{...motion,point:"corner"}],
    [{...motion,translationM:motion.translationM.slice(1)}],
    ...malformed.map(v=>[{...motion,translationM:clock.timesS.map(()=>v)}])]) {
    assert.equal(surgeTimeline(hydro,{...clock,probeMotion}),undefined);
  }
});

test("display thinning keeps the first and last sample and both signs of a one-step excursion",()=>{
  const times=Array.from({length:8001},(_,i)=>i/1000);
  const values=times.map(()=>1);
  values[331]=5;
  values[332]=-9;
  const indices=plotIndices(times,values,undefined,15);
  assert.deepEqual([indices[0],indices.at(-1)],[0,8000]);
  assert.ok(indices.length <= 32);
  assert.ok(indices.includes(331) && indices.includes(332));
  assert.deepEqual(indices,[...new Set(indices)].sort((a,b)=>a-b));
});

test("real WASM valve closure joins saved head probes without dropping structural steps or inventing readings",async()=>{
  await init({module_or_path:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
  const solve = req => {
    const envelope=JSON.parse(execute_command_json(JSON.stringify(req)));
    assert.equal(envelope.status,"ok",envelope.message);
    return envelope.data;
  };
  const network=solve({command:"loadExample",name:"pump-to-vessel"});
  const request={command:"analyzeSurge",network,event:{kind:"valveClosure",edgeId:11,closureTimeS:0.05},
    options:{durationS:0.05,minReaches:2},stress:{timeHistory:true,modes:20,dynamicLoadFactor:0,recordProbeMotion:true}};
  const defaults=solve(request);
  assert.deepEqual(defaults.structuralHistory.probeMotion.map(p=>p.nodeId),[10,11]);
  const repeated=solve({...request,options:{...request.options,historyNodes:[11,10,11]}});
  assert.deepEqual(repeated.history.map(p=>p.nodeId),[11,10,11]);
  assert.deepEqual(repeated.structuralHistory,defaults.structuralHistory);
  const rejected=JSON.parse(execute_command_json(JSON.stringify({...request,stress:{recordProbeMotion:true}})));
  assert.equal(rejected.status,"error");
  assert.match(rejected.message,/requires structural time history/);
  const run=(maxHistoryPoints,extra={recordProbeMotion:true})=>solve({command:"analyzeSurge",network,
    event:{kind:"valveClosure",edgeId:11,closureTimeS:0.05},
    options:{durationS:0.2,minReaches:16,maxHistoryPoints,historyNodes:[10,11,2,1]},
    stress:{timeHistory:true,modes:20,dynamicLoadFactor:0,...extra}});
  const dense=run(10000), sparse=run(20);
  const {probeMotion,...globalHistory} = sparse.structuralHistory;
  assert.deepEqual(globalHistory,run(20,{}).structuralHistory);
  assert.equal(probeMotion.find(p=>p.nodeId===2).point,"bendMidpoint");
  assert.ok(probeMotion.find(p=>p.nodeId===1).translationM.every(v=>v.every(x=>x===0)));
  for (const p of probeMotion) {
    assert.equal(p.translationM.length,globalHistory.timesS.length);
    assert.ok(p.translationM.every((v,i)=>Math.hypot(...v)<=globalHistory.maxDisplacementM[i]+1e-12));
  }
  assert.deepEqual(dense.structuralHistory,sparse.structuralHistory);
  assert.deepEqual(dense.historyTimesS,dense.structuralHistory.timesS);
  const index=surgeTimeline(sparse,sparse.structuralHistory);
  assert.ok(index.probes.every(p=>p.motion.nodeId===p.nodeId));
  assert.ok(index.probeSteps.length < index.times.length);
  for(const [j,i] of index.probeSteps.entries()){
    assert.equal(dense.historyTimesS[i],sparse.historyTimesS[j]);
    assert.equal(dense.history[1].headM[i],sparse.history[1].headM[j]);
  }
  const csv=timelineCsv(index,1,true,"").trim().split("\r\n").slice(1);
  assert.equal(csv.length,dense.historyTimesS.length);
  assert.equal(csv.filter(line=>line.split(",")[2]!=="").length,sparse.historyTimesS.length);
});

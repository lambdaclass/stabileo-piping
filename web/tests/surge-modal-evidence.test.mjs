import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {initSync,execute_command_json} from "../src/wasm/piping_wasm.js";
import {compareModalRuns} from "../src/surge-refinement.ts";
import {refineTimeGrid} from "../src/surge-grid.ts";
import {supportChecks,supportRecords} from "../src/surge-support.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function command(payload){
  const reply=JSON.parse(execute_command_json(JSON.stringify(payload)));
  assert.equal(reply.status,"ok",reply.message);
  return reply.data;
}
const network=command({command:"loadExample",name:"pump-to-vessel"});
const event={kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1,speedRpm:1480}};
const historyNodes=[5,7,13];
const solve=(modes,minReaches=4)=>command({
  command:"analyzeSurge",network,event,
  options:{durationS:.2,minReaches,historyNodes,maxHistoryPoints:100,demandModel:"orifice",fluidBulkModulusPa:2190000000},
  stress:{timeHistory:true,recordSupportHistory:true,recordProbeMotion:true,modes,damping:.03,dynamicLoadFactor:0,dampers:[]}
});
const one=solve(1),two=solve(2);

test("a positive hydraulic check does not fill in a missing modal stress comparison",()=>{
  const h=one.structuralHistory;
  assert.equal(one.pass,true);
  assert.equal(h.reducedModes,0);
  assert.equal(h.reducedPeakRatio,null);
  assert.equal(h.supportModeCheck,"notCompared");
  assert.deepEqual(supportRecords(one,h,[5,7]).support_histories.map(row=>row.node_id),[5,7]);
  assert.ok(h.edgePeaks.length && h.edgePeaks.every(p=>p.ratio<1));
  assert.equal(h.verified,false);
  assert.deepEqual(h.verificationIssues,["modeNotCompared"]);
  assert.equal(supportChecks(one,h).stressVerified,false);
  assert.ok(h.edgePeaks.every(p=>p.passed===false));
});

test("same event with a smaller comparison basis keeps its independent positive stress result",()=>{
  const h=two.structuralHistory;
  assert.equal(h.reducedModes,1);
  assert.ok(Number.isFinite(h.reducedPeakRatio));
  assert.equal(h.verified,true);
  assert.equal(h.supportModeCheck,"review");
  assert.ok(h.edgePeaks.every(p=>p.passed));
});

test("doubling modes keeps a missing first basis visible",()=>{
  const chart=compareModalRuns(one,two);
  assert.equal(chart.runs[1].issues,"");
  assert.equal(chart.runs[0].issues,"modeNotCompared");
});

test("refining the time step cannot replace a missing modal comparison",async()=>{
  const report=await refineTimeGrid(one,4,n=>Promise.resolve(solve(1,n)),()=>true);
  assert.equal(report.runs.length,3);
  assert.ok(report.runs.every(g=>g.modes===1 && g.supports==="notCompared"));
  assert.ok(report.runs.every(g=>g.issues==="modeNotCompared"));
});


test("an older engine cannot restore verification without the smaller run",()=>{
  const stale=structuredClone(one);
  Object.assign(stale.structuralHistory,{verified:true,verificationIssues:[]});
  assert.equal(supportChecks(stale,stale.structuralHistory).stressVerified,false);
  assert.equal(compareModalRuns(stale,two).runs[0].issues,"unverified");
});

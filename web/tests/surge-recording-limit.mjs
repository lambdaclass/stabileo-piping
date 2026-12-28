// Opt-in release WASM integration check. The command accepts more probes
// than the workbench form. Keep this larger fixture out of routine UI runs.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { captureSurgeSettings, resolveSurgeRun } from "../src/surge-trace.ts";
import { supportRecords } from "../src/surge-support.ts";
import { surgeTimeline } from "../src/surge-timeline.ts";

initSync({module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function solve(request) {
  const out=JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(out.status,"ok",out.message);
  return out.data;
}
const network=solve({command:"loadExample",name:"pump-to-vessel"});
const ids=network.nodes.map(n=>n.id);
const supports=network.nodes.filter(n=>n.support.kind!=="free").map(n=>n.id);
assert.equal(ids.length,17);
assert.equal(supports.length,11);
const event={kind:"valveClosure",edgeId:11,closureTimeS:.05};
const options={durationS:.1,historyNodes:ids,maxHistoryPoints:5};
const stress={timeHistory:true,modes:8,dynamicLoadFactor:0,
  recordProbeMotion:true,recordSupportHistory:true,dampers:[]};
const request={command:"analyzeSurge",network,event,options,stress};
const dt=solve(request).timeStepS;
const limit=Math.floor(250000/ids.length);

for(const steps of [limit-1,limit,limit+1]){
  options.durationS=(steps-.5)*dt;
  const submitted=captureSurgeSettings(event,options,stress,supports);
  const result=solve(request);
  assert.equal(result.steps,steps);
  const h=result.structuralHistory;
  const {recordingOmissions:omitted}=resolveSurgeRun(submitted,result).resolved;
  const count=(quantity,reason)=>omitted.filter(o=>o.quantity===quantity && o.reason===reason).length;
  const timeline=surgeTimeline(result,h);
  assert.equal(timeline.probes.length,ids.length);
  assert.equal(timeline.probes.filter(p=>p.motion).length,steps<limit ? ids.length:0);
  assert.equal(count("probeMotion","sampleLimit"),steps<limit ? 0:ids.length);
  assert.equal(count("supportHistory","sampleLimit"),steps<=limit ? 0:ids.length);
  assert.equal(count("supportHistory","noReaction"),steps<=limit ? ids.length-supports.length:0);
  assert.equal(h.supportPeaks.length,supports.length);
  const rows=supportRecords(result,h,supports);
  assert.equal(rows.support_history_error,steps>limit ? true:undefined);
  assert.equal(rows.support_histories.length,steps>limit ? 0:supports.length);
  if(steps>limit){
    // A cap applies to all nodes on that clock, never just some.
    const [first]=omitted.filter(o=>o.quantity==="supportHistory");
    h.recordingOmissions=h.recordingOmissions.filter(o=>o.nodeId!==first.nodeId||o.quantity!==first.quantity);
    h.supportHistory=[{nodeId:first.nodeId}];
    assert.throws(()=>resolveSurgeRun(submitted,result),/recording omissions/);
  }
  console.log({steps, motion:timeline.probes.filter(p=>p.motion).length,
    histories:rows.support_histories.length, peaks:h.supportPeaks.length, omissions:omitted.length});
}

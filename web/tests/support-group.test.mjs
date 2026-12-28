import { test } from "node:test";
import assert from "node:assert/strict";
import { groupSource } from "../src/support-group.ts";
import { sha256Hex } from "../src/offline/snapshot.ts";

function input(change=()=>{}) {
  const nodes = [1,2,3].map(id=>({id,position:[id-1,0,0],support:{kind:"anchor"}}));
  // Forces on pipe. The first two cancel at t=0.5, leaving a pure couple.
  const rows = [[4,0],[-4,6],[0,-1]].map((v,i)=>({
    nodeId:i+1,timesS:[.5,1.5],forceKn:v.map(y=>[0,y,0]),momentKnm:[[0,0,0],[0,0,i+1]],
  }));
  function peak(r,i) {
    return {nodeId:r.nodeId,timeS:r.timesS[i],forceKn:r.forceKn[i],momentKnm:r.momentKnm[i]};
  }
  const h = {supportHistory:rows,timesS:[0,1,2],governingRatio:[0,.4,.6],frequenciesHz:[1],reducedModes:0,
    supportPeaks:rows.map((r,i)=>peak(r,i?1:0)),supportMomentPeaks:rows.map(r=>peak(r,1)),
    supportSensitivity:[],supportModeCheck:"notCompared",verified:false,verificationIssues:["check"]};
  const model={conditions:[{id:"HOT"}],nodes};
  change(h,model);
  const snapshot=JSON.stringify(model);
  const trace={condition:"HOT",revision:sha256Hex(new TextEncoder().encode(snapshot))};
  return [{structuralHistory:h,history:rows.map(({nodeId})=>({nodeId}))},trace,snapshot];
}

test("equal and opposite reactions make a couple, with the same direction at every datum",()=>{
  const {review}=groupSource(...input());
  const {report:r}=review([2,1],[0,0,0]);
  assert.deepEqual(r.samples,[[.5,0,0,0,0,0,4],[1.5,0,-6,0,0,0,-9]]);
  assert.deepEqual(r.supports.map(s=>s.node_id),[1,2]);
  assert.equal(r.peaks[0].value,6); // Never 4 + 6 from separate times.
  assert.equal(r.peaks[7].value,-9);
  assert.equal(r.peaks[2].timeS,.5);
  assert.equal(r.checks.modeCheck,"notCompared");
  assert.equal(r.checks.stressVerified,false);
  assert.deepEqual(r.checks.stressIssues,["check"]);
  const shifted=review([1,2],[1,0,2]).report;
  assert.deepEqual(shifted.samples[0],r.samples[0]);
  assert.deepEqual(shifted.samples[1],[1.5,0,-6,0,-12,0,-3]);
  const all=review([3,2,1],[0,0,0]).report;
  assert.deepEqual(all.samples[1],[1.5,0,-5,0,0,0,-10]);
});

test("reject missing, stale, malformed and duplicate records or an ambiguous origin",()=>{
  const [data,trace,snapshot]=input();
  assert.throws(()=>groupSource(data,trace,snapshot+" "),/network/);
  assert.throws(()=>groupSource(data,{...trace,condition:"COLD"},snapshot),/condition/);
  for (const mutate of [
    h=>h.supportHistory[1].timesS[0]=.51,
    h=>h.supportHistory[2].nodeId=1,
    h=>h.supportPeaks.pop(),
    h=>h.governingRatio.pop(),
    (_,m)=>m.nodes[1].position.pop(),
    (_,m)=>m.nodes[2].support.kind="free",
    (_,m)=>m.nodes.push(m.nodes[0]),
  ]) assert.throws(()=>groupSource(...input(mutate)));
  const {review}=groupSource(data,trace,snapshot);
  for(const ids of [[1],[1,1],[0,1],[1,2,2]]) assert.throws(()=>review(ids,[0,0,0]));
  for(const v of [[1,0],[NaN,2,3],[1,2,Infinity],[Number.MAX_VALUE,0,0]])
    assert.throws(()=>review([2,3],v));
});

test("dynamic snubbers can produce reactions at statically free nodes",()=>{
  const source=direction=>groupSource(...input((_,model)=>{
    model.nodes[1].support.kind="free";
    model.stressData={snubbers:{2:[{direction}]}};
  }));
  assert.equal(source([0,0,1]).review([1,2],[0,0,0]).report.peaks[1].value,9);
  assert.throws(()=>source([0,0,0]),/restraint/);
});

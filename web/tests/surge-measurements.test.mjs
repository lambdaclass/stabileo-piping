import assert from "node:assert/strict";
import test from "node:test";
import { surgeTimeline } from "../src/surge-timeline.ts";
import { fieldContract, readOverlay } from "../src/surge-measurements.ts";

const trace = {run:"b".repeat(32), revision:"f".repeat(64)};
const model = surgeTimeline({historyTimesS:[0,2],history:[{nodeId:2,headM:[5,4]},{nodeId:3,headM:[8,7]}]},
  {timesS:[0,1,2], maxDisplacementM:[0,1,2], governingRatio:[0,0.3,0.2],
    probeMotion:[{nodeId:2,point:"bendMidpoint",translationM:[[0,0,0],[0,-1,0],[0,2,0]]}]});
const data = {format:"piping-measurements/v1",probe_node_id:2,probe_point:"bendMidpoint",channel:"probe_uy_m",
  synthetic:true,run_id:trace.run,network_sha256:trace.revision,samples:[[1,-3,-1],[2,4,2]]};
const load = (changes = {}) => readOverlay({...data,...changes},model,0,trace);

test("head is at the hydraulic node even at a bend, with only two saved instants", () => {
  const head = fieldContract(model,0,trace,"head_m",2,false);
  assert.equal(head.reference,"totalHeadModelDatum");
  assert.equal(head.probe_point,"node");
  assert.equal(head.source,"field");
  assert.throws(()=>fieldContract(model,0,trace,"head_m",3,true));
  assert.throws(()=>fieldContract(model,1,trace,"probe_ux_m",2,true));
  const pair = {channel:"head_m",probe_point:"node",samples:[[0,5,5],[2,3,4]]};
  assert.deepEqual(load(pair).steps,[0,2]);
  assert.throws(()=>load({...pair,samples:[[0,5,5],[1,3,4]]}),/No hydraulic head/);
});

test("signed residuals keep the first extreme and coverage uses the selected channel", () => {
  assert.deepEqual(load(),{synthetic:true,axis:2,steps:[1,2],values:[-3,4],residuals:[-2,2],
    mean:0,rms:2,worst:0,available:3});
  const contract = fieldContract(model,0,trace,"probe_uy_m",3,true);
  assert.equal(contract.probe_point,"bendMidpoint");
  assert.equal(contract.reference,"plantAxesFromSolveStart");
  assert.equal(contract.source,"synthetic");
});

test("fail closed on another solve, location, channel, time, prediction or invalid pair", () => {
  for (const change of [{format:"other"}, {run_id:"old"}, {network_sha256:"another"},
    {probe_node_id:3}, {probe_point:"node"}, {channel:"network_governing_ratio"},
    {channel:"probe_ux_m"}, {synthetic:0}, {samples:[]}, {samples:[[1,3,-1]]},
    {samples:[[1,3,-1],[1,4,-1]]}, {samples:[[0,1,0],[1+Number.EPSILON,1,-1]]},
    {samples:[[0,1,0],[2,"4",2]]}, {samples:[[1,0,1],[2,2,2]]},
    {samples:[[1,1e308,-1],[2,2,2]]}, {samples:[[1,2,-1],[2,2,2,2]]}])
    assert.throws(()=>load(change),undefined,JSON.stringify(change));
});

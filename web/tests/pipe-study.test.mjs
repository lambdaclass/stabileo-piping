import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resizePipes, sectionReview, reactionChange, summarizeSize } from '../src/pipe-study.ts';
import { initSync, pipe_metal_area_m2 as area } from '../src/wasm/piping_wasm.js';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url))});
const net = {
  edges: [
    {id:1,from:1,to:2,kind:{kind:'pipe', dn:150, schedule:'40',bendRadiusM:0.2}},
    {id:2,from:2,to:3,kind:{kind:'pipe', dn:100, schedule:'80'}},
    {id:3,from:3,to:4,kind:{kind:'pump',dn:100,schedule:'40'}},
  ],
  conditions: [{id:'HOT'}, {id:'COLD'}], nodes:[{id:1},{id:2},{id:3},{id:4}],
};
test('mixed selection preserves individual diameters, source data and equipment', () => {
  const before = structuredClone(net);
  const study = resizePipes(net,[1,2],{schedule:'80'},area);
  assert.deepEqual(study.changed,[1]);
  assert.deepEqual(study.network.edges.map(e => e.kind.dn),[150,100,100]);
  assert.deepEqual(study.network.edges[2],before.edges[2]);
  const larger = resizePipes(net,[1,2],{dn:200,schedule:'40'},area);
  assert.deepEqual(larger.review,['E1 bend radius retained','N3 connects to pump E3']);
  assert.deepEqual(net,before);
});
test('rejects a partial edit, invalid section, duplicate, equipment or locked run', () => {
  for (const ids of [[], [1,1], [1,3], [1,9]]) assert.throws(()=>resizePipes(net,ids,{schedule:'80'},area));
  assert.throws(()=>resizePipes(net,[1,2],{schedule:'bogus'},area),/exact catalogue/);
  const locked = {...net,stressData:{sections:{2:{rigidMassKg:0}}}};
  assert.throws(()=>resizePipes(locked,[1,2],{schedule:'80'},area),/Remove E2/);
  assert.equal(sectionReview(locked,2,area).delta,undefined);
});
test('section audit compares recorded gross area only with an exact catalogue entry', () => {
  const section = {odM:0.1683,wallM:0.00711,corrosionAllowanceM:0};
  const recorded = {...net,stressData:{sections:{1:section},corrosionAllowanceM:0.001}};
  const check = sectionReview(recorded,1,area);
  assert.ok(Math.abs(check.delta) < 1e-9);
  assert.equal(check.corrosion,0);
  assert.equal(sectionReview(recorded,1,()=>undefined).delta,undefined);
  section.wallM = 0.09;
  assert.equal(sectionReview(recorded,1,area).delta,undefined);
});
const bundle = value => ({network:net, evaluation:{
  feasible:true,designVerdict:'pass',issues:[],estimatedCostUsd:305,maxVelocityMS:1,
  hydraulics:{converged:true},stress:{converged:true,pass:true,unverifiedSifNodes:[],maxRatio:0.6,
    conditionReactions:['HOT','COLD'].map((conditionId,i)=>({conditionId,reactions:[
      {nodeId:2,opeForceKn:[0,i ? value : 20,0],opeMomentKnm:[0,0,i ? 0 : value]},
    ]})),
  },
}});
test('vector reversal is visible, force and moment use their own conditions, and missing cases never become zero', () => {
  const base = bundle(-7), draft = bundle(7);
  assert.deepEqual(reactionChange(base,draft,'force'),{condition:'COLD', item:'N2', change:14});
  assert.deepEqual(reactionChange(base,draft,'moment'),{condition:'HOT', item:'N2', change:14});
  draft.evaluation.stress.conditionReactions.pop();
  const row = summarizeSize(draft,base);
  assert.equal(row.force,undefined);
  assert.match(row.review.join(' '), /COLD/);
});
test('no passing result with unverified SIF, failed checks or nonconvergence', () => {
  const b = bundle(0);
  assert.equal(summarizeSize(b).status,'pass');
  b.evaluation.stress.unverifiedSifNodes=[2];
  assert.equal(summarizeSize(b).status,'incomplete');
  b.evaluation.designVerdict='fail';
  assert.equal(summarizeSize(b).status,'fail');
  b.evaluation.stress.converged=false;
  assert.equal(summarizeSize(b).status,'unavailable');
  assert.equal(summarizeSize(b).ratio,undefined);
});

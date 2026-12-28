import test from "node:test";
import assert from "node:assert/strict";
import {receiverClock} from "../src/receiver-clock.ts";

const row={nodeId:1,timesS:[.125,.375,.625,.875],
  forceKn:[[4,0,0],[-4,3,0],[0,0,0],[0,0,0]],
  momentKnm:[[0,0,0],[0,0,0],[0,-4,0],[0,0,3]]};
test("a matched count can miss the original peak, twice as many steps resolve this uniform clock",()=>{
  const coarse=receiverClock(row,1,4);
  const [f,m,x]=coarse.metrics;
  assert.deepEqual(f.source,{timeS:.375,value:5,components:[4,-3,0,0,0,0]});
  assert.deepEqual(f.receiver,{timeS:.5,value:2.5,components:[2,-1.5,0,0,2,0]});
  assert.equal(f.lossPercent,50);
  assert.equal(m.receiver.timeS,1); // final value held, not extrapolated or zeroed
  assert.equal(m.receiver.value,3);
  assert.equal(m.lossPercent,25);
  assert.equal(x.source.value,-4); // first absolute maximum
  assert.equal(x.receiver.value,2);
  assert.equal(x.oppositePeakSign,true);
  assert.equal(f.oppositePeakSign,false);
  assert.equal(coarse.metrics[4].lossPercent,null);
  const fine=receiverClock(row,1,8);
  for(const metric of fine.metrics) {
    assert.deepEqual(metric.receiver.components,metric.source.value===0?[0,0,0,0,0,0]:metric.source.components);
    assert.equal(metric.lossPercent,metric.source.value===0?null:0);
  }
});

test("an irregular clock ramps from rest, blends signed vectors and retains the last midpoint",()=>{
  const result=receiverClock({...row,timesS:[.25,.5625,.75,.9375]},1,8);
  const x=result.metrics[2];
  assert.equal(x.receiver.value,-4);
  const shift={...row,timesS:[.25,.5625,.75,.9375],forceKn:[[8,0,0],[-4,3,0],[0,0,0],[0,0,0]]};
  const [f]=receiverClock(shift,1,5).metrics;
  assert.equal(f.receiver.timeS,.2);
  assert.deepEqual(f.receiver.components,[-6.4,0,0,0,0,0]);
  assert.ok(Math.abs(f.lossPercent-20)<1e-10);
  assert.deepEqual(receiverClock(row,1,1).metrics[1].receiver.components,[0,0,0,0,0,-3]);
});

test("the clock rejects fractional counts, a truncated end and out-of-order records",()=>{
  for(const k of [0,-1,.1,Infinity,NaN,200001]) assert.throws(()=>receiverClock(row,1,k));
  for(const d of [0,.875,NaN,Infinity]) assert.throws(()=>receiverClock(row,d,2));
  for(const timesS of [[0,.3,.5,.7],[.2,.2,.3,.9],[.3,.1,.4,.5],[NaN,.1,.2,.3],[]])
    assert.throws(()=>receiverClock({...row,timesS},1,2));
});

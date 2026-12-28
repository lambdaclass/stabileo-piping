import assert from "node:assert/strict";
import { test } from "node:test";
import { supportRecords } from "../src/surge-support.ts";

function solve() {
  const row={nodeId:5,timesS:[.25,.75,2],forceKn:[[3,-4,0],[0,1,0],[0,-2,0]],
    momentKnm:[[0,0,1],[0,-1,0],[2,-2,-3]]};
  const peak=(nodeId,i)=>({nodeId,timeS:row.timesS[i],forceKn:[...row.forceKn[i]],momentKnm:[...row.momentKnm[i]]});
  const delta=v=>({timeS:.75,full:[...v],reduced:[...v],magnitude:0,sensitive:false});
  // Only N5 was recorded. The modal verdict also covers N7.
  const supports=[5,7];
  return {timesS:[0,.5,1,3],supportHistory:[row],governingRatio:[0,.5,.7,.8],
    supportPeaks:supports.map(n=>peak(n,0)),supportMomentPeaks:supports.map(n=>peak(n,2)),
    frequenciesHz:[5,12],reducedModes:1,supportModeCheck:"withinThreshold",
    supportSensitivity:supports.map(nodeId=>({nodeId,forceSensitive:false,momentSensitive:false,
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
  h.supportSensitivity[1].momentSensitive=true;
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

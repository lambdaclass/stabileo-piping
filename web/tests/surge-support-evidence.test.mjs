import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,execute_command_json} from "../src/wasm/piping_wasm.js";
import {supportRecords,supportHistories,checkSupportComparison,supportHistoryCsv} from "../src/surge-support.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function command(payload) {
  const result=JSON.parse(execute_command_json(JSON.stringify(payload)));
  assert.equal(result.status,"ok",result.message);
  return result.data;
}

test("a reported worst difference must cover the simultaneous full and reduced peaks",()=>{
  const network=command({command:"loadExample",name:"pump-to-vessel"});
  const data=command({command:"analyzeSurge",network,
    event:{kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1,speedRpm:1480}},
    options:{durationS:.2,minReaches:4,historyNodes:[5,7,17],maxHistoryPoints:100},
    stress:{timeHistory:true,recordSupportHistory:true,recordProbeMotion:true,modes:2,damping:.03,dynamicLoadFactor:0}
  });
  const h=data.structuralHistory;
  const histories=supportHistories(h,[5,7,17]);
  checkSupportComparison(h,histories);
  assert.equal(supportRecords(data,h,[5,7,17]).support_histories.length,3);
  const full=h.supportMomentPeaks.find(row=>row.nodeId===17);
  const s=h.supportSensitivity.find(row=>row.nodeId===17);
  const reduced=s.reducedMomentPeak;
  assert.equal(full.timeS,reduced.timeS);
  const observed=Math.hypot(...full.momentKnm.map((x,i)=>x-reduced.momentKnm[i]));
  assert.ok(observed>Math.max(.05*Math.hypot(...full.momentKnm),1e-6));
  assert.equal(s.momentSensitive,false);
  assert.equal(s.momentDifference.sensitive,true);
  // Corrupt just this comparison. Its selected full sample still matches the history.
  const d=s.momentDifference;
  const altered=d.full.slice();
  altered[0]+=.001;
  Object.assign(d,{reduced:altered,magnitude:Math.abs(altered[0]-d.full[0]),sensitive:false});
  // The peaks alone contradict the claimed maximum, even without the series.
  for (const available of [new Map(),histories]) assert.throws(()=>checkSupportComparison(h,available),/N17/);
  assert.equal(supportRecords(data,h,[5,7,17]).support_history_error,true);
});

const v=x=>[x,0,0];
function sample() {
  const nodeId=5,timesS=[.25,.75,1.5,2.5];
  const row={nodeId,timesS,forceKn:[10,2,9.375,6].map(v),momentKnm:[1,10,5,9.75].map(v)};
  const peak=(i,f,m)=>({nodeId,timeS:timesS[i],forceKn:v(f),momentKnm:v(m)});
  // 5% is a strict tie. Full force and moment peak at different times, and
  // neither reduced peak coincides with either full peak.
  const delta=i=>({timeS:timesS[i],full:v(10),reduced:v(9.5),magnitude:.5,sensitive:false});
  const s={nodeId,forceSensitive:false,momentSensitive:false,
    reducedForcePeak:peak(2,9.875,5),reducedMomentPeak:peak(3,5.5,9.875),
    forceDifference:delta(0),momentDifference:delta(1)};
  const h={timesS:[0,.5,1,2,3],governingRatio:[0,.2,.3,.4,.5],frequenciesHz:[1,2],reducedModes:1,
    supportPeaks:[peak(0,10,1)],supportMomentPeaks:[peak(1,2,10)],
    supportModeCheck:"withinThreshold",supportHistory:[row],supportSensitivity:[s]};
  const data={history:[{nodeId}],structuralHistory:h};
  const check=()=>checkSupportComparison(h,supportHistories(h,[nodeId]));
  const csv=()=>supportHistoryCsv(row,"onPipe",data,{run:"a".repeat(32),revision:"b".repeat(64),
    condition:"C1",event:"valveClosure",edge:1});
  return {h,s,check,csv,receipt:()=>supportRecords(data,h,[nodeId])};
}

test("compare both companions at each reduced peak against the selected history, never a guessed sample",()=>{
  for (const change of [s=>s.reducedForcePeak.momentKnm=v(-5),s=>s.reducedMomentPeak.forceKn=v(-5.5)]) {
    const {h,s,check,csv,receipt}=sample();
    check();
    assert.match(csv(),/,withinThreshold,/);
    assert.equal(receipt().support_histories.length,1);
    change(s);
    checkSupportComparison(h,new Map());
    assert.throws(check,/N5/);
    assert.match(csv(),/,unknown,/);
    assert.deepEqual(receipt(),{support_histories:[],support_history_error:true});
  }
});

test("reject an incompatible companion at the declared difference time without a recorded history",()=>{
  for(const replacement of [
    {timeS:.75,full:v(-2),reduced:v(-2.5)},
    {timeS:2.5,full:v(-6),reduced:v(-5.5)}
  ]) {
    const {h,s}=sample();
    Object.assign(s.forceDifference,replacement);
    assert.throws(()=>checkSupportComparison(h,new Map()),/N5/);
  }
});

test("retain the earliest known maximum, including ties with a different sign or a different peak",()=>{
  const {s,check}=sample();
  check();
  // The earlier signed change is -0.5 at 1.5, equal in magnitude to +0.5 at 2.5.
  Object.assign(s.forceDifference,{timeS:2.5,full:v(6),reduced:v(5.5)});
  assert.throws(check,/N5/);
  const other=sample();
  other.s.reducedForcePeak.momentKnm=v(-9.875);
  assert.throws(()=>checkSupportComparison(other.h,new Map()),/N5/);
});

test("an identically zero difference belongs at the first midpoint",()=>{
  const {h,s,check}=sample();
  s.reducedForcePeak=structuredClone(h.supportPeaks[0]);
  s.reducedMomentPeak=structuredClone(h.supportMomentPeaks[0]);
  for (const [delta,x] of [[s.forceDifference,10],[s.momentDifference,1]])
    Object.assign(delta,{timeS:.25,full:v(x),reduced:v(x),magnitude:0});
  check();
  Object.assign(s.momentDifference,{timeS:.75,full:v(10),reduced:v(10)});
  assert.throws(check,/N5/);
});

test("a shifted reaction clock cannot supply a value at the same row index",()=>{
  const {h,csv}=sample();
  assert.match(csv(),/,withinThreshold,/);
  h.supportHistory[0].timesS[2]+=.01;
  assert.match(csv(),/,unknown,/);
});

test("a snubber on free N13 uses the entered stiffness at each signed reaction midpoint", () => {
  const network = command({ command: "loadExample", name: "pump-to-vessel" });
  assert.equal(network.nodes.find(n => n.id === 13).support.kind, "free");
  const peaks = [];
  for (const stiffnessKnM of [10, 250, 1000]) {
    network.stressData = { ...network.stressData, snubbers: { 13: [{ direction: [-1, 0, 0], stiffnessKnM }] } };
    const data = command({
      command: "analyzeSurge", network,
      event: { kind: "valveClosure", edgeId: 11, closureTimeS: .05 },
      options: { durationS: .1, historyNodes: [13], maxHistoryPoints: 5 },
      stress: { timeHistory: true, recordSupportHistory: true, recordProbeMotion: true, modes: 8, dynamicLoadFactor: 0 },
    });
    const h = data.structuralHistory;
    const s = supportHistories(h, [13]).get(13);
    const motion = h.probeMotion.find(p => p.nodeId === 13).translationM;
    assert.equal(s.forceKn.length, motion.length - 1);
    assert.equal(h.supportModeCheck, "review");
    const peak = Math.max(...s.forceKn.map(v => Math.abs(v[0])));
    assert.ok(peak > 0);
    peaks.push(peak);
    // One unpreloaded axial device at a statically free probe. Check the
    // signed constitutive law independently of the reported peak sample.
    s.forceKn.forEach(([x, y, z], i) => {
      assert.equal(s.timesS[i], (h.timesS[i] + h.timesS[i + 1]) / 2);
      const expected = -stiffnessKnM * (motion[i][0] + motion[i + 1][0]) / 2;
      assert.ok(Math.hypot(x - expected, y, z) <= 1e-6 * peak, "N13 sample " + i);
    });
  }
  assert.ok(peaks[0] < peaks[1] && peaks[1] < peaks[2]);
});

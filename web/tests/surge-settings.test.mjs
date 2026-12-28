import { modalDiagnosticsSummary } from "../src/surge-diagnostics.ts";
import { massSummary } from "../src/surge-mass.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { captureSurgeSettings, resolveSurgeRun } from "../src/surge-trace.ts";

function trial() {
  const event={kind:"pumpTrip",edgeId:7,inertia:{inertiaKgM2:13,speedRpm:1480}};
  const options={historyNodes:[3,5],minReaches:4,airVessels:[{nodeId:3,gasVolumeM3:3}],waveSpeedMS:undefined};
  const stress={timeHistory:true,recordSupportHistory:true,modes:5,damping:.05,dampers:[
    {nodeId:3,axis:[1,0,1],dampingNsM:10000,deadbandMS:.0005}
  ]};
  const ids=[5], request=captureSurgeSettings(event,options,stress,ids);
  const result={event:structuredClone(event),durationS:.36,steps:4,timeStepS:.1,historyTimesS:[0,.4],
    structuralHistory:{damperSummaries:[{ device:structuredClone(stress.dampers[0]), full:{}, reduced:{}, forceDifference:{} }],
      damperForcesN:[[0,0,0,0]],timesS:[0,.1,.2,3*.1,.4],frequenciesHz:[1,3,5],reducedModes:1,reducedPeakRatio:0,verified:true,verificationIssues:[]}};
  return {event,options,stress,ids,request,result};
}

test("retain the submitted pump and device settings independent of refinements, edited probes and automatic duration",()=>{
  const {event,options,stress,ids,request,result}=trial();
  const wire=JSON.stringify({event,options,stress});
  event.inertia.speedRpm=1;
  options.airVessels.pop();
  options.historyNodes.push(2);
  stress.dampers[0].axis[0]=-1;
  stress.modes=10;
  ids.push(3);
  const saved=resolveSurgeRun(request,result);
  assert.deepEqual(saved.settings,JSON.parse(wire));
  assert.deepEqual(saved.requested_supports,[5]);
  assert.equal(Object.hasOwn(saved.settings.event,"startTimeS"),false);
  assert.equal(Object.hasOwn(saved.settings.options,"durationS"),false);
  assert.deepEqual(saved.resolved,{sampleWindow:{lastMidpointS:(3*.1+.4)/2,timelineSamples:4,supportMidpoints:4},modalMass:null,modalDiagnostics:null,timeStepS:.1,durationS:.36,lastSampleS:.4,steps:4,retainedModes:3,reducedModes:1,reducedPeakRatio:0});
  assert.equal(captureSurgeSettings(event,{x:NaN},stress,[]).settings.options.x,null);
});

test("missing or contradictory structural data cannot produce a record for a successful hydraulic run",()=>{
  for (const mutate of [
    d=>delete d.structuralHistory,d=>d.structuralHistory.timesS=[],d=>d.structuralHistory.timesS.pop(),
    d=>d.structuralHistory.timesS[3]=.3,d=>d.steps=5,d=>d.durationS=.3,d=>d.timeStepS=0,d=>d.timeStepS=NaN,
    d=>d.event.inertia.speedRpm=1200,d=>delete d.event.inertia,d=>d.event.edgeId=9,d=>d.event.kind="valveClosure",d=>d.structuralHistory.frequenciesHz=[1,2,3,4,5,6],
    d=>d.structuralHistory.frequenciesHz[0]=0,d=>d.structuralHistory.frequenciesHz=[],
    d=>d.structuralHistory.reducedModes=3,d=>d.structuralHistory.reducedPeakRatio=null,
    d=>Object.assign(d.structuralHistory,{reducedModes:0,reducedPeakRatio:null}),
    d=>Object.assign(d.structuralHistory,{verified:false,verificationIssues:["modeNotCompared"]}),
    d=>Object.assign(d.structuralHistory,{verified:false,reducedModes:0,reducedPeakRatio:null,
      verificationIssues:["modeNotCompared","modeSensitive"]})
  ]) {
    const {request,result}=trial();
    result.pass=true;
    mutate(result);
    assert.throws(()=>resolveSurgeRun(request,result),/Repeat the event/,String(mutate));
  }
  const {request,result}=trial();
  request.settings.options.durationS=.35;
  assert.throws(()=>resolveSurgeRun(request,result),/duration/);
});

test("the modal mass target uses the raw fractions of this structural solve",()=>{
  const {request,result}=trial();
  const h=result.structuralHistory;
  const resolve=()=>resolveSurgeRun(request,result).resolved.modalMass;
  assert.match(massSummary(resolve()).warning,/No record/);
  h.modalMass={x:.9,y:.89999999,z:1,target:.9};
  const snapshot=resolve();
  h.modalMass.y=.9;
  assert.equal(snapshot.y,.89999999);
  assert.match(massSummary(snapshot).text,/Y <90%/);
  assert.match(massSummary(snapshot).warning,/Y below 90%/);
  assert.equal(massSummary(resolve()).warning,"");
  h.modalMass.z=0;
  assert.match(massSummary(resolve()).warning,/Z below/);
  for(const bad of [true,0,[],{}, {...snapshot,other:1},{...snapshot,target:0},
      ...[null, NaN, true, "0.9", -1e-12, 1.0000001, Infinity].map(x=>({...snapshot,x}))]) {
    h.modalMass=bad;
    assert.throws(resolve,/Invalid cumulative modal mass/);
  }
});

test("damper motion requires the same device, basis and zero response on every unprojected axis",()=>{
  const {request,result}=trial();
  const h=result.structuralHistory, d=h.damperSummaries[0];
  const zero={peakForceN:0,dissipatedEnergyJ:0};
  const diff={fullN:0,reducedN:0,magnitudeN:0};
  const resolve=()=>resolveSurgeRun(request,result).resolved.damperMotion;
  // An older result remains readable, with no invented projection.
  assert.equal(resolve(),undefined);
  Object.assign(d,{modalMotion:false,reducedModalMotion:false,full:zero,reduced:zero,forceDifference:diff});
  assert.deepEqual(resolve(),[{nodeId:3,modalMotion:false,reducedModalMotion:false}]);
  for(const mutate of [
    s=>s.device.nodeId=5,s=>s.device.axis[0]=-1,s=>s.device.deadbandMS=0,s=>s.device.dampingNsM=1,
    s=>delete s.modalMotion,s=>delete s.reducedModalMotion,s=>s.modalMotion=0,
    s=>s.reducedModalMotion=true,s=>s.reducedModalMotion=null,
    s=>s.full.peakForceN=1e-18,s=>s.full.dissipatedEnergyJ=1e-18,
    s=>s.forceDifference.fullN=1,s=>s.forceDifference.magnitudeN=1,
    s=>s.reduced.peakForceN=1,s=>s.reduced.dissipatedEnergyJ=1,s=>s.forceDifference.reducedN=-1,
    (_,a)=>a.damperForcesN[0][1]=1,(_,a)=>a.damperForcesN[0].pop(),(_,a)=>a.damperSummaries=[]
  ]) {
    const copy=structuredClone(result);
    mutate(copy.structuralHistory.damperSummaries[0],copy.structuralHistory);
    assert.throws(()=>resolveSurgeRun(request,copy),/Inconsistent damper/,String(mutate));
  }
  // Only the larger basis can move this device. The smaller basis must still be quiet.
  d.modalMotion=true;
  d.full={peakForceN:1,dissipatedEnergyJ:3};
  d.forceDifference={fullN:1,reducedN:0,magnitudeN:1};
  h.damperForcesN[0][0]=1;
  assert.deepEqual(resolve(),[{nodeId:3,modalMotion:true,reducedModalMotion:false}]);
  d.forceDifference.reducedN=1;
  assert.throws(resolve,/without modal motion/);
  Object.assign(h,{verified:false,verificationIssues:["modeNotCompared"],reducedModes:0,reducedPeakRatio:null});
  Object.assign(d,{reduced:null,forceDifference:null,reducedModalMotion:null});
  assert.deepEqual(resolve(),[{nodeId:3,modalMotion:true,reducedModalMotion:null}]);
});

test("the SIF hold and its ordered node IDs belong to the same history",()=>{
  const {request,result}=trial();
  const h=result.structuralHistory;
  const resolve=()=>resolveSurgeRun(request,result).resolved;
  h.unverifiedSifNodes=[3];
  assert.throws(resolve,/intensification factor/);
  Object.assign(h,{verified:false,verificationIssues:["unverifiedSif"],unverifiedSifNodes:[0,3]});
  const saved=resolve();
  h.unverifiedSifNodes.push(8);
  assert.deepEqual(saved.unverifiedSifNodes,[0,3]);
  for (const ids of [undefined,null,[],[3,3],[3,2],[1.5],[-1],["3"],[true]]) {
    h.unverifiedSifNodes=ids;
    assert.throws(resolve,/intensification factor/);
  }
});

test("ignored corners and pending junction factors require separate evidence",()=>{
  const {request,result}=trial();
  const h=result.structuralHistory;
  const resolve=()=>resolveSurgeRun(request,result).resolved;
  h.ignoredBendNodes=[2];
  assert.throws(resolve,/ignored bend/);
  Object.assign(h,{verified:false,verificationIssues:["ignoredBend","unverifiedSif"],unverifiedSifNodes:[3]});
  const saved=resolve();
  h.ignoredBendNodes.push(9);
  assert.deepEqual(saved.ignoredBendNodes,[2]);
  assert.deepEqual(saved.unverifiedSifNodes,[3]);
  for (const ids of [undefined,null,[],[3,3],[3,2],[1.5],[-1],["3"],[true]]) {
    h.ignoredBendNodes=ids;
    assert.throws(resolve,/ignored bend/);
  }
});

test("modal diagnostics stay separate from stress and use distinct solver codes, never warning text",()=>{
  const {request,result}=trial();
  const h=result.structuralHistory;
  const saved=()=>resolveSurgeRun(request,result).resolved.modalDiagnostics;
  assert.match(modalDiagnosticsSummary(saved()).warning,/No solver record/);
  h.warnings=["Modal solver: user text only"];
  const notice={code:"KnownIssue",severity:"warning"};
  const d=h.modalDiagnostics={nullModeCount:0,finiteSpectrumReported:true,solver:[notice]};
  const original=saved();
  assert.equal(modalDiagnosticsSummary(original).warning,"");
  assert.match(modalDiagnosticsSummary(original).text,/KnownIssue.*Finite spectrum/);
  d.nullModeCount=2;
  d.solver.push({...notice,severity:"error"});
  assert.match(modalDiagnosticsSummary(saved()).warning,/Zero-frequency modes excluded: 2.*errors: KnownIssue/);
  assert.equal(h.verified,true);
  notice.code="Mutated";
  assert.deepEqual(original.solver,[{code:"KnownIssue",severity:"warning"}]);
  assert.equal(original.nullModeCount,0);
  for(const malformed of [true,[],{}, {...d,message:"raw diagnostic"}, {...d,finiteSpectrumReported:0},
      ...[-1,.5,true,Number.MAX_SAFE_INTEGER+1].map(nullModeCount=>({...d,nullModeCount})),
      ...[null,{},[notice,notice],["error"],[{...notice,code:"Raw message"}],
        [{...notice,severity:"info"}],[{...notice,source:"file"}]].map(solver=>({...d,solver}))]){
    h.modalDiagnostics=malformed;
    assert.throws(saved,/Invalid modal solver diagnostics/);
  }
});

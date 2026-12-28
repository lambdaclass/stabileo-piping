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
    structuralHistory:{timesS:[0,.1,.2,3*.1,.4],frequenciesHz:[1,3,5]}};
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
  assert.deepEqual(saved.resolved,{timeStepS:.1,durationS:.36,lastSampleS:.4,steps:4,retainedModes:3});
  assert.equal(captureSurgeSettings(event,{x:NaN},stress,[]).settings.options.x,null);
});

test("missing or contradictory structural data cannot produce a record for a successful hydraulic run",()=>{
  for (const mutate of [
    d=>delete d.structuralHistory,d=>d.structuralHistory.timesS=[],d=>d.structuralHistory.timesS.pop(),
    d=>d.structuralHistory.timesS[3]=.3,d=>d.steps=5,d=>d.durationS=.3,d=>d.timeStepS=0,d=>d.timeStepS=NaN,
    d=>d.event.inertia.speedRpm=1200,d=>delete d.event.inertia,d=>d.event.edgeId=9,d=>d.event.kind="valveClosure",d=>d.structuralHistory.frequenciesHz=[1,2,3,4,5,6],
    d=>d.structuralHistory.frequenciesHz[0]=0,d=>d.structuralHistory.frequenciesHz=[]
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

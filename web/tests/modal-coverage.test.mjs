import {test} from "node:test";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {modalCoverage,modalVerdict} from "../src/modal-coverage.ts";
import {initSync,execute_command_json} from "../src/wasm/piping_wasm.js";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function solve(input) {
  const out=JSON.parse(execute_command_json(JSON.stringify(input)));
  assert.equal(out.status,"ok",out.message);
  return out.data;
}
const network=solve({command:"loadExample",name:"pump-to-vessel"});
const spectrum={direction:[1,0,0],combinationRule:"cqc"};

test("mode count changes the stress outcome on the example spectrum while both bases miss the target",()=>{
  const run=numModes=>solve({command:"solveResponseSpectrumOccasional",network,spectrum,modalOptions:{numModes}});
  const one=run(1), twelve=run(12);
  assert.equal(one.occasional.verified,true);
  assert.equal(one.occasional.passed,true);
  assert.ok(one.occasional.governingRatio<1);
  assert.ok(twelve.occasional.governingRatio>1);
  assert.equal(twelve.occasional.passed,false);
  for(const result of [one,twelve]) {
    const m=result.spectrum.modal;
    assert.equal(m.minMassParticipation,0.9);
    assert.ok(m.cumulativeMassRatioX<m.minMassParticipation);
    const {review}=modalCoverage("Spectrum",m);
    assert.equal(review,true);
    for (const outcome of ["Fail","Unverified","Unevaluated"]) assert.equal(modalVerdict(outcome,review),outcome);
    assert.equal(modalVerdict("Pass",review),"Review");
  }
});

test("mass review uses raw fractions, target and mesh status from the returned basis",()=>{
  const m=solve({command:"solveResponseSpectrum",network,spectrum,modalOptions:{numModes:12,minMassParticipation:.2}}).modal;
  const actual=modalCoverage("Spectrum",m);
  assert.equal(actual.review,false);
  assert.match(actual.text,/Target 20%/);
  assert.equal(modalVerdict("Pass",actual.review),"Pass");
  const equal={...m,cumulativeMassRatioZ:.2};
  assert.equal(modalCoverage("Spectrum",equal).review,false);
  const below={...equal,cumulativeMassRatioZ:.19999999,meets90PercentMassZ:false};
  const low=modalCoverage("Spectrum",below);
  assert.equal(low.review,true);
  assert.match(low.text,/Z <20%.*Z below target/);
  for (const mutation of [{minMassParticipation:undefined},{minMassParticipation:NaN},{minMassParticipation:-1},
    {modes:[]},{spanMeshLimited:true},{cumulativeMassRatioY:null},{cumulativeMassRatioY:Infinity},{meets90PercentMassX:false}])
    assert.equal(modalCoverage("Spectrum",{...m,...mutation}).review,true);
});

test("computed factors keep the modal condition distinct from the requested stress condition",()=>{
  const net=structuredClone(network);
  net.conditions.push({...net.conditions[0],id:"SECOND",temperatureC:65});
  const input={command:"analyzeSurge",network:net,
    event:{kind:"pumpTrip",edgeId:4,inertia:{inertiaKgM2:1,speedRpm:1480}},
    options:{durationS:.001,minReaches:4,historyNodes:[5,7,13],demandModel:"orifice"}};
  const {dynamicLoadFactors:d}=solve({...input,stress:{computeDlf:true,modes:1,conditionIndex:net.conditions.length-1}});
  assert.equal(d.modalConditionId,net.conditions[0].id);
  assert.equal(d.stressConditionId,"SECOND");
  const m=solve({command:"solveModal",network:net,options:{numModes:1}});
  assert.deepEqual(d.modalMass,{x:m.cumulativeMassRatioX,y:m.cumulativeMassRatioY,z:m.cumulativeMassRatioZ,target:m.minMassParticipation});
  assert.match(modalCoverage("DLF",d).text,/Modal and stress conditions differ/);
  assert.equal(solve({...input,stress:{dynamicLoadFactor:2}}).dynamicLoadFactors,undefined);
  const full={...d,modalMass:{x:1,y:.95,z:.9,target:.9},stressConditionId:d.modalConditionId};
  assert.equal(modalCoverage("DLF",full).review,false);
  for(const change of [{modalMass:null},{modalMass:{...full.modalMass,x:true}},{frequenciesHz:[]},
    {stressConditionId:undefined},{modalConditionId:undefined},{spanMeshLimited:true},{modalMass:{...full.modalMass,target:0}}])
    assert.equal(modalCoverage("DLF",{...full,...change}).review,true);
});

test("a missing junction factor blocks occasional passes and keeps overloads visible", async () => {
  const { parseOccasional }=await import("../src/load-cases.ts");
  const net=structuredClone(network);
  net.nodes.find(n=>n.id===3).position[0]+=.35;
  function check(c) {
    assert.deepEqual(c.unverifiedSifNodes,[3]);
    assert.equal(c.verified,false);
    assert.equal(c.passed,false);
    assert.ok(c.edges.length && c.edges.every(e=>!e.passed));
    const saved=parseOccasional({...c,passed:true,verified:true},"test");
    assert.deepEqual(saved.unverifiedSifNodes,[3]);
    assert.equal(saved.verified,false);
    assert.equal(saved.passed,false);
    assert.throws(()=>parseOccasional({...c,unverifiedSifNodes:[3,3]},"test"),/junction/);
  }
  for(const numModes of [1,12]) {
    const {occasional}=solve({command:"solveResponseSpectrumOccasional",network:net,spectrum,modalOptions:{numModes}});
    check(occasional);
    assert.equal(occasional.governingRatio>1,numModes===12);
  }
  const slug=solve({command:"solveSlugOccasional",network:net,spec:{velocity:{mode:"uniform",velocity_m_s:3},dlf:2}});
  assert.equal(slug.passed,false);
  assert.equal(slug.bendCases.length,6);
  slug.bendCases.forEach(check);
});

test("an ignored bend holds occasional use even if a supplied verdict says pass",async()=>{
  const {parseOccasional}=await import("../src/load-cases.ts");
  const data={edges:[{passed:true,ratio:.73}],passed:true,verified:true,ignoredBendNodes:[2]};
  const c=parseOccasional(data,"test");
  assert.equal(c.verified,false);
  assert.equal(c.passed,false);
  assert.equal(c.edges[0].passed,false);
  assert.equal(c.edges[0].ratio,.73);
  data.ignoredBendNodes.push(4);
  assert.deepEqual(c.ignoredBendNodes,[2]);
  for(const ids of [null,[3,3],[5,2],[-1],[true],["2"]])
    assert.throws(()=>parseOccasional({...data,ignoredBendNodes:ids},"test"),/ignored bend/);
});

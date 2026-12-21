import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {bypass} from "../src/bypass.ts";
import {sizedBypass,reducerReadings} from "../src/bypass-reducers.ts";
import {routePrice,priceWindow,tieInBreakEven} from "../src/bypass-cost.ts";
import {obstacleSections} from "../src/bypass-sections.ts";
import {engine,toWasmNetwork} from "../src/engine.ts";
import {normalizeBundle} from "../src/types.ts";
import {initSync,execute_command_json} from "../src/wasm/piping_wasm.js";

const read=path=>readFileSync(new URL(path,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode,"wasm");
const fixture=(name="blocked")=>normalizeBundle(JSON.parse(read("../../docs/examples/"+name+"-corridor.json"))).network;
const options={minimum:1,clearance:.05,rests:true,maxRests:2,spatial:true,reducerLengthM:.14};
const route=(net,dn=100,dir="+Z",opts=options)=>bypass(net,[1],dir,opts,2,[],dn);
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,x+" vs "+y);
const api=(command,net)=>{
  const reply=JSON.parse(execute_command_json(JSON.stringify({command,network:toWasmNetwork(net)})));
  assert.equal(reply.status,"ok",reply.message);
  return reply.data;
};

test("end stubs preserve catalogue walls, BOM counts two reducers and the stress solver identifies both nodes",async()=>{
  const net=fixture(),before=structuredClone(net);
  for (const dn of [100,200]) {
    const draft=route(net,dn);
    const m=sizedBypass(draft);
    assert.deepEqual(m.nodes.slice(0,2),net.nodes);
    assert.deepEqual(draft.conflicts,[]);
    assert.deepEqual(m.edges.map(e=>e.kind.dn),[150,...Array(7).fill(dn),150]);
    const od=dn===100 ? .1683 : .2191;
    const stub=.14/2+od+.05;
    close(draft.path[1][0],stub);
    close(draft.path[2][0],2*stub+draft.radius);
    close(draft.path.at(-2)[0],10-stub);
    const bom=api("generateBom",m).bom;
    const reducers=bom.fittings.filter(f=>f.category==="concentricReducer");
    assert.deepEqual(reducers.map(f=>[f.primaryDn,f.secondaryDn,f.count]),[[Math.max(150,dn),Math.min(150,dn),2]]);
    assert.equal(bom.fittings.find(f=>f.category==="elbow90Lr").count,4);
    close(bom.pipeItems.find(f=>f.dn===150).totalLengthM,2*stub);
    const s=api("solveStress",m);
    assert.deepEqual(new Set(s.edges.filter(e=>e.sifSource.kind==="reducer").map(e=>e.sifSource.nodeId)),new Set(draft.reducers.nodes));
    const {bundle}=await engine.evaluate(m);
    assert.equal(reducerReadings(draft,bundle).length,2);
    assert.equal(bundle.evaluation.clearance.collisionCount,0);
  }
  assert.deepEqual(net,before);
  const d=route(net,150), plain=route(net,150,"+Z",{...options,reducerLengthM:undefined});
  assert.deepEqual(d,plain);
  assert.equal(d.reducers,undefined);
});

test("losses use actual flow, two bores and cone angle and do not count the original manual K twice",async()=>{
  const D=.15408,d=.10226;
  const half=Math.atan((D-d)/.28);
  const area=1-(d/D)**2;
  const contraction=.6*area*1.6*Math.sin(half)*(D/d)**4;
  const expansion=area**2*2.6*Math.sin(half)*(D/d)**4;
  for(const q of [.005,-.005]) {
    const net=fixture();
    net.nodes[1].hydraulic.demandM3S=q;
    net.edges[0].kind.minorLossK=3.5;
    const draft=route(net);
    const m=sizedBypass(draft);
    const {bundle}=await engine.evaluate(m);
    const [a,b]=reducerReadings(draft,bundle);
    close(a.fromDiameterM,D);
    close(b.toDiameterM,D);
    close(a.toDiameterM,d);
    close(b.fromDiameterM,d);
    close(a.includedAngleDeg,half*360/Math.PI);
    close(a.kOnStub,q>0?contraction:expansion);
    close(b.kOnStub,q>0?expansion:contraction);
    const losses=bundle.evaluation.hydraulics.edges;
    close(losses.find(e=>e.edgeId===b.edgeId).minorLossK,b.kOnStub+3.5);
    const control=structuredClone(m);
    for (const edge of [control.edges[0],control.edges.at(-1)]) delete edge.hydraulicData.fittings;
    const noTransition=(await engine.evaluate(control)).bundle.evaluation.hydraulics.edges;
    const change=losses.reduce((sum,e,i)=>sum+e.headLossM-noTransition[i].headLossM,0);
    const v=q/(Math.PI*D*D/4);
    close(change,(contraction+expansion)*v*Math.abs(v)/(2*9.80665));
  }
});

test("alternate walls update bore and K without changing stubs or sharing fittings across proposals",async()=>{
  const draft=route(fixture("offset"),100,"+Y/+Z");
  assert.deepEqual(draft.conflicts,[]);
  const m=sizedBypass(draft,"30");
  assert.deepEqual(m.edges.map(e=>e.kind.schedule),["40",...Array(9).fill("30"),"40"]);
  assert.equal(m.edges.filter(e=>e.kind.bendRadiusM).length,6);
  const solved=(await engine.evaluate(m)).bundle;
  close(reducerReadings(draft,solved)[0].toDiameterM,.10474);
  const cuts=obstacleSections({...draft,network:m},.05);
  assert.deepEqual(cuts.map(c=>c.station),[4.5,6]);
  const regular=sizedBypass(draft);
  close(regular.edges[0].hydraulicData.fittings[0].toDiameterM,.10226);
  assert.equal(draft.network.edges[0].hydraulicData?.fittings,undefined);
  const heavy=(await engine.evaluate(sizedBypass(draft,"80"))).bundle;
  assert.throws(()=>reducerReadings(draft,heavy),/SIF limits/);
  assert.throws(()=>sizedBypass(draft,"not a schedule"),/exact bore/);
});

test("short leads, cone interference, incompatible neighbours and low flow reject unsupported alternatives",async()=>{
  const net=fixture();
  for (const length of [0,-1,Infinity,NaN,1e-6])
    assert.throws(()=>route(net,100,"+Z",{...options,reducerLengthM:length}),/cone length/);
  assert.throws(()=>route(net,100,"+Z",{...options,reducerLengthM:6}),/too short/);
  net.obstacles.push({id:"fence",min:[.325,.12,2.99],max:[.335,.13,3.01]});
  // Located on the small side of the reducer. OD 114.3 plus clearance
  // would miss the fence. The cone envelope uses OD 168.3 on both sides.
  assert.match(route(net).conflicts.join(),/fence/);
  net.obstacles.pop();
  net.nodes[1].hydraulic.demandM3S=.00001;
  const draft=route(net), low=(await engine.evaluate(sizedBypass(draft))).bundle;
  assert.throws(()=>reducerReadings(draft,low),/turbulent/);
  net.nodes.push({...net.nodes[0],id:3,position:[-5,0,3]});
  const before={...structuredClone(net.edges[0]),id:2,from:3,to:1};
  net.edges.push(before);
  assert.throws(()=>route(net,100,"+Z",{...options,reducerLengthM:undefined}),/tie-in/);
  const reduced=sizedBypass(route(net));
  assert.deepEqual(reduced.edges.find(e=>e.id===2),before);
  assert.deepEqual(route(net).conflicts,[]);
  before.kind.bendRadiusM=.229;
  assert.throws(()=>route(net),/straight pipe/);
  delete before.kind.bendRadiusM;
  before.kind.dn=80;
  assert.throws(()=>route(net),/tie-in/);
});

test("both reducer premiums count in ranking and sensitivity, exclusive with terminal charges",()=>{
  const rates={schedules:[],shoeExtraUsd:8,steelExtraUsd:2,reducers:{existingDn:150,usdEach:20}};
  const row=(dn,rests,cost)=>({dn,rests,result:{cost,status:"pass"},...routePrice(cost,rests,rates,dn)});
  const best=row(100,2,100), same=row(150,1,200);
  assert.equal(best.total,160);
  assert.equal(same.total,210);
  assert.equal(tieInBreakEven([best,same],rates.reducers,false),45);
  assert.equal(priceWindow(best,[best,same],false).upper.usd,60);
  assert.throws(()=>routePrice(120,2,{...rates,externalTieIns:{nodes:[1],usdPerEnd:5,existingDn:150}},100),/reducer/);
  for (const usdEach of [-1,Infinity,NaN])
    assert.throws(()=>routePrice(120,2,{...rates,reducers:{existingDn:150,usdEach}},100),/reducer/);
});

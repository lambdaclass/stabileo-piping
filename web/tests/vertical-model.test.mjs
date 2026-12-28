import assert from "node:assert/strict";
import test from "node:test";
import { declaredVertical, verticalModel } from "../src/vertical-model.ts";

function fixture() {
  const network = {
    conditions:[{id:"A"},{id:"B"}],
    nodes: [-2,-1,1,2].map((x,i) => ({id:i+1, position:[x,0,2], support:{kind:"anchor"}})),
    edges: [1,2,3].map(id => ({id, from:id, to:id+1, kind:{kind:id===2?"pump":"pipe", dn:150}})),
    stressData: {pumps:{2:{shaftAxis:[0,0,-3], centerM:[0,0,1]}}},
  };
  const cases = [], nozzleLoadSets = [];
  let count = 0;
  for (const frictionlessRepeat of [false,true]) for (const {id:conditionId} of network.conditions) {
    const splitSupportState = conditionId === "B";
    const loads = [];
    for (const operating of [true,false]) for (const supportBasis of splitSupportState ? ["held","installed"] : ["common"]) {
      cases.push({conditionId,operating,supportBasis,frictionlessRepeat,passed:null});
      count++;
      for (const nodeId of [2,3]) loads.unshift({nodeId,pumpEdgeId:2,operating,basis:supportBasis,
        load:{fx:count*(nodeId===2?1:-1),fy:0,fz:0,mx:-2,my:3,mz:4}});
    }
    nozzleLoadSets.unshift({conditionId, frictionlessRepeat, splitSupportState, converged:true, initialStiffnessOnly:false, loads});
  }
  return {network, evaluation:{hydraulics:{converged:true},stress:{converged:true, nozzleLoadSets, pumpChecks:[{edgeId:2,cases:cases.reverse()}]}}};
}

test("each face uses its own DN and the same support state, friction repeat and condition, regardless of report order", () => {
  const b=fixture();
  b.network.edges[1].kind.dischargeDn=125;
  const {pump,rows}=verticalModel(b,2);
  assert.equal(pump.suctionAzimuthDeg,180);
  assert.equal(pump.discharge.dnSource,"nozzle");
  assert.equal(pump.suction.dnSource,"pump");
  assert.equal(rows.length,12);
  for(const [i,r] of rows.entries()) {
    assert.deepEqual(r.suction,{dn:150, forceKn:[i+1,0,0], momentKnm:[-2,3,4]});
    assert.equal(r.discharge.dn,125);
    assert.equal(r.discharge.forceKn[0],-i-1);
    assert.equal(r.frictionlessRepeat,i>=6);
    assert.equal(r.conditionId,i%6<2?"A":"B");
  }
});

test("suction azimuth follows both faces through cardinal and oblique rotations and reversal",()=>{
  for(const [x,y,az] of [[1,0,180],[-1,0,0],[0,1,270],[0,-1,90],[3,4,233.13010235415598],[-1,1e-18,0]]) {
    const b=fixture();
    for (const n of b.network.nodes) n.position=[x*n.position[0],y*n.position[0],2];
    assert.ok(Math.abs(verticalModel(b,2).pump.suctionAzimuthDeg-az)<1e-10);
    Object.assign(b.network.edges[1],{from:3,to:2});
    const reversed=verticalModel(b,2);
    assert.ok(Math.abs(reversed.pump.suctionAzimuthDeg-(az+180)%360)<1e-10);
    assert.equal(reversed.rows[0].suction.forceKn[0],-1);
  }
});

test("no inference from pipe direction or missing and tilted shafts",()=>{
  for (const shaftAxis of [undefined,[0,0,0],[1e-6,0,1],[0,0,NaN],[1,2]]) {
    const b=fixture();
    b.network.stressData.pumps[2].shaftAxis=shaftAxis;
    assert.equal(declaredVertical(b.network,2),false);
    assert.throws(()=>verticalModel(b,2),/vertical pump/);
  }
});

test("ambiguous or contradictory face geometry and attachments are withheld",()=>{
  for(const mutate of [
    n=>n.nodes[1].position[2]+=0.0001, n=>n.nodes[3].position[1]+=0.001,
    n=>n.nodes[0].position[0]=1, n=>n.nodes[1].position[0]=1,
    n=>n.edges.push({...n.edges[0],id:7}), n=>n.edges.pop(),
    n=>n.nodes[2].support.kind="free", n=>n.nodes[1].support.kind="rest",
    n=>n.stressData.pumps[2].centerM[0]=1.2, n=>n.stressData.pumps[2].centerM[1]=0.1,
    n=>n.edges[0].kind.dn=100, n=>n.edges[0].kind.kind="pump",
  ]) {
    const b=fixture(); mutate(b.network); assert.throws(()=>verticalModel(b,2),String(mutate));
  }
});

test("missing, duplicate, diagnostic or unsupported results cannot produce a partial review",()=>{
  for(const mutate of [
    s=>s.converged=false, s=>s.nozzleLoadSets.shift(), s=>s.nozzleLoadSets.push(s.nozzleLoadSets[0]),
    (_,set)=>set.initialStiffnessOnly=true, (_,set)=>set.converged=false,
    (_,set)=>set.loads.pop(), (_,set)=>set.loads[1]=set.loads[0],
    (_,set)=>set.loads[0].load.fy=NaN, (_,set)=>set.loads[0].basis="common",
    (_,set)=>set.loads[0].operating=!set.loads[0].operating, (_,set)=>set.loads[0].pumpEdgeId=44,
    s=>s.pumpChecks[0].cases.pop(), s=>s.pumpChecks[0].cases[0].passed=true,
    s=>s.pumpChecks[0].cases[0].frictionlessRepeat=false,
  ]) {
    const b=fixture(), s=b.evaluation.stress;
    mutate(s,s.nozzleLoadSets[0]);
    assert.throws(()=>verticalModel(b,2),String(mutate));
  }
  const b=fixture();
  b.evaluation.hydraulics.converged=false;
  assert.throws(()=>verticalModel(b,2),/convergence/);
});

test("a remote ignored bend prevents using the model loads for vertical acceptance", () => {
  const b = fixture();
  b.evaluation.stress.ignoredBendNodes = [1, 4];
  assert.throws(() => verticalModel(b, 2), /ignored bend radii at N1, N4/i);
  b.evaluation.stress.ignoredBendNodes = [];
  assert.equal(verticalModel(b, 2).rows.length, 12);
});

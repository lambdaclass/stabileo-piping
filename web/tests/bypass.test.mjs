import test from "node:test";
import assert from "node:assert/strict";
import {bypass,corridor} from "../src/bypass.ts";

const options = {minimum:0.9,clearance:0.05,rests:true};
const point = (id,position,kind="free") => ({id,position,support:{kind},hydraulic:{kind:"junction",demandM3S:0}});
const pipe = (id,from,to) => ({id,from,to,kind:{kind:"pipe",dn:100,schedule:"40",minorLossK:0.3,roughnessM:0.00005},material:"steel"});
const fixture = () => ({
  nodes:[point(5,[0,0,0],"anchor"),point(7,[10,0,0],"guide"),point(8,[11,0,0],"anchor")],
  edges:[pipe(12,5,7),{id:14,from:7,to:8,kind:{kind:"valve",dn:100,schedule:"40"}}],
  obstacles:[{id:"block",min:[4,-1,-2],max:[6,1,2],marginM:0.1}],
});
test("a detour clears the expanded box and keeps the nozzle, support and original loss once",()=>{
  const net=fixture(), original=structuredClone(net);
  const draft=bypass(net,[12],"+Y",options,2);
  assert.deepEqual(net,original);
  assert.deepEqual(draft.network.nodes.slice(0,3),net.nodes);
  assert.deepEqual(draft.network.edges.at(-1),net.edges[1]);
  assert.deepEqual(draft.conflicts,[]);
  assert.ok(draft.offset>1.30);
  assert.equal(draft.addedLength,2*draft.offset);
  const pipes=draft.network.edges.filter(e=>e.kind.kind==="pipe");
  assert.equal(pipes.filter(e=>e.kind.bendRadiusM).length,4);
  assert.equal(pipes.flatMap(e=>e.hydraulicData?.fittings??[]).length,4);
  assert.equal(pipes.reduce((sum,e)=>sum+e.kind.minorLossK,0),0.3);
  assert.equal(draft.supports.length,2);
  assert.equal(pipes.at(-1).to,7);
  assert.deepEqual(draft.path.at(-1),[10,0,0]);
  assert.equal(draft.path.at(-2)[1],0);
  assert.equal(new Set(pipes.map(e=>e.id)).size,7);
});
test("a planar chain keeps internal bends and translates just its unloaded interior",()=>{
  const net=fixture();
  net.edges[1]=pipe(14,7,8);
  net.nodes[2].position=[10,-5,0];
  assert.throws(()=>corridor(net,[14,12]),/N7/);
  net.nodes[1].support={kind:"free"};
  net.edges[0].kind.bendRadiusM=0.2;
  assert.deepEqual(corridor(net,[14,12]).directions,["+Z","-Z"]);
  const draft=bypass(net,[14,12],"+Z",options,0);
  assert.deepEqual(draft.network.nodes[1].position,[10,0,draft.offset]);
  assert.equal(draft.network.edges.find(e=>e.id===12).kind.bendRadiusM,0.2);
  assert.deepEqual(draft.network.nodes[2],net.nodes[2]);
  assert.deepEqual(draft.conflicts,[]);
});
test("coincident stations, unsupported paths and assigned data fail closed",()=>{
  const net=fixture();
  assert.throws(()=>bypass(net,[12],"+X",options,0),/axis/);
  assert.throws(()=>bypass(net,[12],"+Y",{...options,minimum:Infinity},0));
  net.stressData={sections:{12:{rigidMassKg:0}}};
  assert.throws(()=>bypass(net,[12],"+Y",options,0),/locked/);
  net.stressData={sections:{14:{rigidMassKg:0}}};
  assert.throws(()=>bypass(net,[12],"+Y",options,0),/recorded sections.*entire model/);
  delete net.stressData;
  net.edges[0].hydraulicData={fittings:[{kind:"elbow45",radiusRatio:1.5}]};
  assert.throws(()=>bypass(net,[12],"+Y",options,0),/fittings/);
  delete net.edges[0].hydraulicData;
  net.nodes.push(point(9,[0.252,0,0]));
  assert.throws(()=>bypass(net,[12],"+Y",options,0),/coincide/);
  net.nodes[1].position=[0.5,0,0];
  assert.throws(()=>bypass(net,[12],"+Y",options,0),/too short/);
});
test("a crossing pipe or an obstacle in a fixed lead excludes the layout",()=>{
  const net=fixture();
  net.nodes.push(point(9,[5,-1,0]),point(10,[5,4,0]));
  net.edges.push(pipe(18,9,10));
  assert.match(bypass(net,[12],"+Y",options,0).conflicts.join(),/E18/);
  net.obstacles.push({id:"lead",min:[0.12,-0.1,-0.1],max:[0.2,0.1,0.1]});
  assert.match(bypass(net,[12],"-Y",options,0).conflicts.join(),/lead/);
});

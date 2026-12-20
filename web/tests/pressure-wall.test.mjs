// Real WASM against the stored solid response. The engine never reads these fixtures.
import test from "node:test";
import {header} from "./pressure-wall-models.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync, execute_command_json} from "../src/wasm/piping_wasm.js";
const file = path => readFileSync(new URL(path,import.meta.url));
initSync({module:file("../src/wasm/piping_wasm_bg.wasm")});
const original = JSON.parse(file("../../docs/examples/pressure-bend.json")).network;
const ref = JSON.parse(file("../../crates/piping-stress/tests/data/ccx_cycle.json")).find(r=>r.elements===4608);
const run = (network, options={}) => JSON.parse(execute_command_json(JSON.stringify({
  command:"reviewPressureCycle", network, fromCondition:"LOW",toCondition:"HIGH",
  stepsPerLeg:16,cycles:2,wallContact:true,...options,
})));
function ok(r) {
  assert.equal(r.status,"ok",r.message);
  return r.data;
}
const close = (a,b,tol) => assert.ok(Math.abs(a-b)<tol,`${a} vs ${b}`);

test("wall path tracks solid reactions, shear, lift and reseating without replacing the beam",()=>{
  const base=ok(run(original,{wallContact:false}));
  const result=ok(run(original));
  const wall=result.wallContactStudy;
  assert.ok(!("wallContactStudy" in base));
  for (const key of ["steps","stressRanges","cycleSummaries","stepSensitivity","bendSensitivity"])
    assert.deepEqual(result[key],base[key]);
  for (const key of ["passed","verified","evaluation","stressRanges","motions"]) assert.ok(!(key in wall));
  assert.equal(wall.harmonicOrder,6);
  assert.equal(wall.steps.length,ref.steps.length);
  for (const [i,{contacts,pressurePa}] of wall.steps.entries()) {
    const solid=ref.steps[i];
    assert.equal(pressurePa,solid.pressure_kpa*1000);
    assert.deepEqual(contacts.map(c=>c.nodeId),[2,5]);
    for (const [j,c] of contacts.entries()) {
      const ref=solid.contacts[j];
      assert.equal(c.state,ref.state);
      close(c.normalKn,ref.normal,0.005);
      close(c.openingM,Math.max(0,ref.motion[2]),5e-7);
      for (const a of [0,1]) close(c.frictionKn[a],ref.shear[a],0.005);
      assert.ok(Math.hypot(...c.frictionKn)<=c.limitKn+1e-8);
    }
  }
  const fine=ok(run(original,{stepsPerLeg:32})).wallContactStudy;
  assert.equal(wall.refinement.stepsPerLeg,32);
  let maxF=0,maxU=0,changes=0;
  for (const [i,s] of wall.steps.entries()) for (const [j,c] of s.contacts.entries()) {
    const other=fine.steps[2*i].contacts[j];
    maxF=Math.max(maxF,Math.abs(c.normalKn-other.normalKn));
    maxU=Math.max(maxU,Math.abs(c.openingM-other.openingM));
    changes+=Number(c.state!==other.state);
  }
  assert.ok(maxF>0.001);
  close(maxF,wall.refinement.maxNormalDifferenceKn,1e-10);
  close(maxU,wall.refinement.maxOpeningDifferenceM,1e-12);
  assert.equal(changes,wall.refinement.stateDifferences);
});

test("rotation, translation and edge reordering preserve wall vectors in plant coordinates",()=>{
  const net=structuredClone(original);
  const c=Math.cos(0.47),s=Math.sin(0.47);
  const rotate=([x,y,z])=>[c*x-s*y,s*x+c*y,z];
  for (const node of net.nodes) node.position=rotate(node.position).map((v,i)=>v+[10,3,-4][i]);
  net.edges.reverse();
  const steps=ok(run(net)).wallContactStudy.steps;
  for (const [i,{contacts}] of steps.entries()) for (const contact of contacts) {
    const target=ref.steps[i].contacts[contact.nodeId===2?0:1];
    const vector=rotate([...target.shear,target.normal]);
    assert.equal(contact.state,target.state);
    close(contact.normalKn,vector[2],0.005);
    for (const a of [0,1]) close(contact.frictionKn[a],vector[a],0.005);
  }
});

test("zero-friction wall has no shear and explicit unsupported inputs never reuse beam loads",()=>{
  const net=structuredClone(original);
  for (const n of net.nodes) if (n.support.kind==="rest") n.support.friction=0;
  const result=ok(run(net,{stepsPerLeg:4,cycles:1}));
  for (const {contacts} of result.wallContactStudy.steps) for (const c of contacts) {
    assert.deepEqual(c.frictionKn,[0,0,0]);
    assert.ok(["open","frictionless"].includes(c.state));
  }
  for (const edit of [
    n=>{n.nodes[1].support={kind:"free"}; n.nodes[4].support={kind:"free"};},
    n=>n.nodes[1].externalLoadKn=[0,0,1,0,0,0],
    n=>n.installTemperatureC=20,
    n=>n.edges[0].kind.insulation_thickness_m=0.04,
    n=>n.edges[0].kind.dn=100,
    n=>n.nodes[4].position[1]=12,
    n=>n.edges[1].kind.bend_radius_m=null,
  ]) {
    const invalid=structuredClone(original);
    edit(invalid);
    const r=run(invalid,{stepsPerLeg:2,cycles:1});
    assert.equal(r.status,"error",String(edit));
    assert.match(r.message,/wall|at least one contact gap/i);
    assert.ok(!r.data);
  }
});

test("adaptive history checks every saved face and retains friction through reversals",()=>{
  const net=JSON.parse(file("../../docs/examples/pressure-three-rests.json")).network;
  const {wallContactStudy:wall,steps}=ok(run(net));
  const a=wall.adaptive;
  assert.equal(a.toleranceN,.01);
  assert.ok(a.subdivisions>0 && a.maxDepth>0 && a.maxDepth<=14);
  assert.equal(a.solvesPerStep.reduce((x,y)=>x+y),a.solves);
  assert.equal(a.steps.length,steps.length);
  for (const [i,s] of a.steps.entries()) {
    assert.equal(s.pressurePa,steps[i].pressurePa);
    assert.deepEqual(s.contacts.map(c=>[c.nodeId,c.gapId]),steps[i].contacts.map(c=>[c.nodeId,c.gapId]));
    assert.equal(s.contacts.length,3);
    for (const c of s.contacts) {
      assert.ok(c.normalKn>=0 && c.openingM>=0 && c.openingM*c.normalKn===0);
      assert.ok(Math.hypot(...c.frictionKn)<=c.limitKn+1e-8);
    }
  }
  const seat=(i,id)=>a.steps[i].contacts.find(c=>c.nodeId===id);
  assert.equal(seat(0,2).state,"slide");
  assert.equal(seat(32,2).state,"open");
  assert.equal(seat(29,5).state,"slide");
  assert.equal(seat(33,6).state,"stick");
  close(seat(33,6).normalKn,1.20473,0.0001);
  assert.ok(Math.abs(seat(1,2).normalKn-wall.steps[1].contacts.find(c=>c.nodeId===2).normalKn)>.006);
});

test("closely spaced seats at the outlet can change active set without resetting slip",()=>{
  const net=structuredClone(original);
  net.nodes.push({...net.nodes[1],id:6, position:[1,.3643,1.5],support:{kind:"rest",friction:.2}});
  net.edges.push({...net.edges[3],id:5,to:6});
  net.edges[3].from=6;
  const {adaptive}=ok(run(net)).wallContactStudy;
  const at=id=>adaptive.steps.map(s=>s.contacts.find(c=>c.nodeId===id));
  assert.deepEqual(new Set(at(6).map(c=>c.state)),new Set(["stick","slide","open"]));
  assert.ok(at(5).every(c=>c.state==="open" && c.normalKn===0));
});

test("wall condensation follows the rest count at the supported boundaries",()=>{
  for (const count of [1,8,9]) {
    const net=structuredClone(original);
    net.nodes=[net.nodes[0],...Array.from({length:count},(_,i)=>({
      ...net.nodes[1],id:i+2,position:[(i+1)*.5,0,0],support:{kind:"rest",friction:0},
    }))];
    net.edges=Array.from({length:count},(_,i)=>({...net.edges[0],id:i+1,from:i+1,to:i+2}));
    const reply=run(net,{stepsPerLeg:2,cycles:1});
    if(count>8) {
      assert.equal(reply.status,"error");
      assert.match(reply.message,/one to eight/);
      continue;
    }
    const {steps,adaptive}=ok(reply).wallContactStudy;
    assert.equal(steps[0].contacts.length,count);
    assert.equal(adaptive.subdivisions,0);
    for(const [i,s] of steps.entries()) for(const [j,c] of s.contacts.entries()) {
      close(c.normalKn,adaptive.steps[i].contacts[j].normalKn,1e-7);
    }
  }
});

const tee = JSON.parse(file("../../docs/examples/pressure-tee.json")).network;
test("wall tee preserves seat identity and reflects only transverse friction when mirrored",()=>{
  const model=structuredClone(tee);
  const base=ok(run(model));
  assert.deepEqual(base.steps,ok(run(model,{wallContact:false})).steps);
  const wall=base.wallContactStudy;
  assert.deepEqual(wall.flexibleTeeNodes,[2]);
  assert.deepEqual(wall.rigidTeeNodes,[]);
  assert.equal(wall.solidMesh.nodesPerBrick,20);
  assert.ok(!("harmonicOrder" in wall));
  const fy=w=>w.adaptive.steps[1].contacts.find(c=>c.nodeId===4).frictionKn[1];
  assert.ok(fy(wall)>.057);
  const rigid=ok(run(model,{wallTeeModel:"rigid"}));
  assert.deepEqual(base.steps,rigid.steps);
  assert.ok(fy(rigid.wallContactStudy)<-.057);
  model.edges.reverse();
  model.nodes.reverse();
  model.nodes.find(n=>n.id===4).position[1]=-1;
  const reply=ok(run(model));
  const reflected=reply.wallContactStudy;
  assert.deepEqual(reflected.steps[0].contacts.map(c=>c.nodeId),reply.steps[0].contacts.map(c=>c.nodeId));
  let transverse=0;
  for(const [i,s] of reflected.adaptive.steps.entries()) for(const c of s.contacts) {
    const ref=base.wallContactStudy.adaptive.steps[i].contacts.find(r=>r.nodeId===c.nodeId);
    assert.equal(c.state,ref.state);
    close(c.normalKn,ref.normalKn,1e-7);
    close(c.frictionKn[0],ref.frictionKn[0],1e-7);
    close(c.frictionKn[1],-ref.frictionKn[1],1e-7);
    transverse=Math.max(transverse,Math.abs(ref.frictionKn[1]));
  }
  assert.ok(transverse>.01);
});

test("two rigid tees pass loads back across the common run",()=>{
  const model=structuredClone(tee);
  for (const [id,x,y] of [[5,3,0],[6,2,-1]]) {
    model.nodes.push({...model.nodes[2],id,position:[x,y,0]});
    model.edges.push({...model.edges[1],id:id-1,from:3,to:id});
  }
  model.nodes[2].support={kind:"free"};
  const options={stepsPerLeg:4,cycles:1,wallTeeModel:"rigid"};
  const wall=ok(run(model,options)).wallContactStudy;
  assert.deepEqual(wall.rigidTeeNodes,[2,3]);
  const at4=w=>w.steps[4].contacts.find(c=>c.nodeId===4);
  assert.equal(wall.steps[0].contacts.length,3);
  model.nodes.find(n=>n.id===6).support={kind:"free"};
  const changed=ok(run(model,options)).wallContactStudy;
  assert.ok(Math.abs(at4(changed).normalKn-at4(wall).normalKn)>1e-5);
});

test("wall model selection cannot silently substitute another model",()=>{
  for (const options of [{wallContact:false,wallTeeModel:"flexible"},{wallTeeModel:"unknown"}]) {
    const r=run(tee,options);
    assert.equal(r.status,"error");
    assert.equal(r.data,undefined);
  }
  const long=structuredClone(tee);
  long.nodes.find(n=>n.id===4).position[1]=22;
  const oversized=run(long,{stepsPerLeg:2,cycles:1});
  assert.equal(oversized.status,"error");
  assert.match(oversized.message,/exceeds 20000 bricks/);
  const short=structuredClone(tee);
  short.nodes.find(n=>n.id===4).position[1]=.07;
  const r=run(short,{stepsPerLeg:4,cycles:1});
  assert.equal(r.status,"error");
  assert.match(r.message,/Insufficient straight length/);
  assert.equal(r.data,undefined);
});

test("flexible header connects tees in different planes across a split run",()=>{
  const net=JSON.parse(file("../../docs/examples/pressure-double-tee.json")).network;
  const turn=.38;
  net.nodes.find(n=>n.id===6).position=[2,-Math.cos(turn),Math.sin(turn)];
  const shared=net.edges.find(e=>e.from===2 && e.to===3);
  shared.to=7;
  net.nodes.push({...net.nodes[1],id:7,name:"Split",position:[1.5,0,0]});
  net.edges.push({...shared,id:7,from:7,to:3});
  const wall=ok(run(net,{stepsPerLeg:4,cycles:1,wallTeeModel:"flexible"})).wallContactStudy;
  assert.deepEqual(wall.flexibleTeeNodes,[2,3]);
  for (const {contacts} of wall.adaptive.steps) {
    assert.deepEqual(contacts.map(c=>c.nodeId),[4,6]);
    for (const c of contacts) assert.ok(c.normalKn>=0 && c.openingM>=0 && c.normalKn*c.openingM===0);
  }
});

test("unsupported wall junctions fail explicitly",()=>{
  for(const [edit,why] of [
    [n=>n.nodes[1].support={kind:"rest",friction:0},/tee must be free/],
    [n=>n.nodes[3].position[0]=1.1,/perpendicular branch/],
    [n=>n.edges[0].kind.bend_radius_m=.2,/straight runs/],
    [n=>Object.assign(n.edges[2],{from:4,to:2}),/tree directed/],
    [n=>n.edges.push({...n.edges[1],id:4,from:3,to:4}),/tree without loops/],
  ]) {
    const model=structuredClone(tee);
    edit(model);
    const r=run(model,{stepsPerLeg:2,cycles:1});
    assert.equal(r.status,"error");
    assert.match(r.message,why);
  }
});

test("seven rigid tees retain slip through the first pressure ramp and both reversals",()=>{
  // This header used to stall on the first adaptive interval. Check the spring
  // laws using only the exported displacements and the last accepted slip.
  const mu=.25, network=header(8,mu);
  const {steps,adaptive,rigidTeeNodes}=ok(run(network,{stepsPerLeg:8,wallTeeModel:"rigid"})).wallContactStudy;
  assert.equal(rigidTeeNodes.length,7);
  assert.equal(steps.length,33);
  const origin=new Map();
  const ei=200e6*Math.PI/64*(.1683**4-(.1683-2*.00711)**4);
  for(const step of steps) {
    assert.deepEqual(step.contacts.map(c=>c.nodeId),[3,5,7,9,11,13,15,16]);
    for(const {nodeId:id,relativeM:u,normalKn:normal,frictionKn:f,state} of step.contacts) {
      // Nearest seat or anchor measured along the centreline.
      const length=[3,15,16].includes(id) ? .48 : .72;
      const kn=Math.min(1e10,3e4*ei/length**3);
      close(normal,kn*Math.max(0,-u[2]),1.1e-7);
      const old=origin.get(id)??[0,0];
      const trial=old.map((x,k)=>mu*kn*(x-u[k]));
      const norm=Math.hypot(...trial);
      const scale=norm>mu*normal ? mu*normal/norm : 1;
      for(const k of [0,1]) close(f[k],trial[k]*scale,1.1e-7);
      assert.equal(state,u[2]>0 ? "open" : scale<1 ? "slide" : "stick");
      if(state!=="stick") origin.set(id,old.map((_,k)=>u[k]+f[k]/(mu*kn)));
    }
  }
  const fine=ok(run(network,{stepsPerLeg:32,wallTeeModel:"rigid"})).wallContactStudy.adaptive;
  for(const [i,s] of adaptive.steps.entries()) for(const [j,c] of s.contacts.entries()) {
    const other=fine.steps[4*i].contacts[j];
    assert.equal(c.nodeId,other.nodeId);
    assert.equal(c.state,other.state);
    close(c.normalKn,other.normalKn,1e-7);
    for(const k of [0,1]) close(c.frictionKn[k],other.frictionKn[k],1e-5);
  }
});

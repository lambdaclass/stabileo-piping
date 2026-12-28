import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,structural_preview_json,execute_command_json} from "../src/wasm/piping_wasm.js";
import {bypass} from "../src/bypass.ts";
import {routeRack} from "../src/bypass-rack.ts";
import {StructuralLayer} from "../src/structure.ts";
import {parseRouteStudy,checkRouteRack,checkRackBatch} from "../src/bypass-structure.ts";
import {routeSection,comparePrice,eligible} from "../src/bypass-cost.ts";
import {toWasmNetwork} from "../src/engine.ts";
import {normalizeBundle} from "../src/types.ts";

const read=file=>readFileSync(new URL(file,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const example=file=>read("../../docs/examples/"+file).toString();
const {network}=normalizeBundle(JSON.parse(example("blocked-corridor.json")));
const layer=new StructuralLayer(JSON.parse(structural_preview_json(example("corridor-rack.txt"))).data);
const rack=routeRack(layer,"corridor-rack.txt");
const study=parseRouteStudy(example("corridor-study.json"),rack);
const options={minimum:1,clearance:.05,rests:true,rack,maxGap:.25};
const sites=bypass(network,[1],"-Y",options,0,[]).available;
const draft=bypass(network,[1],"-Y",options,2,sites);
const net=routeSection(draft.network,draft.runIds,"10S");
const run=(study,network=net,change=d=>d)=>checkRouteRack(study,rack,network,draft.supports,sites,(conditionId,input)=>{
  const result=JSON.parse(execute_command_json(JSON.stringify({
    command:"reviewRackCoupling",network:toWasmNetwork(network),conditionId,study:input
  })));
  if (result.status!=="ok") throw Error(result.message);
  return change(result.data);
});

test("limits cover all operating conditions and recomputed combinations, keeping the source intact",()=>{
  const next=structuredClone(net);
  next.conditions.push({...next.conditions[0],id:"WARM",temperatureC:150});
  const original=structuredClone(next);
  const first=run(study);
  assert.equal(first.status,"within",first.reason);
  assert.ok(Math.abs(first.critical.ratio-1.1644859/1.85)<1e-5);
  // A reduced Y bending limit governs on the anchor columns only in the warm case.
  const tight=structuredClone(study);
  tight.memberScreen.limits[0].bendingYKnm=1;
  assert.equal(run(tight).status,"within");
  const warm=run(tight,next);
  assert.equal(warm.status,"above",warm.reason);
  assert.equal(warm.reviews?.length,2,warm.reason);
  assert.equal(warm.critical.condition,"WARM");
  const extra=structuredClone(study);
  extra.memberScreen.combinations=[{name:"Platform",additionalLoads:[{rackNode:9,forceKn:[0,0,-6],momentKnm:[0,0,0]}]}];
  const overloaded=run(extra,next);
  assert.equal(overloaded.status,"above",overloaded.reason);
  assert.equal(overloaded.critical.combination,"Platform");
  assert.ok(overloaded.reviews.every(r=>r.memberScreen.cases.length===4));
  assert.deepEqual(next,original);
  assert.equal(study.attachments.length,2);
});

test("missing connections, incomplete member results and unseated new rests never enter the shortlist",()=>{
  const invalid=structuredClone(study);
  invalid.frame.elements[9].nodeI=5;
  assert.match(run(invalid).reason,/connected frame node/);
  assert.throws(()=>parseRouteStudy(JSON.stringify({...study,placement:{}}),rack),/plant coordinates/);
  assert.throws(()=>parseRouteStudy(JSON.stringify(study),{...rack,omitted:1}),/complete rack/);
  assert.match(run(study,{...net,conditions:[...net.conditions,...net.conditions]}).reason,/distinct/);
  assert.equal(run(study,net,d=>{d.memberScreen.cases.pop();return d;}).status,"unavailable");
  assert.equal(run(study,net,d=>{d.memberScreen.cases[0].members.pop();return d;}).status,"unavailable");
  const force=structuredClone(net);
  force.nodes.find(n=>n.id===draft.supports[0]).externalLoadKn=[0,0,2,0,0,0];
  const lifted=run(study,force);
  assert.deepEqual(lifted.lifted,[draft.supports[0]]);
  assert.equal(lifted.status,"lifted");
  const rows=[undefined,lifted,{status:"above"},{status:"unavailable"},run(study)].map((rackCheck,i)=>({
    result:{status:"pass"},total:100+i,rackCheck
  }));
  assert.equal(rows.filter(r=>eligible(r,true)).length,1);
  assert.equal(rows.sort((a,b)=>comparePrice(a,b,true))[0].total,104);
  assert.equal(rows.sort(comparePrice)[0].total,100);
});

test("a size change moves the elbow envelope and seats before the frame is matched",()=>{
  const larger={...network,edges:network.edges.map(e=>({...e,kind:{...e.kind,dn:200}}))};
  const moved=bypass(larger,[1],"-Y",options,0);
  // Radius increases by 76 mm and the outside radius increases by 25.4 mm.
  assert.ok(Math.abs(moved.offset-draft.offset-.1014)<1e-9);
  assert.ok(Math.abs(moved.available[0].gapM-sites[0].gapM+.0254)<1e-9);
  assert.throws(()=>bypass(larger,[1],"-Y",options,2,sites),/eligible beam/);
  const fresh=bypass(larger,[1],"-Y",options,2,moved.available);
  const check=checkRouteRack(study,rack,fresh.network,fresh.supports,moved.available,()=>{throw Error("Should not solve before matching.");});
  assert.equal(check.status,"unavailable");
  assert.match(check.reason,/frame node on M7/);
});

test("a damaged case, connection, project limit or member cut cannot enter a rack comparison",()=>{
  const intact=run(study).reviews[0];
  const replay=change=>checkRouteRack(study,rack,net,draft.supports,sites,()=>{
    const review=structuredClone(intact);
    change(review,review.cases[0],review.memberScreen.cases[0],review.memberScreen.cases[0].members[0]);
    return review;
  });
  for (const change of [
    r=>r.studyFingerprint="wrong", r=>r.networkFingerprint="",
    r=>r.rackNodes.reverse(), r=>r.cases[0].connections.pop(),
    (r,c)=>c.iterations=0, (r,c)=>c.maxForceResidualKn=1.001e-6, (r,c)=>c.maxMomentResidualKnm=-1,
    (r,c)=>c.maxTranslationResidualM=1.001e-9, (r,c)=>delete c.maxRotationResidualRad,
    (r,c)=>c.connections[0].onRack.pop(), (r,c)=>c.connections[0].seatMotion[0]=NaN,
    (r,c)=>c.connections[0].state="unknown",
    (r,c,s)=>s.liftedPipeNodes=[draft.supports[0]], (r,c,s)=>s.liftedPipeNodes=[9999],
    (r,c,s)=>s.cycle=0, (r,c,s)=>s.combination="other",
    r=>r.memberScreen.inputs.limits[0].shearZKn*=2,
    (r,c,s,m)=>m.section=999, (r,c,s,m)=>m.nodeI=m.nodeJ, (r,c,s,m)=>m.stationM=1e6,
    (r,c,s,m)=>m.side="?", (r,c,s,m)=>m.ratio=0, (r,c,s,m)=>m.actions[0]=Infinity,
    (r,c,s,m)=>m.criterion="torsion", (r,c,s,m)=>m.member=s.members[1].member,
  ]) assert.equal(replay(change).status,"unavailable",String(change));
  assert.equal(replay((r,c)=>{c.maxForceResidualKn=1e-6;c.maxRotationResidualRad=1e-9;}).status,"within");
});

test("the network ID stays fixed across conditions and study IDs are condition-specific",()=>{
  const two=structuredClone(net);
  two.conditions.push({...two.conditions[0],id:"SECOND"});
  const {reviews}=run(study,two);
  for (const key of ["networkFingerprint","studyFingerprint"]) {
    const changed=structuredClone(reviews);
    changed[1][key]=key==="networkFingerprint"?"0000000000000000":changed[0][key];
    const result=checkRouteRack(study,rack,two,draft.supports,sites,()=>changed.shift());
    assert.equal(result.status,"unavailable",key);
  }
});

test("all declared friction cycles need distinct SUS, OPE and return endpoints",()=>{
  const input=JSON.parse(example("rack-cyclic.json"));
  const network=normalizeBundle(input).network;
  input.study.memberScreen={limits:JSON.parse(example("rack-members.json")).study.memberScreen.limits};
  const reply=JSON.parse(execute_command_json(JSON.stringify(input)));
  assert.equal(reply.status,"ok",reply.message);
  const check=()=>checkRouteRack(input.study,rack,network,[],[],()=>reply.data);
  assert.equal(check().status,"above");
  // A missing RETURN remains incomplete even if both result arrays lose that same row.
  reply.data.cases.pop();
  reply.data.memberScreen.cases.pop();
  assert.equal(check().status,"unavailable");
});

test("signed openings, six-axis action transfer and recovered equilibrium must agree",()=>{
  const intact=run(study).reviews[0];
  const check=edit=>checkRouteRack(study,rack,net,draft.supports,sites,()=>{
    const r=structuredClone(intact), c=r.cases[1];
    edit(r,c,c.connections[0],c.connections.find(p=>p.state==="seated"));
    return r;
  });
  assert.equal(check((r,c)=>c.connections.reverse()).status,"within");
  for (const edit of [
    (r,c,a)=>a.onRack[3]=-a.onPipe[3]+.01,
    (r,c,a)=>a.onRack[4]=-a.onPipe[4], // neglect the vertical arm
    (r,c,a)=>a.seatMotion=[...a.rackMotion],
    (r,c,a)=>a.seatMotion[3]*=-1,
    (r,c,a)=>a.pipeMotion[4]+=.001,
    (r,c,a,p)=>p.clearanceM=.001,
    (r,c,a,p)=>{p.pipeMotion[2]-=.001;p.clearanceM=p.pipeMotion[2]-p.seatMotion[2];},
    (r,c,a,p)=>{p.onPipe[2]*=-1;p.onRack[2]*=-1;},
    (r,c,a,p)=>{p.state="lifted";r.memberScreen.cases.find(s=>s.label===c.label).liftedPipeNodes=[p.pipeNode];},
    (r,c,a)=>{a.onPipe[2]+=1;a.onRack[2]-=1;}, // equal/opposite pair, wrong for this frame
    (r,c)=>c.maxTranslationResidualM=0,
    (r,c)=>c.maxRotationResidualRad=0,
    (r,c)=>c.secondOrder={},
    r=>r.condensedLoad[4]+=.1,
    r=>r.stiffness.pop(),
  ]) assert.equal(check(edit).status,"unavailable",String(edit));
});

function signedReview(file,configure=()=>{}) {
  const input=JSON.parse(example(file));
  input.study.memberScreen={limits:JSON.parse(example("rack-members.json")).study.memberScreen.limits};
  configure(input);
  const network=normalizeBundle(input).network;
  const reply=JSON.parse(execute_command_json(JSON.stringify(input)));
  assert.equal(reply.status,"ok",reply.message);
  const replay=(edit=()=>{})=>checkRouteRack(input.study,rack,network,[],[],()=>{
    const r=structuredClone(reply.data), c=r.cases[1];
    edit(r,id=>c.connections.find(p=>p.pipeNode===id));
    return r;
  });
  const result=replay();
  assert.equal(result.status,"above",result.reason);
  return replay;
}

test("a rotated rack, independent section roll and rough faces retain distinct axes",()=>{
  const replay=signedReview("rack-cyclic.json",input=>input.study.frame.elements[1].rollAngle=30);
  const guide=replay().reviews[0].cases[1].connections.find(p=>p.pipeNode===4);
  assert.equal(guide.state,"lifted");
  assert.ok(guide.onPipe[2]<-.01); // the side face still carries vertical friction
  const contact=r=>r.frictionHistory.steps[r.frictionHistory.stepsPerLeg].contacts;
  const side=r=>contact(r).find(t=>t.pipeNode===4 && t.kind==="guide");
  for (const edit of [
    (r,at)=>at(1).onRack=at(1).onPipe.map(x=>-x),
    (r,at)=>at(1).seatMotion[3]=at(1).rackMotion[3],
    (r,at)=>at(2).restraints[0].state="negative",
    (r,at)=>at(2).restraints[0].axis=[0,1,0],
    (r,at)=>at(4).restraints[0].forceKn*=-1,
    (r,at)=>at(4).restraints[0].relativeM*=2,
    (r,at)=>at(3).restraints[0].coldLoadKn=0,
    (r,at)=>at(3).restraints[0].rateKnM*=2,
    (r,at)=>at(3).restraints=[],
    r=>side(r).tangentKn[2]=0,
    r=>side(r).face="positive",
    r=>side(r).state="stick",
    r=>side(r).limitKn*=2,
    r=>side(r).relativeM[2]=0,
    r=>contact(r).find(t=>t.face==="lifted").normalKn=1,
    r=>r.frictionHistory.steps.at(-1).contacts.pop(),
  ]) assert.equal(replay(edit).status,"unavailable",String(edit));
});

test("riser axes, oblique guides and translational springs keep their own laws",()=>{
  const riser=input=>{
    input.network.nodes[3].position=[15,-4,5.4];
    input.study.attachments.find(a=>a.pipeNode===4).offsetM=[1.65,-2.3,3.75];
  };
  const replay=signedReview("rack-restraints.json",riser);
  assert.equal(replay((r,at)=>at(4).state="seated").status,"unavailable");
  assert.equal(replay((r,at)=>at(4).restraints.pop()).status,"unavailable");
  signedReview("rack-restraints.json",input=>{
    riser(input);
    input.network.nodes[3].support={kind:"lineStop",clearance_m:0,friction:0};
  });
  signedReview("rack-restraints.json",input=>{
    input.network.nodes[3].position=[16,-1,2.4];
    input.study.attachments.find(a=>a.pipeNode===4).offsetM=[.65,.7,.75];
    input.network.nodes[2].support={kind:"flexible",k_trans_kn_m:[100,0,125],k_rot_knm_rad:[0,0,0]};
  });
  signedReview("rack-cyclic.json",input=>input.network.stressData.cases.HOT.frictionMultiplier=0);
});
test("invalid frame keys, missing sections and ambiguous member limits are rejected at intake",()=>{
  for(const edit of [
    s=>s.frame.nodes[1].id=10,
    s=>s.frame.elements[5].id=3,
    s=>s.frame.elements[2].nodeJ=0,
    s=>delete s.frame.sections[2],
    s=>s.memberScreen.limits[0].shearYKn=-1,
    s=>s.memberScreen.limits[0].tensionKn=0,
    s=>s.memberScreen.limits[0].members.pop(),
    s=>s.memberScreen.limits.push(s.memberScreen.limits[0]),
    s=>s.memberScreen.combinations=[{name:"Base"}],
    s=>s.memberScreen.combinations=[{name:"L"},{name:"L"}],
  ]) {
    const changed=structuredClone(study);
    edit(changed);
    assert.throws(()=>parseRouteStudy(JSON.stringify(changed),rack),/limits|rack member|combination/i);
    assert.equal(run(changed).status,"unavailable");
  }
});

test("existing lifted seats stay out of the cost shortlist even with no new supports",()=>{
  const force=structuredClone(net);
  force.nodes.find(n=>n.id===draft.supports[0]).externalLoadKn=[0,0,2,0,0,0];
  const sample=run(study,force);
  const existing={...study,attachments:sample.attachments};
  const result=checkRouteRack(existing,rack,force,[],[],()=>sample.reviews[0]);
  assert.equal(result.status,"lifted",result.reason);
  assert.deepEqual(result.lifted,[draft.supports[0]]);
  assert.equal(eligible({result:{status:"pass"},total:1,rackCheck:result},true),false);
});

test("a reused solver identity on different pipe models withholds both rows",()=>{
  const sample=run(study);
  const other=run(study,routeSection(draft.network,draft.runIds,"40"));
  assert.notEqual(sample.reviews[0].networkFingerprint,other.reviews[0].networkFingerprint);
  const row=(networkSha256,rackCheck)=>({result:{networkSha256},rackCheck});
  const batch=[row("first",sample),row("first",sample),row("other",other)];
  checkRackBatch(batch);
  assert.deepEqual(batch.map(r=>r.rackCheck.status),["within","within","within"]);
  batch.push(row("third",sample));
  checkRackBatch(batch);
  assert.deepEqual(batch.map(r=>r.rackCheck.status),["unavailable","unavailable","within","unavailable"]);
});

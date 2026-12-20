import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,structural_preview_json,execute_command_json} from "../src/wasm/piping_wasm.js";
import {bypass} from "../src/bypass.ts";
import {routeRack} from "../src/bypass-rack.ts";
import {StructuralLayer} from "../src/structure.ts";
import {parseRouteStudy,checkRouteRack} from "../src/bypass-structure.ts";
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
  const lifted=run(study,net,d=>{d.memberScreen.cases[0].liftedPipeNodes=[draft.supports[0]];return d;});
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

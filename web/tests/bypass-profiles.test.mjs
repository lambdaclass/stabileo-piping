import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,structural_preview_json} from "../src/wasm/piping_wasm.js";
import {StructuralLayer} from "../src/structure.ts";
import {routeRack} from "../src/bypass-rack.ts";
import {parseRouteStudy} from "../src/bypass-structure.ts";
import {compareProfiles,checkProfilePreviews} from "../src/bypass-profiles.ts";

const read=file=>readFileSync(new URL(file,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const example=file=>read("../../docs/examples/"+file).toString();

// Parse independent files. Only the fixture author changes the assignments.
function pair(four=false) {
  const text=example(four?"corridor-four.txt":"corridor-rack.txt");
  const study=example(four?"corridor-four-study.json":"corridor-study.json");
  const load=(source,name)=>{
    const preview=JSON.parse(structural_preview_json(source)).data;
    const layer=new StructuralLayer(preview);
    try {
      const rack=routeRack(layer,name);
      return {preview,rack,study:parseRouteStudy(study,rack)};
    } finally { layer.dispose(); }
  };
  const a=load(text,"A"), b=load(text.replaceAll("sectionId=2","sectionId=1"),"B");
  for (const e of Object.values(b.study.frame.elements)) if (e.sectionId===2) e.sectionId=1;
  return [a,b];
}
function compare([a,b]) {
  const changes=compareProfiles(a.rack,a.study,b.rack,b.study);
  checkProfilePreviews(a.preview,b.preview,changes);
  return changes;
}
const original=pair();
const change=(member,last)=>({member,elements:[member,last],from:2,to:1,heightA:.24,heightB:.18});

test("map each visual beam across all intervals, allowing separate loads and project limits",()=>{
  const [a,b]=structuredClone(original);
  b.study.frame.loads.push({type:"nodal",data:{nodeId:9,fx:0,fy:0,fz:-2,mx:0,my:0,mz:0}});
  const [all]=b.study.memberScreen.limits;
  const members=[7,8,9,10];
  b.study.memberScreen.limits=[{...all,members,shearZKn:1.7},{...all,members:all.members.filter(id=>!members.includes(id))}];
  b.rack.boxes.reverse();
  b.rack.beams.reverse();
  b.preview.members.reverse();
  const before=structuredClone([a,b]);
  assert.deepEqual(compare([a,b]),[change(7,9),change(8,10)]);
  assert.deepEqual([a,b],before);
  assert.deepEqual(compare(pair(true)),[15,16,17,18].map(id=>change(id,id+4)));
});

test("resolve in physical order, independent of element IDs, for one changed beam",()=>{
  const [a,b]=structuredClone(original);
  const beam=r=>r.beams.find(m=>m.id===8);
  Object.assign(beam(b.rack),beam(a.rack));
  b.rack.boxes=b.rack.boxes.filter(x=>x.id!=="rack-8").concat(a.rack.boxes.find(x=>x.id==="rack-8"));
  b.preview.members.find(x=>x.id===8).attrs.sectionId=2;
  for (const id of [8,10]) b.study.frame.elements[id].sectionId=2;
  for (const {study} of [a,b]) {
    const elements=study.frame.elements;
    elements[70]={...elements[7],id:70,nodeI:9,nodeJ:5};
    delete elements[7];
    study.memberScreen.limits[0].members[6]=70;
  }
  assert.deepEqual(compare([a,b]),[{...change(7,9),elements:[70,9]}]);
});

test("reject a missing, overlapping, split, rotated or ambiguous load path even in two identical frames",()=>{
  for (const edit of [
    f=>delete f.elements[9],
    f=>f.elements[9].nodeI=5,
    f=>f.elements[9].sectionId=1,
    f=>f.elements[17]={...f.elements[7],id:17,nodeJ:6},
    f=>f.elements[17]={...f.elements[7],id:17},
    f=>f.nodes[17]={...f.nodes[9],id:17},
    f=>f.nodes[9].x+=.001,
    f=>{f.nodes[6].x+=.8e-6; f.nodes[6].y+=.8e-6;},
    f=>f.elements[7].rollAngle=90,
    f=>f.elements[9].localY=[1,0,0],
    f=>f.elements[9].type="truss",
    f=>f.sections[2].rotation=90
  ]) {
    const both=structuredClone(original);
    for (const {study} of both) edit(study.frame);
    assert.throws(()=>compare(both),/M[67]/,String(edit));
  }
});

test("deny other changed inputs, stale split assignments, altered envelopes and hidden column edits",()=>{
  assert.throws(()=>compare([original[0],original[0]]),/No beam/);
  const invalid=structuredClone(original);
  for (const p of invalid) p.preview.members[6].attrs.rollAngle=null;
  assert.throws(()=>compare(invalid),/local axes/);
  for (const edit of [
    b=>b.study.frame.elements[9].sectionId=2,
    b=>b.study.frame.elements[11].sectionId=2,
    b=>b.study.frame.nodes[1].x++,
    b=>b.study.frame.supports[1].rx=false,
    b=>b.study.frame.sections[1].iy*=2,
    b=>b.study.frame.materials[1].e*=2,
    b=>b.study.memberScreen.combinations=[{name:"Wind",additionalLoads:[]}],
    b=>b.study.attachments[0].offsetM[2]=.6,
    b=>b.study.memberScreen.limits[0].members.pop(),
    b=>b.study.memberScreen.limits[0].shearZKn=2,
    b=>b.rack.omitted++,
    b=>b.rack.beams[0].a[0]+=.0001,
    b=>delete b.rack.beams[0].sectionId,
    b=>b.rack.beams[0].heightM=.221,
    b=>b.rack.boxes.find(x=>x.id==="rack-1").min[0]-=.01,
    b=>b.preview.sections[1].tw=.007,
    b=>b.preview.members[0].attrs.rollAngle=180,
    b=>b.preview.members[0].attrs.materialId=2,
    b=>b.preview.members[6].attrs.sectionId=2
  ]) {
    const both=structuredClone(original);
    edit(both[1]);
    assert.throws(()=>compare(both),Error,String(edit));
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Ray, Vector3 } from "three";
import { normalizeBundle } from "../src/types.ts";
import { parseCatalog } from "../src/catalog.ts";
import { attachmentDistance, attachmentGeometry, binding, equipmentDatums } from "../src/equipment-attachment.ts";
import { readEquipmentGlb } from "../src/equipment-glb.ts";
import { hx201Glb } from "./hx201-glb.mjs";
import { equipmentShellOwners } from "../src/plant-equipment.ts";

const net=()=>normalizeBundle(JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-review.json",import.meta.url)))).network;
const parse=(n,...items)=>parseCatalog(JSON.stringify({spec:"Demo",source:"Public",revision:"A",equipmentMeshes:items}),n);
function fixture(n) {
  const placed=equipmentDatums(n);
  return {...binding(placed,placed.get(18)),source:"Invented",revision:"A",
    rotationDeg:0,offsetMm:[0,0,0],trianglesMm:[0,0,0,1000,0,0,0,500,0]};
}

test("rotate about the converted origin, apply offsets in plant mm and pick faces only",()=>{
  const n=net(), item={...fixture(n),rotationDeg:90,offsetMm:[20,-300,100]};
  const face=equipmentDatums(n).get(18);
  const origin=new Vector3(...face.face).add(new Vector3(.02,-.3,.1));
  const g=attachmentGeometry(item,face);
  const pos=g.getAttribute("position");
  for (const [i,delta] of [[0,0,0],[0,1,0],[-.5,0,0]].entries())
    assert.ok(new Vector3().fromBufferAttribute(pos,i).sub(origin).distanceTo(new Vector3(...delta))<2e-6);
  const hit=(x,y)=>attachmentDistance(new Ray(origin.clone().add(new Vector3(x,y,2)),new Vector3(0,0,-1)),pos.array);
  assert.ok(Math.abs(hit(-.1,.25)-2)<2e-6);
  assert.equal(hit(-.45,.9),Infinity);
  g.dispose();
});

test("one registered shell travels with the reference face, even with reordered ports or a hidden owner",()=>{
  const n=net();
  const input=n.plantEquipment.find(s=>s.nodeId===18);
  n.plantEquipment=[input,{...input,nodeId:1,nozzle:"N2"}];
  n.nodes.find(x=>x.id===1).position=[20.85,4,2.1];
  n.nodes.find(x=>x.id===2).position=[22.85,4,2.1];
  const item=fixture(n);
  assert.deepEqual([...equipmentShellOwners(equipmentDatums(n).values(),id=>id!==18)],[1]);
  n.plantEquipment.reverse();
  for(const node of n.nodes) node.position[1]+=7;
  assert.deepEqual(parse(n,item).equipmentMeshes,[item]);
  assert.throws(()=>parse(n,item,{...fixture(n),...binding(equipmentDatums(n),equipmentDatums(n).get(1))}),/duplicate/);
  n.plantEquipment[0].nozzle="OTHER";
  assert.throws(()=>parse(n,item),/layout/);
});

test("catalog revalidation rejects stale datums, conflicting accessories, impossible placement and broken geometry",()=>{
  const n=net(), item=fixture(n), data=parse(n,item);
  assert.deepEqual(data.envelopes,[]);
  assert.throws(()=>parseCatalog(JSON.stringify({...data,accessories:[{node:18,tag:"G",family:"gauge",diameterM:.1,heightM:.1}]}),n),/accessories/);
  for(const patch of [{tag:"V-101"},{nodeId:1},{nodeId:999},{source:" "},{rotationDeg:361},{offsetMm:[0,1]},
    {offsetMm:[0,null,1]},{offsetMm:[0,1,10001]},{trianglesMm:[2]},{trianglesMm:Array(9).fill(0)},
    {trianglesMm:Array(9).fill(-10001)},{trianglesMm:Array(45009).fill(1)}])
    assert.throws(()=>parse(n,{...item,...patch}));
  n.plantEquipment.find(x=>x.nodeId===18).projectionM=.5;
  assert.throws(()=>parse(n,item),/layout/);
});

test("the public HX-201 shell fits its two head positions and contains no copy of the registered neck",()=>{
  const n=net(), face=equipmentDatums(n).get(18);
  const trianglesMm=readEquipmentGlb(Uint8Array.from(hx201Glb()).buffer);
  const item={...fixture(n),trianglesMm};
  const catalog=parse(n,item);
  assert.deepEqual(parseCatalog(JSON.stringify(catalog),n),catalog);
  const g=attachmentGeometry(item,face);
  const bb=g.boundingBox;
  assert.ok(Math.abs(bb.min.x-face.face[0]-face.projectionM)<1e-6);
  assert.ok(Math.abs(bb.max.x-face.centre[0]-face.lengthM/2-face.diameterM/4)<1e-6);
  g.dispose();
});

test("inverting a compressor axis invalidates the GLB even when the face and centre stay put",()=>{
  const n=net(), port=n.plantEquipment.find(e=>e.nodeId===18);
  n.plantEquipment=[{...port,kind:"compressor",compressor:{axisDeg:0,direction:"axial-",stationM:0}}];
  const item=fixture(n), original=equipmentDatums(n).get(18);
  parse(n,item);
  n.plantEquipment[0].compressor={axisDeg:180,direction:"axial+",stationM:0};
  const flipped=equipmentDatums(n).get(18);
  assert.deepEqual(flipped.centre,original.centre);
  assert.deepEqual(flipped.face,original.face);
  assert.throws(()=>parse(n,item),/nozzle layout/);
});

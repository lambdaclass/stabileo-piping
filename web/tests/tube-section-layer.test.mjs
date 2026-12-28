import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix4, Vector3, Plane, MeshStandardMaterial, Color } from "three";
import { sectionBore, sectionFaces } from "../src/tube-section-layer.ts";
import { MeshBatch } from "../src/viewer-parts.ts";

const source={id:1,frame:new Matrix4(),start:0,end:2,seg:24,diameter:.1683,insulation:.05,dn:150,schedule:"40"};
const cut=[new Plane(new Vector3(1,0,0),-1)];
const expected=.1683/2-.00711;
const area=()=>Math.PI*((.1683/2)**2-expected**2);
const batch=()=>new MeshBatch(new MeshStandardMaterial({vertexColors:true}));

test("the bore comes from the section override or the exact catalogue size",()=>{
  assert.equal(sectionBore(source,area),expected);
  const size={odM:.1683,wallM:.008};
  assert.equal(sectionBore({...source,section:size},area),.1683/2-.008);
  for (const patch of [{odM:.1682},{wallM:0},{wallM:undefined},{wallM:NaN},
    {wallM:.09},{rigidMassKg:0},{bendArc:{}}]) {
    assert.equal(sectionBore({...source,section:{...size,...patch}},area),undefined);
  }
  assert.equal(sectionBore({...source,diameter:.17},area),undefined);
  assert.equal(sectionBore({...source,schedule:"unknown"},()=>undefined),undefined);
  assert.equal(sectionBore(source,()=>{throw Error("static preview")}),undefined);
});

test("a missing wall leaves the bore unfilled while the insulation remains visible",()=>{
  const metal=batch(), jacket=batch();
  const counts=sectionFaces([source],cut,()=>undefined,metal,jacket);
  assert.deepEqual(counts,{walls:0,jackets:1,unknown:1});
  assert.equal(metal.build(false),null);
  assert.ok(jacket.build(false));
  let resolved=false;
  jacket.recolor((color,key)=>{
    assert.equal(key,"edge:1");
    assert.deepEqual(color,{kind:"fixed",hex:0xf1aa4e});
    resolved=true;
    return new Color(color.hex);
  },["edge:1"]);
  assert.ok(resolved);
});

test("the inner normals face the bore and the cut metal follows its own pipe colour",()=>{
  const metal=batch(), jacket=batch();
  let calls=0;
  const counts=sectionFaces([source,{...source,id:2,frame:new Matrix4().makeTranslation(0,1,0)}],
    cut,()=>{calls++;return area()},metal,jacket);
  assert.deepEqual(counts,{walls:2,jackets:2,unknown:0});
  assert.equal(calls,1);
  const geo=metal.build(false).geometry, colors=geo.getAttribute("color");
  metal.recolor(()=>new Color(0,0,1));
  metal.recolor((color,key)=>{
    assert.equal(key,"edge:1");
    assert.equal(color.kind,"edge");
    assert.equal(color.role,"pipe");
    assert.equal(color.edgeId,1);
    return new Color(1,0,0);
  },["edge:1"]);
  const part=metal.partGeometry("edge:1");
  const p=part.getAttribute("position"), n=part.getAttribute("normal");
  let bore=0, face=0;
  for(let i=0;i<p.count;i++){
    if(Math.abs(n.getX(i))<.01){
      assert.ok(p.getY(i)*n.getY(i)+p.getZ(i)*n.getZ(i)<-.99*expected);
      bore++;
    } else face++;
    assert.equal(colors.getX(i),1);
    assert.equal(colors.getZ(i),0);
  }
  assert.ok(bore>0 && face>0 && colors.count>p.count);
  for(let i=p.count;i<colors.count;i++) assert.equal(colors.getZ(i),1);
});

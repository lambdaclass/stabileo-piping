import test from "node:test";
import assert from "node:assert/strict";
import { captureLinks, compareLinks, readLinks, writeLinks } from "../src/support-links.ts";

const node={kind:"node",modelNodeId:12,distanceM:0};
const member={kind:"member",memberId:81,nodeI:20,nodeJ:21,aM:0.7,lengthM:3.4,fraction:0.7/3.4,distanceM:0.001};
const loose={kind:"unmatched",nearestM:1};
function sample() {
  const supports=[node,member,loose].map((target,i)=>({nodeId:i+1,tag:"P"+i,supportType:"rest",
    plantPositionM:[i,2,3], positionM:[i+1,2,3], target:{...target}}));
  const sheets=["Hot","Cold"].map(conditionId=>({conditionId,supports:supports.map(s=>({
    nodeId:s.nodeId,tag:s.tag,supportType:s.supportType,positionM:s.plantPositionM,loads:[[1,2,3,4,5,6]]}))}));
  const exports=sheets.map(()=>({placement:{rotationZDeg:0,originM:[0,0,0],translationM:[1,0,0]},
    toleranceM:0.005,mergedModel:"Excluded steel",fragment:"Excluded loads",supports:structuredClone(supports)}));
  return {sheets,exports};
}
const capture = ({sheets,exports}=sample())=>captureLinks("private code",sheets,exports);

test("geometry retains zero, eccentric member, unmatched and separate operating conditions",async()=>{
  const r=await capture();
  const json=await writeLinks(r);
  assert.doesNotMatch(json,/Excluded|private code|loads|fragment/);
  const saved=await readLinks(json);
  assert.deepEqual(saved,r);
  saved.conditions.reverse();
  saved.conditions[0].supports.reverse();
  assert.equal(compareLinks(saved,r).held,false);
  const row=saved.conditions[0].supports[1];
  row.target.memberId=99;
  const changed=compareLinks(saved,r);
  assert.equal(changed.held,true);
  assert.deepEqual(changed.rows.map(r=>[r.conditionId,r.nodeId]),[["Cold",2]]);
});
test("placement, tolerance and changes of rack text require review even when destinations still coincide",async()=>{
  const r=await capture();
  for (const change of [x=>x.placement.rotationZDeg=90,x=>x.rackSha256="c".repeat(64),x=>x.toleranceM=0.006]) {
    const other=structuredClone(r);
    change(other);
    const report=compareLinks(other,r);
    assert.equal(report.held,true);
    assert.deepEqual(report.rows,[]);
  }
});
test("same ID with a different position, type or offset and changes in support population are visible",async()=>{
  const r=await capture();
  const other=structuredClone(r);
  const rows=other.conditions[1].supports;
  rows[0].plantPositionM[0]+=1e-9;
  rows[0].target.distanceM=1e-9;
  rows[1].supportType="anchor";
  rows[2].nodeId=18;
  const d=compareLinks(r,other);
  assert.deepEqual(d.rows.map(s=>s.nodeId),[1,2,3,18]);
  assert.deepEqual(d.rows.map(s=>s.reasons),[["Pipe moved","Destination or offset changed"],["Support changed"],["Removed"],["Added"]]);
});
test("invalid or unrelated records never establish a comparison",async()=>{
  const original=await writeLinks(await capture());
  for(const change of [r=>r.format="other",r=>r.conditions.pop(),r=>r.conditions.push(r.conditions[0]),
      r=>r.conditions[0].supports[1].target.aM=3,
      r=>r.conditions[0].supports[0].target.modelNodeId=99,
      r=>r.conditions[0].supports[0].target.kind="free",r=>r.conditions[0].supports[0].plantPositionM[1]=null,
      r=>r.conditions[0].supports.pop(),r=>r.conditions[0].supports[0].nodeId=2,r=>delete r.sha256]) {
    const x=JSON.parse(original);
    change(x);
    await assert.rejects(readLinks(JSON.stringify(x)));
  }
});
test("transfers are checked against each sheet before capture",async()=>{
  for(const change of [x=>x.exports.pop(),x=>x.exports[1].supports.reverse(),x=>x.exports[0].supports[0].plantPositionM[0]++,
    x=>x.exports[1].placement.rotationZDeg=30,x=>x.exports[1].toleranceM=0,
    x=>x.exports[1].supports[1].target.nodeJ=20,x=>x.exports[1].supports[1].target.distanceM=1]) {
    const x=sample();
    change(x);
    await assert.rejects(capture(x));
  }
});

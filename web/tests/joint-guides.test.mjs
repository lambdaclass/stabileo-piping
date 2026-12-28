import test from "node:test";
import assert from "node:assert/strict";
import { travelGuides } from "../src/joint-scene.ts";

const shape = { kind:"singleBellows", lengthMm:400, pipeOdMm:168.3, bellowsOdMm:225 };
const example = {...shape, axialMm:25, lateralMm:46, angularMrad:130};
const paths = (layer, key) => travelGuides(example,125,layer).children.filter(m=>m.name===key)
  .map(m=>m.geometry.parameters.path);
const close = (x,y) => assert.ok(Math.abs(x-y)<1e-9);

test("a blank field never produces a guide and individual layers hide the other limits",()=>{
  assert.equal(travelGuides(shape,125,"all").children.length,0);
  assert.equal(paths("angular","lateral").length,0);
  assert.equal(paths("lateral","axial").length,0);
  assert.equal(paths("axial","bend").length,0);
});
test("axial amplitudes straddle the right face in mm",()=>{
  const rings = paths("all","axial");
  assert.equal(rings.length,2);
  rings.forEach((ring,i)=>ring.getPoints(8).forEach(p=>close(p.x,i ? 225 : 175)));
});
test("the lateral radius lies in the end plane, with bending about its centre in mrad",()=>{
  const ring = paths("all","lateral")[0];
  for (const curve of ring.curves) {
    const p = curve.getPoint(0);
    close(p.x,200);
    close(Math.hypot(p.y,p.z),46);
  }
  const sides = paths("all","bend");
  assert.equal(sides.length,2);
  sides.forEach((side,i)=>{
    assert.deepEqual(side.getPoint(0).toArray(),[200,0,0]);
    const p = side.getPoint(1);
    close(Math.atan2(p.x-200,p.y),i ? .130 : -.130);
  });
});

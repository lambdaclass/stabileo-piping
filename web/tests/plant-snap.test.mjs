import {test} from "node:test";
import assert from "node:assert/strict";
import {boxFace,snapPoint} from "../src/plant-snap.ts";

test("An off-centre box hit resolves to the signed face and outlines its exact bounds",()=>{
  const box={name:"Thin panel",min:[-5,2,10],max:[7,2.0002,20]};
  for(const [hit,side,centre] of [
    [[-5,2.00001,12],"-X",[-5,2.0001,15]],
    [[7,2.00005,19],"+X",[7,2.0001,15]],
    [[-4,2,12],"-Y",[1,2,15]],
    [[3,2.0002,18],"+Y",[1,2.0002,15]],
    [[4,2.00015,10],"-Z",[1,2.0001,10]],
    [[5,2.00001,20],"+Z",[1,2.0001,20]]
  ]) {
    assert.equal(boxFace(box,hit),side);
    const guides=[];
    const point=snapPoint({},"B1"+side,[box],guides);
    assert.ok(point.every((x,i)=>Math.abs(x-centre[i])<1e-12));
    assert.equal(guides.length,4);
    const axis="XYZ".indexOf(side[1]);
    for(const [i,[a,b]] of guides.entries()) {
      assert.equal(a[axis],point[axis]);
      assert.deepEqual(b,guides[(i+1)%4][0]);
      assert.ok(a.every((x,j)=>x===box.min[j] || x===box.max[j]));
    }
  }
  assert.equal(boxFace(box,box.min),"-X");
});

test("A real crossing can be interior or at an end, but never skew, parallel or beyond an end",()=>{
  const net={
    nodes:[[-1,0,1],[1,0,3],[0,-2,2],[0,2,2]].map((position,id)=>({position,id})),
    edges:[{id:7,from:0,to:1},{id:12,from:2,to:3}]
  };
  const guides=[];
  assert.deepEqual(snapPoint(net,"E7/E12",[],guides),[0,0,2]);
  assert.deepEqual(guides,net.edges.map(e=>[net.nodes[e.from].position,net.nodes[e.to].position]));
  const cross=()=>snapPoint(net,"E12/E7",[]);
  // Same apparent intersection in a top view, separated by just 0.01 mm.
  net.nodes[2].position=[0,-2,2.00001];
  net.nodes[3].position=[0,2,2.00001];
  assert.throws(cross,/intersect in 3D/);
  net.nodes[2].position=[0,-2,2];
  net.nodes[3].position=[0,-1,2];
  assert.throws(cross,/intersect in 3D/);
  net.nodes[3].position=[0,0,2];
  assert.deepEqual(cross(),[0,0,2]);
  net.nodes[2].position=[2,0,4];
  assert.throws(cross,/Parallel/);
});

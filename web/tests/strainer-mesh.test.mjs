import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { drawStrainer } from "../src/strainer-mesh.ts";
import { strainerFrame } from "../src/strainer.ts";
import { MeshBatch } from "../src/viewer-parts.ts";
import { HEX } from "../src/viewer-components.ts";
import { exactPipeOdM } from "../src/pipe-od.ts";

const od=exactPipeOdM(100);
const edge={id:49,from:1,to:2,kind:{kind:"pipe",dn:100}};
const net = end => ({edges:[edge],nodes:[{id:1,position:[1,-2,3]},{id:2,position:end}]});
const spec = (kind,flow,rollDeg) => ({kind,flow,rollDeg,lengthMm:480,bodyDiaMm:214,branchDiaMm:kind==="y"?163:198,projectionMm:kind==="y"?334:270,pullMm:400});

for(const kind of ["y","basket"]) test(kind+" strainer fits both declared cylinders including the cover hardware",()=>{
  for(const flow of ["forward","reverse"]) for(const roll of [-120,0,65,180]) {
    for(const end of [[4,-2,3],[1,-2,-3],[1,-2,10],[-1,3,2]]) for(const segments of [14,24]) {
      const standard=spec(kind,flow,roll);
      const tight={...standard,bodyDiaMm:od*1000+0.1,branchDiaMm:90,lengthMm:25,projectionMm:140};
      for (const d of [standard,tight]) {
        const f=strainerFrame(net(end),edge,d), center=new THREE.Vector3(...f.center);
        const x=new THREE.Vector3(...f.axis), arm=new THREE.Vector3(...f.branch);
        const half=d.lengthMm/2000, projection=d.projectionMm/1000;
        const tolerance=1e-7;
        let paints=0, mark=0, capBolts=0, capEnd=0, inlet=0, outlet=0;
        drawStrainer({add(finish,geometry,matrix,color,key) {
          assert.equal(key,"edge:49");
          assert.ok(["paint","metal"].includes(finish));
          if(color.kind==="edge"){
            assert.equal(color.edgeId,49);
            assert.equal(color.role,"body");
            paints++;
          }
          const axis=new THREE.Vector3().setFromMatrixColumn(matrix,0);
          const branch=axis.dot(arm)>0.999999;
          assert.ok(branch || axis.dot(x)>0.999999);
          if(branch && color.hex===HEX.bolt) capBolts++;
          const position=geometry.getAttribute("position"), normal=geometry.getAttribute("normal");
          const point=new THREE.Vector3();
          let low=Infinity, high=-Infinity;
          for(let i=0; i<position.count; i++) {
            point.fromBufferAttribute(position,i).applyMatrix4(matrix).sub(center);
            const axial=point.dot(axis);
            const radial=point.addScaledVector(axis,-axial).length();
            assert.ok(radial <= (branch?d.branchDiaMm:d.bodyDiaMm)/2000+tolerance);
            assert.ok(Math.abs(point.fromBufferAttribute(normal,i).length()-1)<1e-5);
            low=Math.min(low,axial);high=Math.max(high,axial);
          }
          if(branch) {
            assert.ok(low>=-tolerance);
            assert.ok(high<=projection+tolerance);
            capEnd=Math.max(high,capEnd);
          } else {
            inlet=Math.min(inlet,low);outlet=Math.max(outlet,high);
            if(color.hex===HEX.flowArrow && low>0) mark++; // Triangle points downstream.
          }
          geometry.dispose();
        }},edge.id,f,d,od,segments);
        assert.ok(paints>0 && capBolts>=4);
        assert.equal(mark,2);
        assert.ok(Math.abs(half+inlet)<tolerance && Math.abs(half-outlet)<tolerance);
        assert.ok(Math.abs(capEnd-projection)<tolerance);
      }
    }
  }
});
test("one pair of existing batches keeps the selection key on casting, plates and hardware",()=>{
  const batches=new Map();
  const sink={add(finish,...args) {
    if(!batches.has(finish)) batches.set(finish,new MeshBatch(new THREE.MeshStandardMaterial({vertexColors:true})));
    batches.get(finish).add(...args);
  }};
  for(const kind of ["y","basket"]) {
    const d=spec(kind,"forward",10);
    drawStrainer(sink,49,strainerFrame(net([3,4,5]),edge,d),d,od);
  }
  assert.deepEqual([...batches.keys()].sort(),["metal","paint"]);
  for (const batch of batches.values()) {
    const mesh=batch.build(false);
    const part=batch.partGeometry("edge:49");
    assert.equal(mesh.geometry.getAttribute("position").count,part.getAttribute("position").count);
    assert.equal(mesh.geometry.index.count,part.index.count);
    batch.recolor(()=>new THREE.Color(0xff0000),["edge:49"]);
    const colors=mesh.geometry.getAttribute("color");
    for(let i=0;i<colors.count;i++) assert.equal(colors.getX(i),1);
    part.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

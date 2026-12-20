import {test} from "node:test";
import assert from "node:assert/strict";
import {inspectBoxes,nearestBox,roundRoute} from "../src/bypass-clearance.ts";
import {layouts,routeRack,seatSites} from "../src/bypass-rack.ts";
import {StructuralLayer} from "../src/structure.ts";

const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,actual+" vs "+expected);
test("segment to box checks inner minima, crossings, corners and coincident stations",()=>{
  const box={min:[1,1,1],max:[2,2,2]};
  near(nearestBox([0,0,0],[3,3,3],box).distance,0);
  near(nearestBox([1,1,1],[1,1,1],box).distance,0);
  near(nearestBox([0,0,0],[0,0,0],box).distance,Math.sqrt(3));
  const hit=nearestBox([-1,2,1.5],[2,-1,1.5],box);
  near(hit.distance,Math.sqrt(0.5));
  assert.deepEqual(hit.point,[0.5,0.5,1.5]);
  assert.deepEqual(hit.target,[1,1,1.5]);
});
test("quarter-turn hits an obstacle missed by both straight axes, including between chord samples",()=>{
  const path=[[-2,0,0],[0,0,0],[0,2,0]];
  const sweep=roundRoute(path,[1,0],[0.01,0.01]);
  const theta=23.5*Math.PI/96;
  const p=[-1+Math.sin(theta),1-Math.cos(theta),0.011];
  const box={id:"v",name:"Vessel",min:p,max:p,marginM:0.0001};
  for(let i=1;i<3;i++) assert.ok(nearestBox(path[i-1],path[i],box).distance>0.2);
  const {closest,conflicts}=inspectBoxes(sweep,[box],0.0009);
  assert.deepEqual(conflicts,["Vessel"]);
  near(closest.chordErrorM,1-Math.cos(Math.PI/192));
  assert.ok(closest.gapM<0.0009 && closest.gapM>0.0007);
  near(sweep.points[25][0],Math.SQRT1_2-1);
  near(sweep.points[25][1],1-Math.SQRT1_2);
});
test("projection uses placed steel, excludes sloping and axis-only members and checks beam ends",()=>{
  const data={members:[
    {id:3,attrs:{sectionId:1},start:[-2,4,2.6],end:[2,4,2.6]},
    {id:4,attrs:{sectionId:1},start:[-2,4,2.6],end:[2,4,4]},
    {id:5,attrs:{},start:[-2,6,2.6],end:[2,6,2.6]}
  ],sections:{1:{shape:"rect",b:0.15,h:0.2}},skipped:0};
  const layer=new StructuralLayer(data);
  layer.place({translationM:[0,1,0],rotationZDeg:90});
  const rack=routeRack(layer,"R");
  assert.equal(rack.boxes.length,2);
  assert.equal(rack.omitted,1);
  assert.equal(rack.beams.length,1);
  const sites=(y,maxGap)=>seatSites([9,y,3],[0,y,3],0.2,0.2,0.1,rack,maxGap);
  const [s]=sites(0,0.21);
  near(s.alongM,6);
  near(s.coordinateM,3);
  assert.equal(s.member,3);
  assert.ok(Math.abs(s.gapM-0.2)<1e-7);
  assert.deepEqual(sites(0,0.19),[]);
  assert.deepEqual(sites(1.95,0.21),[]);
  layer.dispose();
});
test("rack search never fabricates a support and bounds its candidate count",()=>{
  assert.deepEqual(layouts([]),[[]]);
  assert.equal(layouts([{alongM:2},{alongM:2}]).length,2);
  const all=layouts(Array.from({length:30},(_,i)=>({alongM:i})));
  assert.equal(all.length,11);
  assert.ok(all.every(c=>c.length<2 || c[1].alongM>c[0].alongM));
  assert.ok(all.some(c=>c[0]?.alongM===0 && c[1]?.alongM===29));
});

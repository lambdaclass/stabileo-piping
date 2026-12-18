import test from "node:test";
import assert from "node:assert/strict";
import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { pickStation } from "../src/wave-pick.ts";

const path = (xyz,fractions = [0,.25,.5,.75,1]) => {
  const points = xyz.map(p => new Vector3(...p)), distance = [0];
  for (let i=1;i<points.length;i++) distance.push(distance[i-1]+points[i].distanceTo(points[i-1]));
  return {points,distance,pipe:{fractions},visible:true};
};
const ortho = new OrthographicCamera(-5,5,5,-5,.1,20);
const perspective = new PerspectiveCamera(90,1,.1,20);
function pick(paths,camera,xyz,visible=()=>true) {
  const p = new Vector3(...xyz).project(camera);
  return pickStation(paths,camera,500,500,250*(1+p.x),250*(1-p.y),visible);
}

test("station snapping follows path length and irregular saved fractions",()=>{
  const elbow = path([[-2,0,-5],[0,0,-5],[0,2,-5]],[0,.4,.8,1]);
  assert.deepEqual(pick([elbow],ortho,[0,1.4,-5]),{pipe:0,station:2});
  assert.deepEqual(pick([elbow],ortho,[0,1.8,-5]),{pipe:0,station:3});
  assert.equal(pick([elbow],ortho,[1,1,-5]),undefined);
  assert.equal(pick([elbow],ortho,[0,1,-5],p=>p.y<0),undefined);
});

test("perspective picks correct foreshortening, reject hidden or behind-camera pipes and prefer the near crossing",()=>{
  const sloped = path([[-1,0,-2],[1,0,-10]]);
  assert.deepEqual(pick([sloped],perspective,[0,0,-6]),{pipe:0,station:2});
  const vertical = path([[0,-1,-3],[0,1,-3]]);
  assert.deepEqual(pick([sloped,vertical],perspective,[0,0,-3]),{pipe:1,station:2});
  vertical.visible=false;
  assert.deepEqual(pick([sloped,vertical],perspective,[0,0,-3]),{pipe:0,station:2});
  assert.equal(pick([path([[-1,0,2],[1,0,2]])],perspective,[0,0,-3]),undefined);
  assert.deepEqual(pick([path([[-1,0,2],[1,0,-6]])],perspective,[0,0,-2]),{pipe:0,station:2});
});

test("the retained station must be on screen and inside the section before ranking hits",()=>{
  const wide=path([[-12,0,-2],[12,0,-2]],[0,1]);
  assert.equal(pick([wide],ortho,[0.1,0,-2]),undefined);
  assert.equal(pick([wide],perspective,[0.1,0,-2]),undefined);
  const vertical=path([[0,-9,-2],[0,9,-2]],[0,1]);
  assert.equal(pick([vertical],ortho,[0,.1,-2]),undefined);
  const front=path([[-4,0,-2],[4,0,-2]],[0,1]);
  const rear=path([[-4,0,-5],[4,0,-5]]);
  const inside=p=>Math.abs(p.x)<=1;
  assert.equal(pick([front],ortho,[.1,0,-2],inside),undefined);
  for (const paths of [[front,rear],[rear,front]]) {
    assert.deepEqual(pick(paths,ortho,[.1,0,-2],inside),{pipe:paths.indexOf(rear),station:2});
  }
});

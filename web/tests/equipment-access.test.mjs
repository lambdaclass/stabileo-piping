import {test} from "node:test";
import assert from "node:assert/strict";
import {Matrix4} from "three";
import {envelope} from "../src/envelopes.ts";
import {accessContext,accessDirections} from "../src/equipment-access.ts";
import {moveClearance} from "../src/move-clearance.ts";

const node=(id,position)=>({id,position,support:{kind:"free"}});
const base=()=>({
  nodes:[node(1,[-1,0,0]),node(2,[1,0,0])],
  edges:[{id:10,from:1,to:2,kind:{kind:"pump"}}],obstacles:[]
});
const input={direction:"+Y",start:.5,depth:1,width:.5,height:.25};

test("six signed directions measure from the port midpoint and avoid existing IDs",()=>{
  const net=base();
  net.obstacles.push({id:"ACCESS-E10-1",min:[4,4,4],max:[5,5,5]});
  const before=structuredClone(net),ctx=accessContext(net,10);
  for (const direction of accessDirections) {
    const {box,hits}=ctx.inspect({...input,direction});
    const axis="XYZ".indexOf(direction[1]),sign=direction[0]==="+"?1:-1;
    const sizes=[.5,.25];
    sizes.splice(axis,0,1);
    assert.deepEqual(box.max.map((x,i)=>x-box.min[i]),sizes);
    assert.equal(box.min[axis],sign-.5);
    assert.equal(box.max[axis],sign+.5);
    assert.equal(box.id,"ACCESS-E10-2");
    assert.deepEqual(hits,[]);
  }
  assert.deepEqual(net,before);
});

test("catalog bounds include local rotation and offset, and the selected face can touch",()=>{
  const spec={anchor:"edge",id:10,part:"motor",shape:"box",offsetM:[0,.25,0],
    rotationDeg:[0,0,90],sizeM:[2,1,1]};
  const body=envelope(spec,new Matrix4());
  const ctx=accessContext(base(),10,[body]);
  assert.ok(Math.abs(ctx.face("+Y")-1.25)<1e-10);
  assert.ok(Math.abs(ctx.face("-Y")-.75)<1e-10);
  assert.deepEqual(ctx.inspect(input).hits,["Selected equipment envelope"]);
  assert.deepEqual(ctx.inspect({...input,start:ctx.face("+Y")}).hits,[]);
  const cylinder=envelope({...spec,shape:"cylinderZ",lengthM:2,diameterM:1},new Matrix4());
  assert.ok(accessContext(base(),10,[cylinder]).face("+Y")>.75);
});

test("the access preview and a subsequent move enforce the same insulated clearance",()=>{
  const net=base();
  for (const [distance,blocked] of [[.13714,true],[.13716,false]]) {
    net.nodes.splice(2,2,node(3,[-1,1.5+distance,0]),node(4,[1,1.5+distance,0]));
    net.edges[1]={id:20,from:3,to:4,kind:{kind:"pipe",dn:100,insulationThicknessM:.03}};
    const {box,hits,gap}=accessContext(net,10).inspect(input);
    assert.ok(Math.abs(gap-(distance-.05715-.03))<1e-10);
    assert.deepEqual(hits,blocked?["Pipe E20"]:[]);
    const moved=moveClearance({...net,obstacles:[box]},new Set([3]));
    assert.equal(moved.conflicts.length,Number(blocked));
  }
});

test("access includes obstacle margin, rack and other equipment, and lists omitted members",()=>{
  const net=base();
  net.obstacles.push({id:"bay",min:[.3,1,0],max:[1,2,1],marginM:.06});
  const rack={boxes:[{id:"beam",min:[0,1,0],max:[1,1.1,1]}],omitted:2};
  net.edges.push({id:20,from:1,to:2,kind:{kind:"valve"}});
  const v=envelope({anchor:"edge",id:20,part:"Actuator",shape:"box",sizeM:[1,2,1],
    offsetM:[0,0,0],rotationDeg:[0,0,0]},new Matrix4());
  const ctx=accessContext(net,10,[v],rack);
  assert.deepEqual(ctx.inspect(input).hits,["bay","beam","Actuator E20"]);
  assert.deepEqual(ctx.warnings,["2 rack members omitted."]);
  assert.match(accessContext(net,10).warnings.join(" "),/E20/);
});

test("bad dimensions, ambiguous IDs and missing or rigid equipment cannot become reservations",()=>{
  const net=base(),ctx=accessContext(net,10);
  for (const bad of [{direction:"Z"},{start:-1},{depth:NaN},{width:.049},{height:Infinity},{start:1e30}])
    assert.throws(()=>ctx.inspect({...input,...bad}));
  assert.throws(()=>accessContext({...net,stressData:{sections:{10:{rigidMassKg:0}}}},10),/pump or valve/);
  assert.throws(()=>accessContext({...net,edges:[...net.edges,...net.edges]},10),/duplicate/);
  assert.throws(()=>accessContext({...net,nodes:[]},10),/equipment node/);
});

test("comparison brackets the first obstruction, includes margins and never shortens the request",async()=>{
  const {compareAccess}=await import("../src/equipment-access.ts");
  const net=base();
  net.obstacles.push({id:"far",min:[-.5,1.35,0],max:[.5,1.36,1]},
    {id:"rail",marginM:.05,min:[-.5,1.0505,0],max:[.5,1.3,1]},
    {id:"wall",min:[.53,0,0],max:[.59,1,1]});
  const ctx=accessContext(net,10);
  const rows=compareAccess(ctx,input);
  assert.deepEqual(rows.map(r=>r.direction),accessDirections);
  const along=rows.find(r=>r.direction==="+Y");
  assert.equal(along.freeMm,500);
  assert.deepEqual(along.first,["rail"]);
  assert.deepEqual(along.requested,ctx.inspect(input));
  assert.deepEqual(rows.find(r=>r.direction==="+X").freeMm,null);
  assert.equal(rows.find(r=>r.direction==="-Y").freeMm,1000);
  assert.throws(()=>compareAccess(ctx,{...input,depth:Infinity}));
});

test("withdraw a rotated catalog part from each face, preserving transverse offsets and checking neighbouring parts",async()=>{
  const {compareAccess}=await import("../src/equipment-access.ts");
  const spec={anchor:"edge",id:10,part:"motor",shape:"box",sizeM:[.4,.8,.6],
    offsetM:[-.7,.1,.2],rotationDeg:[0,0,90]};
  const frame=new Matrix4().makeRotationZ(Math.PI/2);
  const part=envelope(spec,frame);
  const body=envelope({...spec,part:"body",offsetM:[0,0,0],sizeM:[.5,.6,.4]},frame);
  const ctx=accessContext(base(),10,[part,body]);
  const settings={...input,part:"motor",padding:.05,start:NaN,width:NaN,height:NaN};
  for(const {direction,requested:{box,shift}} of compareAccess(ctx,settings)){
    const axis="XYZ".indexOf(direction[1]),sign=direction[0]==="+"?1:-1;
    const mid=[-.1,-.7,.2],radius=[.2,.4,.3];
    for (let i=0;i<3;i++){
      const face=mid[i]+sign*radius[i];
      assert.ok(Math.abs(box.min[i]-(i===axis?face+Math.min(0,sign):mid[i]-radius[i]-.05))<1e-12);
      assert.ok(Math.abs(box.max[i]-(i===axis?face+Math.max(0,sign):mid[i]+radius[i]+.05))<1e-12);
      assert.equal(shift[i],i===axis?sign:0);
    }
  }
  assert.deepEqual(ctx.inspect(settings).hits,["body E10"]);
  assert.deepEqual(ctx.inspect({...settings,direction:"-Y"}).hits,[]);
  assert.throws(()=>ctx.inspect({...settings,padding:-.1}));
  assert.throws(()=>ctx.inspect({...settings,padding:NaN}));
  assert.throws(()=>ctx.inspect({...settings,part:"stem"}));
  assert.throws(()=>accessContext(base(),10,[part,part]));
});

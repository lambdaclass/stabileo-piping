import {test} from "node:test";
import assert from "node:assert/strict";
import {moveClearance} from "../src/move-clearance.ts";

const node=(id,position)=>({id,position,support:{kind:"free"}});
const edge=(id,from,to,options={})=>({id,from,to,kind:{kind:"pipe",dn:100,schedule:"40",...options}});
const box=(min,max=min,marginM=0)=>({id:"bay",name:"Vessel bay",min,max,marginM});
const check=(net,...nodes)=>moveClearance(net,new Set(nodes));
const base=()=>({
  nodes:[node(1,[0,0,0]),node(2,[2,0,0]),node(3,[2,2,0]),node(4,[4,2,0])],
  edges:[edge(1,1,2),edge(2,2,3),edge(3,3,4)],obstacles:[]
});

test("affected neighbours include insulation, obstacle margin and a 50 mm gap without editing the draft",()=>{
  const net=base();
  net.edges[0].kind.insulationThicknessM=.03;
  // DN 100 OD 114.3 mm plus 30 mm of insulation, 100 mm margin, 50 mm gap.
  net.obstacles.push(box([1,.23714,0],[1.2,.4,.5],.1));
  const snapshot=structuredClone(net);
  assert.deepEqual(check(net,2,3),{conflicts:[{ids:[1],message:"E1 near obstacle Vessel bay"}],warnings:[]});
  assert.deepEqual(net,snapshot);
  net.obstacles[0].min[1]=.23716;
  assert.deepEqual(check(net,2,3).conflicts,[]);
});

test("both pipe jackets count, shared endpoints and unrelated crossings stay out of scope",()=>{
  const net=base();
  net.edges[1].kind.insulationThicknessM=.02;
  net.nodes.push(node(5,[0,1,.21429]),node(6,[4,1,.21429]),node(7,[.5,.5,.21429]),node(8,[.5,1.5,.21429]));
  net.edges.push(edge(4,5,6,{insulationThicknessM:.03}),edge(5,7,8));
  assert.deepEqual(check(net,2,3).conflicts,[{ids:[2,4],message:"E2 near E4"}]);
  net.nodes[4].position[2]=net.nodes[5].position[2]=.21431;
  assert.deepEqual(check(net,2,3).conflicts,[]);
});

test("the full adjacent elbow is checked, including the half beyond the moved endpoints",()=>{
  const net=base();
  net.edges[0].kind.bendRadiusM=1;
  // Circle centered at (1,1). At 25 degrees from the inlet, both sharp axes are clear.
  const a=25*Math.PI/180;
  net.obstacles.push(box([1+Math.sin(a),1-Math.cos(a),.09]));
  assert.deepEqual(check(net,3).conflicts.map(c=>c.ids),[[1]]);
  net.obstacles=[box([2,0,0])];
  assert.deepEqual(check(net,3).conflicts,[]);
  net.nodes[1].support.kind="anchor";
  const atSharpCorner=check(net,3);
  assert.deepEqual(atSharpCorner.conflicts.map(c=>c.ids),[[2]]);
  assert.match(atSharpCorner.warnings.join(),/rounded envelope at N2/);
});

test("a third pipe near an oblique elbow is detected only once per pair",()=>{
  const c=Math.sqrt(3)/2, s=Math.SQRT1_2/2;
  const points=[[3*c,-3*s,-3*s],[0,0,0],[3*c,3*s,3*s],[1,-1,1],[1,1,-1]];
  const net={nodes:points.map((p,i)=>node(i+1,p)),edges:[edge(1,1,2,{bendRadiusM:1}),edge(2,2,3),edge(3,4,5)],obstacles:[]};
  const result=check(net,4,5);
  assert.ok(result.conflicts.some(c=>c.ids.includes(3)));
  assert.equal(new Set(result.conflicts.map(c=>c.ids.join())).size,result.conflicts.length);
  delete net.edges[0].kind.bendRadiusM;
  assert.deepEqual(check(net,4,5).conflicts,[]);
});

test("unknown envelope, invalid box and equipment are explicit while known obstacles still count",()=>{
  const net=base();
  net.edges[0].kind.dn=137;
  net.edges[2].kind.kind="valve";
  net.obstacles=[box([2,1,0]),box([1,0,0],[0,0,0])];
  const {conflicts,warnings}=check(net,2,3);
  assert.deepEqual(conflicts.map(c=>c.ids),[[2]]);
  assert.match(warnings.join(),/Unknown OD.*E1/);
  assert.match(warnings.join(),/pump and valve/);
  assert.match(warnings.join(),/Invalid obstacle/);
  net.nodes[0].position=[2,0,0];
  assert.match(check(net,2,3).warnings.join(),/Invalid pipe geometry/);
});

test("ignoring an equipment body never rounds a three-way junction",()=>{
  const net=base();
  net.edges[0].kind.bendRadiusM=1;
  net.nodes.push(node(5,[2,0,2]));
  net.edges.push({id:4,from:2,to:5,kind:{kind:"valve",dn:100}});
  net.obstacles.push(box([2,0,0]));
  assert.deepEqual(check(net,3).conflicts.map(c=>c.ids),[[2]]);
});

test("placed steel boxes include adjacent pipes and report every omitted profile",()=>{
  const net=base();
  const rack={name:"Steel",boxes:[{...box([1,.10714,0],[1.1,.35,.1]),name:"Rack M3"}],omitted:2};
  const candidate=()=>moveClearance(net,new Set([2,3]),rack);
  assert.deepEqual(candidate().conflicts,[{ids:[1],message:"E1 near Rack M3"}]);
  assert.match(candidate().warnings[0],/2 rack members omitted/);
  rack.boxes[0].min[1]=.10716;
  assert.deepEqual(candidate().conflicts,[]);
  rack.omitted=0;
  assert.deepEqual(candidate().warnings,[]);
});

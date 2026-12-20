import test from "node:test";
import assert from "node:assert/strict";
import {bypass} from "../src/bypass.ts";
import {pipeConflicts} from "../src/bypass-pipe-clearance.ts";

const node = (id, position) => ({
  id, position, support:{kind:"free"}, hydraulic:{kind:"junction",demandM3S:0}
});
const pipe = (id,from,to,bendRadiusM, dn=100) => ({
  id,from,to,material:"steel",kind:{kind:"pipe",dn,schedule:"40",roughnessM:0.00005,bendRadiusM}
});
const route = (net,direction="+Y",clearance=0) =>
  bypass(net,[1],direction,{minimum:1,clearance,rests:false},0).conflicts;
const base = () => ({nodes:[node(1,[0,0,0]),node(2,[10,0,0])],edges:[pipe(1,1,2)],obstacles:[]});

test("a new elbow reaches a crossing beyond both tangent axes",()=>{
  const net=base();
  // First corner at (.252,0). Both straight lines clear the 67.8 mm sum
  // of bare radii, but the distance to the arc is only 50.2 mm.
  const x=.252-.08, y=.08;
  assert.ok(Math.SQRT2*(.08-.152*(1-Math.SQRT1_2)) < .0678);
  net.nodes.push(node(3,[x,y,-1]),node(4,[x,y,1]));
  net.edges.push(pipe(2,3,4,undefined,15));
  assert.match(route(net).join(),/near E2/);
  assert.deepEqual(route(net,"-Y"),[]);
});

function crossing(corner) {
  const [x,y] = corner;
  return {
    nodes:[node(1,[0,0,-4]),node(2,[0,0,4]),node(3,[x-3,y,0]),node(4,[x,y,0]),node(5,[x,y+3,0])],
    // Reverse the second leg to exercise trimming at "to" on both pipes.
    edges:[pipe(1,1,2),pipe(2,3,4,1),pipe(3,5,4)],obstacles:[]
  };
}

test("a neighbouring elbow can block an otherwise clear layout or remove a phantom crossing",()=>{
  const d=1-Math.SQRT1_2;
  const hit=crossing([1+d,-d]);
  assert.ok(d>.1143);
  assert.match(route(hit,"+X").join(),/near E[23]/);
  delete hit.edges[1].kind.bendRadiusM;
  assert.deepEqual(route(hit,"+X"),[]);
  const clear=crossing([1,0]);
  assert.deepEqual(route(clear,"+X"),[]);
  // The stress compiler leaves a supported corner sharp.
  clear.nodes[3].support.kind="anchor";
  assert.match(route(clear,"+X").join(),/near E[23]/);
});

test("the unselected half of an inlet elbow is checked against third-party pipes",()=>{
  const net=base(), phi=25*Math.PI/180;
  const x=1-Math.cos(phi), y=-1+Math.sin(phi);
  net.nodes.push(node(3,[0,-3,0]),node(4,[x,y,-1]),node(5,[x,y,1]));
  net.edges.push(pipe(2,3,1,1),pipe(3,4,5));
  assert.deepEqual(route(net),["E2 near E3"]);
  net.edges.pop();
  assert.deepEqual(route(net),[]);
});

test("both jackets and required clearance count, including the larger jacket along the entire bend",()=>{
  // The closest radial line lies on the incoming side of the arc.
  const phi=35*Math.PI/180, r=1+.1143+.02+.03+.01;
  const net=crossing([2-r*Math.sin(phi),-1+r*Math.cos(phi)]);
  net.edges[0].kind.insulationThicknessM=.02;
  net.edges[2].kind.insulationThicknessM=.03;
  assert.deepEqual(route(net,"+X",.009),[]);
  assert.match(route(net,"+X",.011).join(),/near E2/);
  delete net.edges[2].kind.insulationThicknessM;
  assert.deepEqual(route(net,"+X",.011),[]);
  net.edges[2].kind.insulationThicknessM=-.01;
  assert.throws(()=>route(net,"+X"),/insulation.*E3/);
});

test("opposed arcs approach between chord stations and require both sagitta corrections",()=>{
  // Reflect the first elbow through the midpoint of the gap. The analytic
  // minimum is at half a chord on each bend, with a shared normal.
  const phi=10.5*Math.PI/96, nx=Math.sin(phi), ny=-Math.cos(phi);
  const radius=.05715, clearance=.05;
  function check(delta) {
    const spacing=2*radius+clearance+delta;
    const x=-2+(2+spacing)*nx, y=2+(2+spacing)*ny;
    const points=[[-3,0,0],[0,0,0],[0,3,0]];
    const reflected=points.map(([u,v])=>[x-u,y-v,0]);
    const nodes=points.concat(reflected).map((p,i)=>node(i+1,p));
    const edges=[pipe(1,1,2,1),pipe(2,2,3),pipe(3,4,5,1),pipe(4,5,6)];
    return pipeConflicts({nodes,edges},edges.slice(0,2),clearance,()=>radius);
  }
  assert.deepEqual(check(-.000005),["E1 near E3"]);
  assert.deepEqual(check(.000005),[]);
});

test("an oblique 120-degree elbow uses its full tangent in a tilted plane",()=>{
  // Directions from the corner form 60 degrees. The arc midpoint lies
  // one radius from the corner on their bisector.
  const c=Math.sqrt(3)/2, s=Math.SQRT1_2/2;
  const nodes=[[3*c,-3*s,-3*s],[0,0,0],[3*c,3*s,3*s],[1,-1,1],[1,1,-1]]
    .map((p,i)=>node(i+1,p));
  const edges=[pipe(1,1,2,1),pipe(2,2,3),pipe(3,4,5)];
  const check=()=>pipeConflicts({nodes,edges},[edges[2]],0,()=>.05715);
  assert.match(check().join(),/E3 near E[12]/);
  nodes[0].position=[1.75*c,-1.75*s,-1.75*s];
  // The first tangent (sqrt(3) m) no longer fits in 98% of that leg.
  assert.deepEqual(check(),[]);
});

test("non-neighbouring parts of the same reroute are checked without comparing two unrelated pipes",()=>{
  const net=base();
  net.nodes.push(node(3,[10,3,0]),node(4,[5,3,0]),node(5,[5,-3,0]));
  net.edges.push(pipe(2,2,3),pipe(3,3,4),pipe(4,4,5));
  const draft=bypass(net,[1,2,3,4],"+Z",{minimum:1,clearance:.05,rests:false},0);
  assert.ok(draft.conflicts.some(issue=>issue.includes("E1 near E")));
  const detached=base();
  detached.nodes.push(node(3,[5,4,0]),node(4,[5,6,0]),node(5,[4,5,0]),node(6,[6,5,0]));
  detached.edges.push(pipe(2,3,4),pipe(3,5,6));
  assert.deepEqual(route(detached),[]);
});

import {test} from "node:test";
import assert from "node:assert/strict";
import {clearanceTrials} from "../src/direct-move-search.ts";

const node=(id,position)=>({id,position,support:{kind:"free"},hydraulic:{kind:"junction",demandM3S:0}});
const pipe=(id,from,to)=>({id,from,to,kind:{kind:"pipe",dn:100,schedule:"40"}});
const box=(min,name="Bay")=>({name,min,max:min,marginM:0});
const net=()=>({
  nodes:[-2,0,4,6].map((x,i)=>node(i+1,[x,0,0])),
  edges:[pipe(1,1,2),pipe(2,2,3),pipe(3,3,4)],
  obstacles:[box([2,0,-.5])]
});
const search=(network,rack,dir="+Z",step=50,travel=500)=>[
  ...clearanceTrials(network,new Set([2]),[0,0,-.5],rack,dir,step,travel)
];

test("checks from the draft on each signed axis and stops at the first clear sample",()=>{
  for (const axis of [0,1,2]) for (const sign of [-1,1]) {
    const vec=(d)=>[0,1,2].map(i=>i===axis?d:0);
    const network=net();
    if (axis===0) for (const n of network.nodes) n.position=[0,n.position[0],0];
    network.obstacles=[box(axis===0?[.5,2,0]:axis===1?[2,.5,0]:[2,0,.5])];
    const before=structuredClone(network);
    const trials=[...clearanceTrials(network,new Set([2]),vec(.5),undefined,(sign>0?"+":"-")+"XYZ"[axis],50,2000)];
    assert.deepEqual(trials.map(t=>t.status),["blocked","blocked","clear"]);
    assert.deepEqual(trials.at(-1),{offset:vec(sign>0?.65:.35),count:3,total:40,travelMm:150,status:"clear"});
    assert.deepEqual(network,before);
  }
});

test("search checks the stretched neighbour against steel, plus the shifted pipe against other jackets",()=>{
  const network=net();
  const rack={name:"Steel",boxes:[box([-1,0,-.175],"Rack M7")],omitted:0};
  assert.equal(search(network).at(-1).count,3);
  assert.deepEqual(search(network,rack).at(-1),{offset:[0,0,-.1],count:8,total:10,travelMm:400,status:"clear"});
  network.nodes.push(node(5,[1,-1,.1]),node(6,[1,1,.1]));
  network.edges.push(pipe(4,5,6));
  network.edges[3].kind.insulationThicknessM=.05;
  assert.deepEqual(search(network,rack).map(t=>t.status),[...Array(9).fill("blocked"),"invalid"]);
  assert.equal(search(network,rack,"+Z",50,900).at(-1).count,17);
  rack.omitted=1;
  assert.equal(search(network,rack,"+Z",50,900).at(-1).status,"incomplete");
});

test("travel is a hard bound, incomplete and degenerate samples cannot win",()=>{
  const network=net();
  assert.deepEqual(search(network,undefined,"+Z",50,149).map(t=>t.travelMm),[50,100]);
  network.nodes[3].position=[4,0,-.35];
  assert.equal(search(network)[2].status,"invalid");
  network.nodes[3].position=[6,0,0];
  network.edges[2].kind.dn=137;
  assert.deepEqual(search(network,undefined,"+Z",100,350).map(t=>t.status),["blocked","incomplete","incomplete"]);
  network.nodes[1].support.kind="rest";
  assert.throws(()=>search(network),/support/);
});

test("search bounds reject invalid values before probing and allow lazy cancellation",()=>{
  const network=net();
  for (const [step,max] of [[0,50],[-1,1],[1,.5],[.5,2],[NaN,50],[2,Infinity],[10,5]])
    assert.throws(()=>search(network,undefined,"+Z",step,max),/whole mm/);
  assert.throws(()=>search(network,undefined,"+Z",1,401),/400 samples/);
  assert.throws(()=>search(network,undefined,"Z"),/signed global/);
  const trials=clearanceTrials(network,new Set([2]),[0,0,-.5],undefined,"+Z",1,400);
  assert.equal(trials.next().value.status,"blocked");
  trials.return();
  assert.equal(trials.next().done,true);
});

import {test} from "node:test";
import assert from "node:assert/strict";
import {previewRunMove} from "../src/direct-move-run.ts";

function model() {
  const nodes = [[0,0,3],[2,0,3],[2,3,3],[6,3,3],[6,3,5]].map((position,index)=>({
    id:index+1, position, support:{kind:"free"}, hydraulic:{kind:"junction",demandM3S:0}
  }));
  nodes[0].support.kind="anchor";
  const edges = [1,2,3,4].map(id=>({id,from:id,to:id+1,kind:{kind:"pipe"}}));
  return {nodes,edges};
}

test("whole run moves both stations once, leaving adjacent pipes connected and the source intact",()=>{
  const net=model();
  net.edges.push({id:5,from:2,to:5,kind:{kind:"pipe"}});
  const original=structuredClone(net);
  const draft=previewRunMove(net,2,[.5,-1,.25]);
  assert.deepEqual(draft.nodes.map(n=>n.position),[[0,0,3],[2.5,-1,3.25],[2.5,2,3.25],[6,3,3],[6,3,5]]);
  assert.deepEqual(draft.edges,original.edges);
  draft.nodes[0].support.kind="free";
  assert.deepEqual(net,original);
});

test("whole run protects supports, imposed loads and hydraulic boundaries at either end",()=>{
  for (const index of [1,2]) {
    for (const kind of ["anchor","rest","guide","lineStop","spring","flexible"]) {
      const net=model();
      net.nodes[index].support.kind=kind;
      assert.throws(()=>previewRunMove(net,2,[0,0,1]),new RegExp("N"+(index+1)+".*"+kind));
    }
    for (const value of [
      {hydraulic:{kind:"junction",demandM3S:.001}}, {hydraulic:{kind:"reservoir",totalHeadM:12}},
      {hydraulic:{kind:"tank"}}, {imposedDisplacementM:[0,.001,0]}, {externalLoadKn:[0,0,0,1,0,0]},
    ]) {
      const net=model();
      Object.assign(net.nodes[index],value);
      assert.throws(()=>previewRunMove(net,2,[0,0,1]),/fixed/);
    }
  }
});

test("whole run blocks moving equipment, rotating the connection at a fixed nozzle and imported bends",()=>{
  for (const kind of ["pump","valve"]) {
    const net=model();
    net.edges[3].kind.kind=kind;
    assert.throws(()=>previewRunMove(net,3,[0,0,1]),new RegExp(kind+" E4"));
    assert.throws(()=>previewRunMove(net,2,[0,0,1]),/direction/);
    assert.deepEqual(previewRunMove(net,2,[1,0,0]).nodes.slice(3),net.nodes.slice(3));
  }
  const net=model();
  net.stressData={sections:{2:{bendArc:1}}};
  assert.throws(()=>previewRunMove(net,2,[1,0,0]),/straight/);
  assert.throws(()=>previewRunMove(net,3,[1,0,0]),/imported bend/);
});

test("whole run rejects invalid offsets, coincident stations and overlapping connections",()=>{
  const net=model();
  for (const [offset,reason] of [
    [[0,0,0],/No change/],[[0,NaN,0],/finite/],[[-2,0,0],/coincide/],[[-2,-1,0],/overlap/],
  ]) assert.throws(()=>previewRunMove(net,2,offset),reason);
  assert.deepEqual(net,model());
});

test("group move translates shared stations once in either selection order",()=>{
  const net=model();
  const before=structuredClone(net);
  const result=previewRunMove(net,new Set([2,3]),[.5,-1,.25]);
  assert.deepEqual(result.nodes.map(n=>n.position),[[0,0,3],[2.5,-1,3.25],[2.5,2,3.25],[6.5,2,3.25],[6,3,5]]);
  assert.deepEqual(result.edges,net.edges);
  assert.deepEqual(previewRunMove(net,new Set([3,2]),[.5,-1,.25]),result);
  assert.deepEqual(net,before);
});

test("one locked group member rejects the entire translation",()=>{
  const net=model();
  net.nodes[4].support={kind:"guide"};
  const before=structuredClone(net);
  for (const [ids,reason] of [
    [[2,3,4],/N5.*guide/],[[2,1],/N1.*anchor/],[[2,9],/existing/],[[],/existing/],
  ]) assert.throws(()=>previewRunMove(net,new Set(ids),[.5,-1,.25]),reason);
  assert.deepEqual(net,before);
});

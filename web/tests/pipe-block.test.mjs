import { test } from "node:test";
import assert from "node:assert/strict";
import { applySheet, cellErrors, editablePipes, fillRange, pasteBlock, pasteRange, pipeCells, pipeRange } from "../src/pipe-sheet.ts";

const area=(dn,schedule)=>dn===150 && ["40","80"].includes(schedule) ? .003 : undefined;
function example(){
  return {materials:{steel:{},alloy:{}},stressData:{sections:{3:{}},inlineComponents:{4:{}}},
    edges:Array.from({length:69},(_,i)=>({id:i+1,name:"Pipe "+i,material:"steel",
      kind:{kind:"pipe",dn:150,schedule:"40",roughnessM:0.00004512345678912345}}))};
}

test("A reversed range fills draft properties across a page, skips locks and preserves both snapshots",()=>{
  const network=example(), original=structuredClone(network);
  const rows=editablePipes(network).filter(e=>e.id!==61);
  const first=pasteBlock(rows,new Map(),58,2,"80\talloy");
  const result=fillRange(rows,first,pipeRange(61,3,58,2));
  assert.equal(first.size,1);
  assert.deepEqual([...result.keys()],[62,63,64,65]);
  const applied=applySheet(network,result,area);
  for(const [i,e] of applied.edges.entries()){
    const was=original.edges[i];
    assert.deepEqual(e,result.has(e.id)?{...was,material:"alloy",kind:{...was.kind,schedule:"80"}}:was);
  }
  assert.deepEqual(network,original);
  assert.deepEqual(first.get(62),result.get(62));
});

test("Invalid unit text, a material error and a coupled insulation error all block the same paste",()=>{
  const network=example(), original=structuredClone(network), rows=editablePipes(network);
  const target=pipeRange(59,3,60,7);
  const block="alloy\t0.03\t.1\t25\t90\r\nmissing\t0.04 in\t.5 psi\t25\t0\r\n";
  // A comma is refused before any cell of the block reaches the draft.
  const untouched=new Map();
  assert.throws(()=>pasteRange(rows,untouched,target,block.replace("0.04 in","0,04")),/row 2, column 2 contains a comma/);
  assert.equal(untouched.size,0);
  const {draft}=pasteRange(rows,untouched,target,block);
  const edge=rows[60];
  assert.deepEqual([...cellErrors(edge,draft.get(edge.id),network,area).keys()],[3,4,5,6]);
  assert.throws(()=>applySheet(network,draft,area),/material ID/);
  assert.deepEqual(network,original);
  const fixed=fillRange(rows,draft,pipeRange(59,3,60,7));
  const applied=applySheet(network,fixed,area);
  assert.equal(applied.edges[edge.id-1].kind.insulationThicknessM,.025);
  assert.equal(applied.edges[edge.id-1].kind.roughnessM,.03/1000);
  assert.equal(draft.get(edge.id)[4],"0.04 in");
});

test("Shape errors leave the prior draft intact and numeric underflow cannot silently clear a cell",()=>{
  const net=example(), rows=editablePipes(net), edge=rows[0];
  const prior=pasteBlock(rows,new Map(),0,0,"Keep");
  for(const data of ['"two\nlines"',"a\tb\nc","x","x\ny\nz"])
    assert.throws(()=>pasteRange(rows,prior,pipeRange(0,0,1,0),data));
  assert.throws(()=>fillRange(rows,prior,pipeRange(0,2,rows.length,4)),/exceeds/);
  assert.deepEqual([...prior],[[1,["Keep",...pipeCells(edge).slice(1)]]]);
  for(const input of ["", "1e-600", "1e-322","1e999","-1","2 mm"]){
    const invalid=pasteBlock(rows,prior,0,4,input);
    assert.throws(()=>applySheet(net,invalid,area),/Roughness/);
  }
  assert.throws(()=>pasteBlock(rows,prior,0,4,"1,234"),/contains a comma/);
  assert.deepEqual([...prior],[[1,["Keep",...pipeCells(edge).slice(1)]]]);
});

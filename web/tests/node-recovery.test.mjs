import test from "node:test";
import assert from "node:assert/strict";
import { draftStore, draftKey } from "../src/node-recovery.ts";
import { NodeDraft, nodeWorksheet } from "../src/node-sheet.ts";
import { pipeRange } from "../src/pipe-sheet.ts";

function setup(t) {
  const data = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
  Object.defineProperty(globalThis,"sessionStorage",{configurable:true, value:{
    getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k)
  }});
  t.after(()=>{ if (old) Object.defineProperty(globalThis,"sessionStorage",old); else delete globalThis.sessionStorage; });
  const net = {name:"Public demo", nodes:[
    {id:10, name:"Anchor", position:[0,0,0], support:{kind:"anchor"}},
    {id:20, name:"Point", position:[1,0,0], support:{kind:"free"}},
  ],edges:[]};
  const key = draftKey({modelId:"a".repeat(32),revision:1});
  const basis = JSON.stringify(net), sheet = nodeWorksheet(net), store = draftStore(key,basis);
  const draft = sheet.write(net.nodes,new NodeDraft(),pipeRange(1,4,1,6),[["Gude","","0"]]);
  return {data,net,key,basis,sheet,store,draft};
}

test("tab draft only follows exact solved inputs, project ID and revision, even across identical model names", t=>{
  const {data,net,key,basis,sheet,store,draft} = setup(t);
  store.save(draft);
  assert.ok(!data.get(key).includes(net.name));
  for(const other of [{modelId:"b".repeat(32),revision:1},{modelId:"a".repeat(32),revision:2}]) {
    const different = draftKey(other);
    assert.equal(draftStore(different,basis).read(sheet.byId),undefined);
    data.set(different,data.get(key));
    assert.throws(()=>draftStore(different,basis).read(sheet.byId));
  }
  assert.throws(()=>draftStore(key,basis.replace("Anchor","Point")).read(sheet.byId));
  assert.throws(()=>store.read(new Map()));
  data.set(key,data.get(key).replace("Gude","Free"));
  assert.throws(()=>store.read(sheet.byId));
  store.clear();
  assert.equal(store.read(sheet.byId),undefined);
});

test("revalidate stored edits including explicit blanks, reject corrupt snapshots without changing inputs", t=>{
  const {net,basis,sheet,store,draft} = setup(t);
  store.save(draft);
  const saved = store.read(sheet.byId);
  const fixed = sheet.write(net.nodes,saved,pipeRange(1,4),[["Guide"]]);
  assert.throws(()=>sheet.apply(fixed),/Gap/);
  const complete = sheet.write(net.nodes,fixed,pipeRange(1,5),[["3"]]);
  assert.deepEqual(sheet.apply(complete).nodes[1].support,{kind:"guide",clearanceM:.003,friction:0});
  for (const corrupt of [
    d=>d.set(3,d.get(20)), d=>d.get(20).pop(), d=>d.get(20)[0]=true,
    d=>d.blanks.set(20,new Set([4])),d=>d.blanks.set(20,new Set([6])),
  ]) {
    const invalid = new NodeDraft();
    invalid.set(20,[...draft.get(20)]);
    corrupt(invalid);
    store.save(invalid);
    assert.throws(()=>store.read(sheet.byId));
  }
  assert.equal(JSON.stringify(net),basis);
});

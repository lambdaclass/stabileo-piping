import {test} from "node:test";
import assert from "node:assert/strict";
import {checkRules,planStations,readMembers} from "../src/bypass-rack.ts";

const sites=Array.from({length:10},(_,i)=>({member:23+i,alongM:1+i}));
const rules={limit:6,required:[],excluded:[]};
test("station policies validate the rack, reject contradictions and never silently change a requested rest",()=>{
  const rack={beams:[{id:1},{id:3}]};
  assert.deepEqual(readMembers("M1, 3 m1",rack),[1,3]);
  assert.throws(()=>readMembers("M13",rack),/horizontal beam/);
  assert.throws(()=>readMembers("1.5",rack),/IDs/);
  assert.throws(()=>checkRules({...rules,limit:9},4),/stations/);
  assert.throws(()=>checkRules({...rules,required:[1],excluded:[1]},1),/both/);
  assert.throws(()=>checkRules({...rules,required:[1,3]},1),/More required/);
  const absent=planStations(sites,2,{...rules,required:[1]});
  assert.deepEqual(absent.missing,[1]);
  assert.deepEqual(absent.choices,[]);
});
test("all subsets up to four rests, with a bounded search and reserved positions",()=>{
  const six=sites.slice(0,6);
  assert.equal(planStations(six,4,rules).choices.length,57);
  assert.equal(planStations(sites,4,{...rules,limit:8}).choices.length,163);
  assert.deepEqual(planStations(six,4,{...rules,limit:4}).pool.map(s=>s.member),[23,25,26,28]);
  const {pool,choices}=planStations(sites,4,{limit:4,required:[24,27],excluded:[23]});
  assert.deepEqual(pool.map(s=>s.member),[24,25,27,32]);
  assert.deepEqual(choices.map(c=>c.map(s=>s.member)),[[24,27],[24,25,27],[24,27,32],[24,25,27,32]]);
  const same=[sites[0],{...sites[1],alongM:1}];
  assert.equal(planStations(same,1,{...rules,required:[24]}).pool[0].member,24);
  assert.deepEqual(planStations(same,2,{...rules,required:[23,24]}).choices,[]);
});

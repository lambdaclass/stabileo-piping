import {test} from "node:test";
import assert from "node:assert/strict";
import {pairRoutes} from "../src/bypass-pairs.ts";

function row(profile,hash="a") {
  return {
    result:{networkSha256:hash.repeat(64),status:"pass",ratio:0.2,velocity:1,cost:200},
    sites:[],rackCheck:{status:"within",reviews:[{
      conditionId:"HOT",networkFingerprint:hash.repeat(16),studyFingerprint:profile.repeat(16),
    }]},
  };
}

test("pairing requires a unique original, identical revisions and reproducible pipe results",()=>{
  const a=row("1"),b=row("2");
  assert.deepEqual(pairRoutes([a],[b]),[{a:0,b:0}]);
  assert.throws(()=>pairRoutes([],[b]),/original/);
  assert.throws(()=>pairRoutes([a],[b,b]),/duplicate/);
  assert.throws(()=>pairRoutes([a],[row("2","c")]),/original/);
  assert.throws(()=>pairRoutes([a],[row("2","")]),/revision/);
  assert.throws(()=>pairRoutes([a],[a]),/identity/);
  for (const key of ["ratio","velocity","cost","status"]) {
    const changed=structuredClone(b);
    changed.result[key]=key==="status"?"fail":7;
    assert.throws(()=>pairRoutes([a],[changed]),/network results/);
  }
  for (const key of ["conditionId","networkFingerprint"]) {
    const changed=structuredClone(b);
    changed.rackCheck.reviews[0][key]="other";
    assert.throws(()=>pairRoutes([a],[changed]),/identity/);
  }
});

test("paired seats may have different heights, but changes of member or revision remain one-sided",()=>{
  const x={...row("1","b"),direction:"-Y",sites:[{member:7,gapM:0.14}]};
  const y={...row("2","b"),direction:"-Y",sites:[{member:7,gapM:0.17}]};
  const pairs=()=>pairRoutes([row("1"),x],[row("2"),y]);
  assert.deepEqual(pairs(),[{a:0,b:0},{a:1,b:1}]);
  y.sites[0].member=8;
  assert.deepEqual(pairs(),[{a:0,b:0},{a:1},{b:1}]);
  y.sites[0].member=7;
  y.result.networkSha256="c".repeat(64);
  assert.deepEqual(pairs(),[{a:0,b:0},{a:1},{b:1}]);
});

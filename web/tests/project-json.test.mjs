import {test} from "node:test";
import assert from "node:assert/strict";
import {checkUniqueProjectKeys} from "../src/project-json.ts";
import {liveImport,PipingEngine} from "../src/engine.ts";

test("escaped names are compared inside a single object, independent of values and sibling nodes",()=>{
  const value='"}{"3": ["\\'.repeat(50000);
  const text=JSON.stringify({"":value,'"':value, a:[{"3":value},{"3":value}],b:{"3":value}},null,2);
  assert.doesNotThrow(()=>checkUniqueProjectKeys(text));
  for(const pair of ['"3":{}, "\\u0033":{}','"a\\"":0,"a\\u0022":1','"__proto__":[], "__proto__":false','"":1,"":2']){
    const source='[{"nested":{'+pair+'}}]';
    JSON.parse(source);
    assert.throws(()=>checkUniqueProjectKeys(source),/Duplicate JSON field/);
  }
});

test("duplicate actions cannot disappear on legacy conversion, drawing removal or saved preview",async()=>{
  const preview=new PipingEngine();
  for(const field of ["loads","movements"]) for(const other of ["3","\\u0033"]) {
    const actions='{"'+field+'":{"3":[0,0,0,0,0,80],"'+other+'":[0,0,0,0,0,0]}}';
    const file=extras=>'{"network":{"stressData":{"cases":{"OPE1":'+actions+'}},'+extras+'},"evaluation":{}}';
    const legacy=file('"nodes":[{"hydraulic":{"totalHeadM":1}}]');
    const drawing=file('"edges":[{"pumpDrawing":{}}]');
    const plain=file('"nodes":[]');
    const reason=/Duplicate JSON field "3"/;
    assert.throws(()=>liveImport(legacy),reason);
    assert.throws(()=>liveImport(drawing),reason);
    assert.equal(liveImport(plain).wire,plain);
    await assert.rejects(preview.importText(plain),reason);
  }
});

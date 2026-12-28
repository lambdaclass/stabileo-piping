import test from "node:test";
import assert from "node:assert/strict";
import { meshEvidence, meshSummary } from "../src/surge-mesh.ts";

test("a modal mesh record agrees with the solved modes, network IDs and verification flag", () => {
  const mesh = {limitedEdgeIds:[2,17],targetHz:10,highestHz:8};
  const h = {frequenciesHz:[8,4],verificationIssues:["spanMeshLimit"],meshRefinement:mesh};
  const read = (record, rest) => meshEvidence({...h,meshRefinement:record,...rest},[{id:2},{id:17}]);
  assert.deepEqual(read(mesh).meshRefinement,mesh);
  assert.deepEqual(read(undefined),{});
  assert.match(meshSummary().text,/unavailable/);
  assert.match(meshSummary(mesh).text,/E2, E17/);
  for (const value of [null, {}, {...mesh,extra:true}, {...mesh,targetHz:0}, {...mesh,targetHz:10001},
    {...mesh,highestHz:7}, {...mesh,highestHz:NaN}, ...[[],[17,2],[2,2],[3],[-1],[true],[2.5]].map(limitedEdgeIds=>({...mesh,limitedEdgeIds}))])
    assert.throws(()=>read(value),/modal mesh/);
  assert.throws(()=>read(mesh,{verificationIssues:[]}),/modal mesh/);
  const both = {...mesh,highestHz:10000.000000000002,targetHz:10000};
  assert.deepEqual(read(both,{frequenciesHz:[both.highestHz]}).meshRefinement,both);
  assert.match(meshSummary(both).text,/E2, E17.*exceeds/);
  const equal = {limitedEdgeIds:[],highestHz:8,targetHz:8};
  assert.equal(meshSummary(read(equal,{verificationIssues:[]}).meshRefinement).limited,false);
});

import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,execute_command_json,version} from "../src/wasm/piping_wasm.js";
import {parseHydrotest,hydrotestReview,buildLoadCases} from "../src/load-cases.ts";
import {normalizeBundle} from "../src/types.ts";
import {traceHydrotest,renderLoadTrace,loadTraceJson} from "../src/code-trace-load.ts";
import {buildTrace} from "../src/code-trace.ts";
import {buildReport,tablesToCsv} from "../src/reports.ts";
import {Units} from "../src/units.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
function run(req) {
  const reply=JSON.parse(execute_command_json(JSON.stringify(req)));
  assert.equal(reply.status,"ok",reply.message);
  return reply.data;
}
const {network:rotation}=JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json",import.meta.url)));
const pump=run({command:"loadExample",name:"pump-to-vessel"});
const long=structuredClone(rotation);
long.nodes.find(n=>n.id===3).position[1]=24;
const skew=structuredClone(pump);
skew.nodes.find(n=>n.id===3).position[0]+=0.35;
const solve=(network,testPressurePa)=>run({command:"solveHydrotest",network,testPressurePa});

function tables(network,result,staticSif) {
  const evaluation=run({command:"solveCoupled",network});
  const bundle=normalizeBundle({network,evaluation});
  if (staticSif) bundle.evaluation.stress.unverifiedSifNodes=staticSif;
  const cases=buildLoadCases(bundle,[],result);
  const table=id=>buildReport(id,bundle,cases,new Units("SI"),["hyd"])[0];
  return {summary:table("summary").rows.find(row=>row[2].text==="HYD"),elements:table("elements")};
}

for (const [network,pressure,sl,hoop] of [
  [rotation,2e6,null,true], [rotation,25e6,null,false], [long,2e6,false,true],
]) test("hydrotest N3 · "+pressure+" Pa · longitudinal "+sl+" · hoop "+hoop,()=>{
  const raw=solve(network,pressure);
  assert.equal(raw.verified,false);
  assert.equal(raw.passed,false);
  assert.deepEqual(raw.ignoredBendNodes,[3]);
  const result=parseHydrotest(raw,network);
  const review=hydrotestReview(result);
  const verdict=sl===false||hoop===false?"FAIL":"INCOMPLETE";
  assert.equal(review.verdict,verdict);
  assert.match(review.reason,/Ignored bend radius at N3/);
  const trace=traceHydrotest(result,{testPressurePa:pressure});
  const json=JSON.parse(loadTraceJson([trace],version(),"test",[])).traces[0];
  assert.deepEqual(json.ignoredBendNodes,[3]);
  assert.equal(json.verified,false);
  assert.equal(json.passed,verdict==="FAIL"?false:null);
  assert.match(renderLoadTrace(trace),new RegExp(">"+verdict+"<"));
  const report=run({command:"generateReport",network,hydrotestPressurePa:pressure});
  const coupled=buildTrace(network,report,version(),"test",{});
  for (const e of raw.edges) {
    assert.equal(e.longitudinalVerified,false);
    const row=review.byEdge.get(e.edgeId);
    assert.deepEqual([row.sl,row.hoop],[sl,hoop]);
    for (const [check,expected] of [["hydroLongitudinal",sl],["hydroHoop",hoop]]) {
      const clause=check.replace("hydro","hydrotest");
      assert.equal(json.rows.find(r=>r.edgeId===e.edgeId&&r.check===check).pass,expected);
      assert.equal(report.elementChecks.find(r=>r.edgeId===e.edgeId&&r.check===clause).pass,expected);
    }
  }
  assert.ok(coupled.edges.every(e=>e.checks.every(c=>!c.check.startsWith("hydro"))));
  const {summary,elements}=tables(network,result);
  assert.equal(summary.at(-1).text,verdict);
  assert.match(tablesToCsv([elements]),/Ignored bend radius at N3/);
  assert.match(elements.rows[0].at(-1).text,new RegExp("Hoop "+(hoop?"PASS":"FAIL")));
});

test("a pending hydrotest SIF only holds adjacent runs and does not borrow the static verdict",()=>{
  const result=parseHydrotest(solve(skew,2e6),skew);
  assert.deepEqual(result.unverifiedSifNodes,[3]);
  const review=hydrotestReview(result);
  assert.equal(review.verdict,"INCOMPLETE");
  for (const edge of skew.edges) {
    const {sl,hoop}=review.byEdge.get(edge.id);
    assert.equal(hoop,true);
    assert.equal(sl,edge.from===3||edge.to===3?null:true);
  }
  const clean=parseHydrotest(solve(pump),pump);
  assert.equal(hydrotestReview(clean).verdict,"PASS");
  const {summary,elements}=tables(pump,clean,[2]);
  assert.equal(summary.at(-1).text,"PASS");
  assert.doesNotMatch(tablesToCsv([elements]),/Unverified SIF/);
  assert.equal(traceHydrotest(clean).inputs[0].origin,"solver (recommended §345.4.2)");
});

test("older results cannot clear geometry, but pressure and longitudinal overloads survive",()=>{
  for(const [network,pressure,expected] of [[pump,2e6,"INCOMPLETE"],[rotation,25e6,"FAIL"],[long,2e6,"FAIL"]]) {
    const old=solve(network,pressure);
    delete old.verified;
    delete old.ignoredBendNodes;
    for (const e of old.edges) delete e.longitudinalVerified;
    old.passed=true;
    const result=parseHydrotest(old,network);
    assert.equal(result.passed,false);
    assert.equal(hydrotestReview(result).verdict,expected);
    const t=traceHydrotest(result);
    for(const row of t.rows) assert.equal(row.pass,row.ratio>1?false:row.check==="hydroHoop"?true:null);
    assert.equal(tables(network,result).summary.at(-1).text,expected);
  }
});

test("damaged flags, review lists, ratios and run coverage cannot manufacture a hydrotest pass",()=>{
  const raw=solve(pump,2e6);
  for (const edit of [
    r=>r.verified="true", r=>r.ignoredBendNodes=[2,2], r=>r.unverifiedSifNodes=[999],
    r=>r.edges[0].longitudinalVerified=1, r=>delete r.edges[0].slRatio,
    r=>r.edges[0].hoopRatio=0.01, r=>r.edges[0].slRatio=0.01, r=>r.maxSlRatio=0,
    r=>r.maxHoopRatio=0, r=>r.governingRatio=0, r=>r.edges[0].governingRatio=0,
    r=>r.edges[0].hoopRatio=NaN, r=>r.edges.pop(), r=>r.edges[1]=r.edges[0],
  ]) {
    const copy=structuredClone(raw);
    edit(copy);
    assert.throws(()=>parseHydrotest(copy,pump),/hydrotest/);
  }
  const stale=solve(pump,100e6);
  stale.verified=true;
  stale.ignoredBendNodes=[2];
  assert.ok(stale.maxHoopRatio>1);
  const held=parseHydrotest(stale,pump);
  assert.equal(held.passed,false);
  assert.equal(hydrotestReview(held).verdict,"FAIL");
  assert.equal(tables(pump,held).summary.at(-1).text,"FAIL");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeBundle } from "../src/types.ts";
import { Units } from "../src/units.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { buildReport, tablesToCsv, tableToHtml } from "../src/reports.ts";

const pair = { fromCondition: "A", toCondition: "B", verified: true, edges: [{edgeId: 1, seRatio: 0.5, seMpa: 50, saMpa: 100}] };
function saved(conditionRanges, feasible = true, count = 1) {
  const edges = Array.from({length:count}, (_,i)=>({id:i+1,from:i+1,to:i+2}));
  const results = edges.map(e=>({edgeId:e.id, slMpa:30, shMpa:100, seMpa:50, saMpa:100, slRatio:0.3, seRatio:0.5, governingRatio:0.5}));
  return normalizeBundle({
    network: { nodes:Array.from({length:count+1}, (_,i)=>({id:i+1})), edges, conditions: [{ id: "A" }, { id: "B" }] },
    evaluation: { feasible, hydraulics: { converged:true, certificate:{certified:true} },
      stress: { converged:true, conditionRanges, passed:feasible, edges:results,
        conditionStresses:["A","B"].map(conditionId=>({conditionId,edges:results})) } },
    report: "PASS",
  });
}

test("saved ranges require explicit, consistent verification and preserve independent failures", () => {
  assert.equal(saved([pair]).evaluation.designVerdict, "pass");
  for (const ranges of [[], [{...pair, verified: undefined}], [{...pair, verified:"true"}],
    [{...pair, edges:[]}], [{...pair, edges:[{edgeId:1}]}],
    [{...pair, edges:[{edgeId:2,seRatio:0}]}], [{...pair, edges:[...pair.edges,...pair.edges]}], [{...pair,toCondition:"C"}], [pair,pair],
    [{...pair, edges:[{edgeId:1,pressureChange:{fromPa:"bad",toPa:0}}]}]]) {
    const bundle = saved(ranges);
    assert.equal(bundle.evaluation.designVerdict, "incomplete");
    assert.equal(bundle.evaluation.overallPass, false);
    assert.equal(bundle.report, undefined);
    const range = buildLoadCases(bundle, []).cases.find(c=>c.key==="range:A:B");
    assert.equal(range.verified,false);
    if(ranges.length>1) assert.equal(range.stresses,undefined);
    assert.equal(normalizeBundle(bundle).evaluation.designVerdict, "incomplete");
    assert.equal(saved(ranges, false).evaluation.designVerdict, "fail");
  }
  const legacy = saved([{...pair, verified: undefined}]);
  assert.equal(buildLoadCases(legacy, []).cases.find(c => c.key === "range:A:B").verified, false);
});

test("pressure review preserves both pressure bases, signs, zero shared pressure and display units", () => {
  const bundle = saved([{...pair, edges: [
    {...pair.edges[0], seSupportState:"operating", pressureChange: {fromPa:0, toPa:1e5}},
    {...pair.edges[0], edgeId: 2, seSupportState:"installed", pressure_change: {from_pa:5e5, to_pa:1e5, shared_hydraulic_pa:0}},
    {...pair.edges[0], edgeId: 3},
  ]}],true,3);
  assert.equal(bundle.evaluation.designVerdict, "incomplete");
  const set = buildLoadCases(bundle, []);
  const tables = system => buildReport("pressureRanges", bundle, set, new Units(system), []);
  const [si] = tables("SI");
  assert.match(si.caption, /2 of 3/);
  assert.deepEqual(si.rows.map(r => r.map(c => c.text)), [
    ["E1","Applied","0","1","1","—","Held","50.0","100.0","50.0","INCOMPLETE","—","—"],
    ["E2","Masked","5","1","-4","0","Installed","50.0","100.0","50.0","INCOMPLETE","—","—"],
  ]);
  assert.match(tableToHtml(si, String), /data-pressure-edge="2"/);
  assert.doesNotMatch(tableToHtml(si, String, "h2"), /button/);
  assert.match(tablesToCsv(tables("English")), /ΔP \(psi\)/);
  assert.ok(Math.abs(+tables("English")[0].rows[1][4].text + 58.0151) < 0.001);
  assert.deepEqual(buildReport("pressureRanges", saved([pair]), set, new Units("SI"), []), []);
});

test("a missing stress, basis or pressure component cannot be recovered from display defaults", () => {
  for (const bad of [
    {saMpa: undefined}, {seMpa: undefined}, {seRatio: undefined}, {edgeId:undefined,id:1},
    {seSupportState:"maybe"}, {saSustained:{conditionId:"A"}},
    {pressureChange:{fromPa:1e6,toPa:5e5,sharedHydraulicPa:"unknown"}},
    {pressureChange:{fromPa:1e6,toPa:5e5,sharedHydraulicPa:null}},
  ]) {
    const b=saved([{...pair,edges:[{...pair.edges[0],...bad}]}]);
    for(const model of [b,normalizeBundle(JSON.parse(JSON.stringify(b)))]) {
      assert.equal(model.evaluation.designVerdict,"incomplete");
      assert.equal(model.report,undefined);
      const set=buildLoadCases(model);
      assert.equal(set.cases.at(-1).verified,false);
      const tables=id=>buildReport(id,model,set,new Units("SI"),["range:A:B"]);
      assert.equal(tables("elements")[0].rows.length,0);
      assert.doesNotMatch(tablesToCsv(tables("summary")),/\bPASS\b/);
      assert.equal(tables("pressureRanges").length,0);
    }
  }
});

test("a stale envelope cannot approve an overloaded case or a missing condition",()=>{
  for(const change of [
    stress=>{Object.assign(stress.conditionRanges[0].edges[0],{seMpa:125,seRatio:1.25});},
    stress=>{stress.conditionStresses[1].edges[0].expansionRatio=1.25;},
  ]) {
    const raw=saved([pair]);
    change(raw.evaluation.stress);
    const b=normalizeBundle(raw);
    assert.equal(b.evaluation.designVerdict,"fail");
    assert.equal(b.report,undefined);
    assert.equal(normalizeBundle(b).evaluation.designVerdict,"fail");
  }
  for(const change of [
    stress=>stress.conditionStresses.pop(),
    stress=>stress.conditionStresses[1].conditionId="A",
    stress=>stress.conditionRanges[0].edges[0].seMpa=30,
  ]) {
    const raw=saved([pair]);
    change(raw.evaluation.stress);
    assert.equal(normalizeBundle(raw).evaluation.designVerdict,"incomplete");
  }
});

test("the source of the sustained credit can be a third condition, and pressure never proves a pass",()=>{
  const first={...pair.edges[0],seMpa:115,seRatio:1.15,seSupportState:"installed",
    pressureChange:{fromPa:0,toPa:2e5},saSustained:{slMpa:0,conditionId:"C",supportState:"operating"}};
  const raw=saved([{...pair,edges:[first]}]);
  raw.network.conditions.push({...raw.network.conditions[0],id:"C"});
  const s=raw.evaluation.stress;
  s.conditionStresses.push({...s.conditionStresses[0],conditionId:"C"});
  s.conditionRanges.push({...pair,toCondition:"C"},{...pair,fromCondition:"B",toCondition:"C"});
  const b=normalizeBundle(raw);
  const [table]=buildReport("pressureRanges",b,buildLoadCases(b),new Units("SI"),[]);
  assert.deepEqual(table.rows[0].slice(6).map(cell=>cell.text),["Installed","115.0","100.0","115.0","FAIL","C · Held","0.0"]);
  assert.equal(b.evaluation.designVerdict,"fail");
});

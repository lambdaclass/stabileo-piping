import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeBundle } from "../src/types.ts";
import { Units } from "../src/units.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { buildReport, tablesToCsv, tableToHtml } from "../src/reports.ts";

const pair = { fromCondition: "A", toCondition: "B", verified: true, edges: [{edgeId: 1, seRatio: 0.5}] };
function saved(conditionRanges, feasible = true) {
  return normalizeBundle({
    network: { nodes: [{id:1}, {id:2}], edges:[{id:1,from:1,to:2}], conditions: [{ id: "A" }, { id: "B" }] },
    evaluation: { feasible, stress: { conditionRanges, passed: feasible } },
    report: "PASS",
  });
}

test("saved ranges require explicit, consistent verification and preserve independent failures", () => {
  assert.equal(saved([pair]).evaluation.designVerdict, "pass");
  for (const ranges of [[], [{...pair, verified: undefined}], [{...pair, verified:"true"}],
    [{...pair, edges:[]}], [{...pair,toCondition:"C"}], [pair,pair],
    [{...pair, edges:[{edgeId:1,pressureChange:{fromPa:"bad",toPa:0}}]}]]) {
    const bundle = saved(ranges);
    assert.equal(bundle.evaluation.designVerdict, "incomplete");
    assert.equal(bundle.evaluation.overallPass, false);
    assert.equal(bundle.report, undefined);
    assert.equal(normalizeBundle(bundle).evaluation.designVerdict, "incomplete");
    assert.equal(saved(ranges, false).evaluation.designVerdict, "fail");
  }
  const legacy = saved([{...pair, verified: undefined}]);
  assert.equal(buildLoadCases(legacy, []).cases.find(c => c.key === "range:A:B").verified, false);
});

test("pressure review preserves both pressure bases, signs, zero shared pressure and display units", () => {
  const bundle = saved([{...pair, edges: [
    {edgeId: 1, pressureChange: {fromPa:0, toPa:1e5}},
    {edgeId: 2, pressure_change: {from_pa:5e5, to_pa:1e5, shared_hydraulic_pa:0}},
    {edgeId: 3},
  ]}]);
  assert.equal(bundle.evaluation.designVerdict, "incomplete");
  const set = buildLoadCases(bundle, []);
  const tables = system => buildReport("pressureRanges", bundle, set, new Units(system), []);
  const [si] = tables("SI");
  assert.match(si.caption, /2 of 3/);
  assert.deepEqual(si.rows.map(r => r.map(c => c.text)), [
    ["E1","Applied","0","1","1","—"],
    ["E2","Masked","5","1","-4","0"],
  ]);
  assert.match(tableToHtml(si, String), /data-pressure-edge="2"/);
  assert.doesNotMatch(tableToHtml(si, String, "h2"), /button/);
  assert.match(tablesToCsv(tables("English")), /ΔP \(psi\)/);
  assert.ok(Math.abs(+tables("English")[0].rows[1][4].text + 58.0151) < 0.001);
  assert.deepEqual(buildReport("pressureRanges", saved([pair]), set, new Units("SI"), []), []);
});

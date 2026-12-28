import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, version } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { designSummary } from "../src/design-check.ts";
import { buildLoadCases, parseOccasional } from "../src/load-cases.ts";
import { buildReport, tablesToCsv } from "../src/reports.ts";
import { buildTrace, traceState, matchesActive } from "../src/code-trace.ts";
import { loadTraceJson, traceOccasional } from "../src/code-trace-load.ts";
import { Units } from "../src/units.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url))});
function run(request) {
  const reply = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(reply.status, "ok", reply.message);
  return reply.data;
}
const {network: rotation} = JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json", import.meta.url)));
const supported = run({command:"loadExample", name:"pump-to-vessel"});
supported.nodes.find(n => n.id === 2).support = {kind:"rest", friction:0};
const short = structuredClone(supported);
short.conditions[0].temperatureC = short.installTemperatureC;
for (const node of short.nodes) if (node.id >= 13) node.position[0] -= node.id === 17 ? 4 : 2;

function report(network, constraints = {}) {
  const data = run({command:"generateReport", network, constraints});
  const bundle = normalizeBundle({network, evaluation:data.evaluation, report:data.markdown});
  return {bundle, data, trace: () => buildTrace(network, data, version(), "test", constraints)};
}

for (const [network, node, radius, incident] of [[rotation,3,2,[2]], [short,2,1,[1,2]]]) {
  test("an ignored radius at N"+node+" holds the design, cases, CSV and adjacent code rows", () => {
    const {bundle, trace} = report(network);
    const {evaluation:e} = bundle;
    assert.ok(e.stress.converged && e.stress.maxRatio < 1);
    assert.deepEqual(e.stress.ignoredBendNodes, [node]);
    assert.deepEqual(e.stress.unverifiedSifNodes, []);
    assert.deepEqual([e.designVerdict,e.feasible,e.overallPass,e.stress.pass], ["incomplete",false,false,false]);
    assert.match(designSummary(e).text, new RegExp("Ignored bend radius at N"+node));
    assert.doesNotMatch(designSummary(e).text, /Failed checks|SIF/);
    const cases = buildLoadCases(bundle);
    const table = id => buildReport(id,bundle,cases,new Units("SI"),cases.cases.map(c => c.key));
    const summary = tablesToCsv(table("summary"));
    assert.match(summary, /INCOMPLETE/);
    assert.doesNotMatch(summary, /PASS/);
    const sus = table("elements").find(t => t.title.includes("(SUS)"));
    const noted = sus.rows.filter(row => row.at(-1).text.includes("Ignored bend"));
    assert.deepEqual(noted.map(r => Number(r[0].text.match(/^E(\d+)/)[1])).sort(),incident);
    const t = trace();
    assert.deepEqual(t.ignoredBendNodes,[node]);
    assert.equal(t.stressPassed,false);
    assert.ok(matchesActive(t,e.stress.elements,[node]));
    assert.ok(!matchesActive(t,e.stress.elements,[]));
    for (const edge of t.edges) {
      assert.ok(edge.checks.length >= 2);
      assert.ok(edge.checks.every(row => traceState(row) === "Incomplete" && row.incompleteReason.includes("ignored bend")));
    }
    const clean = structuredClone(network);
    delete clean.edges.find(edge => edge.id === radius).kind.bend_radius_m;
    const fixed = report(clean).bundle.evaluation;
    assert.equal(fixed.stress.maxRatio,e.stress.maxRatio);
    assert.equal(fixed.designVerdict,"pass");
    assert.ok(!fixed.stress.ignoredBendNodes?.length);
  });
}

test("legacy compiler warnings suppress a stale PASS across repeated project reads", () => {
  const {data} = report(rotation);
  const e = data.evaluation;
  delete e.stress.ignoredBendNodes;
  e.stress.passed = e.feasible = true;
  e.issues = [];
  e.violations = [];
  let old = {network:rotation,evaluation:e,report:"**Design Check:** PASS"};
  for (let i=0; i<2; i++) {
    old = normalizeBundle(JSON.parse(JSON.stringify(old)));
    assert.equal(old.report,undefined);
    assert.equal(old.evaluation.designVerdict,"incomplete");
    assert.deepEqual(old.evaluation.issues.filter(i=>i.source === "ignoredBend").map(i=>i.nodeId),[3]);
    assert.equal(old.evaluation.violations.length,1);
  }
  e.stress.warnings = [];
  e.stress.ignoredBendNodes = [3];
  e.stress.unverifiedSifNodes = [2];
  const typed = normalizeBundle({network:rotation,evaluation:e}).evaluation;
  assert.deepEqual(typed.stress.ignoredBendNodes,[3]);
  assert.deepEqual(typed.stress.unverifiedSifNodes,[2]);
  assert.equal(typed.designVerdict,"incomplete");
  for (const bad of [null, "3", [true], [999], [3,3], [3,2]]) {
    e.stress.ignoredBendNodes = bad;
    const damaged = normalizeBundle({network:rotation,evaluation:e}).evaluation;
    assert.equal(damaged.evidenceIncomplete,true);
    assert.equal(damaged.feasible,false);
    assert.throws(()=>buildTrace(rotation,data,version(),"test",{}),/Invalid ignored bend/);
  }
});

test("an overload or stricter design limit still fails alongside a bend hold", () => {
  const overload = report(supported).bundle;
  const strict = report(rotation,{maxStressRatio:0.5}).bundle;
  assert.ok(overload.evaluation.stress.maxRatio>1 && strict.evaluation.stress.maxRatio<1);
  for (const {evaluation:e} of [overload, strict]) {
    assert.equal(e.designVerdict,"fail");
    assert.match(designSummary(e).text,/Design FAIL.*Ignored bend/);
  }
  const cases = buildLoadCases(overload);
  assert.match(tablesToCsv(buildReport("summary",overload,cases,new Units("SI"),[])),/FAIL/);
});

test("the occasional trace carries its own geometry evidence separately from the static check", () => {
  const raw = run({command:"solveOccasional",network:short,conditionIndex:0,
    loadCase:{name:"Light",accelerationG:[0.01,0,0],kFactor:1.33}});
  const trace = traceOccasional(parseOccasional(raw,"Light",1.33));
  const saved = JSON.parse(loadTraceJson([trace],version(),"test",[7],[3]));
  assert.deepEqual(saved.unverifiedSifNodes,[7]);
  assert.deepEqual(saved.ignoredBendNodes,[3]);
  assert.deepEqual(saved.traces[0].ignoredBendNodes,[2]);
  assert.equal(trace.verified,false);
  assert.ok(trace.rows.every(row => row.pass === (row.ratio>1 ? false : null)));
  assert.doesNotMatch(trace.missing.join(" "),/lift.*could not be made/);
});

test("a pump warning remains advisory only when enforcement is explicitly disabled", () => {
  const net = run({command:"loadExample", name:"pump-to-vessel"});
  net.conditions[0].temperatureC = 110;
  for (const n of net.nodes.filter(n => [13,16].includes(n.id))) n.support = {kind:"rest",friction:0.3};
  delete net.edges.find(e => e.id === 16).kind.bend_radius_m;
  for (const enforceApi610 of [false, true]) {
    const {bundle:{evaluation:e},data} = report(net,{enforceApi610,stressOptions:{useNonlinearContact:false}});
    assert.ok(e.stress.pumpChecks.some(p => p.passed === false));
    assert.deepEqual(e.stress.ignoredBendNodes,[13]);
    assert.equal(e.designVerdict,enforceApi610 ? "fail" : "incomplete");
    assert.match(data.markdown,/API 610 Pump Nozzle Loads \| FAIL/);
  }
});

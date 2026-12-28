import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, import_text_and_solve_with_options_json, load_example_bundle_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { Units } from "../src/units.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { buildReport, tablesToCsv, tableToHtml } from "../src/reports.ts";
import { buildSnapshot } from "../src/offline/snapshot.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
const solved = JSON.parse(import_text_and_solve_with_options_json(
  readFileSync(new URL("../../docs/examples/industrial-station.json",import.meta.url),"utf8"),"{}")).data;
const example = name => name ? JSON.parse(load_example_bundle_json(name)).data : structuredClone(solved);
const snapshot = b => buildSnapshot(b,{revisionLabel:"test", fingerprint:"1".repeat(64), outsideDiameter:()=>undefined});

function reports(b) {
  const set=buildLoadCases(b);
  const tables=id=>buildReport(id,b,set,new Units("SI"),set.cases.map(c=>c.key));
  const summary=tables("summary")[0].rows;
  const status=kind=>summary.find(row=>row[2].text===kind).at(-1).text;
  return {tables,status,cases:set.cases};
}

test("a failed stress solve cannot give a passing installed case, including in print and CSV",()=>{
  // Reproduce the shape of a failed solve while keeping the real numerical rows.
  const raw=example("pump-to-vessel");
  assert.equal(reports(normalizeBundle(raw)).status("SUS"),"PASS");
  raw.evaluation.stress.converged=false;
  raw.evaluation.stress.passed=false;
  raw.evaluation.feasible=false;
  const b=normalizeBundle(raw);
  const {tables,status,cases}=reports(b);
  assert.equal(b.evaluation.designVerdict,"fail");
  assert.equal(status("SUS"),"INCOMPLETE");
  assert.equal(status("EXP"),"FAIL");
  assert.ok(cases.some(c=>c.variantOf));
  assert.ok(cases.every(c=>c.verified===false));
  for (const id of ["summary","elements","restraints","displacements"]) {
    const shown=tables(id).filter(t=>t.rows.length);
    assert.ok(shown.length);
    for (const table of shown) {
      assert.match(tablesToCsv([table]),/Stress solver did not converge/);
      assert.match(tableToHtml(table,String,"h2"),/Stress solver did not converge/);
    }
  }
  const s=snapshot(b);
  assert.equal(s.verification.stressConverged,false);
  assert.equal(s.verification.maxStressRatio,null);
  assert.deepEqual(s.reactions,{});
});

test("legacy evidence gaps stay incomplete on a second normalization, even with an old PASS",()=>{
  for(const omit of [
    e=>delete e.hydraulics.converged, e=>delete e.hydraulics.certificate,
    e=>delete e.hydraulics.certificate.certified, e=>delete e.stress.converged,
    e=>delete e.stress.passed, e=>e.stress.converged="true",
    e=>e.stress.edges.pop(), e=>e.stress.edges[0]=e.stress.edges[1],
    e=>delete e.stress.edges[0].slRatio, e=>delete e.stress.edges[0].edgeId,
    e=>delete e.stress.edges[0].slMpa, e=>delete e.stress.edges[0].shMpa,
    e=>delete e.stress.edges[0].seMpa, e=>delete e.stress.edges[0].saMpa,
    e=>e.stress.edges[0].saMpa=0, e=>e.stress.edges[0].shMpa=null,
    e=>e.stress.conditionId="different", e=>e.stress.edges[0].slRatio=-0.1,
    e=>e.stress.edges=[],
  ]) {
    const raw=example();
    omit(raw.evaluation);
    const first=normalizeBundle(raw);
    for(const b of [first,normalizeBundle(JSON.parse(JSON.stringify(first)))]) {
      assert.equal(b.evaluation.designVerdict,"incomplete",String(omit));
      assert.equal(b.evaluation.feasible,false);
      assert.equal(b.evaluation.overallPass,false);
      assert.equal(b.report,undefined);
      assert.equal(b.evaluation.issues.filter(i=>i.source==="evidence").length,1);
      assert.ok(reports(b).cases.every(c=>c.verified===false));
      assert.doesNotMatch(tablesToCsv(reports(b).tables("summary")),/\bPASS\b/);
    }
  }
});

test("inputs alone never synthesize a successful evaluation or a numerical certificate",()=>{
  const b=normalizeBundle({network:example().network});
  for(const result of [b,normalizeBundle(b)]) {
    const e=result.evaluation;
    assert.equal(e.designVerdict,"incomplete");
    assert.equal(e.overallPass,false);
    assert.equal(e.stress.pass,false);
    assert.equal(e.hydraulics.certificate.certified,false);
    const s=snapshot(result);
    for (const key of ["stressConverged","hydraulicsConverged","stressCertified","hydraulicsCertified"]) {
      assert.equal(s.verification[key],null,key);
    }
  }
});

test("an explicit failure overrides a stale feasible flag and survives other gaps",()=>{
  for(const fail of [
    e=>e.stress.converged=false,e=>e.hydraulics.converged=false,
    e=>e.hydraulics.certificate.certified=false,e=>e.stress.passed=false,
    e=>e.stress.edges[0].seRatio=1.02,
  ]) {
    const raw=example();
    fail(raw.evaluation);
    for(const missing of [false,true]){
      if (missing) delete raw.evaluation.stress.edges[1].edgeId;
      const b=normalizeBundle(raw);
      assert.equal(b.evaluation.designVerdict,"fail",String(fail));
      assert.equal(b.evaluation.overallPass,false);
      assert.equal(b.report,undefined);
      assert.equal(normalizeBundle(b).evaluation.designVerdict,"fail");
    }
  }
});

test("a converged contact solve can pass without a linear bound",()=>{
  assert.equal(solved.evaluation.stress.certificate.linearCertified,false);
  for (const cert of [solved.evaluation.stress.certificate,undefined]) {
    const raw=example();
    assert.equal(raw.evaluation.stress.usedNonlinearContact,true);
    raw.evaluation.stress.certificate=cert;
    const b=normalizeBundle(raw);
    assert.equal(b.evaluation.overallPass,true);
    assert.equal(reports(b).status("SUS"),"PASS");
    assert.equal(snapshot(b).verification.stressCertified,cert?false:null);
    assert.equal(normalizeBundle(b).evaluation.designVerdict,"pass");
  }
});

test("saved element readings keep gaps through reopen and never borrow a neighbouring ID",()=>{
  const raw=example();
  const [a,b,c]=raw.evaluation.stress.edges;
  delete a.shMpa;
  delete a.seMpa;
  delete b.edgeId;
  delete c.slRatio;
  const first=normalizeBundle(raw);
  for(const bundle of [first, normalizeBundle(JSON.parse(JSON.stringify(first)))]) {
    const {tables,cases}=reports(bundle);
    assert.equal(bundle.evaluation.designVerdict,"incomplete");
    assert.equal(tables("elements").find(t=>t.title.includes("SUS") && t.rows.length).rows[0][4].text,"—");
    for (const lc of cases.filter(l=>l.stresses)) {
      assert.equal(lc.stresses.some(e=>e.edgeId===2),false);
      if(lc.type==="SUS") assert.equal(lc.stresses.some(e=>e.edgeId===c.edgeId),false);
      if(lc.type==="EXP") assert.equal(lc.stresses[0].stressMpa,undefined);
    }
  }
});

test("an explicit stress over its allowable survives a stale ratio and another missing reading",()=>{
  for(const [value,limit] of [["slMpa","shMpa"],["seMpa","saMpa"]]) {
    const raw=example();
    const [a,b]=raw.evaluation.stress.edges;
    a[value]=2*a[limit];
    delete b.seMpa;
    const first=normalizeBundle(raw);
    for(const bundle of [first,normalizeBundle(first)]) {
      assert.equal(bundle.evaluation.designVerdict,"fail");
      assert.equal(bundle.evaluation.evidenceIncomplete,true);
    }
  }
});

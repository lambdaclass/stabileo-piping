import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine } from "../src/engine.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { Units } from "../src/units.ts";
import { buildReport, tableToHtml, caseVerdict } from "../src/reports.ts";
import { elementComparison } from "../src/element-comparison.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
assert.equal((await engine.init()).mode, "wasm");
const solve = async name => {
  const file = readFileSync(new URL("../../docs/examples/" + name + ".json", import.meta.url), "utf8");
  const { bundle } = await engine.importText(file);
  return { bundle, set: buildLoadCases(bundle), preview: false, units: new Units("SI") };
};
const table = (source, id) => elementComparison(source, source.bundle.network.edges.find(e => e.id === id));
const row = (t, i) => t.rows[i - 1].map(c => c.text);

test("Code stress, allowable and ratio agree with every available element report in both systems", async () => {
  for (const file of ["pressure-rests", "pressure-elbow", "rotation-shoe"]) {
    const source = await solve(file);
    const { set, bundle } = source;
    for (const units of [new Units("SI"), new Units("English")]) {
      const original = buildReport("elements", bundle, set, units, set.cases.map(c => c.key));
      for (const edge of bundle.network.edges) {
        const t = elementComparison({ ...source, units }, edge);
        assert.deepEqual(t.columns.slice(2,5), original[0].columns.slice(3,6));
        assert.equal(t.rows.length, original.length);
        for (const [i, lc] of set.cases.entries()) {
          const expected = original[i].rows.find(r => r[0].caseTarget?.id === edge.id);
          assert.equal(row(t, i+1)[1], lc.combo);
          assert.deepEqual(row(t,i+1).slice(2,5), expected?.slice(3,6).map(c => c.text) ?? ["—","—","—"]);
          const target = t.rows[i][0].caseTarget;
          assert.deepEqual(target && { point: undefined, ...target }, expected?.[0].caseTarget);
          if (!expected) assert.ok(t.rows[i].at(-1).text.includes(lc.stressNA));
        }
      }
    }
  }
});

test("Held SUS, cycle-adjusted envelope and model review stay distinct", async () => {
  const source = await solve("pressure-rests");
  const t = table(source, 3);
  assert.equal(t.rows.length, 26);
  assert.match(t.caption, /20 of 26/);
  assert.equal(t.highlights[0].value, "6.7% · L10 SUS");
  assert.match(t.highlights[1].value, /6\.8% EXP · COLD_HIGH → HOT_LIFT · S_A 206\.4 MPa · 34780 equivalent cycles/);
  assert.match(t.highlights[2].value, /INCOMPLETE/);
  assert.match(row(t,10).at(-1), /held state governs/);
  assert.match(row(t,11).at(-1), /reported once, on L10/);
  assert.match(row(t,20).at(-1), /Unverified/);
  assert.doesNotMatch(row(t,23).at(-1), /Unverified/);
});

test("Exact ties survive, display rounding cannot create a tie or conceal an excess", async () => {
  const source = await solve("pressure-elbow");
  assert.equal(table(source, 1).highlights[0].value, "27.8% · L5 SUS, L6 SUS, L7 SUS, L8 SUS");
  const sus = source.set.cases[4];
  const e = sus.stresses.find(e => e.edgeId === 1);
  e.ratio += Number.EPSILON;
  assert.equal(table(source, 1).highlights[0].value, "27.8% · L5 SUS");
  sus.verified = false;
  e.ratio = 1 + Number.EPSILON;
  source.bundle.evaluation.stress.unverifiedSifNodes = [1];
  source.bundle.evaluation.stress.ignoredBendNodes = [2];
  const t = table(source, 1);
  assert.equal(row(t,5)[4],"100.0");
  assert.equal(t.rows[4][4].tone,"fail");
  assert.match(row(t,5).at(-1), /Over allowable.*Unverified load case.*SIFs at N1.*Ignored bend radius at N2/);
});

test("Withhold ambiguous rows, unlinked previews and damaged readings without losing an independent overload", async () => {
  const source = await solve("rotation-shoe");
  const sus = source.set.cases[1], exp = source.set.cases[2];
  const e = exp.stresses.find(e => e.edgeId === 2);
  sus.stresses.push(structuredClone(sus.stresses.find(s => s.edgeId === 2)));
  e.ratio = NaN;
  const t = table(source, 2);
  assert.match(row(t,2).at(-1), /Duplicate stresses/);
  assert.equal(row(t,3)[4],"—");
  assert.match(row(t,3).at(-1), /Over allowable.*Incomplete reading/);
  assert.doesNotMatch(tableToHtml(t,String), /NaN|data-locate-case/);
  e.ratio = 1.1;
  e.allowableMpa = 0;
  assert.match(row(table(source,2),3).at(-1), /Over allowable.*Incomplete/);
  assert.equal(row(table(source,2),3)[3],"—");
  source.set.cases.push(structuredClone(exp));
  assert.match(row(table(source,2),3).at(-1), /Ambiguous/);
  source.set.cases.pop();
  source.bundle.evaluation.unlinkedPreview = true;
  const unlinked = table(source, 2);
  assert.equal(unlinked.highlights[1].value,"Unavailable");
  assert.ok(unlinked.rows.every(r => !r[0].caseTarget && r.slice(2,5).every(c => c.text === "—")));
});

test("Occasional and hydrostatic results carry their own review and code basis",async () => {
  const source = await solve("rotation-shoe");
  const occ = { title:"Wind", source:"test", kind:"WIN", result:{kFactor:1.33, verified:false,
    ignoredBendNodes:[2], unverifiedSifNodes:[3], edges:[{edgeId:2,totalStressMpa:140,allowableMpa:100,ratio:1.4}]}};
  const hydro = {testPressurePa:1e6, verified:false, unverifiedSifNodes:[2], maxSlRatio:0.1,
    maxHoopRatio:0.5, governingRatio:0.5, edges:[{edgeId:2, longitudinalVerified:false, slHydroMpa:10,
      slAllowableMpa:100, slRatio:0.1, hoopMpa:50, hoopAllowableMpa:100, hoopRatio:0.5, governingRatio:0.5}]};
  source.set = buildLoadCases(source.bundle,[occ],hydro);
  const t = table(source, 2);
  assert.equal(t.highlights[2].label, "Base design");
  assert.match(row(t,4).at(-1), /Checked on the combination/);
  assert.match(row(t,5).at(-1), /Over allowable.*Unverified.*SIFs at N3.*Ignored bend radius at N2/);
  assert.match(row(t,6).at(-1), /Hoop governs.*Longitudinal INCOMPLETE.*SIFs at N2/);
  assert.doesNotMatch(row(t,6).at(-1), /Ignored bend/);
});

test("A stale low ratio cannot turn the same explicit excess into a pass in the case summary", async () => {
  const source = await solve("rotation-shoe");
  const sus = source.set.cases.find(c => c.type === "SUS");
  const e = sus.stresses.find(e => e.edgeId === 2);
  e.ratio = 0;
  e.stressMpa = e.allowableMpa + 1;
  assert.equal(caseVerdict(sus, []), "FAIL");
  assert.match(row(table(source,2),2).at(-1), /Over allowable/);
});

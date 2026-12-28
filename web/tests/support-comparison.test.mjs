import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { engine } from "../src/engine.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { Units } from "../src/units.ts";
import { buildReport, tablesToCsv, tableToHtml } from "../src/reports.ts";
import { supportComparison } from "../src/support-comparison.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
assert.equal((await engine.init()).mode, "wasm");
const solve = async name => {
  const saved = JSON.parse(readFileSync(new URL("../../docs/examples/" + name + ".json", import.meta.url)));
  const { bundle } = await engine.evaluate(normalizeBundle(saved).network);
  return { bundle, set: buildLoadCases(bundle, []), preview: false, units: new Units("SI") };
};
const values = row => row.slice(2, 8).map(c => c.text);
const blanks = Array(6).fill("—");

test("Every signed reaction agrees with the existing per-case report in SI and English units", async () => {
  for (const model of ["rack-restraints", "pressure-tee-lift"]) {
    const source = await solve(model);
    const { bundle, set } = source;
    for (const units of [new Units("SI"), new Units("English")]) {
      const original = buildReport("restraints", bundle, set, units, set.cases.map(c => c.key));
      assert.ok(original.length >= 4);
      for (const node of bundle.network.nodes.filter(n => n.support.kind !== "free")) {
        const t = supportComparison({ ...source, units }, node);
        assert.equal(t.rows.length, set.cases.length);
        assert.deepEqual(t.columns.slice(2,8), original[0].columns.slice(2,8));
        for (const [i, row] of t.rows.entries()) {
          const lc = set.cases[i];
          const expected = original[i].rows.find(r => r[0].caseTarget?.id === node.id);
          assert.equal(row[1].text, lc.combo);
          assert.deepEqual(values(row), expected ? values(expected) : blanks);
          assert.equal(row[0].caseTarget?.caseKey, expected ? lc.key : undefined);
          if (lc.type === "EXP") assert.ok(row.at(-1).text.includes(lc.reactionsNA));
        }
      }
    }
  }
});

test("Withhold duplicates and incomplete vectors, preserve nonconvergence and distinguish zero", async () => {
  const source = await solve("rack-restraints");
  const node = source.bundle.network.nodes.find(n => n.id === 3);
  source.bundle.evaluation.stress.converged = false;
  const cases = buildLoadCases(source.bundle, []).cases;
  cases[0].reactions.push(cases[0].reactions.find(r => r.nodeId === 3));
  cases[1].reactions.find(r => r.nodeId === 3).momentKnm[2] = NaN;
  source.set.cases = cases;
  const t = supportComparison(source, node);
  assert.deepEqual(values(t.rows[0]), blanks);
  assert.deepEqual(values(t.rows[1]), blanks);
  assert.match(t.rows[0].at(-1).text, /Duplicate reactions/);
  assert.match(t.rows[1].at(-1).text, /Incomplete reaction/);
  assert.deepEqual(values(t.rows[2]), ["0.00","0.00","0.97","0.00","0.00","0.00"]);
  assert.match(tablesToCsv([t]), /Stress solver did not converge/);
  assert.match(t.rows[2].at(-1).text, /Unverified/);
  cases.push({ ...cases[2] });
  const duplicate = supportComparison(source, node);
  assert.match(duplicate.rows[2].at(-1).text, /Ambiguous/);
  assert.ok(duplicate.rows.every(row => !row[0].caseTarget));
  source.bundle.evaluation.unlinkedPreview = true;
  assert.ok(supportComparison(source, node).rows.every(r => r.at(-1).text.includes("not linked")));
});

test("Single and combined occasional loads, missing reactions and hydro review survive CSV", async () => {
  const source = await solve("rack-restraints");
  const node = source.bundle.network.nodes.find(n => n.id === 3);
  const r = { nodeId: 3, occForceKn: [1,-2,3], occMomentKnm: [-4,5,-6],
    combinedForceKn: [11,-12,13], combinedMomentKnm: [-14,15,-16] };
  const load = { kind: "WIN", source: "test", title: "Test wind", result: { verified: false, kFactor: 1.33, edges: [], reactions: [r] } };
  source.set = buildLoadCases(source.bundle, [load, { ...load, source: "empty", result: { ...load.result, reactions: [] } }]);
  source.set.cases.push({ key: "hyd", name: "L9", type: "HYD", combo: "WW+HP", description: "Test pressure",
    codeCheck: "Hydrotest review needed", verified: false, reactions: [], reactionsNA: "Missing hydro reactions." });
  const t = supportComparison(source, node);
  const csv = tablesToCsv([t]);
  assert.equal(values(t.rows[4])[1], "-2.00");
  assert.equal(values(t.rows[5])[5], "-16.00");
  assert.match(csv, /Unverified load case.*Linear occasional model/);
  assert.match(csv, /No reactions in this occasional result/);
  assert.match(csv, /Missing hydro reactions.*Hydrotest review needed/);
  const reports = buildReport("restraints", source.bundle, source.set, source.units, ["occonly:empty", "hyd"]);
  assert.match(reports[0].caption, /Unverified load case.*No reactions in this occasional result.*Linear occasional model/);
  assert.match(reports[1].caption, /Missing hydro reactions.*Hydrotest review needed/);
  assert.equal((tableToHtml(t, () => "").match(/data-locate-id=/g) ?? []).length, 5);
});

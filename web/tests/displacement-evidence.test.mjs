import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildLoadCases } from "../src/load-cases.ts";
import { buildReport, tableToHtml, tablesToCsv } from "../src/reports.ts";
import { DEFAULT_CONSTRAINTS, normalizeBundle } from "../src/types.ts";
import { Units } from "../src/units.ts";
import { evaluate_network_json, initSync } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
function solve(name) {
  const file = new URL("../../docs/examples/pressure-" + name + ".json", import.meta.url);
  const { network } = JSON.parse(readFileSync(file, "utf8"));
  const result = JSON.parse(evaluate_network_json(JSON.stringify(network), JSON.stringify(DEFAULT_CONSTRAINTS)));
  assert.equal(result.status, "ok", result.message);
  return result.data;
}
const contact = solve("contact"), elbow = solve("elbow");
const conditions = raw => raw.evaluation.stress.conditionDisplacements;
const condition = (raw, id) => conditions(raw).find(c => c.conditionId === id);
const point = (raw, id, bend) => condition(raw, id).displacements.find(d => d.nodeId === 2 && d.bendPoint === bend);
const again = b => normalizeBundle(JSON.parse(JSON.stringify(b)));

function report(bundle, key) {
  const set = buildLoadCases(bundle);
  const lc = set.cases.find(c => c.key === key);
  assert.ok(lc, key);
  const [table] = buildReport("displacements", bundle, set, new Units("SI"), [key]);
  return { lc, table, csv: tablesToCsv([table]), print: tableToHtml(table, String, "h2") };
}

test("saved contact travel keeps true zeros, installed and held states and a signed OPE range", () => {
  const b = again(normalizeBundle(contact));
  const { lc, csv, print } = report(b, "range:HIGH:LIFT");
  assert.equal(lc.verified, true);
  assert.match(csv, /1 Anchor,,0\.00,0\.00,0\.00,0\.0000,0\.0000,0\.0000/);
  assert.match(csv, /2 Tip,,0\.00,0\.00,15\.33,0\.0000,-0\.2635,0\.0000/);
  assert.match(print, />15\.33<.*>-0\.2635</);
  assert.match(report(b, "sus:LIFT").csv, /2 Tip,,0\.00,0\.00,0\.00,/);
  assert.match(report(b, "susHeld:LIFT").csv, /2 Tip,,0\.00,0\.00,-15\.33,/);
});

test("an elbow has three distinct points per node and pairs are matched by identity in either order", () => {
  const raw = structuredClone(elbow);
  conditions(raw).reverse();
  condition(raw, "COLD_LOW").displacements.reverse();
  const b = again(normalizeBundle(raw));
  const { lc, csv, print } = report(b, "range:COLD_LOW:HOT_LOW");
  assert.equal(lc.verified, true);
  assert.equal(lc.displacements.length, 5);
  assert.match(csv, /2 Elbow,bend near,1\.99,0\.77,/);
  assert.match(csv, /2 Elbow,bend mid,2\.06,0\.92,0\.00,0\.0000,0\.0000,0\.0450/);
  assert.match(csv, /2 Elbow,bend far,1\.96,1\.10,/);
  assert.match(print, />bend mid<.*>2\.06<.*>0\.0450</);
});

// A damaged condition must not supply a partial table or a displacement
// difference. Independent stress results and unrelated motion are still useful.
function checkDamage(source, id, damage) {
  const original = buildLoadCases(normalizeBundle(source)).cases;
  const raw = structuredClone(source);
  damage(raw);
  const first = normalizeBundle(raw);
  for (const bundle of [first, again(first)]) {
    const set = buildLoadCases(bundle);
    const affected = [];
    for (const ref of original) {
      const lc = set.cases.find(c => c.key === ref.key);
      assert.ok(lc, ref.key);
      assert.deepEqual(lc.stresses?.map(e => e.ratio), ref.stresses?.map(e => e.ratio), ref.key);
      if (ref.key.split(":").slice(1).includes(id)) {
        affected.push(lc);
      } else {
        assert.deepEqual(lc.displacements, ref.displacements, ref.key);
        assert.equal(lc.verified, ref.verified, ref.key);
      }
    }
    assert.ok(affected.some(c => c.key.startsWith("range:")));
    assert.deepEqual(affected.filter(c => c.displacements?.length).map(c => c.key), [],
      "damaged condition still contributes displacement vectors");
    for (const lc of affected) unavailable(bundle, lc.key);
  }
}

function unavailable(bundle, key) {
  const { lc, table, csv, print } = report(bundle, key);
  assert.ok(!lc.displacements?.length, key);
  assert.equal(table.rows.length, 0, key);
  for (const output of [csv, print]) {
    assert.match(output, /unavailable|unverified|incomplete|missing|ambiguous|invalid|duplicate|no nodal displacements/i, key);
    assert.doesNotMatch(output, /NaN|Infinity|undefined|2 Tip|2 Elbow|1 Anchor/, key);
  }
}

for (const [reason, change] of [
  ["absent OPE", d => { delete d.ope; }],
  ["missing translations", d => { delete d.ope.translationM; }],
  ["null DZ", d => { d.ope.translationM[2] = null; }],
  ["short rotation vector", d => { d.ope.rotationRad.pop(); }],
  ["string RY", d => { d.ope.rotationRad[1] = "0"; }],
]) {
  test("saved contact " + reason + " cannot become a reading or a range endpoint", () => {
    checkDamage(contact, "LIFT", raw => change(point(raw, "LIFT")));
  });
}

for (const state of ["sus", "exp", "susHeld", "expHeld"]) {
  test("damaged " + state + " vector cannot silently become zero or installed SUS", () => {
    checkDamage(contact, "LIFT", raw => { delete point(raw, "LIFT")[state].rotationRad; });
  });
}

test("a saved held EXP without its paired held SUS must not fall back to installed SUS", () => {
  checkDamage(contact, "LIFT", raw => { delete point(raw, "LIFT").susHeld; });
});

for (const id of ["HIGH", "LIFT"]) {
  test("duplicate condition " + id + " is ambiguous at either end of a displacement range", () => {
    checkDamage(contact, id, raw => { conditions(raw).push(structuredClone(condition(raw, id))); });
  });
  test("duplicate point in " + id + " cannot win by insertion order", () => {
    checkDamage(contact, id, raw => {
      condition(raw, id).displacements.push(structuredClone(point(raw, id)));
    });
  });
}

for (const [reason, change] of [
  ["damaged", (rows, mid) => { mid.ope.translationM[0] = null; }],
  ["missing", (rows, mid) => { rows.splice(rows.indexOf(mid), 1); }],
  ["duplicated", (rows, mid) => { rows.push(structuredClone(mid)); }],
  ["mislabelled", (rows, mid) => { mid.bendPoint = "other"; }],
]) {
  test("a " + reason + " bend midpoint cannot be paired with either adjacent station", () => {
    checkDamage(elbow, "COLD_LOW", raw => {
      change(condition(raw, "COLD_LOW").displacements, point(raw, "COLD_LOW", "mid"));
    });
  });
}

test("a missing condition table cannot use the governing motion", () => {
  checkDamage(contact, "LIFT", raw => { delete condition(raw, "LIFT").displacements; });
});

test("a legacy save without per-condition motion never reuses the governing result", () => {
  const raw = structuredClone(contact);
  delete raw.evaluation.stress.conditionDisplacements;
  const first = normalizeBundle(raw);
  for (const b of [first, again(first)]) {
    unavailable(b, "ope:LIFT");
    unavailable(b, "range:HIGH:LIFT");
  }
});

test("two valid tables cannot be subtracted across different physical locations",()=>{
  const raw=structuredClone(elbow);
  point(raw,"COLD_LOW","mid").positionM[0] += 0.001;
  const bundle=again(normalizeBundle(raw));
  assert.ok(report(bundle,"ope:COLD_LOW").lc.displacements.length);
  assert.ok(report(bundle,"ope:HOT_LOW").lc.displacements.length);
  unavailable(bundle,"range:COLD_LOW:HOT_LOW");
  assert.match(report(bundle,"range:COLD_LOW:HOT_LOW").csv,/points differ/);
});

test("a single-condition file with an incomplete rotation cannot draw or export a deformed shape",()=>{
  const {network}=JSON.parse(readFileSync(new URL("../../docs/examples/pressure-contact.json",import.meta.url)));
  network.conditions=network.conditions.slice(0,1);
  network.stressData={};
  const raw=JSON.parse(evaluate_network_json(JSON.stringify(network),JSON.stringify(DEFAULT_CONSTRAINTS))).data;
  assert.ok(report(normalizeBundle(raw),"ope:LOW").lc.displacements.length);
  raw.evaluation.stress.displacements[0].ope.rotationRad.pop();
  const first=normalizeBundle(raw);
  for(const b of [first,again(first)]) {
    assert.equal(b.report,undefined);
    for(const key of ["ope:LOW","sus:LOW","exp:LOW"]) unavailable(b,key);
  }
});

test("only unique, linked case locations can be picked in a docked report", () => {
  const bundle = normalizeBundle(structuredClone(elbow));
  const set = buildLoadCases(bundle);
  const lc = set.cases.find(c => c.key === "sus:COLD_LOW");
  const html = (id, heading) => buildReport(id, bundle, set, new Units("SI"), [lc.key])
    .map(t => tableToHtml(t, String, heading)).join("");
  for (const id of ["elements", "restraints", "displacements"]) {
    assert.match(html(id), /data-locate-id/);
    assert.doesNotMatch(html(id, "h2"), /data-locate-id/);
    bundle.evaluation.unlinkedPreview = true;
    assert.doesNotMatch(html(id), /data-locate-id/);
    assert.match(html(id), /Saved results have no link/);
    bundle.evaluation.unlinkedPreview = false;
    set.cases.push(lc);
    assert.doesNotMatch(html(id), /data-locate-id/);
    set.cases.pop();
  }
  const first = lc.displacements.find(d => d.nodeId === 1);
  first.positionM = [0, 1, 7];
  assert.doesNotMatch(html("displacements"), /data-locate-id="1"/);
  const mid = lc.displacements.find(d => d.bendPoint === "mid");
  lc.displacements.push(mid);
  assert.doesNotMatch(html("displacements"), /data-locate-point="mid"/);
  assert.match(html("displacements"), /data-locate-point="far"/);
  lc.stresses.push(lc.stresses[0]);
  assert.doesNotMatch(html("elements"), new RegExp('data-locate-id="' + lc.stresses[0].edgeId + '"'));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hangerTravel } from "../src/hanger-travel.ts";
import { buildLoadCases } from "../src/load-cases.ts";
import { buildReport, tableToHtml, tablesToCsv } from "../src/reports.ts";
import { DEFAULT_CONSTRAINTS, normalizeBundle } from "../src/types.ts";
import { Units } from "../src/units.ts";
import { evaluate_network_json, initSync } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const example = name => JSON.parse(readFileSync(new URL("../../docs/examples/" + name, import.meta.url))).network;
const run = n => JSON.parse(evaluate_network_json(JSON.stringify(n), JSON.stringify(DEFAULT_CONSTRAINTS)));
function solve(network) {
  const output = run(network);
  assert.equal(output.status, "ok", output.message);
  return normalizeBundle(output.data);
}
function table(bundle, cases, units = "SI") {
  return buildReport("hangers", bundle, cases, new Units(units), [])[0];
}
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-12, x + " differs from " + y);
const movement = z => [null, null, z, null, null, null];

// One straight vertical bar. Removing flow and pressure isolates gravity,
// the moving anchor and the spring preset in the coupled WASM calculation.
function riser() {
  const n = example("pressure-contact.json");
  const tip = n.nodes[1];
  tip.position = [0, 0, 5];
  tip.hydraulic.demand_m3_s = 0;
  tip.support = { kind: "spring", rate_kn_m: 120, cold_load_kn: 3 };
  n.conditions = ["UP", "DOWN", "NO-H", "STILL"].map(id => ({
    ...n.conditions[0], id, name: id, pressurePa: 0,
  }));
  n.stressData.cases = {
    UP: { movements: { 1: movement(0.004) } },
    DOWN: { movements: { 1: movement(-0.002) } },
    "NO-H": { withoutHangerPreset: true },
  };
  return n;
}

test("A vertical bar and a preset spring give signed travel, including a case without the OPE preset", () => {
  const bundle = solve(riser());
  const cases = buildLoadCases(bundle);
  cases.cases.reverse(); // Never pair by adjacent rows or the governing condition.
  const rows = hangerTravel(bundle, cases);
  assert.deepEqual(rows.map(r => r.conditionId), ["UP", "DOWN", "NO-H", "STILL"]);
  // Closed form for a DN150 Sch 40 pipe, independent of the solver's force and motion records.
  const area = Math.PI * 0.00711 * (0.1683 - 0.00711);
  const bore = Math.PI * (0.1683 - 2 * 0.00711) ** 2 / 4;
  const weight = (area * 7850 + bore * 998.2) * 5 * 9.80665 / 1000;
  const K = 200e6 * area / 5;
  const sus = (3 - weight / 2) / (K + 120);
  for (const [i, row] of rows.entries()) {
    const opePreset = i === 2 ? 0 : 3;
    const motion = [0.004, -0.002, 0, 0][i];
    const delta = (K * motion + opePreset - 3) / (K + 120);
    assert.equal(row.warning, "");
    assert.equal(row.nodeId, 2);
    assert.equal(row.presetKn, 3);
    assert.equal(row.opeWithoutPreset, i === 2);
    near(row.susDzM, sus);
    near(row.opeDzM, sus + delta);
    near(row.travelM, delta);
    near(row.susFzKn, 3 - 120 * sus);
    near(row.opeFzKn, opePreset - 120 * (sus + delta));
  }
  assert.equal(rows[3].travelM, 0);
  const si = table(bundle, cases), english = table(bundle, cases, "English");
  const travels = (t, unit) => t.rows.map(r => r[t.columns.indexOf("Travel (" + unit + ")")].text);
  assert.deepEqual(travels(si, "mm"), ["4.00", "-2.00", "-0.02", "0.00"]);
  assert.deepEqual(travels(english, "in"), ["0.157", "-0.079", "-0.001", "0.000"]);
  assert.match(tablesToCsv([si]), /NO-H,.*Preset omitted in OPE/);
  assert.match(tableToHtml(english), /Preset omitted in OPE/);
});

test("The public rack's held SUS is distinct from the installed SUS used for travel", () => {
  const bundle = solve(example("rack-restraints.json"));
  const cases = buildLoadCases(bundle);
  const [r] = hangerTravel(bundle, cases);
  const point = bundle.evaluation.stress.displacements.find(d => d.nodeId === 3);
  assert.equal(r.warning, "");
  assert.equal(r.nodeId, 3);
  near(r.travelM, point.exp.translationM[2]);
  assert.ok(Math.abs(r.travelM - point.expHeld.translationM[2]) > 0.002);
  assert.ok(r.opeDzM < 0 && r.travelM > 0);
  assert.notEqual(r.presetKn, r.susFzKn);
  const missing = { cases: cases.cases.filter(c => c.key !== "sus:HOT") };
  assert.equal(hangerTravel(bundle, missing)[0].travelM, undefined);
  bundle.evaluation.stress.conditionId = "STALE";
  assert.equal(hangerTravel(bundle, cases)[0].travelM, undefined);
});

test("A moving anchor is supported but the solver rejects imposed motion at the spring itself", () => {
  for (const mode of ["legacy", "explicit zero"]) {
    const n = riser();
    const bundle = solve(n);
    if (mode === "legacy") {
      n.nodes[1].imposedDisplacementM = [0, 0, 0.001];
      bundle.network.nodes[1].imposedDisplacementM = n.nodes[1].imposedDisplacementM;
    } else {
      n.stressData.cases.UP.movements[2] = movement(0);
      bundle.network.stressData.cases.UP.movements[2] = movement(0);
    }
    const result = run(n);
    assert.equal(result.status, "error");
    assert.match(result.message, /N2 Z.*prescribed movements/);
    // Simulate stale numbers alongside incompatible model inputs.
    const rows = hangerTravel(bundle, buildLoadCases(bundle));
    assert.match(rows[0].warning, /unsupported/);
    assert.equal(rows[0].travelM, undefined);
    assert.equal(rows.filter(r => r.travelM === undefined).length, mode === "legacy" ? 4 : 1);
  }
  const n = riser();
  n.nodes[1].imposedDisplacementM = [0, 0, 0];
  n.stressData.cases.UP.movements[2] = movement(null);
  delete n.nodes[1].support.cold_load_kn;
  const b = solve(n);
  const [r] = hangerTravel(b, buildLoadCases(b));
  assert.equal(r.presetKn, undefined);
  assert.ok(r.travelM > 0);
});

test("Incomplete, duplicated, mismatched and unverified readings cannot become usable travel", () => {
  const bundle = solve(riser());
  for (const change of [
    (b, set, ope) => { ope.verified = false; },
    (b, set, ope) => { delete ope.verified; },
    (b, set, ope) => { ope.conditionId = "DOWN"; },
    (b, set, ope) => { set.cases.push(ope); },
    (b, set, ope) => { ope.displacements = []; },
    (b, set, ope) => { ope.displacements.push(ope.displacements[1]); },
    (b, set, ope) => { ope.displacements[1].bendPoint = "near"; },
    (b, set, ope) => { ope.displacements[1].disp.translationM[2] = NaN; },
    (b, set, ope) => { ope.displacements[1].disp.translationM[2] = 0; },
    b => { b.evaluation.stress.conditionDisplacements.push(b.evaluation.stress.conditionDisplacements[0]); },
    (b, set) => { set.cases.find(c => c.key === "exp:UP").verified = false; },
    b => { b.network.nodes.push(b.network.nodes[1]); },
    b => { b.evaluation.stress.converged = false; },
    b => { b.evaluation.evidenceIncomplete = true; },
  ]) {
    const b = structuredClone(bundle);
    const cases = buildLoadCases(b);
    change(b, cases, cases.cases.find(c => c.key === "ope:UP"));
    const [r] = hangerTravel(b, cases);
    assert.ok(r.warning, String(change));
    assert.equal(r.travelM, undefined);
    const report = table(b, cases);
    assert.equal(report.rows[0][report.columns.indexOf("Travel (mm)")].text, "—");
    assert.ok(tablesToCsv([report]).includes(r.warning));
    assert.ok(tableToHtml(report).includes(r.warning));
  }
  const cases = buildLoadCases(bundle);
  cases.cases.find(c => c.key === "ope:UP").reactions = [];
  const [r] = hangerTravel(bundle, cases);
  assert.equal(r.opeFzKn, undefined);
  assert.ok(r.travelM > 0); // A reaction cannot substitute for a displacement, or vice versa.
  assert.match(tablesToCsv([table(bundle, cases)]), /FZ unavailable/);
});

test("Damaged spring readings are held before legacy normalization can supply zeros, including after reopening", () => {
  const raw = run(riser()).data;
  const point = list => list.find(d => d.nodeId === 2);
  const solved = normalizeBundle(raw);
  assert.ok(!solved.evaluation.evidenceIncomplete);
  for (const damage of [
    s => {
      const d = point(s.displacements);
      delete d.sus;
      delete d.ope;
      delete d.exp;
    },
    s => { delete point(s.reactions).opeForceKn; },
    s => { point(s.conditionDisplacements[0].displacements).sus.translationM[2] = null; },
    s => { delete point(s.conditionDisplacements[0].displacements).ope.rotationRad; },
    s => { point(s.conditionReactions[0].reactions).susForceKn.pop(); },
  ]) {
    const broken = structuredClone(raw);
    damage(broken.evaluation.stress);
    const first = normalizeBundle(broken);
    for (const b of [first, normalizeBundle(JSON.parse(JSON.stringify(first)))]) {
      assert.equal(b.evaluation.evidenceIncomplete, true);
      assert.equal(b.evaluation.overallPass, false);
      assert.equal(b.report, undefined);
      const motion = b.evaluation.stress.displacements;
      if (!point(broken.evaluation.stress.displacements).ope) assert.equal(motion, undefined);
      else assert.deepEqual(motion, solved.evaluation.stress.displacements);
      if (!point(broken.evaluation.stress.reactions).opeForceKn) assert.deepEqual(b.evaluation.stress.reactions, []);
      else assert.deepEqual(b.evaluation.stress.reactions, solved.evaluation.stress.reactions);
      const cases = buildLoadCases(b);
      assert.ok(cases.cases.every(c => c.verified === false));
      const rows = hangerTravel(b, cases);
      assert.equal(rows.length, 4);
      assert.ok(rows.every(r => r.travelM === undefined && r.opeFzKn === undefined));
      assert.match(tablesToCsv([table(b, cases)]), /Unverified/);
    }
  }
});

test("A formerly passing rack cannot keep that verdict with a missing spring force", () => {
  const raw = run(example("rack-restraints.json")).data;
  assert.equal(normalizeBundle(raw).evaluation.designVerdict, "pass");
  const partial = structuredClone(raw);
  delete partial.evaluation.stress.reactions.find(r => r.nodeId === 3).opeForceKn;
  const first = normalizeBundle(partial);
  for (const b of [first, normalizeBundle(JSON.parse(JSON.stringify(first)))]) {
    assert.equal(b.evaluation.designVerdict, "incomplete");
    assert.equal(b.evaluation.stress.pass, false);
    const cases = buildLoadCases(b);
    const [r] = hangerTravel(b, cases);
    assert.equal(r.travelM, undefined);
    assert.equal(r.opeFzKn, undefined);
    const [loads] = buildReport("restraints", b, cases, new Units("SI"), ["ope:HOT"]);
    assert.equal(loads.rows.length, 0);
    assert.match(loads.caption, /Unverified/);
  }
  // A legacy file with no reaction table has no vector to be padded with zeros.
  delete raw.evaluation.stress.reactions;
  const b = normalizeBundle(raw);
  const [r] = hangerTravel(b, buildLoadCases(b));
  assert.equal(r.opeFzKn, undefined);
  assert.ok(r.travelM > 0);
});

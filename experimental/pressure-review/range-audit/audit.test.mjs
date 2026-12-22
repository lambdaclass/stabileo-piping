// Independent regression for operating ranges with different pressures (P0 102).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { normalizeBundle } from "../../../web/src/types.ts";
import { Units } from "../../../web/src/units.ts";
import { buildLoadCases } from "../../../web/src/load-cases.ts";
import { buildReport, tablesToCsv } from "../../../web/src/reports.ts";
import { expectedPairs, laminarMeans, line, pressures } from "./reference.mjs";
import { CONDITIONS, FLOW, HAND, INSTALL_C, OPTIONS, RUNS, coupled, network, rangeErrors, run } from "./model.mjs";

const KN = 1e-6; // force tolerance, kN
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
const byCondition = (rows, id) => rows.find((r) => r.conditionId === id);
const anchor = (stress, id, node = 1) => byCondition(stress.conditionReactions, id).reactions.find((r) => r.nodeId === node);
const shared = laminarMeans(RUNS, FLOW);
// Subset models carry only their own overrides. Unmatched keys are rejected below.
const optionsFor = net => ({
  ...OPTIONS,
  edgePressuresPaByCondition: Object.fromEntries(Object.entries(OPTIONS.edgePressuresPaByCondition)
    .filter(([id]) => net.conditions.some(c => c.id === id))),
});
const solve = (net, options = optionsFor(net)) => run({ command: "solveStress", network: net, options });
const report = (net, constraints) => run({ command: "generateReport", network: net, constraints });

/** Check every signed anchor force, joint motion and pair stress against the closed form. */
function checkMechanics(stress, net, options, hydraulic) {
  const reference = net.conditions.map((c) =>
    line(RUNS, pressures(net, c, options, hydraulic).map((p) => p.applied), c.temperatureC - INSTALL_C));
  net.conditions.forEach(({ id }, k) => {
    for (const [node, sign] of [[1, 1], [RUNS.length + 1, -1]]) {
      near(anchor(stress, id, node).susForceKn[0], sign * reference[k].susKn, KN, `${id} N${node} SUS`);
      near(anchor(stress, id, node).opeForceKn[0], sign * reference[k].opeKn, KN, `${id} N${node} OPE`);
    }
    const points = byCondition(stress.conditionDisplacements, id).displacements;
    [2, 3].forEach((node, i) => {
      const at = points.find((p) => p.nodeId === node);
      near(at.sus.translationM[0], reference[k].susMotion[i], 1e-12, `${id} N${node} SUS motion`);
      near(at.ope.translationM[0], reference[k].opeMotion[i], 1e-12, `${id} N${node} OPE motion`);
    });
  });
  let k = 0;
  for (let a = 0; a < reference.length; a++) {
    for (let b = a + 1; b < reference.length; b++, k++) {
      for (const e of stress.conditionRanges[k].edges) {
        const i = e.edgeId - 1;
        near(e.seMpa, Math.abs(reference[a].thermalStressMpa[i] - reference[b].thermalStressMpa[i]), 1e-7, `pair ${k} E${e.edgeId} S_E`);
      }
    }
  }
  return reference;
}

test("the pressure resolver matches the values worked out by hand", () => {
  const net = network();
  for (const c of net.conditions) assert.deepEqual(pressures(net, c, OPTIONS).map((p) => p.applied), HAND[c.id], c.id);
});

test("solveStress applies the expected pressures, with closed-form reactions, motions and ranges", () => {
  const net = network();
  const stress = solve(net);
  assert.equal(stress.converged, true);
  assert.equal(stress.conditionRanges.length, 15);
  const reference = checkMechanics(stress, net, OPTIONS);
  assert.deepEqual(rangeErrors(stress.conditionRanges, expectedPairs(net, OPTIONS)), []);
  assert.deepEqual(stress.conditionRanges.filter((r) => r.verified).map((r) => [r.fromCondition, r.toCondition]), [["BASE", "HOT"]]);
  // One diagnostic per held pair.
  assert.equal(stress.solverDiagnostics.filter((d) => d.code === "UnverifiedOperatingRange").length, 14);
  // Signed steps relative to BASE: up, up, none, up.
  const step = (id) => reference[CONDITIONS.findIndex((c) => c.id === id)].opeKn - reference[0].opeKn;
  assert.ok(step("BOOST") > 10 && step("LOCAL") > 1 && step("LAYER") > 1);
  assert.ok(Math.abs(step("TRIM")) < 1e-9);
});

test("a common override outranks case data and yields only to a condition override", () => {
  const net = network();
  const options = { ...OPTIONS, edgePressuresPa: { 3: 1.6e6 } };
  const third = Object.fromEntries(net.conditions.map((c) => [c.id, pressures(net, c, options)[2].applied]));
  assert.deepEqual(third, { BASE: 1.6e6, HOT: 1.6e6, BOOST: 1.6e6, LOCAL: 1.6e6, TRIM: 1e5, LAYER: 1.6e6 });
  const stress = solve(net, options);
  checkMechanics(stress, net, options);
  assert.deepEqual(rangeErrors(stress.conditionRanges, expectedPairs(net, options)), []);
});

test("reversing the conditions reverses every signed change and clears nothing", () => {
  const forward = solve(network());
  const net = network(CONDITIONS.map((c) => c.id).reverse());
  const reverse = solve(net);
  checkMechanics(reverse, net, OPTIONS);
  assert.deepEqual(rangeErrors(reverse.conditionRanges, expectedPairs(net, OPTIONS)), []);
  assert.equal(reverse.passed, false);
  for (const pair of forward.conditionRanges) {
    const back = reverse.conditionRanges.find((r) => r.fromCondition === pair.toCondition && r.toCondition === pair.fromCondition);
    assert.equal(back.verified, pair.verified);
    pair.edges.forEach(({ pressureChange: p, seMpa }, i) => {
      const q = back.edges[i].pressureChange;
      near(back.edges[i].seMpa, seMpa, 1e-9, "S_E in both orders");
      assert.deepEqual(q && [q.fromPa, q.toPa], p && [p.toPa, p.fromPa]);
    });
  }
});

test("low displacement stress never clears a pressure change, even with no change in anchor force", () => {
  for (const [id, forceChanges] of [["BOOST", true], ["LOCAL", true], ["TRIM", false]]) {
    const net = network(["BASE", id]);
    const { audit, stress } = run({ command: "auditStress", network: net, options: optionsFor(net) });
    const [pair] = stress.conditionRanges;
    assert.ok(stress.maxRatio < 0.9 && pair.edges.every((e) => e.seMpa < 1e-7), id);
    assert.equal(stress.passed, false, id);
    assert.equal(pair.verified, false, id);
    assert.deepEqual([audit.verdict, audit.signable], ["incomplete", false], id);
    const force = Math.abs(anchor(stress, id).opeForceKn[0] - anchor(stress, "BASE").opeForceKn[0]);
    assert.equal(force > 1, forceChanges, id);
    if (!forceChanges) {
      assert.ok(force < KN);
      const at = (c) => byCondition(stress.conditionDisplacements, c).displacements.find((p) => p.nodeId === 2).ope.translationM[0];
      assert.ok(Math.abs(at(id) - at("BASE")) > 1e-6, "the joint still moves");
    }
  }
});

test("equal pressures at different temperatures still pass, so the guard is not a blanket refusal", () => {
  const net = network(["BASE", "HOT"]);
  const { audit, stress } = run({ command: "auditStress", network: net, options: optionsFor(net) });
  assert.equal(stress.passed, true);
  assert.deepEqual([audit.verdict, audit.signable], ["pass", true]);
  assert.ok(stress.conditionRanges[0].edges.every((e) => e.seMpa > 10));
  const { evaluation, markdown } = report(net, coupled(optionsFor(net)));
  assert.equal(evaluation.feasible, true, JSON.stringify(evaluation.violations));
  assert.match(markdown, /Design Check:\*\* PASS/);
  assert.equal(normalizeBundle({ network: net, evaluation, report: markdown }).evaluation.designVerdict, "pass");
});

test("the coupled solve separates masked and applied changes and keeps the shared-pressure mechanics", () => {
  for (const ids of [CONDITIONS.map((c) => c.id), CONDITIONS.map((c) => c.id).reverse()]) {
    const net = network(ids);
    const evaluation = run({ command: "solveCoupled", network: net, constraints: coupled(optionsFor(net)) });
    assert.equal(evaluation.hydraulics.certificate.certified, true);
    checkMechanics(evaluation.stress, net, OPTIONS, shared);
    const expected = expectedPairs(net, OPTIONS, shared);
    assert.deepEqual(rangeErrors(evaluation.stress.conditionRanges, expected, 1e-4), []);
    assert.ok(expected.some((p) => new Set(p.rows.map((r) => r.basis)).size === 2), "one pair carries both bases");
    assert.equal(evaluation.feasible, false);
    assert.equal(evaluation.issues.filter((i) => i.source === "range" && i.severity === "fail").length, 14);
  }
  // Two conditions, no overrides: the solve sees no pressure step at all.
  const net = network(["BASE", "BOOST"]);
  const { stress } = run({ command: "solveCoupled", network: net, constraints: coupled({ enableBourdon: true }) });
  near(anchor(stress, "BOOST").opeForceKn[0] - anchor(stress, "BASE").opeForceKn[0], 0, KN, "masked force step");
  assert.ok(stress.conditionRanges[0].edges.every((e) => e.pressureChange.sharedHydraulicPa !== undefined));
});

test("turning pressure coupling off applies the declared pressures", () => {
  const net = network();
  const evaluation = run({ command: "solveCoupled", network: net, constraints: coupled(OPTIONS, { coupleEdgePressures: false }) });
  checkMechanics(evaluation.stress, net, OPTIONS);
  assert.deepEqual(rangeErrors(evaluation.stress.conditionRanges, expectedPairs(net, OPTIONS)), []);
  assert.equal(evaluation.feasible, false);
});

test("default coupling with the thermal profile also holds, and sizing never reports a feasible design", () => {
  const net = network(["BASE", "BOOST"]);
  const evaluation = run({ command: "solveCoupled", network: net });
  assert.equal(evaluation.stress.conditionRanges[0].verified, false);
  assert.equal(evaluation.feasible, false);
  assert.equal(run({ command: "optimizeDiameters", network: net }).evaluation.feasible, false);
});

test("Markdown, HTML, element checks and workbench tables carry the same rows and no pass", () => {
  const net = network();
  const result = report(net, coupled(optionsFor(net)));
  const { evaluation, markdown, html, elementChecks } = result;
  const expected = expectedPairs(net, OPTIONS, shared).flatMap((p) => p.rows.map((r) => ({ ...r, pair: [p.from, p.to] })));
  const markdownRows = markdown.split("\n").filter((l) => /\| (Applied|Masked) \|/.test(l)).map((l) => l.split("|").slice(1, -1).map((s) => s.trim()));
  const htmlRows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map(([, cell]) => cell))
    .filter((cells) => ["Applied", "Masked"].includes(cells[3]));
  const bundle = normalizeBundle({ network: net, evaluation, report: markdown });
  const set = buildLoadCases(bundle, []);
  const tables = buildReport("pressureRanges", bundle, set, new Units("SI"), []);
  assert.equal(tables.length, 14);
  const webRows = tables.flatMap((t) => t.rows.map((r) => [...t.title.split(" · ")[1].split(" → "), ...r.map((c) => c.text)]));
  for (const [name, rows, scale, tolerance] of [["Markdown", markdownRows, 1, 1e-4], ["HTML", htmlRows, 1, 1e-4], ["workbench", webRows, 1e5, 0.2]]) {
    assert.equal(rows.length, expected.length, name);
    expected.forEach((want, i) => {
      const [from, to, edge, basis, p, q, change, common] = rows[i];
      assert.deepEqual([from, to, edge, basis], [...want.pair, "E" + want.edgeId, want.basis], name);
      near(p * scale, want.from, tolerance, name);
      near(q * scale, want.to, tolerance, name);
      near(change * scale, want.to - want.from, 2 * tolerance, name + " signed change");
      if (want.shared === undefined) assert.equal(common, "—");
      else near(common * scale, want.shared, tolerance, name);
    });
  }
  assert.equal(tablesToCsv(tables).match(/^E\d,(Applied|Masked),/gm).length, expected.length);
  assert.match(markdown, /Design Check:\*\* INCOMPLETE/);
  assert.match(markdown, /\*\*Overall Coupled Evaluation\*\* \| \*\*INCOMPLETE/);
  assert.match(html, /INCOMPLETE \(operating range requires independent verification\)/);
  const expansion = elementChecks.filter((c) => c.check === "expansion");
  assert.equal(expansion.length, RUNS.length);
  assert.ok(expansion.every((c) => c.pass == null && c.ratio < 1));
  assert.equal(bundle.evaluation.designVerdict, "incomplete");
  assert.equal(bundle.evaluation.overallPass, false);
  for (const pair of expectedPairs(net, OPTIONS, shared))
    assert.equal(set.cases.find((c) => c.key === `range:${pair.from}:${pair.to}`).verified, pair.rows.length === 0);
});

test("the smallest representable step is held", () => {
  const net = network(["BASE", "BOOST"]);
  net.conditions[1].pressurePa = 1e6 + 2 ** -33;
  assert.notEqual(net.conditions[1].pressurePa, 1e6);
  for (const enableBourdon of [true, false]) {
    const stress = solve(net, { enableBourdon });
    assert.equal(stress.conditionRanges[0].verified, false);
    assert.equal(stress.passed, false);
  }
});

test("the comparison itself rejects wrong signs, order, basis and stale flags", () => {
  const net = network(["BASE", "BOOST"]);
  const expected = expectedPairs(net, OPTIONS, shared);
  const { stress } = run({ command: "solveCoupled", network: net, constraints: coupled(optionsFor(net)) });
  const tamper = (edit) => { const copy = structuredClone(stress.conditionRanges); edit(copy[0], copy); return rangeErrors(copy, expected, 1e-4); };
  assert.deepEqual(tamper(() => {}), []);
  for (const edit of [
    (r) => { r.verified = true; },
    (r) => { [r.fromCondition, r.toCondition] = [r.toCondition, r.fromCondition]; },
    (r) => { const p = r.edges[0].pressureChange; [p.fromPa, p.toPa] = [p.toPa, p.fromPa]; },
    (r) => { delete r.edges[1].pressureChange.sharedHydraulicPa; },
    (r) => { delete r.edges[2].pressureChange; },
    (r) => { r.edges.pop(); },
    (_, all) => { all.pop(); },
  ]) assert.ok(tamper(edit).length > 0, String(edit));
});

// Documented behavior worth knowing before reading a table. Not a defect claim.

test("known limit: a common override on every run hides a declared step without a hold", () => {
  const net = network(["BASE", "BOOST"]);
  const options = { enableBourdon: true, edgePressuresPa: { 1: 1e6, 2: 1e6, 3: 1e6 } };
  const evaluation = run({ command: "solveCoupled", network: net, constraints: coupled(options) });
  assert.equal(evaluation.stress.conditionRanges[0].verified, true);
  assert.equal(evaluation.feasible, true);
});

test("known limit: an applied row can show the opposite sign to the declared step", () => {
  const net = network(["BASE", "BOOST"]);
  net.conditions[1].pressurePa = 1e6;
  const options = { enableBourdon: true, edgePressuresPaByCondition: { BOOST: { 1: 9e5 } } };
  const { stress } = run({ command: "solveCoupled", network: net, constraints: coupled(options) });
  const [{ pressureChange: p }] = stress.conditionRanges[0].edges;
  assert.equal(stress.conditionRanges[0].verified, false);
  assert.equal(p.sharedHydraulicPa, undefined);
  assert.ok(p.toPa - p.fromPa > 0, "declared 10 to 9 bar, applied from the lower hydraulic value up to 9 bar");
});

const repro = (file) => JSON.parse(readFileSync(new URL(`repro/${file}.json`, import.meta.url)));

test("duplicate condition IDs cannot hide a masked step, including at zero flow", () => {
  const { network } = repro("duplicate-condition-ids");
  for (const command of ["solveStress", "auditStress", "solveCoupled", "generateReport"]) {
    assert.throws(() => run({command, network}), /Duplicate operating condition id 'A'/, command);
  }
  assert.throws(() => run({command: "validate", network}), /validation failed/i);
});

for (const [label, options, error] of [
  ["condition pressure", {edgePressuresPaByCondition:{High:{1:3e6}}}, /unknown operating condition 'High'/],
  ["condition pressure run", {edgePressuresPaByCondition:{HIGH:{9:3e6}}}, /unknown edge E9/],
  ["condition temperature", {edgeTemperaturesCByCondition:{High:{1:80}}}, /unknown operating condition 'High'/],
  ["condition temperature run", {edgeTemperaturesCByCondition:{HIGH:{9:80}}}, /unknown edge E9/],
  ["common pressure", {edgePressuresPa:{9:3e6}}, /unknown edge E9/],
  ["common temperature", {edgeTemperaturesC:{9:80}}, /unknown edge E9/],
]) {
  test(`unmatched ${label} overrides cannot produce a signable audit`, () => {
    const request = repro("unmatched-override-key");
    request.options = { enableBourdon:true, ...options };
    assert.throws(() => run(request), error);
    assert.throws(() => run({command: "solveCoupled", network: request.network, constraints: coupled(request.options)}), error);
  });
}

for (const [id, edge, error] of [
  ["High", 1, /unknown operating condition 'High'/],
  ["HIGH", 9, /unknown edge E9/],
]) {
  test(`stressData.cases must match the model (${id} E${edge})`, () => {
    const {network} = repro("unmatched-override-key");
    network.stressData = {cases:{[id]:{edges:{[edge]:{temperatureC:60,pressurePa:3e6}}}}};
    assert.throws(() => run({command:"validate", network}), /validation failed/i);
    assert.throws(() => run({command:"auditStress", network}), error);
  });
}

test("a pressure hold is identified as a range issue in every element report", () => {
  const { markdown, html, evaluation, elementChecks } = run(repro("range-hold-label"));
  assert.equal(evaluation.stress.unverifiedSifNodes, undefined);
  assert.equal(elementChecks.find(r => r.check === "expansion").incompleteReason, "range");
  for (const report of [markdown, html]) {
    assert.match(report, /INCOMPLETE \(range\)/);
    assert.doesNotMatch(report, /INCOMPLETE \(SIF\)/);
  }
});

test("corrected identifiers restore the pressure hold", () => {
  const duplicate = repro("duplicate-condition-ids");
  duplicate.network.conditions[1].id = "B";
  const evaluation = run(duplicate);
  assert.equal(evaluation.feasible, false);
  const key = repro("unmatched-override-key");
  key.options.edgePressuresPaByCondition = { HIGH: { 1: 3e6 } };
  assert.equal(run(key).audit.signable, false);
  const {network} = repro("duplicate-condition-ids");
  assert.notEqual(normalizeBundle({ network, evaluation }).evaluation.designVerdict, "pass");
});

// Pressure changes that open or close a gapped line stop, against an independent closed form.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { G } from "../range-audit/reference.mjs";
import { documentedStop, lostShare, stopLine, touchPressure, vertical } from "./reference.mjs";
import {
  CONDITIONS, HEAD, IDS, INSTALL_C, KN, LINE, M, STEEL_DENSITY, WATER,
  engineLine, expectedLine, expectedRanges, lineErrors, network, rangeErrors, run, stopNode,
} from "./model.mjs";

const OPTIONS = { enableBourdon: true };
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
const solve = (net, options = OPTIONS) => run({ command: "solveStress", network: net, options });
const audit = (net) => run({ command: "auditStress", network: net, options: OPTIONS });
const coupled = (net) => run({ command: "solveCoupled", network: net, constraints: { coupleThermalProfile: false, stressOptions: OPTIONS } });
const STATES = { LOW: "open", HIGH: "far", COOL: "near", COOLHI: "open", HOT: "far", HOTHI: "far" };

test("reference: the conditions cover both faces, closing, release and a full crossing, clear of the switch points", () => {
  assert.deepEqual(Object.fromEntries(IDS.map((id) => [id, expectedLine(id).ope.state])), STATES);
  // The state does not depend on the stop stiffness.
  for (const id of IDS) assert.equal(expectedLine(id, { stiffness: Infinity }).ope.state, STATES[id]);
  near(touchPressure(LINE, 0, 1) / 1e6, 4.0229, 1e-4, "first contact at 20 °C");
  near(touchPressure(LINE, 12 - INSTALL_C, -1) / 1e6, 5.2458, 1e-4, "release at 12 °C");
});

test("reference: a rigid stop holds the pipe exactly at the gap", () => {
  for (const [id, sign] of [["HIGH", 1], ["COOL", -1], ["HOTHI", 1]])
    near(expectedLine(id, { stiffness: Infinity }).ope.stopMotion, sign * LINE.gap, 1e-15, id);
});

for (const direction of [1, -1]) {
  test(`signed motions and reactions match with the run along ${direction > 0 ? "+X" : "-X"}`, () => {
    const net = network(IDS, { direction });
    const stress = solve(net);
    assert.equal(stress.converged, true);
    const up = vertical(LINE, WATER, STEEL_DENSITY);
    for (const id of IDS) {
      const got = engineLine(stress, net, id);
      assert.deepEqual(lineErrors(got, expectedLine(id, { direction })), [], id);
      near(got.stopUpKn, up.stop, KN, id + " stop, vertical");
      near(got.anchorUpKn, up.anchor, KN, id + " anchor, vertical");
    }
    assert.deepEqual(rangeErrors(stress.conditionRanges, expectedRanges(net, OPTIONS)), []);
  });
}

test("every pressure change is held, whether contact changes or not, and equal pressures are not", () => {
  const { conditionRanges } = solve(network());
  assert.equal(conditionRanges.length, 15);
  assert.deepEqual(conditionRanges.filter((r) => r.verified).map((r) => `${r.fromCondition}-${r.toCondition}`),
    ["LOW-COOL", "LOW-HOT", "HIGH-COOLHI", "HIGH-HOTHI", "COOL-HOT", "COOLHI-HOTHI"]);
  for (const ids of [["LOW", "HIGH"], ["COOL", "COOLHI"], ["HOT", "HOTHI"]]) {
    const { audit: result, stress } = audit(network(ids));
    assert.deepEqual([stress.passed, result.verdict, result.signable], [false, "incomplete", false], ids.join());
    assert.ok(stress.maxRatio < 1, "only the hold blocks the pass");
  }
  const samePressure = audit(network(["LOW", "COOL"]));
  assert.ok(samePressure.stress.conditionRanges[0].verified);
  assert.equal(samePressure.audit.signable, false);
  assert.ok(samePressure.stress.solverDiagnostics.some(d => d.code === "LineStopStiffness" && d.cases.includes("COOL OPE")));
  const { audit: control } = audit(network(["LOW"]));
  assert.deepEqual([control.verdict, control.signable], ["pass", true]);
});

test("S_E between pressures does not measure the stop reaction change", () => {
  const net = network();
  const pair = (from, to) => expectedRanges(net, OPTIONS).find((p) => p.from === from && p.to === to);
  // The engine is compared with reportedMpa above. These show what that number leaves out.
  near(pair("LOW", "HIGH").reportedMpa, 0, 1e-12, "closing, reported");
  near(pair("LOW", "HIGH").operatingMpa, 6.0190, 1e-4, "closing, operating");
  near(pair("COOL", "COOLHI").reportedMpa, 0.4066, 1e-4, "release, reported");
  near(pair("COOL", "COOLHI").operatingMpa, 6.4256, 1e-4, "release, operating");
  near(pair("HIGH", "COOL").reportedMpa, 6.4256, 1e-4, "crossing, reported");
  near(pair("HIGH", "COOL").operatingMpa, 12.4447, 1e-4, "crossing, operating");
});

test("reversing the conditions keeps each state and hold and flips each pressure change", () => {
  const net = network([...IDS].reverse());
  const stress = solve(net);
  for (const id of IDS) assert.deepEqual(lineErrors(engineLine(stress, net, id), expectedLine(id)), [], id);
  assert.deepEqual(rangeErrors(stress.conditionRanges, expectedRanges(net, OPTIONS)), []);
  assert.equal(stress.passed, false);
  const forward = solve(network()).conditionRanges;
  for (const a of forward) {
    const b = stress.conditionRanges.find((r) => r.fromCondition === a.toCondition && r.toCondition === a.fromCondition);
    assert.equal(b.verified, a.verified);
    a.edges.forEach(({ pressureChange: p }, i) => {
      const q = b.edges[i].pressureChange;
      assert.deepEqual(q && [q.fromPa, q.toPa], p && [p.toPa, p.fromPa]);
    });
  }
});

for (const [from, to] of [["LOW", "HIGH"], ["HIGH", "LOW"], ["COOL", "COOLHI"], ["COOLHI", "COOL"], ["HOT", "HOTHI"]]) {
  test(`pressure cycle ${from} to ${to} follows the reference at every step`, () => {
    const net = network([from, to]);
    const cycle = run({ command: "reviewPressureCycle", network: net, fromCondition: from, toCondition: to, stepsPerLeg: 8, cycles: 2 });
    assert.equal(cycle.steps.length, 33);
    const [[, a, t], [, b]] = [from, to].map((id) => CONDITIONS.find(([c]) => c === id));
    cycle.steps.forEach((step, k) => {
      const phase = k % 16;
      const pressure = a + Math.min(phase, 16 - phase) / 8 * (b - a);
      near(step.pressurePa, pressure, 1e-6, `step ${k} pressure`);
      const want = stopLine(LINE, pressure, t - INSTALL_C, documentedStop(LINE.schedule, LINE.L1));
      for (const face of step.contacts.filter((c) => Math.abs(c.normal[0]) === 1)) {
        const force = Math.max(0, want.stopKn * face.normal[0]);
        near(face.normalKn, force, KN, `step ${k} face ${face.normal[0]}`);
        assert.equal(face.state === "open", force === 0, `step ${k} face ${face.normal[0]} is ${face.state}`);
      }
      const at = (node) => step.motions.find((m) => m.nodeId === node).displacementM[0];
      near(at(stopNode(net)), want.stopMotion, M, `step ${k} stop motion`);
      near(at(net.nodes.at(-1).id), want.tipMotion, M, `step ${k} tip motion`);
    });
  });
}

test("a shared hydraulic pressure hides both contact changes, and the masked rows keep the hold", () => {
  const net = network();
  const pressure = WATER * G * HEAD;
  const { stress, feasible } = coupled(net);
  for (const id of IDS) assert.deepEqual(lineErrors(engineLine(stress, net, id), expectedLine(id, { pressure })), [], id);
  const states = (ids) => ids.map((id) => expectedLine(id, { pressure }).ope.state);
  assert.deepEqual(states(["LOW", "HIGH"]), ["open", "open"]);
  assert.deepEqual(states(["COOL", "COOLHI"]), ["near", "near"]);
  const expected = expectedRanges(net, OPTIONS, [pressure, pressure]);
  assert.ok(expected.flatMap((p) => p.rows).every((r) => r.basis === "Masked"));
  assert.deepEqual(rangeErrors(stress.conditionRanges, expected, 1e-4), []);
  assert.equal(feasible, false);
});

test("negative control: without pressure elongation contact never changes, yet the pair stays held", () => {
  const net = network(["LOW", "HIGH"]);
  const stress = solve(net, { enableBourdon: false });
  assert.ok(Math.abs(engineLine(stress, net, "HIGH").ope.stopKn) < KN);
  assert.ok(lineErrors(engineLine(stress, net, "HIGH"), expectedLine("HIGH")).length > 0);
  assert.equal(stress.conditionRanges[0].verified, false);
});

test("negative control: a gap larger than the travel leaves the stop unloaded", () => {
  const line = { ...LINE, gap: 2e-3 };
  const net = network(IDS, { line });
  const stress = solve(net);
  for (const id of IDS) {
    assert.equal(expectedLine(id, { line }).ope.state, "open");
    assert.deepEqual(lineErrors(engineLine(stress, net, id), expectedLine(id, { line })), [], id);
  }
});

test("negative control: the comparison rejects a wrong gap, sign, strain, stiffness, state or pair", () => {
  const net = network();
  const stress = solve(net);
  const high = engineLine(stress, net, "HIGH");
  assert.deepEqual(lineErrors(high, expectedLine("HIGH")), []);
  const stiffness = documentedStop(LINE.schedule, LINE.L1);
  for (const [label, wrong] of [
    ["gap 1 µm wide", expectedLine("HIGH", { line: { ...LINE, gap: LINE.gap + 1e-6 } })],
    ["mirrored", expectedLine("HIGH", { direction: -1 })],
    ["1% pressure", expectedLine("HIGH", { pressure: 8.08e6 })],
    ["0.1% stop stiffness", expectedLine("HIGH", { stiffness: stiffness * 1.001 })],
    ["rigid stop", expectedLine("HIGH", { stiffness: Infinity })],
    ["other condition", expectedLine("COOLHI")],
  ]) assert.ok(lineErrors(high, wrong).length > 0, label);
  const expected = expectedRanges(net, OPTIONS);
  for (const edit of [
    (r) => { r[0].verified = true; },
    (r) => { r[1].verified = false; },
    (r) => { const p = r[0].edges[0].pressureChange; [p.fromPa, p.toPa] = [p.toPa, p.fromPa]; },
    (r) => { delete r[0].edges[1].pressureChange; },
    (r) => { r[5].edges[0].seMpa += 0.001; },
    (r) => { r.reverse(); },
    (r) => { r.pop(); },
  ]) {
    const copy = structuredClone(stress.conditionRanges);
    edit(copy);
    assert.ok(rangeErrors(copy, expected).length > 0, String(edit));
  }
});

// Known difference, retained as a diagnostic. If the stop stiffness changes, these fail and need a new comparison.

test("known difference: the stop reaction falls below the rigid-stop value by ka/(ka + kn)", () => {
  const net = network();
  const stress = solve(net);
  for (const id of ["HIGH", "COOL", "HOT", "HOTHI"]) {
    const rigid = expectedLine(id, { stiffness: Infinity }).ope.stopKn;
    near(1 - engineLine(stress, net, id).ope.stopKn / rigid, lostShare(LINE.schedule, LINE.L1), 1e-9, id);
  }
  near(lostShare(LINE.schedule, LINE.L1), 0.2694, 1e-4, "share lost at 6 m");
});

test("known difference: a frictionless vertical rest near the stop doubles its axial reaction", () => {
  const [plain, rest] = ["long-run", "long-run-extra-rest"].map((name) =>
    JSON.parse(readFileSync(new URL(`repro/${name}.json`, import.meta.url))));
  const line = { schedule: "40", L1: 10, L2: 0, gap: 4e-4 };
  assert.deepEqual(plain.network, network(["COOL"], { line }));
  assert.deepEqual(rest.network, network(["COOL"], { line, extraRestAt: 9 }));
  const [a, b] = [plain, rest].map((request) => {
    const result = run(request);
    assert.deepEqual([result.audit.verdict, result.audit.signable], ["incomplete", false]);
    assert.ok(result.stress.solverDiagnostics.some(d => d.code === "LineStopStiffness"));
    const sheet = run({ command: "supportLoadSheet", network: request.network, conditionIndex: 0,
      sheetOptions: { occasional: [] } });
    assert.ok(sheet.warnings.some(w => w.includes("axial line-stop load")));
    return engineLine(result.stress, request.network, "COOL").ope.stopKn;
  });
  // A frictionless rest carries no axial force, so statics allow only one answer for a given stop.
  near(a, expectedLine("COOL", { line }).ope.stopKn, KN, "nearest support 10 m away");
  near(b, expectedLine("COOL", { line, stiffness: documentedStop("40", 1) }).ope.stopKn, KN, "nearest support 1 m away");
  assert.ok(b / a > 2);
});

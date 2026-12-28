import { withSusReactions, guideAt20 } from "./commercial-reaction-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { input, output, blank, typed } from "./commercial-junction-fixture.mjs";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { readReducers } from "../src/commercial-trial.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const file = (name) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + name, import.meta.url), "utf8");

const single = { plainSingleJunction: true };
const trial = (settings, source = input, xml = output) =>
  JSON.parse(compare_caesar_trial(source, xml, JSON.stringify(settings)));
function ok(result) {
  assert.equal(result.status, "ok", result.message);
  return result.data;
}
const at = (c, node) => c.endFactors.filter((f) => f.node === node);
const factors = (f) => [f.node, f.toward, ...f.bending, f.axial, f.torsion];
const expansion = output.match(/<STRESS_REPORT [^>]*\(EXP\)[^>]*>.*?<\/STRESS_REPORT>/s)[0];
function addCase(report) {
  const count = report.match(/<ELEMENT /g).length;
  const extra = report
    .replace('NUM_ELEMENTS="7"', `NUM_ELEMENTS="${count}"`)
    .replace("CASE 3 (EXP) L3", "CASE 5 (EXP) L5");
  return output.replace(expansion, expansion + extra);
}
const incoming = expansion.match(/<ELEMENT FROM_NODE="20" TO_NODE="30".*?<\/ELEMENT>/s)[0];
const branch = expansion.match(/<ELEMENT FROM_NODE="30" TO_NODE="40".*?<\/ELEMENT>/s)[0];
const downstream = expansion.match(/<ELEMENT FROM_NODE="30" TO_NODE="50".*?<\/ELEMENT>/s)[0];

test("the base has one untyped tee, a declared tee and an independently inferred reducer", () => {
  const base = ok(JSON.parse(compare_caesar_exports(input, output, false)));
  assert.equal(base.plainSingleJunction, undefined);
  const c = base.cases[2];
  assert.deepEqual(c.fittingChecks.filter(([, , reason]) => reason === "untypedJunction"), [
    [30, 20, "untypedJunction"], [30, 40, "untypedJunction"], [30, 50, "untypedJunction"],
  ]);
  for (const node of [30, 50]) {
    assert.equal(at(c, node).length, 3);
    assert.ok(at(c, node).every((f) => f.bending.every((i) => i > 1)));
  }
  assert.ok(c.endFactors.every((f) => !f.reducer));
  const inferred = ok(trial({ inferReducers: true })).cases[2];
  assert.deepEqual(inferred.endFactors.filter((f) => f.reducer).map((f) => [f.node, f.toward]), [
    [10, 20], [20, 10],
  ]);
});

function checkSolve(settings, source = input, xml = output) {
  const base = ok(trial(settings, source, xml));
  const run = ok(trial({ ...settings, ...single }, source, xml));
  assert.equal(run.plainSingleJunction, 30);
  const before = base.cases[2], after = run.cases[2];
  assert.deepEqual(at(after, 30).map(factors), [
    [30, 20, 1, 1, 1, 1], [30, 40, 1, 1, 1, 1], [30, 50, 1, 1, 1, 1],
  ]);
  assert.deepEqual(at(after, 50).map(factors), at(before, 50).map(factors));
  const reducers = (c) => c.endFactors.filter((f) => f.reducer).map(factors);
  assert.deepEqual(reducers(after), reducers(before));
  for (const quantity of ["End force", "End moment"]) {
    const action = (c) => c.rows.find((r) => r.node === 30 && r.to === 40 && r.quantity === quantity);
    const a = action(before), b = action(after);
    assert.deepEqual(b.reference, a.reference);
    assert.ok(Math.hypot(...b.calculated.map((v, i) => v - a.calculated[i])) > 0.1, quantity);
  }
  return run;
}

test("the isolated solve changes branch actions while preserving other fittings and the base", () => {
  const base = compare_caesar_exports(input, output, false);
  checkSolve({});
  checkSolve({ inferReducers: true });
  assert.equal(compare_caesar_exports(input, output, false), base);
});

test("the same solve can retain a split transition and a bilateral guide", () => {
  const guide = [
    [2, 0, 1, 0, -1.0101, 0.3],
    [7, 0, 0, 1, 4, 0],
    [10, 1, 0, 0, 3, 0],
  ].map(([type, x, y, z, gap, mu]) =>
    `<RESTRAINT NODE="20" TYPE="${type}" STIFFNESS="-1.0101" GAP="${gap}" FRIC_COEF="${mu}" CNODE="-1.0101" XCOSINE="${x}" YCOSINE="${y}" ZCOSINE="${z}"/>`,
  ).join("");
  const source = input.replace("</PIPINGELEMENT>", guide + "</PIPINGELEMENT>").replace('DELTA_X="152"', 'DELTA_X="210"');
  const xml = withSusReactions(output, [...guideAt20, [40, "Rigid ANC", 0, -500, 0]]);
  const data = checkSolve({ inferReducers: true, splitShortTransitions: true, bilateralGuides: true }, source, xml);
  assert.deepEqual(data.splitTransitions, [[10, 20]]);
  assert.deepEqual(data.bilateralGuides.map((g) => g.node), [20]);
  assert.equal(data.cases[2].endFactors.filter((f) => f.reducer).length, 2);
});

test("only the tee side of each original EXP pair must have unit factors in both planes", () => {
  const source = input.replace(blank, "").replace('NUMISECT="2"', 'NUMISECT="1"');
  const otherEnd = expansion.replace(downstream, downstream.replace('SIF_IN_PLANE FROM="1" TO="1"', 'SIF_IN_PLANE FROM="1" TO="9"'));
  const data = ok(trial(single, source, addCase(otherEnd)));
  assert.equal(data.plainSingleJunction, 30);
  const cases = data.cases.filter((c) => c.name.includes("(EXP)"));
  assert.equal(cases.length, 2);
  assert.deepEqual(cases.map((c) => at(c, 50).find((f) => f.toward === 30).reported[0]), [1, 9]);
  assert.deepEqual(at(cases[0], 50).map(factors), at(cases[1], 50).map(factors));
});

function reject(result, label) {
  assert.equal(result.status, "error", label);
  assert.doesNotMatch(result.message, /unknown field/);
}

test("a complete EXP report cannot fill missing, ambiguous or non-unit evidence in another", () => {
  const bad = {
    missing: expansion.replace(branch, ""),
    duplicate: expansion.replace(branch, branch + branch),
    reversedDuplicate: expansion.replace(branch, branch + branch.replace('FROM_NODE="30" TO_NODE="40"', 'FROM_NODE="40" TO_NODE="30"')),
    wrongPair: expansion.replace(branch, branch.replace('TO_NODE="40"', 'TO_NODE="60"')),
    inPlane: expansion.replace(incoming, incoming.replace('SIF_IN_PLANE FROM="1" TO="1"', 'SIF_IN_PLANE FROM="1" TO="1.2"')),
    outOfPlane: expansion.replace(branch, branch.replace('SIF_OUT_PLANE FROM="1"', 'SIF_OUT_PLANE FROM="1.2"')),
    noFactor: expansion.replace(downstream, downstream.replace(/<SIF_IN_PLANE [^>]+>/, "")),
  };
  for (const [reason, report] of Object.entries(bad)) {
    assert.notEqual(report, expansion);
    reject(trial(single, input, addCase(report)), reason);
  }
  reject(trial(single, input, output.replace(expansion, "")), "no EXP stresses");
});

test("require exactly one untyped tee and no unmodeled input factors", () => {
  const bad = {
    none: input.replace(blank, blank.replace('TYPE="-1.010100"', 'TYPE="3"')),
    two: input.replace(typed, typed.replace('TYPE="3"', 'TYPE="0"')),
    enteredAt30: input.replace(blank, blank.replace('SIF_IN="-1.010100"', 'SIF_IN="1.7"')),
    enteredAt50: input.replace(typed, typed.replace("/>", ' SIF_OUT="1.7"/>')),
    duplicateInput: input.replace('NUMELT="7"', 'NUMELT="8"')
      .replace(/<PIPINGELEMENT FROM_NODE="30" TO_NODE="40".*?<\/PIPINGELEMENT>/s, row => row + row),
  };
  for (const [reason, source] of Object.entries(bad)) {
    assert.notEqual(source, input);
    reject(trial(single, source), reason);
  }
});

test("the existing global trial remains available separately", () => {
  const undoSecondTee = (xml) =>
    xml.replaceAll('FROM_NODE="50" TO_NODE="70"', 'FROM_NODE="60" TO_NODE="70"');
  const source = undoSecondTee(input).replace(blank, "").replace(typed, "").replace('NUMISECT="2"', 'NUMISECT="0"');
  const xml = undoSecondTee(output);
  const global = ok(trial({ plainJunctions: true }, source, xml));
  assert.equal(global.plainSingleJunction, undefined);
  assert.deepEqual(ok(trial(single, source, xml)).cases[2].rows, global.cases[2].rows);
  reject(trial({ ...single, plainJunctions: true }, source, xml), "global trial");
});

test("the local hypothesis excludes reported reducers and outlets", () => {
  const reducers = readReducers(file("REDUCERS.txt"));
  // Straighten the two legs at N70 to make a valid type 5 outlet control.
  const source = input
    .replace('NUMISECT="2"', 'NUMISECT="3"')
    .replace('TO_NODE="80" DELTA_X="2000" DELTA_Y="0" DELTA_Z="0"', 'TO_NODE="80" DELTA_X="0" DELTA_Y="0" DELTA_Z="2000"')
    .replace(/(TO_NODE="70" [^>]*>)/, '$1<SIF NODE="70" TYPE="5" SIF_NUM="1"/>');
  const outlets = [{ node: 70, meanMm: 161.19, wallMm: 7.11, branchMeanMm: 81.79, branchWallMm: 7.11, radiusMm: 18 }];
  ok(trial({ reducers }, source));
  ok(trial({ reducers, outlets }, source));
  for (const settings of [{ reducers }, { outlets }, { reducers, outlets }])
    reject(trial({ ...single, ...settings }, source), JSON.stringify(settings));
});

const removeExp = xml => xml.replace(/<(DISPLACEMENT|RESTRAINT|STRESS)_REPORT [^>]*\(EXP\)[^>]*>.*?<\/\1_REPORT>/gs, "");
const orphan = expansion.replace("CASE 3 (EXP) L3=L1-L2", "CASE 5 (EXP) L5=L1-L99");
const append = (xml, row) => xml.replace("</PIPINGMODEL>", row + "</PIPINGMODEL>");
const linearize = xml => xml.replaceAll('FROM_NODE="50" TO_NODE="70"', 'FROM_NODE="60" TO_NODE="70"');
const noDeclarations = linearize(input).replace(blank, "").replace(typed, "").replace('NUMISECT="2"', 'NUMISECT="0"');

for (const [name, settings, source, adjust] of [
  ["single", single, input, xml => xml],
  ["global", {plainJunctions:true}, noDeclarations, linearize],
]) {
  test(name + " plain tee trial requires comparable EXP evidence", () => {
    const xml = adjust(append(removeExp(output), orphan));
    const base = ok(trial({}, source, xml));
    assert.deepEqual(base.cases.filter(c => c.rows.length).map(c => c.rows.length), [48,83]);
    assert.match(base.cases.find(c => c.name.startsWith("CASE 5 ")).notes.join(" "), /Skipped/);
    const attempt = trial(settings, source, xml);
    reject(attempt, "only EXP skipped");
    assert.match(attempt.message, /comparable EXP.*N30/);
  });

  test(name + " plain tee retains the veto of an omitted EXP with non-unit factors", () => {
    const run = row => trial(settings, source, adjust(append(output, row)));
    const expected = ok(trial(settings, source, adjust(output)));
    assert.deepEqual(ok(run(orphan)).cases.slice(0, 3), expected.cases.slice(0, 3));
    for (const plane of ["IN", "OUT"]) {
      const changed = branch.replace("SIF_" + plane + '_PLANE FROM="1"', "SIF_" + plane + '_PLANE FROM="1.2"');
      assert.notEqual(changed, branch);
      reject(run(orphan.replace(branch,changed)), plane);
    }
  });
}

test("an omitted EXP cannot fill a missing branch in global plain tee evidence", () => {
  const partial = expansion.replace(branch, "").replace('NUM_ELEMENTS="7"', 'NUM_ELEMENTS="6"');
  const incomplete = output.replace(expansion, partial);
  const attempt = trial({plainJunctions:true}, noDeclarations, linearize(append(incomplete, orphan)));
  reject(attempt, "N30 to N40 only in a skipped case");
  assert.match(attempt.message, /comparable EXP.*N30/);
});

test("EXP motion and restraint comparisons alone cannot justify a plain tee", () => {
  for (const label of ["W+T1+P1", "L3=L2-L1"]) {
    const xml = output.replaceAll("L3=L1-L2", label);
    const base = ok(trial({}, input, xml)).cases[2];
    assert.ok(base.rows.length && !base.rows.some(row => row.quantity === "End S_E"));
    reject(trial(single, input, xml), label);
  }
});

test("global trial cannot assemble one tee from two incomplete EXP cases", () => {
  const part = leg => expansion.replace(leg, "").replace('NUM_ELEMENTS="7"', 'NUM_ELEMENTS="6"');
  const xml = output.replace(expansion, part(branch) +
    part(incoming).replace("CASE 3 (EXP) L3", "CASE 5 (EXP) L5"));
  const attempt = trial({plainJunctions:true}, noDeclarations, linearize(xml));
  reject(attempt, "complementary EXP reports");
  assert.match(attempt.message, /comparable EXP.*N30/);
});

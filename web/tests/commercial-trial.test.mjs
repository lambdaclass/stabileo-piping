import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { readReducers, readOutlets, changes } from "../src/commercial-trial.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const file = (name) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + name, import.meta.url), "utf8");
const input = file("REDUCER_INPUT.XML"),
  output = file("OUTPUT.XML"),
  table = file("REDUCERS.txt");
const reducers = readReducers(table);
const trial = (settings, source = input) =>
  JSON.parse(compare_caesar_trial(source, output, JSON.stringify(settings)));
const outletText = `Tee Node= 30 | Type = 2.6 | D = 161.19 mm. | T = 7.11 mm. |
Srf.Node= | tp = 0.000 mm. | d = 81.79 mm. | t = 7.11 mm. |
Flange = None | Tc = 0.000 mm. | rx = 0.000 mm. | rp = 18.0 mm. |`;
test("Only reducer dimensions enter the trial, including when the model moves further from the reference", () => {
  assert.deepEqual(readReducers(table.replaceAll("1.111", "9.999")), reducers);
  const base = compare_caesar_exports(input, output, false);
  const a = trial({ reducers });
  assert.equal(a.status, "ok", a.message);
  const metric = changes(JSON.parse(base).data, a.data)[2].changes.find((r) => r.quantity === "SIF");
  assert.equal(metric.common, 7);
  assert.ok(metric.trial > metric.original);
  assert.match(a.data.notes.join(" "), /Recomputed bending SIF 1.811/);
  assert.equal(compare_caesar_exports(input, output, false), base);
});
test("Reject incompatible files, directions, wall data, undeclared assumptions and units", () => {
  for (const bad of [
    table.replace("(mm.)", "(in.)"),
    table.trim() + " U",
    table + table,
    table.replace("10 20", "20 20"),
    table.replace("25.00", "NaN"),
  ])
    assert.throws(() => readReducers(bad));
  for (const bad of [{ from: 20, to: 10 }, { d1: 273 }, { t1: 8.4 }, { t2: 90 }, { alpha: 0 }]) {
    const r = trial({ reducers: [{ ...reducers[0], ...bad }] });
    assert.equal(r.status, "error", JSON.stringify(bad));
  }
  assert.match(trial({ plainJunctions: true }).message, /zero intersection/);
  assert.match(
    trial({ plainJunctions: true }, input.replace("NUMELT", 'NUMISECT="0" NUMELT')).message,
    /No supported plain/,
  );
});
test("Run outlets need a corresponding XML declaration on two collinear pipes", () => {
  const outlets = readOutlets(outletText);
  const source = input
    .replace(
      'FROM_NODE="30" TO_NODE="40" DELTA_X="0" DELTA_Y="2000"',
      'FROM_NODE="30" TO_NODE="40" DELTA_X="2000" DELTA_Y="0"',
    )
    .replace(
      "</PIPINGELEMENT>",
      '<SIF SIF_NUM="1" NODE="30" TYPE="5" SIF_IN="-1.010100" SUBTYPE="0.000000" NC="0.000000"/></PIPINGELEMENT>',
    );
  const r = trial({ reducers, outlets }, source);
  assert.equal(r.status, "ok", r.message);
  assert.match(r.data.notes.join(" "), /Plane unknown/);
  assert.match(trial({ reducers, outlets }).message, /matching type 5/);
  assert.match(
    trial({ reducers, outlets: [{ ...outlets[0], wallMm: 7.5 }] }, source).message,
    /matching type 5/,
  );
  assert.throws(() => readOutlets(outletText.replace("tp = 0", "tp = 1")));
  assert.throws(() => readOutlets(outletText + "\n" + outletText));
});
test("Peaks only compare identical references at shared locations, with lost and added counts", () => {
  const report = (...rows) => ({
    cases: [
      {
        name: "L1",
        rows: rows.map(([node, ref, actual]) => ({
          node,
          to: null,
          reference: [ref],
          calculated: [actual],
          quantity: "S_E",
        })),
      },
    ],
  });
  const a = report([1, 1, 4], [2, 1, 99], [3, 10, 21]),
    b = report([1, 1, 2], [2, 2, 8], [4, 9, 77]);
  const m = changes(a, b)[0].changes[0];
  assert.deepEqual([m.common, m.lost, m.added, m.original, m.trial], [1, 2, 2, 3, 1]);
  assert.throws(() => changes(a, report([1, 1, 2], [1, 1, 3])), /Ambiguous/);
  assert.equal(changes(a, report())[0].changes[0].trial, null);
});

const thinLarge = input.replace('WALL_THICK="8.18"', 'WALL_THICK="7"');
const sensitivity = (xml = output, source = thinLarge) =>
  JSON.parse(compare_caesar_trial(source, xml, JSON.stringify({ inferReducers: true }))).data.cases[2];

test("a reversed wall ratio leaves run SIF guarded and checks signed actions on the two nominal end sections", () => {
  const c = sensitivity();
  assert.equal(c.reducerEnds.length, 2);
  const [large, small] = c.reducerEnds;
  assert.deepEqual(c.reducerEnds.map(e => [e.node, e.toward, e.side]), [[10, 20, "large"], [20, 10, "small"]]);
  assert.equal(c.rows.find(r => r.quantity === "SIF" && r.node === 10).calculated[0], 1);
  assert.ok(Math.abs(large.wallRatio - 7 / 7.11) < 1e-9);
  assert.ok(large.bendingSif > 1);
  // In this public fixture both ends carry a 1.25 kN axial range and
  // a 0.25 kN m bending range. Evaluate in N and mm independently.
  for (const [end, d, t] of [[large, 219.1, 7], [small, 168.3, 7.11]]) {
    const area = Math.PI * (d - t) * t;
    const z = Math.PI * (d ** 4 - (d - 2*t) ** 4) / (32*d);
    const stress = end.bendingSif * (1250 / area + 250000 / z);
    assert.ok(Math.abs(stress - end.referenceActionsMpa) < 0.0001, String(end.referenceActionsMpa-stress));
  }
  assert.ok(small.referenceActionsMpa > large.referenceActionsMpa);
  assert.ok(c.reducerEnds.every(e => e.trialActionsMpa > 0));
  assert.equal(trial({}, thinLarge).data.cases[2].reducerEnds, undefined);
  assert.ok(c.reducerEnds.every(e=>e.basis==="wallRatio"));
  const normal=sensitivity(output, input);
  assert.deepEqual(normal.reducerEnds.map(e=>e.basis), ["inRange","inRange"]);
  assert.ok(normal.reducerEnds.every(e=>e.wallRatio>1));
});

test("printed stresses and factors never calibrate the reducer reconstruction", () => {
  const mutated = output.replaceAll('<SIF_IN_PLANE FROM="1"', '<SIF_IN_PLANE FROM="9"')
    .replace(/<CODE_STRESS FROM="[0-9.]+"/g, '<CODE_STRESS FROM="456"');
  const old = sensitivity().reducerEnds, changed = sensitivity(mutated).reducerEnds;
  assert.notEqual(changed[0].referenceMpa, old[0].referenceMpa);
  assert.notDeepEqual(changed[0].reportedSif, old[0].reportedSif);
  const calculated = ({ reportedSif, referenceMpa, ...rest }) => rest;
  assert.deepEqual(changed.map(calculated), old.map(calculated));
  const twist = sensitivity(output.replace('<FROM MX="0.000" MY="-400.000"', '<FROM MX="500.000" MY="-400.000"')).reducerEnds;
  assert.ok(twist[0].referenceActionsMpa > old[0].referenceActionsMpa);
  assert.equal(twist[0].trialActionsMpa, old[0].trialActionsMpa);
  assert.deepEqual(twist[1], old[1]);
});

test("missing or ambiguous end actions withhold the entire reducer pair", () => {
  for (const xml of [
    output.replace('<GLOBAL_FORCE_REPORT NUM_ELEMENTS="7"', '<GLOBAL_FORCE_REPORT NUM_ELEMENTS="6"')
      .replace(/(<GLOBAL_FORCE_REPORT[^>]*>\s*)<ELEMENT [^\n]+/, "$1"),
    output.replace('<GLOBAL_FORCE_REPORT NUM_ELEMENTS="7"', '<GLOBAL_FORCE_REPORT NUM_ELEMENTS="8"')
      .replace(/(<GLOBAL_FORCE_REPORT[^>]*>\s*)(<ELEMENT [^\n]+)/, "$1$2\n$2"),
  ]) {
    const c = sensitivity(xml);
    assert.equal(c.reducerEnds, undefined);
    assert.match(c.notes.join(" "), /end sensitivity withheld/);
  }
});

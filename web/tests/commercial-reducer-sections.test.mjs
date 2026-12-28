// Synthetic, independent checks for the end sensitivity of inferred CAESAR XML
// reducers whose wall ratio is inside the range of the default equation.
// Every expected number below is rebuilt in N and mm from the invented input
// dimensions and the invented signed end actions of the public demo files.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const file = (name) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + name, import.meta.url), "utf8");
const input = file("REDUCER_INPUT.XML"),
  output = file("OUTPUT.XML");

// Invented reducer: 219.1 x 10 -> 168.3 x 7.11 mm, wall ratio 1.4065.
const LARGE = { d: 219.1, t: 10 },
  SMALL = { d: 168.3, t: 7.11 };
const wall = (t) => {
  assert.ok(input.includes('DIAMETER="219.1" WALL_THICK="8.18"'));
  return input.replace('WALL_THICK="8.18"', `WALL_THICK="${t}"`);
};
const valid = wall(LARGE.t);
const run = (source, xml = output, settings = { inferReducers: true }) => {
  const r = JSON.parse(compare_caesar_trial(source, xml, JSON.stringify(settings)));
  assert.equal(r.status, "ok", r.message);
  return r.data;
};
const ends = (source = valid, xml = output) => run(source, xml).cases[2].reducerEnds;

// Default equation with alpha, r2 and L2 defaulted from the end dimensions.
const factors = (large, small) => {
  const alpha = Math.min(60 * (large.d / small.d - 1), 60);
  const term =
    ((alpha * small.t) / large.t) ** 0.8 * (small.d / small.t) ** 0.25 * (small.d / (0.1 * large.d));
  const short = Math.sqrt(small.d * small.t),
    l2 = 0.1 * small.d;
  const length = l2 < short ? 2 - l2 / short : 1;
  const clamp = (v) => Math.min(Math.max(v * length, 1), 2);
  return { bending: clamp(0.6 + 0.003 * term), torsion: clamp(0.3 + 0.0015 * term) };
};
// Reducer axis is global X. Forces in N, moments in N mm, result in MPa.
const stress = ({ d, t }, f, [fx, , ,], [mx, my, mz]) => {
  const inner = d - 2 * t;
  const area = (Math.PI / 4) * (d ** 2 - inner ** 2);
  const z = (Math.PI * (d ** 4 - inner ** 4)) / (32 * d);
  return Math.hypot(
    f.bending * (Math.abs(fx) / area + (Math.hypot(my, mz) * 1e6) / z),
    (f.torsion * mx * 1e6) / z,
  );
};
const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) < 1e-4, `${label}: ${actual} vs ${expected}`);
const F = factors(LARGE, SMALL);
// OPE minus SUS on element 10-20 of the demo output: 1.25 kN axial and
// 0.25 kN m bending at both ends, with opposite signs.
const AXIAL = 1250,
  BEND = 0.25;

test("a valid inferred reducer reports both nominal end sections with basis inRange", () => {
  assert.ok(LARGE.t / SMALL.t > 1 && LARGE.t / SMALL.t < 2.12);
  assert.ok(F.bending > 1.2 && F.bending < 2, String(F.bending));
  const list = ends();
  assert.equal(list?.length, 2);
  const [large, small] = list;
  assert.deepEqual(
    list.map((e) => [e.node, e.toward, e.side, e.basis]),
    [
      [10, 20, "large", "inRange"],
      [20, 10, "small", "inRange"],
    ],
  );
  for (const e of list) {
    near(e.wallRatio, LARGE.t / SMALL.t, "wall ratio");
    near(e.bendingSif, F.bending, "bending factor");
    near(e.torsionSif, F.torsion, "torsion factor");
    assert.ok(Number.isFinite(e.trialActionsMpa) && e.trialActionsMpa > 0);
  }
  const expected = [
    stress(LARGE, F, [-AXIAL, 0, 0], [0, -BEND, 0]),
    stress(SMALL, F, [AXIAL, 0, 0], [0, BEND, 0]),
  ];
  near(large.referenceActionsMpa, expected[0], "large end");
  near(small.referenceActionsMpa, expected[1], "small end");
  // Same factor and actions, so only the section separates the two ends.
  assert.ok(small.referenceActionsMpa > large.referenceActionsMpa * 1.3);
  // Controls: a swapped section or a unit factor would be far from the report.
  assert.ok(Math.abs(large.referenceActionsMpa - expected[1]) > 0.1);
  assert.ok(Math.abs(small.referenceActionsMpa - expected[0]) > 0.1);
  const plain = { bending: 1, torsion: 1 };
  assert.ok(Math.abs(small.referenceActionsMpa - stress(SMALL, plain, [AXIAL, 0, 0], [0, BEND, 0])) > 0.1);
});

test("end actions enter as signed ranges, per end, with torsion on its own factor", () => {
  const old = ends();
  const from = '<FROM FX="-1500.000" FY="1700.000" FZ="0.000"/>';
  assert.equal(output.split(from).length, 2);
  // OPE +1000 N against SUS -250 N is still a 1250 N range. A difference of
  // magnitudes would see 750 N.
  const flipped = ends(valid, output.replace(from, from.replace("-1500.000", "1000.000")));
  near(flipped[0].referenceActionsMpa, old[0].referenceActionsMpa, "signed axial range");
  assert.ok(Math.abs(flipped[0].referenceActionsMpa - stress(LARGE, F, [750, 0, 0], [0, -BEND, 0])) > 1e-3);
  // OPE equal to SUS leaves bending alone at node 10.
  const none = ends(valid, output.replace(from, from.replace("-1500.000", "-250.000")));
  near(none[0].referenceActionsMpa, stress(LARGE, F, [0, 0, 0], [0, -BEND, 0]), "zero axial range");
  assert.ok(none[0].referenceActionsMpa < old[0].referenceActionsMpa);
  for (const changed of [flipped, none]) assert.deepEqual(changed[1], old[1]);

  const twist = ends(
    valid,
    output.replace('<FROM MX="0.000" MY="-400.000"', '<FROM MX="500.000" MY="-400.000"'),
  );
  near(twist[0].referenceActionsMpa, stress(LARGE, F, [-AXIAL, 0, 0], [0.5, -BEND, 0]), "torsion");
  assert.ok(twist[0].referenceActionsMpa > old[0].referenceActionsMpa);
  assert.equal(twist[0].trialActionsMpa, old[0].trialActionsMpa);
  assert.deepEqual(twist[1], old[1]);
});

test("printed factors and stresses stay out, and the base comparison is untouched", () => {
  const base = compare_caesar_exports(valid, output, false);
  const before = run(valid);
  const mutated = output
    .replaceAll('<SIF_IN_PLANE FROM="1"', '<SIF_IN_PLANE FROM="9"')
    .replace(/<CODE_STRESS FROM="[0-9.]+"/g, '<CODE_STRESS FROM="456"');
  assert.notEqual(mutated, output);
  const old = before.cases[2].reducerEnds,
    changed = ends(valid, mutated);
  assert.notDeepEqual(changed[0].reportedSif, old[0].reportedSif);
  assert.notEqual(changed[0].referenceMpa, old[0].referenceMpa);
  const calculated = ({ reportedSif, referenceMpa, ...rest }) => rest;
  assert.deepEqual(changed.map(calculated), old.map(calculated));
  // The sensitivity is a side report. Rows are the same with or without it.
  assert.deepEqual(run(valid).cases[2].rows, before.cases[2].rows);
  assert.equal(compare_caesar_exports(valid, output, false), base);
  assert.equal(JSON.parse(base).data.cases[2].reducerEnds, undefined);
});

test("controls: other bases, other cases and unreadable pairs stay separate", () => {
  // The public demo reducer itself, 8.18 over 7.11, is also inside the range.
  const demo = ends(input);
  assert.equal(demo?.length, 2);
  assert.ok(demo.every((e) => e.basis === "inRange"));
  near(demo[0].bendingSif, factors({ d: 219.1, t: 8.18 }, SMALL).bending, "demo factor");
  assert.ok(demo[0].bendingSif > F.bending);

  // Below 1 the earlier extrapolation keeps its own basis.
  const thin = ends(wall(7));
  assert.equal(thin?.length, 2);
  assert.ok(thin.every((e) => e.basis === "wallRatio"));
  near(thin[0].wallRatio, 7 / 7.11, "thin ratio");

  // At or above 2.12 neither basis applies.
  assert.ok(16 / SMALL.t > 2.12);
  assert.equal(ends(wall(16)), undefined);

  // Only the expansion case of an inferred reducer carries the report.
  const data = run(valid);
  for (const k of [0, 1, 3]) assert.equal(data.cases[k].reducerEnds, undefined);
  assert.equal(run(valid, output, {}).cases[2].reducerEnds, undefined);

  // A missing or duplicated force record withholds both ends, with a note.
  for (const xml of [
    output.replace('<GLOBAL_FORCE_REPORT NUM_ELEMENTS="7"', '<GLOBAL_FORCE_REPORT NUM_ELEMENTS="6"')
      .replace(/(<GLOBAL_FORCE_REPORT[^>]*>\s*)<ELEMENT [^\n]+/, "$1"),
    output.replace('<GLOBAL_FORCE_REPORT NUM_ELEMENTS="7"', '<GLOBAL_FORCE_REPORT NUM_ELEMENTS="8"')
      .replace(/(<GLOBAL_FORCE_REPORT[^>]*>\s*)(<ELEMENT [^\n]+)/, "$1$2\n$2"),
  ]) {
    const c = run(valid, xml).cases[2];
    assert.equal(c.reducerEnds, undefined);
    assert.match(c.notes.join(" "), /end sensitivity withheld/);
  }
});

test("Eccentric reducer sensitivity projects both sets of signed actions onto the body axis once", () => {
  const offset = (source, dy) =>
    source.replace('DELTA_X="152" DELTA_Y="0"', 'DELTA_X="152" DELTA_Y="' + dy + '"');
  for (const dy of [25.4, -25.4]) {
    const c = run(offset(valid, dy)).cases[2];
    assert.equal(c.reducerEnds?.length, 2);
    const phi = Math.atan2(dy, 152);
    const local = ([x, y, z]) => [
      Math.cos(phi) * x + Math.sin(phi) * y,
      -Math.sin(phi) * x + Math.cos(phi) * y,
      z,
    ];
    for (const e of c.reducerEnds) {
      assert.equal(e.eccentric, true);
      assert.equal(e.basis, "inRange");
      const section = e.node === 10 ? LARGE : SMALL;
      const action = (q, key) =>
        local(c.rows.find((r) => r.quantity === q && r.node === e.node && r.to === e.toward)[key]);
      for (const [key, actual] of [
        ["reference", e.referenceActionsMpa],
        ["calculated", e.trialActionsMpa],
      ]) {
        near(
          actual,
          stress(
            section,
            F,
            action("End force", key).map((x) => x * 1000),
            action("End moment", key),
          ),
          key,
        );
      }
    }
    assert.ok(Math.abs(c.reducerEnds[0].referenceActionsMpa - ends()[0].referenceActionsMpa) > 0.01);
  }
  assert.equal(ends(offset(valid, 10)), undefined);
  assert.equal(ends(offset(wall(7), 25.4)), undefined);
  assert.ok(ends().every((e) => !e.eccentric));
});

test("the two split halves use the compiled factor at each original end and keep their own signed loads", () => {
  for (const source of [valid, valid.replace('DELTA_X="152" DELTA_Y="0"', 'DELTA_X="152" DELTA_Y="-25.4"')]) {
    const c = run(source).cases[2];
    const applied = c.endFactors.filter(f => f.reducer);
    assert.equal(applied.length, 2);
    for (const f of applied) {
      const r = c.rows.find(r => r.quantity === "End S_E" && r.node === f.node && r.to === f.toward);
      const audit = c.reducerEnds.find(x => x.node === f.node && x.toward === f.toward);
      for (const factor of [...f.bending, f.axial]) near(factor, F.bending, "bending and axial");
      near(f.torsion, F.torsion, "twist");
      near(r.calculated[0], audit.trialActionsMpa, "signed end calculation");
    }
    const base = run(source, output, {}).cases[2];
    assert.ok(base.endFactors.every(f => !f.reducer));
  }
});

test("an off-table size change is an unconfirmed hypothesis and leaves the unsplit solve intact", () => {
  const length = (s) => s.replace('DELTA_X="152"', 'DELTA_X="210"');
  for (const dy of [0, 25.4, -25.4]) {
    const source = length(valid).replace('DELTA_X="210" DELTA_Y="0"', 'DELTA_X="210" DELTA_Y="' + dy + '"');
    const c = run(source).cases[2], base = run(source, output, {}).cases[2];
    assert.deepEqual(c.rows, base.rows);
    assert.deepEqual(c.endFactors, base.endFactors);
    assert.equal(base.reducerEnds, undefined);
    assert.equal(c.reducerEnds.length, 2);
    for (const end of c.reducerEnds) {
      assert.equal(end.basis, "unconfirmedLength");
      assert.equal(end.eccentric, dy !== 0);
      near(end.lengthRatio, 210 / 152, "L/H");
      near(end.bendingSif, F.bending, "trial only");
      assert.ok(Number.isFinite(end.trialActionsMpa));
    }
  }
  assert.equal(ends(length(wall(7))), undefined);
  assert.equal(ends(length(valid).replace('DELTA_X="210" DELTA_Y="0"', 'DELTA_X="210" DELTA_Y="10"')), undefined);
});

test("a thick small end may be probed only in isolation, with the design and ordinary rows still guarded", () => {
  const source = wall(39).replaceAll('WALL_THICK="7.11"', 'WALL_THICK="36"');
  const c = run(source).cases[2];
  assert.equal(c.reducerEnds?.length, 2);
  assert.ok(c.endFactors.every(f => !f.reducer));
  for (const e of c.reducerEnds) {
    assert.equal(e.basis, "smallEndSlenderness");
    near(e.smallEndSlenderness, 168.3/36, "D/t");
    near(e.bendingSif, factors({d:219.1,t:39}, {d:168.3,t:36}).bending, "thick-end probe");
    const f = c.endFactors.find(f=>f.node===e.node&&f.toward===e.toward);
    assert.deepEqual(f.bending, [1,1]);
  }
  for (const variant of [
    source.replace('WALL_THICK="39"', 'WALL_THICK="26"'),
    source.replace('DELTA_X="152"', 'DELTA_X="210"'),
    source.replace('DELTA_X="152" DELTA_Y="0"', 'DELTA_X="152" DELTA_Y="25.4"'),
  ]) assert.equal(ends(variant), undefined);
});

const splitSettings = { inferReducers: true, splitShortTransitions: true };
const offTable = valid.replace('DELTA_X="152"', 'DELTA_X="210"');

test("a short transition re-solve changes stiffness, preserves stations and never consumes printed factors", () => {
  for (const dy of [0, -25.4, 25.4]) {
    const source = offTable.replace('DELTA_Y="0"', 'DELTA_Y="' + dy + '"');
    const before = run(source);
    const trial = run(source, output, splitSettings);
    assert.deepEqual(trial.splitTransitions, [[10, 20]]);
    assert.equal(trial.nodes.length, before.nodes.length + 1);
    assert.match(trial.notes.join(" "), /off-table bodies split and re-solved/);
    const c = trial.cases[2];
    assert.ok(c.reducerEnds.every(e => e.basis === "unconfirmedLength" && e.splitTrial));
    assert.equal(c.endFactors.filter(f => f.reducer).length, 2);
    assert.notDeepEqual(c.rows.filter(r => r.quantity === "End moment"), before.cases[2].rows.filter(r => r.quantity === "End moment"));
    for (const e of c.reducerEnds) {
      const row = c.rows.find(r => r.node === e.node && r.to === e.toward && r.quantity === "End S_E");
      near(row.calculated[0], e.trialActionsMpa, "recomputed at split end");
    }
    const edited = output.replaceAll('<SIF_IN_PLANE FROM="1"', '<SIF_IN_PLANE FROM="7"');
    assert.notEqual(edited, output);
    const again = run(source, edited, splitSettings);
    const stresses = r => r.cases[2].rows.filter(x => x.quantity === "End S_E").map(x => x.calculated);
    assert.deepEqual(stresses(trial), stresses(again));
    assert.deepEqual(run(source), before);
  }
});

test("short transition trials require explicit consent, length, offset and equation limits", () => {
  const reject = (source, settings = splitSettings) => {
    const r = JSON.parse(compare_caesar_trial(source, output, JSON.stringify(settings)));
    assert.equal(r.status, "error");
    assert.match(r.message, /short transition/i);
  };
  reject(offTable, { splitShortTransitions: true });
  reject(valid);
  reject(offTable.replace('DELTA_X="210"', 'DELTA_X="439"'));
  reject(offTable.replace('DELTA_Y="0"', 'DELTA_Y="10"'));
  reject(offTable.replace('WALL_THICK="10"', 'WALL_THICK="7"'));
  assert.deepEqual(run(offTable.replace('DELTA_X="210"', 'DELTA_X="438"'), output, splitSettings).splitTransitions, [[10, 20]]);
});

test("fitting checks use the directed input and retain the original end opposite the size change", () => {
  const c = run(offTable, output, {}).cases[2];
  assert.deepEqual(c.fittingChecks, [[10, 20, "offTableLength"], [20, 10, "offTableLength"], [20, 30, "offTableLength"]]);
  assert.deepEqual(run(offTable, output, splitSettings).cases[2].fittingChecks, c.fittingChecks);
  assert.ok(run(valid, output, {}).cases[2].fittingChecks.every(x => x[2] === "sizeChange"));
  const unlisted = valid.replace('DIAMETER="219.1"', 'DIAMETER="218"');
  assert.ok(run(unlisted, output, {}).cases[2].fittingChecks.every(x => x[2] === "unlistedSize"));
});

test("a thick inferred reducer keeps its chord through the inclusive 1 mm concentric offset limit", () => {
  const thick = wall(39).replaceAll('WALL_THICK="7.11"', 'WALL_THICK="36"');
  const offset = dy => thick.replace('DELTA_X="152" DELTA_Y="0"', 'DELTA_X="152" DELTA_Y="' + dy + '"');
  const sections = [{ ...LARGE, t: 39 }, { ...SMALL, t: 36 }];
  const probe = factors(...sections);
  for (const dy of [0.3, -0.3, 1, -1]) {
    const c = run(offset(dy)).cases[2];
    assert.equal(c.reducerEnds?.length, 2, String(dy));
    const length = Math.hypot(152, dy);
    for (const e of c.reducerEnds) {
      assert.equal(e.basis, "smallEndSlenderness");
      assert.equal(e.eccentric, false);
      const action = (q, field) => {
        const [x, y, z] = c.rows.find(r => r.node === e.node && r.to === e.toward && r.quantity === q)[field];
        return [(152*x + dy*y)/length, (152*y - dy*x)/length, z];
      };
      for (const [field, expected] of [["reference", e.referenceActionsMpa], ["calculated", e.trialActionsMpa]]) {
        const section = sections[e.node === 10 ? 0 : 1];
        const force = action("End force", field).map(x => x * 1000);
        const moment = action("End moment", field);
        near(stress(section, probe, force, moment), expected, field);
        if (field === "calculated") {
          const actual = c.rows.find(r => r.node === e.node && r.to === e.toward && r.quantity === "End S_E");
          near(stress(section, { bending: 1, torsion: 1 }, force, moment), actual.calculated[0], "guarded stress");
        }
      }
    }
  }
  for (const dy of [1.001, -1.001, 25.4, -25.4]) assert.equal(ends(offset(dy)), undefined);
});

test("Inferred reducer limits reach both directed ends in SUS and EXP without adopting an extrapolation", () => {
  const thick = wall(39).replaceAll('WALL_THICK="7.11"', 'WALL_THICK="36"');
  for (const [source, reason] of [[wall(7.11), "wallRatio"], [thick, "smallEndSlenderness"]]) {
    const report = run(source);
    assert.equal(report.cases[0].reducerLimits, undefined);
    for (const c of report.cases.slice(1, 3)) {
      assert.deepEqual(c.reducerLimits, [[10, 20, reason], [20, 10, reason]]);
      if (reason === "wallRatio") assert.equal(c.reducerEnds, undefined);
    }
    assert.equal(report.cases[1].reducerEnds, undefined);
    assert.equal(run(source, output, { bilinear: true }).cases[1].reducerLimits, undefined);
  }
  assert.equal(run(valid).cases[1].reducerLimits, undefined);
});

test("A conflict in EXP warns on the matching SUS end without changing its stress", () => {
  // With the printed 8 MPa bending and 2 MPa torsion, the two moments
  // imply the same modulus of 156250 mm³, distinct from both trial ends.
  const source = output.replace('<FROM MX="0.000" MY="-400.000"', '<FROM MX="625.000" MY="-1400.000"');
  const [, sus, exp] = run(valid, source).cases;
  assert.equal(exp.reducerEnds[0].sectionConflict, true);
  assert.equal(exp.reducerEnds[1].sectionConflict, undefined);
  assert.equal(exp.expansionSectionConflicts, undefined);
  assert.deepEqual(sus.expansionSectionConflicts, [[10, 20]]);
  assert.deepEqual(sus.rows, run(valid).cases[1].rows);
  const different = source.replace('MX="625.000"', 'MX="500.000"');
  assert.equal(run(valid, different).cases[1].expansionSectionConflicts, undefined);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { LIMITS, LOCATIONS, readStiffnessEvidence } from "../src/station-stiffness.ts";
import { seatLayout } from "../src/seat-layout.ts";
import { stationSeatOption } from "../src/station-seats.ts";
import { normalizeBundle } from "../src/types.ts";

const sample = (ext) => readFileSync(new URL("../../docs/examples/industrial-station." + ext, import.meta.url), "utf8");
const example = () => JSON.parse(sample("stiffness.json"));
const changed = (edit) => {
  const d = example();
  edit(d);
  return d;
};
const rejects = (edit, message) => assert.throws(() => readStiffnessEvidence(changed(edit)), message);
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a / b - 1) <= tol, a + " is not " + b);
const scalePairs = (s, load, movement) => {
  for (const r of [s.fit, s.heldOut]) r.pairs = r.pairs.map(([f, u]) => [f * load, u * movement]);
};

/** Exact lines with the stiffness chosen per series. Loads vary slightly, since copied runs are rejected. */
const exact = (k) =>
  changed((d) => {
    d.series.forEach((s, i) => {
      for (const r of [s.fit, s.heldOut])
        r.pairs = r.pairs.map(([f]) => [f * (1 + i / 1000), (1000 * f * (1 + i / 1000)) / k(s)]);
    });
  });

test("The synthetic example gives springs on hold with its audit", () => {
  const input = example();
  const r = readStiffnessEvidence(input);
  assert.deepEqual(input, example());
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  assert.deepEqual([r.status, r.verdict, r.basis, r.synthetic], ["hold", null, "synthetic", true]);
  assert.match(r.statement, /^SYNTHETIC/);
  assert.ok(r.warnings.some((w) => /say nothing about real HX-201/.test(w)));
  assert.deepEqual(Object.keys(r.stiffness).sort(), ["exchanger", "pump", "steelBase"]);
  for (const [group, translation] of [["pump", 50000], ["exchanger", 20000], ["steelBase", 50000]]) {
    assert.deepEqual(Object.keys(r.stiffness[group]), ["translationKnM", "rotationKnmRad"]);
    near(r.stiffness[group].translationKnM, translation, 0.03);
    near(r.stiffness[group].rotationKnmRad, 5000, 0.03);
  }
  assert.equal(r.series.length, 42);
  assert.deepEqual(r.groups.pump.translation.checkedRange, { negative: -4.5, positive: 4.5 });
  assert.equal(r.groups.steelBase.translation.untestedNodes.length, 45);
  assert.deepEqual(r.groups.exchanger.rotation.untestedNodes, []);
});

test("Scope matches the station files and model locations", () => {
  const { scope } = example();
  const hash = (ext) => createHash("sha256").update(sample(ext)).digest("hex");
  assert.equal(scope.networkSha256, hash("json"));
  assert.equal(scope.frameSha256, hash("frame.txt"));
  initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const { network } = normalizeBundle(JSON.parse(sample("json")));
  const frame = stationSeatOption(sample("frame.txt"), sample("seats.txt")) + sample("braces.txt");
  assert.deepEqual(LOCATIONS.steelBase.translation, seatLayout(network, frame).bases);
});

test("The fit recovers known springs and combines them by flexibility", () => {
  const flat = readStiffnessEvidence(exact((s) => (s.component[0] === "f" ? 40000 : 3000)));
  for (const s of Object.values(flat.stiffness)) {
    near(s.translationKnM, 40000);
    near(s.rotationKnmRad, 3000);
  }
  const split = readStiffnessEvidence(exact((s) => (s.node === 17 ? 19000 : s.node === 46 ? 21000 : 5000)));
  near(split.stiffness.exchanger.translationKnM, 2 / (1 / 19000 + 1 / 21000));
});

test("Units are converted for pairs, uncertainties and ranges", () => {
  const base = readStiffnessEvidence(example());
  const si = readStiffnessEvidence(changed((d) => {
    d.units = { force: "N", moment: "N·m", translation: "m", rotation: "rad" };
    for (const s of d.series) {
      scalePairs(s, 1000, 1e-3);
      s.uncertainty = { load: s.uncertainty.load * 1000, movement: s.uncertainty.movement * 1e-3 };
    }
  }));
  for (const g of Object.keys(base.stiffness))
    for (const k of Object.keys(base.stiffness[g])) near(si.stiffness[g][k], base.stiffness[g][k]);
  si.series.forEach((s, i) => near(s.uncertaintyRatio, base.series[i].uncertaintyRatio));
  near(si.groups.pump.translation.checkedRange.positive, 4.5);
  rejects((d) => (d.units.force = "kip"), /units\.force/);
  rejects((d) => (d.units.force = "toString"), /units\.force/);
});

test("Held-out pairs check the springs without influencing them", () => {
  const base = readStiffnessEvidence(example());
  const shifted = readStiffnessEvidence(changed((d) => {
    for (const p of d.series[0].heldOut.pairs) p[1] *= 1.01;
  }));
  assert.deepEqual(shifted.stiffness, base.stiffness);
  assert.notEqual(shifted.series[0].heldOutError, base.series[0].heldOutError);
  rejects((d) => d.series[0].heldOut.pairs.forEach((p) => (p[1] *= 1.3)), /pump N4 fx held-out error/);
  rejects((d) => (d.series[0].heldOut.run = d.series[0].fit.run), /Run .* repeated/);
  rejects((d) => (d.series[1].fit.pairs = d.series[0].fit.pairs), /data of another run/);
  rejects((d) => (d.series[0].heldOut.pairs[0] = [...d.series[0].fit.pairs[0]]), /must differ/);
  rejects((d) => (d.series[0].heldOut.pairs[0] = [-6, -0.12]), /inside the fit range/);
});

test("Poor fits, noisy readings and unequal springs are rejected", () => {
  rejects((d) => (d.series[0].fit.pairs[0][1] *= 1.3), /fit error/);
  // A gap closing before the spring acts.
  rejects((d) => d.series[0].fit.pairs.forEach((p) => (p[1] += Math.sign(p[0]) * 0.03)), /fit error/);
  rejects((d) => (d.series[0].uncertainty.movement = 0.05), /reading uncertainty/);
  rejects((d) => scalePairs(d.series[0], 1, 1.5), /difference from the adopted spring/);
  rejects((d) => scalePairs(d.series[0], 1, -1), /does not follow the load/);
  rejects((d) => scalePairs(d.series[0], 1, 0), /does not follow the load/);
  assert.ok(Object.isFrozen(LIMITS));
});

test("Reading uncertainty bounds the actual change of the fit", () => {
  const flat = () => exact((s) => (s.component[0] === "f" ? 40000 : 3000));
  const before = readStiffnessEvidence(flat()).series[0];
  const moved = flat();
  for (const p of moved.series[0].fit.pairs) p[1] += Math.sign(p[0]) * moved.series[0].uncertainty.movement;
  const after = readStiffnessEvidence(moved).series[0];
  const change = Math.abs(before.stiffness / after.stiffness - 1);
  assert.ok(change > 0 && change <= before.uncertaintyRatio);
});

test("Incomplete or out-of-scope evidence is rejected", () => {
  for (const v of [null, undefined, [], "x", 3, {}]) assert.throws(() => readStiffnessEvidence(v), /Stiffness evidence/);
  for (const key of Object.keys(example())) rejects((d) => delete d[key], new RegExp("missing " + key));
  rejects((d) => (d.note = "x"), /unknown fields: note/);
  rejects((d) => (d.schema = "other/1"), /schema/);
  rejects((d) => (d.statement = " "), /statement/);
  rejects((d) => (d.scope.station = "HX-202"), /scope\.station/);
  rejects((d) => (d.scope.axes = "local"), /scope\.axes/);
  rejects((d) => (d.scope.frameSha256 = "abc"), /frameSha256/);
  rejects((d) => (d.method.movementReference = "skid"), /movementReference/);
  rejects((d) => (d.method.loading = "combined"), /method\.loading/);
  rejects((d) => (d.series[0].node = 17), /no pump translation spring/);
  rejects((d) => Object.assign(d.series[0], { node: 4, component: "mx" }), /no pump rotation spring/);
  rejects((d) => (d.series[0].source = "none"), /unknown source/);
  rejects((d) => d.sources.push({ ...d.sources[0], id: "OTHER" }), /no series cites/);
  rejects((d) => d.series.push(d.series[0]), /repeated/);
  for (const i of example().series.keys()) rejects((d) => d.series.splice(i, 1), /tested locations/);
  rejects((d) => (d.series[0].fit.pairs = d.series[0].fit.pairs.slice(2)), /3 different loads in each direction/);
  rejects((d) => (d.series[0].heldOut.pairs = d.series[0].heldOut.pairs.slice(1)), /2 different loads in each direction/);
  for (const bad of [null, "1", undefined, NaN, Infinity]) rejects((d) => (d.series[0].fit.pairs[0][1] = bad), /finite numbers/);
  for (const bad of [0, -1, null, NaN]) rejects((d) => (d.series[0].uncertainty.load = bad), /uncertainties/);
});

test("Measured evidence needs traceable reports and still stays on hold", () => {
  // Placeholder provenance for the rule check only. No such report exists.
  const measured = (edit = () => {}) => changed((d) => {
    d.basis = "measured";
    Object.assign(d.sources[0], { kind: "test-report", calibration: "placeholder", sha256: "0".repeat(64) });
    edit(d);
  });
  const r = readStiffnessEvidence(measured());
  assert.deepEqual([r.status, r.verdict, r.synthetic], ["hold", null, false]);
  assert.ok(r.warnings.some((w) => /does not open or authenticate/.test(w)));
  for (const edit of [(s) => (s.kind = "generated"), (s) => (s.sha256 = null), (s) => (s.calibration = null),
    (s) => (s.date = "2026-02-30"), (s) => (s.issuer = ""), (s) => (s.locator = null)])
    assert.throws(() => readStiffnessEvidence(measured((d) => edit(d.sources[0]))), /sources\[0\]/);
  rejects((d) => (d.basis = "measured"), /test-report/);
  rejects((d) => (d.sources[0].sha256 = "0".repeat(64)), /must be null/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFrame, stationFrame } from "./assess.mjs";
import { rhsScreen, squareTube, tubeResistance } from "./rhs-screen.mjs";
import { optionFrame, seatOption, splitMembers } from "./scenario.mjs";

const near = (a, b, rel = 1e-6) => assert.ok(Math.abs(a - b) <= rel * Math.max(1e-12, Math.abs(b)), a + " vs " + b);
const material = { eMPa: 200000, nu: 0.3 }, strength = { yieldMPa: 250, columnK: 2, otherK: 1 };
const KEYS = ["n", "my", "mz", "vy", "vz", "mx"];
// Real station geometry, invented forces. The end-to-end values are in docs/STATION_RHS.md.
function setup(edit = {}, text = stationFrame()) {
  const frame = readFrame(text), split = splitMembers(frame, [], 4, [0, -1, 0]);
  const armIds = new Set([9999]);
  split.elements[9999] = { id: 9999 };
  split.origin[9999] = 60;
  const built = { origin: split.origin, armIds, input: { elements: split.elements } };
  const forces = Object.keys(split.elements).map(Number).map((elementId) => ({ elementId,
    ...Object.fromEntries(KEYS.flatMap((k) => [[k + "Start", 0], [k + "End", 0]])), ...edit[elementId] }));
  return { frame, built, forces, run: (m = material, s = strength) => rhsScreen(frame, built, forces, m, s) };
}
const row = (r, id) => r.results.find((x) => x.member === id);

test("tube properties match numerical integration of the rounded outline", () => {
  for (const [b, nominal] of [[0.08, 0.006], [0.045, 0.004]]) {
    const p = squareTube(b, nominal), t = 0.93 * nominal, n = 200000, dy = b / n;
    const width = (y, B, r) => {
      const d = Math.abs(y) - (B / 2 - r);
      return Math.abs(y) >= B / 2 ? 0 : d <= 0 ? B : B - 2 * r + 2 * Math.sqrt(r * r - d * d);
    };
    let a = 0, i = 0, z = 0;
    for (let k = 0; k < n; k++) {
      const y = -b / 2 + (k + 0.5) * dy, q = (width(y, b, 2 * t) - width(y, b - 2 * t, t)) * dy;
      a += q; i += q * y * y; z += q * Math.abs(y);
    }
    // The strip sum itself is only good to about 1e-5 at the tube walls.
    for (const [exact, sum] of [[p.a, a], [p.i, i], [p.z, z]]) near(exact, sum, 2e-5);
  }
});

test("resistances match the hand calculation in the document", () => {
  const p = squareTube(0.08, 0.006), q = tubeResistance(p, 2.2, 2e8, 250000);
  near(q.tensionKn, 355.70, 1e-4);
  near(q.compressionKn, 267.34, 1e-4);
  near(q.momentKnm, 9.747, 1e-4);
  near(q.shearKn, 95.31, 1e-4);
  near(q.torsionKnm, 8.253, 1e-4);
  // Long tube: 0.877 of the Euler load.
  near(tubeResistance(p, 10, 2e8, 250000).compressionKn, 0.9 * 0.877 * Math.PI ** 2 * 2e8 * p.i / 100);
  assert.throws(() => tubeResistance(squareTube(0.2, 0.004), 1, 2e8, 250000), /not compact/);
});

test("exactly the 27 frame tubes are screened in both station models", () => {
  for (const text of [stationFrame(), optionFrame(seatOption())]) {
    const r = setup({}, text).run();
    assert.deepEqual(r.results.map((x) => x.member), Array.from({ length: 27 }, (_, i) => 51 + i));
    assert.ok(r.results.every((x) => x.ends === 8 && x.holds.length >= 5 && x.ratio === 0));
    assert.deepEqual(r.over, []);
  }
});

test("lengths are physical: whole posts and whole rails, never mesh segments", () => {
  const r = setup().run();
  for (const id of [52, 53, 73, 74]) near(row(r, id).lengthM, 1.1);
  near(row(r, 60).lengthM, 1.1);
  near(row(r, 58).lengthM, 2.25);
  assert.ok(r.results.every((x) => x.k === 2));
});

test("the combined check adds both moments and squares shear plus torsion", () => {
  const f = { nStart: -26.734, myStart: 0.9747, mzStart: -1.9494, vzStart: 9.531, vyStart: -9.531, mxStart: 0.8253 };
  const r = setup({ 60: f }).run();
  // 0.1 + (0.1 + 0.2) + (0.2 + 0.1)² = 0.49
  near(r.highest.ratio, 0.49, 1e-3);
  assert.equal(r.highest, row(r, 60));
  assert.deepEqual([r.highest.segment, r.highest.end, r.highest.actions.n], [60, "Start", -26.734]);
  // The same axial force in tension uses the larger tension resistance.
  near(setup({ 60: { ...f, nStart: 26.734 } }).run().highest.ratio, 26.734 / 355.70 + 0.39, 1e-3);
});

test("torsion alone governs through the linear check and is never dropped", () => {
  const r = setup({ 60: { mxEnd: -4.1265 } }).run();
  near(r.highest.ratio, 0.5, 1e-3);
  assert.equal(r.highest.check, "Shear and torsion");
  assert.equal(r.highest.end, "End");
  // Below the 20% limit too: moment 0.5 plus torsion 0.1 squared.
  near(setup({ 60: { myStart: 4.8735, mxStart: 0.8253 } }).run().highest.ratio, 0.51, 1e-3);
});

test("peaks at different ends are not combined", () => {
  near(setup({ 60: { myStart: 4.8735, mzEnd: 4.8735 } }).run().highest.ratio, 0.5, 1e-3);
});

test("the elastic estimate combines bending and torsion on the wall", () => {
  const p = squareTube(0.08, 0.006), y = setup({ 60: { myStart: 2, mxStart: 1 } }).run().highest.firstYield;
  near(y.stressMPa, Math.sqrt((2 / p.s) ** 2 + 3 * (1 / p.c) ** 2) / 1000);
  near(y.ratio, y.stressMPa / 250);
});

test("members above unity are listed by number, and slender struts get a hold", () => {
  const r = setup({ 60: { myStart: 20 }, 52: { mzEnd: 3 }, 58: { nStart: -0.1 }, 59: { nStart: 0.1 } }).run();
  assert.deepEqual(r.over, [52, 60]);
  assert.ok(row(r, 58).holds.some((h) => /KL\/r/.test(h)));
  assert.ok(!row(r, 59).holds.some((h) => /KL\/r/.test(h)));
});

test("incomplete, repeated or unsupported input is refused", () => {
  const broken = (edit, pattern) => { const s = setup(); edit(s); assert.throws(() => s.run(), pattern); };
  const at = (s) => s.forces.findIndex((f) => f.elementId === 60);
  broken((s) => s.forces.splice(at(s), 1), /Missing/);
  broken((s) => s.forces.push(s.forces[at(s)]), /Duplicate/);
  broken((s) => s.forces.push({ elementId: 123456 }), /Unexpected/);
  broken((s) => { delete s.forces[at(s)].mxEnd; }, /Incomplete/);
  broken((s) => { for (const id of Object.keys(s.built.origin)) if (s.built.origin[id] === 60 && id !== "9999") delete s.built.input.elements[id]; }, /absent/);
  broken((s) => { s.frame.preview.sections[3].h = 0.1; }, /square/);
  assert.throws(() => setup().run(material, { ...strength, yieldMPa: 0 }), /Invalid/);
});

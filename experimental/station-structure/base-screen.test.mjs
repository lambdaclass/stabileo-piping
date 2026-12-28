import { test } from "node:test";
import assert from "node:assert/strict";
import { readFrame } from "./assess.mjs";
import { baseScreen, defaultBaseConfig } from "./base-screen.mjs";
import { optionFrame, runSeatOption } from "./scenario.mjs";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, a + " vs " + b);
const one = (force, patch = {}) => baseScreen([{ component: 1, reactions: [{ node: 1, secondOrder: force }] }], { ...defaultBaseConfig(), ...patch });
const ids = (r) => r.results[0].holds.map((h) => h.id);
const block = { type: "isolated rectangular block", xM: 2, yM: 1, depthM: 0.5, unitWeightKnM3: 24 };
const plate = { xM: 0.4, yM: 0.2 };

test("concentric compression matches hand pressures at both surfaces", () => {
  const r = one([3, 4, 80, 0, 0, 0], { plate, foundation: block }), { contact, soil } = r.results[0];
  near(contact.effectiveKPa, 1000); // 80 / (0.4 × 0.2)
  near(contact.linearKPa.min, 1000);
  near(contact.linearKPa.max, 1000);
  near(contact.bearingRatio, 0.2);
  near(contact.requiredFriction, 5 / 80);
  near(contact.slidingRatio, 5 / 24);
  near(r.footingWeightKn, 24);
  near(soil.compressionKn, 104);
  // Shear at 0.5 m height moves the resultant against the reaction shear.
  near(soil.eccentricityMm[0], -1500 / 104);
  near(soil.eccentricityMm[1], -2000 / 104);
  near(soil.linearKPa.max, 52 + 1.5 / (2 ** 2 / 6) + 2 / (2 / 6)); // N/A + M/Z on each axis
});

test("a displaced point load is recovered with the right sign on each axis", () => {
  const p = [0.03, -0.01], n = 80; // M = r × F for F = [0, 0, N]
  const { contact } = one([0, 0, n, p[1] * n, -p[0] * n, 0], { plate }).results[0];
  near(contact.eccentricityMm[0], 30);
  near(contact.eccentricityMm[1], -10);
  assert.equal(contact.state, "full");
  near(contact.kernUse, 0.75);
  near(contact.linearKPa.max, 1750);
  near(contact.linearKPa.min, 250);
  near(contact.effectiveMm[0], 340);
  near(contact.effectiveMm[1], 180);
});

test("kern and edge separate full contact, partial contact and anchor demand", () => {
  const at = (e) => one([0, 0, 60, 0, -60 * e, 0], { plate: { xM: 0.3, yM: 0.3 } });
  assert.equal(at(0.05).results[0].contact.state, "full");
  near(at(0.05).results[0].contact.linearKPa.max, 2 * 60 / 0.09);
  const partial = at(0.1);
  assert.equal(partial.results[0].contact.state, "partial");
  near(partial.results[0].contact.effectiveKPa, 60 / (0.1 * 0.3));
  assert.equal(partial.results[0].contact.linearKPa, null);
  assert.ok(ids(partial).includes("contact-partial"));
  for (const e of [0.15, 0.2]) {
    const r = at(e);
    assert.equal(r.results[0].contact.state, "outside");
    assert.equal(r.results[0].contact.bearingRatio, null);
    assert.ok(ids(r).includes("contact-needs-anchors"));
    assert.deepEqual(r.summary.requiresAnchors, [1]);
    assert.equal(r.results[0].soil.conditionalOnAnchors, true);
  }
});

test("uplift removes bearing and friction instead of reporting a low ratio", () => {
  const held = one([1, 0, -10, 0, 0, 0]), lifted = one([1, 0, -20, 0, 0, 0]); // footing 14.4 kN
  for (const r of [held, lifted]) {
    const { contact } = r.results[0];
    assert.deepEqual([contact.effectiveKPa, contact.bearingRatio, contact.requiredFriction, contact.slidingRatio], [null, null, null, null]);
    assert.ok(ids(r).includes("uplift"));
    assert.deepEqual(r.summary.upliftNodes, [1]);
  }
  near(held.results[0].upliftKn, 10);
  near(held.results[0].soil.compressionKn, 4.4);
  assert.equal(held.results[0].soil.conditionalOnAnchors, true);
  assert.ok(ids(lifted).includes("soil-no-compression"));
  assert.ok(ids(one([0, 0, 0, 0, 0, 0])).includes("uplift"));
});

test("overturning, sliding and pressure are flagged separately", () => {
  assert.ok(ids(one([0, 0, 5, 12, 0, 0])).includes("soil-overturning")); // 12 / 19.4 > 0.5 m
  const slide = one([4, 0, 10, 0, 0, 0]);
  assert.ok(ids(slide).includes("contact-sliding-over-assumed")); // 4 > 0.3 × 10
  assert.ok(!ids(slide).includes("soil-sliding-over-assumed")); // 4 < 0.3 × 24.4
  assert.ok(ids(one([0, 0, 700, 0, 0, 0])).includes("contact-bearing-over-assumed"));
  assert.ok(ids(one([0, 0, 70, 0, 0, 0])).includes("soil-bearing-over-assumed"));
  assert.deepEqual(ids(one([0, 0, 10, 0, 0, 0])), ["anchors-unverified"]);
});

test("factored loads keep pressures but give no ratio against unfactored limits", () => {
  const r = one([4, 0, 10, 0, 0, 0], { loadBasis: "factored" }), { contact, soil } = r.results[0];
  for (const s of [contact, soil]) assert.deepEqual([s.bearingRatio, s.linearRatio, s.slidingRatio], [null, null, null]);
  near(contact.requiredFriction, 0.4);
  assert.ok(r.holds.some((h) => h.id === "load-basis"));
});

test("unsupported inputs are refused", () => {
  const d = defaultBaseConfig(), force = [0, 0, 1, 0, 0, 0];
  for (const patch of [
    { anchors: { status: "verified" } }, { anchors: { status: "unverified", capacityKn: 10 } }, { illustrative: false }, { approved: true },
    { loadBasis: "LRFD" }, { foundation: { ...d.foundation, type: "pile cap" } }, { foundation: { ...d.foundation, xM: 0.2 } },
    { limits: { ...d.limits, soilBearingKPa: 0 } }, { limits: { ...d.limits, soilFriction: NaN } }, { positionsM: {} },
  ]) assert.throws(() => one(force, patch), /Invalid|Missing/);
  assert.throws(() => one([0, 0, 1]), /Incomplete/);
  assert.throws(() => one([0, 0, NaN, 0, 0, 0]), /Incomplete/);
  assert.throws(() => baseScreen([]), /Missing/);
  const c = { component: 1, reactions: [{ node: 1, secondOrder: force }] };
  assert.throws(() => baseScreen([c, c]), /duplicate/);
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
});

test("all 47 proposed bases are screened and the forces balance", async () => {
  const r = await runSeatOption(), frame = readFrame(optionFrame(r.option));
  const positionsM = Object.fromEntries(r.scenario.bases.nodes.map((n) => [n, [frame.nodes[n].x, frame.nodes[n].y]]));
  for (const c of r.cases) {
    const q = baseScreen(c.components, { ...defaultBaseConfig(), positionsM });
    assert.equal(q.summary.bases, 47);
    assert.equal(q.status, "hold");
    assert.equal(q.verdict, null);
    assert.deepEqual(q.summary.upliftNodes, c.upliftBases);
    near(q.results.reduce((s, b) => s + b.contact.compressionKn, 0), c.applied.steelWeightKn - c.applied.pipeKn[2], 1e-6);
    assert.ok(q.results.every((b) => b.holds.some((h) => h.id === "anchors-unverified")));
    assert.deepEqual(q.results.find((b) => b.node === 102).overlaps, [111]); // 0.5 m apart
    // N103 is exactly 1 m from N102: touching edges are not an overlap.
    assert.equal(q.summary.requiresAnchors.includes(70), c.id === "OPE"); // 3.24 kN·m / 4.67 kN = 0.69 m
    assert.doesNotMatch(JSON.stringify(q, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? "BAD" : v)), /BAD/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { assess } from "./assess.mjs";
import { optionFrame, seatOption } from "./scenario.mjs";
import { contactCheck, defaultShoeConfig, shoeScreen, transfer, weldDemand } from "./shoe-screen.mjs";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, a + " vs " + b);
const seat = (load, patch = {}) => ({ node: 1, member: 2, role: "steel", type: "rest", positionM: [5, 6, 3.24], footM: [5, 6, 3],
  offsetM: [0, 0, 0.24], bareGapM: 0.07585, loads: { SUS: load, OPE: load }, ...patch });
const one = (load, patch, config) => shoeScreen([seat(load, patch)], "OPE", 1, config).results[0];
const said = (r, text) => assert.ok(r.holds.some((h) => h.includes(text)), text + " missing: " + r.holds.join(" "));

const station = await assess({ frameText: optionFrame(seatOption()), densityKgM3: 7850 });
const steel = station.supports.filter((s) => s.role === "steel");

test("hand statics carry force, applied moment and plan eccentricity to each level", () => {
  const r = one([3, -2, -20, 0.1, 0.2, 0.3]);
  // Arms: 0.24 m to the axis, 0.16 m to the top flange, 0.15 m to the slider.
  const expected = { atBeamAxis: [0.1 + 0.48, 0.2 + 0.72, 0.3], atBeamTop: [0.1 + 0.32, 0.2 + 0.48, 0.3], atSlidingPlane: [0.1 + 0.3, 0.2 + 0.45, 0.3] };
  for (const [key, m] of Object.entries(expected)) {
    [3, -2, -20, ...m].forEach((v, i) => near(r[key][i], v, 1e-12));
  }
  said(r, "vertical axis");
  const shifted = one([3, 0, -20, 0, 0, 0], { positionM: [5.01, 6.02, 3.24], offsetM: [0.01, 0.02, 0.24] });
  // x·Fy − y·Fx = −0.02·3, y·Fz = −0.4, z·Fx − x·Fz = 0.48 + 0.2.
  [3, 0, -20, -0.4, 0.68, -0.06].forEach((v, i) => near(shifted.atBeamTop[i], v, 1e-12));
});

test("weld flow integrated along the four edges recovers all six actions", () => {
  const load = [3, -2, -20, 0.4, 0.7, 0.3], a = 0.12, n = 4000;
  const { corners, peakFlowKnPerM, peakThroatMPa } = weldDemand(load, a, 0.005);
  const sum = [0, 0, 0, 0, 0, 0];
  corners.forEach((p, k) => {
    const q = corners[(k + 1) % 4];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, mix = (u, v) => u + t * (v - u);
      const x = mix(p.xM, q.xM), y = mix(p.yM, q.yM);
      const [fx, fy, fz] = p.flowKnPerM.map((v, j) => (mix(v, q.flowKnPerM[j]) * a) / n);
      [fx, fy, fz, y * fz, -x * fz, x * fy - y * fx].forEach((v, j) => (sum[j] += v));
    }
  });
  load.forEach((v, i) => near(sum[i], v, 1e-6));
  near(peakThroatMPa, peakFlowKnPerM / (0.005 / Math.SQRT2) / 1000);
  near(weldDemand([4.8, 0, 0, 0, 0, 0], a, 0.005).peakFlowKnPerM, 10);
});

test("contact follows the reaction point and refuses tension or tipping", () => {
  // Reaction at (ex, ey) balances the action: Mx = ey·Fz and My = −ex·Fz about the plate centre.
  const action = (ex, ey) => transfer([0, 0, -10, 0, 0, 0], [ex, ey, 0], [0, 0, 0]);
  const at = (ex, ey) => contactCheck(action(ex, ey), 0.12);
  near(at(0, 0).linearPeakMPa, 10 / 0.0144 / 1000);
  const edge = at(0.02, 0);
  assert.equal(edge.state, "full");
  near(edge.linearPeakMPa, (2 * 10) / 0.0144 / 1000);
  const partial = at(-0.03, 0.01);
  assert.equal(partial.state, "partial");
  assert.equal(partial.linearPeakMPa, null);
  near(Math.abs(partial.eccentricityM[0]), 0.03);
  near(Math.abs(partial.eccentricityM[1]), 0.01);
  near(partial.uniformMPa, 10 / (0.06 * 0.1) / 1000);
  assert.equal(at(0.06, 0).state, "tipping");
  assert.equal(contactCheck([0, 0, 1, 0, 0, 0], 0.12).state, "uplift");
  // The reported point must be the actual one, including its sign.
  [0.02, -0.01].forEach((v, i) => near(at(0.02, -0.01).eccentricityM[i], v));
});

test("slip, uplift and missing paths never receive a weld stress they cannot deliver", () => {
  assert.equal(one([1, 0, -10, 0, 0, 0]).slip.state, "below-limit");
  assert.equal(one([3, 0, -10, 0, 0, 0]).slip.state, "at-limit");
  for (const [load, text] of [
    [[4, 0, -10, 0, 0, 0], "exceeds assumed friction"],
    [[0, 0, 2, 0, 0, 0], "hold-down"],
    [[1, 0, 0, 0, 0, 0], "without contact"],
    [[0, 0, -10, 0.7, 0, 0], "plate edge"],
    [[0, 0, 0, 0.7, 0, 0], "cannot carry"],
  ]) {
    const r = one(load);
    said(r, text);
    assert.equal(r.plateWeld, null);
  }
  const guide = one([4, 0, -10, 0, 0, 0], { type: "guide" });
  assert.equal(guide.slip.state, "not-separated");
  said(guide, "stop detail");
});

test("all 20 proposed seats stay on hold with traceable actions", () => {
  assert.equal(steel.length, 20);
  for (const id of ["SUS", "OPE"]) {
    const r = shoeScreen(steel, id, 1), scaled = shoeScreen(steel, id, 1.5);
    assert.equal(r.status, "hold");
    assert.equal(r.verdict, null);
    assert.deepEqual(r.results.map((s) => [s.node, s.member]), steel.map((s) => [s.node, s.member]));
    assert.deepEqual(r.withoutWeldDemand, []);
    r.results.forEach((s, i) => {
      steel[i].loads[id].forEach((v, k) => near(s.pipeAction[k], v));
      steel[i].arm[id].forEach((v, k) => near(s.atBeamAxis[k + 3], v + steel[i].loads[id][k + 3]));
      near(s.shoeHeightM, 0.06585, 1e-6);
      assert.equal(s.capacity, null);
      assert.equal(s.ratio, null);
      // Frozen loads: demand scales, friction ratio and contact do not.
      near(scaled.results[i].plateWeld.peakThroatMPa, 1.5 * s.plateWeld.peakThroatMPa);
      assert.equal(scaled.results[i].contact.state, s.contact.state);
      assert.equal(scaled.results[i].slip.state, s.slip.state);
    });
    const open = r.results.filter((s) => s.contact.state === "open").map((s) => s.node);
    assert.deepEqual(open.sort((a, b) => a - b), id === "SUS" ? [10] : [10, 30, 48]);
    assert.equal(r.results.find((s) => s.node === 12).slip.state, "not-separated");
  }
});

test("wrong geometry, inputs and configurations are refused", async () => {
  const ok = [0, 0, -1, 0, 0, 0], config = defaultShoeConfig;
  const original = await assess();
  assert.throws(() => shoeScreen(original.supports.filter((s) => s.role === "steel"), "OPE", 1), /beam depth/);
  assert.throws(() => shoeScreen(station.supports, "OPE", 1), /steel seat/);
  assert.throws(() => shoeScreen([seat(ok), seat(ok)], "OPE", 1), /repeated/);
  assert.throws(() => shoeScreen([seat(ok)], "HYD", 1), /SUS or OPE/);
  assert.throws(() => shoeScreen([seat(ok)], "OPE", 0), /pipe factor/);
  assert.throws(() => shoeScreen([], "OPE", 1), /No seats/);
  assert.throws(() => one([0, 0, NaN, 0, 0, 0]), /Incomplete/);
  assert.throws(() => one(ok, { offsetM: [0, 0, 0.2] }), /offset/);
  assert.throws(() => one(ok, {}, { ...config(), plate: { sideM: 0.135, thicknessM: 0.01 } }), /fit/);
  assert.throws(() => one(ok, {}, { ...config(), weld: { legM: 0.02 } }), /leg/);
  assert.throws(() => one(ok, {}, { ...config(), friction: -1 }), /configuration/);
});

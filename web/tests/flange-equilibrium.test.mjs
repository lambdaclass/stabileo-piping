import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const { PI, cos, sin } = Math;
const joint = { boltCircleMm: 270, gasketIdMm: 160, gasketOdMm: 210, gasketDiameterMm: 186 };
const area = (PI * (joint.gasketOdMm ** 2 - joint.gasketIdMm ** 2)) / 4;
const radius = joint.boltCircleMm / 2000; // m
const thrust = (p) => (p * PI * joint.gasketDiameterMm ** 2) / 4e6; // kPa to kN
const angle = (i, n) => (2 * PI * (i + 0.5)) / n;
function solve(input) {
  const response = JSON.parse(
    execute_command_json(JSON.stringify({ command: "reviewFlangeContact", input })),
  );
  assert.equal(response.status, "ok", JSON.stringify([response.message, input]));
  return response.data;
}
function near(actual, expected) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-7 * Math.max(1, Math.abs(expected)),
    `${actual} != ${expected}`,
  );
}

// Fixed sequence, including odd stud counts and large changes in stiffness.
function sequence(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

test("stud-only and seal-only equilibria match the closed forms", () => {
  const random = sequence(186);
  for (let i = 0; i < 500; i++) {
    const n = 3 + Math.floor(random() * 22),
      f = 2 + 78 * random(),
      ks = 30 * 100 ** random(),
      kg = 5 * 100 ** random();
    const phi = 2 * PI * random();
    const input = {
      ...joint,
      studCount: n,
      preloadKn: f,
      studStiffnessKnMm: ks,
      gasketStiffnessMpaMm: kg,
      pressureKpa: random() * 4000,
    };
    const preloadPressure = (n * f * 1000) / area;
    // The smallest rim opening is extra/ks * (1 - 0.8 * OD/PCD).
    // Choose extra so that even this exceeds preloadPressure/kg.
    const extra = 4 * (f + (ks * preloadPressure) / kg),
      mean = f + extra,
      amp = 0.8 * extra;
    const moment = (n * radius * amp) / 2;
    const open = solve({
      ...input,
      axialKn: n * mean - thrust(input.pressureKpa),
      localBendingKnm: [moment * sin(phi), moment * cos(phi)],
    });
    assert.equal(open.openAreaFraction, 1);
    near(open.centerOpeningMm, extra / ks);
    near(open.gasketForceKn, 0);
    assert.equal(open.studLoadsKn.length, n);
    open.studLoadsKn.forEach((v, j) => near(v, mean + amp * cos(angle(j, n) + phi)));

    // Compress beyond the retained elongation of every stud.
    const q = (-1.5 * f) / ks,
      pressure = preloadPressure - kg * q;
    const closed = solve({
      ...input,
      axialKn: (-pressure * area) / 1000 - thrust(input.pressureKpa),
      localBendingKnm: [0, 0],
    });
    assert.equal(closed.openAreaFraction, 0);
    near(closed.centerOpeningMm, q);
    assert.ok(closed.studLoadsKn.every((v) => v === 0));
    for (const row of closed.compressionMpa) for (const v of row) near(v, pressure);
  }
});

test("reintegrating the exported contact map balances all three applied loads", () => {
  const random = sequence(223);
  let partial = 0,
    slack = 0;
  for (let i = 0; i < 1000; i++) {
    const n = 3 + Math.floor(random() * 22),
      f = 1 + 35 * random(),
      ks = 40 * 50 ** random(),
      kg = 3 * 250 ** random(),
      phi = 2 * PI * random();
    const p = random() * 4000,
      axial = 500 * random() - 250;
    const m = 80 * random(),
      my = m * sin(phi),
      mz = m * cos(phi);
    const out = solve({
      ...joint,
      studCount: n,
      preloadKn: f,
      studStiffnessKnMm: ks,
      gasketStiffnessMpaMm: kg,
      pressureKpa: p,
      axialKn: axial,
      localBendingKnm: [my, mz],
    });
    if (out.openAreaFraction > 0 && out.openAreaFraction < 1) partial++;
    if (out.studLoadsKn.includes(0)) slack++;
    let force = 0,
      momentY = 0,
      momentZ = 0;
    function add(load, r, theta) {
      force += load;
      momentY -= load * r * sin(theta);
      momentZ += load * r * cos(theta);
    }
    out.studLoadsKn.forEach((v, j) => {
      assert.ok(v >= 0);
      add(v, radius, angle(j, n));
    });
    const fields = out.compressionMpa;
    fields.forEach((row, b) => {
      const r = Math.sqrt(joint.gasketIdMm ** 2 + (((4 * area) / PI) * (b + 0.5)) / fields.length) / 2000;
      row.forEach((v, j) => {
        assert.ok(v >= 0);
        add((-v * area) / (fields.length * row.length * 1000), r, angle(j, row.length));
      });
    });
    const scale = Math.max(f * n, Math.abs(axial + thrust(p)), Math.abs(my) / radius, Math.abs(mz) / radius);
    const balance =
      Math.max(
        Math.abs(force - axial - thrust(p)),
        Math.abs(momentY - my) / radius,
        Math.abs(momentZ - mz) / radius,
      ) / scale;
    assert.ok(balance <= 1.01e-10, `sample ${i}, relative imbalance ${balance}`);
  }
  assert.ok(partial > 0 && slack > 0);
});

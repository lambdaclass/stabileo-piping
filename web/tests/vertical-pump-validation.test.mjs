// Run against the actual WASM command. See docs/CORE_11_VALIDATION.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const { sin, cos, PI, abs, max } = Math;
function review(input) {
  const response = JSON.parse(execute_command_json(JSON.stringify({ command: "reviewVerticalPump", input })));
  assert.equal(response.status, "ok", response.message);
  for (const field of ["verified", "passed", "evaluation"]) assert.ok(!(field in response.data));
  return response.data;
}

// Independently maximize normal traction over planes in the longitudinal/shear
// tensor. Avoid using the principal-root expression from the Rust implementation.
function estimate([x, y, z, mx, my, mz], sign, od, id, usc = false) {
  const diff = (od - id) * (od + id);
  const axial = 1.27 / diff;
  const bending = ((usc ? 122 : 10200) * od) / (diff * (od * od + id * id));
  const l = sign * y * axial + bending * Math.sqrt(mx * mx + mz * mz);
  const t = axial * Math.sqrt(x * x + z * z) + 0.5 * bending * abs(my);
  const a = Math.atan2(2 * t, l) / 2;
  return [l, t, cos(a) * (l * cos(a) + 2 * t * sin(a))];
}

const port = (dn, v) => ({ dn, forceKn: v.slice(0, 3), momentKnm: v.slice(3) });
test("F.4 examples 2A and 2B separate rounded dimensions from SI catalog calls", (t) => {
  const lbf = 4.4482216152605;
  const psi = lbf / 25.4 ** 2;
  const examples = [
    {
      label: "2A",
      usc: false,
      a: [-2224, -5338, 1334, 136, -2034, 1356],
      b: [1334, -2224, 445, 2712, 271, 136],
      sections: [
        [114, 102],
        [89, 78],
      ],
      printed: [35.63, 97.67],
    },
    {
      label: "2B",
      usc: true,
      a: [-500, -1200, 300, 100, -1500, 1000],
      b: [300, -500, 100, 2000, 200, 100],
      sections: [
        [4.5, 4.026],
        [3.5, 3.068],
      ],
      printed: [5105, 14181],
    },
  ];
  for (const { label, usc, a, b, sections, printed } of examples) {
    const si = (v) => v.map((n, i) => (n * (usc ? lbf * (i >= 3 ? 0.3048 : 1) : 1)) / 1000);
    const r = review({
      family: "OH3",
      mounting: "pipingOnly",
      steelCasing: true,
      suctionAzimuthDeg: 90,
      suction: port(100, si(a)),
      discharge: port(80, si(b)),
    });
    assert.equal(r.route, "abovePrincipalLimit");
    [r.suction, r.discharge].forEach((reading, i) => {
      const reference = estimate(i ? b : a, i ? -1 : 1, ...sections[i], usc)[2];
      const value = reading.stress.principalMpa / (usc ? psi : 1);
      const percent = 100 * abs(value / printed[i] - 1);
      t.diagnostic(JSON.stringify({ label, dn: reading.dn, reference, value, percent }));
      assert.ok(abs(reference - printed[i]) <= (usc ? 10 : 0.1));
      assert.ok(percent <= 5);
      assert.equal(reading.stress.belowLimit, printed[i] < (usc ? 5950 : 41));
    });
  }
});

// Freeze a subset of Table 5 side limits (kN, kN m) separately from the engine.
const limits = {
  50: [0.71, 0.89, 0.58, 0.46, 0.23, 0.35],
  80: [1.07, 1.33, 0.89, 0.95, 0.47, 0.72],
  100: [1.42, 1.78, 1.16, 1.33, 0.68, 1],
  150: [2.49, 3.11, 2.05, 2.3, 1.18, 1.76],
  200: [3.78, 4.89, 3.11, 3.53, 1.76, 2.58],
};
// Schedule 40 OD and ID in mm, plus the expected table column for each DN.
const sizes = [
  [50, 60.3, 52.48, 50],
  [65, 73, 62.68, 50],
  [80, 88.9, 77.92, 80],
  [100, 114.3, 102.26, 100],
  [125, 141.3, 128.2, 100],
  [150, 168.3, 154.08, 150],
  [200, 219.1, 202.74, 200],
];
test("2048 rotated simultaneous pairs, independent traction and component limits", (t) => {
  let seed = 6102026,
    worst = 0,
    pairs = 0,
    stresses = 0;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  const close = (x, y) => {
    const d = abs(x - y) / max(1, abs(y));
    assert.ok(d <= 1e-9, JSON.stringify({ pairs, x, y }));
    worst = max(worst, d);
  };
  const routes = {};
  for (; pairs < 2048; pairs++) {
    const mounting = ["anchored", "unanchored", "pipingOnly"][pairs % 3];
    const multiplier = mounting === "anchored" ? 1 : 2;
    const azimuth = 360 * random(),
      a = ((azimuth - 90) * PI) / 180,
      scale = 0.15 + 4.7 * random();
    // Generate in pump coordinates, then apply the inverse transform to both ports.
    const plant = (x, y, z) => [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), z];
    const inputs = [1, -1].map((sign) => {
      const [dn, od, id, column] = sizes[Math.floor(random() * sizes.length)];
      const ratios = limits[column].map(() => scale * (2 * random() - 1));
      const v = ratios.map((q, i) => q * limits[column][i]);
      return {
        request: port(dn, [...plant(...v), ...plant(...v.slice(3))]),
        v,
        column,
        sign,
        od,
        id,
        ratios: ratios.map(abs),
        stresses: estimate(
          v.map((x) => x * 1000),
          sign,
          od,
          id,
        ),
      };
    });
    const r = review({
      family: pairs % 2 ? "OH6" : "OH3",
      mounting,
      steelCasing: true,
      suctionAzimuthDeg: azimuth,
      suction: inputs[0].request,
      discharge: inputs[1].request,
    });
    assert.equal(r.tableMultiplier, multiplier);
    [r.suction, r.discharge].forEach((p, i) => {
      const expected = inputs[i];
      assert.equal(p.table5Dn, expected.column);
      assert.equal(p.dn, expected.request.dn);
      close(p.axialTensionKn, expected.sign * expected.v[1]);
      for (const [j, k] of ["fx", "fy", "fz", "mx", "my", "mz"].entries()) {
        close(p.pumpLoad[k], expected.v[j]);
        close(p.componentRatios[j], expected.ratios[j]);
      }
      close(p.maxTable5Ratio, max(...expected.ratios));
      if (mounting !== "pipingOnly") return assert.equal(p.stress, null);
      stresses++;
      close(p.stress.odMm, expected.od);
      close(p.stress.idMm, expected.id);
      for (const [j, k] of ["longitudinalMpa", "shearMpa", "principalMpa"].entries())
        close(p.stress[k], expected.stresses[j]);
      assert.equal(p.stress.belowLimit, expected.stresses[2] < 41);
    });
    const peak = max(...inputs.flatMap((p) => p.ratios));
    close(r.maxComponentRatio, peak / multiplier);
    const expected =
      peak <= 1
        ? "table5"
        : peak <= multiplier
          ? "doubleTable5"
          : mounting !== "pipingOnly"
            ? "aboveLimit"
            : inputs.some((p) => p.stresses[2] >= 41)
              ? "abovePrincipalLimit"
              : "purchaserReview";
    assert.equal(r.route, expected, JSON.stringify({ pairs, peak }));
    routes[expected] = (routes[expected] ?? 0) + 1;
  }
  assert.equal(Object.keys(routes).length, 5);
  t.diagnostic(JSON.stringify({ pairs, stresses, worst, routes }));
});

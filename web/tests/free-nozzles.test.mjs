// Simultaneous nozzleLoadSets on FREE pump flanges: sign and equilibrium.
// Invented models only. Controls are hand statics (weights x lever arms) that
// never read solver element forces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { PipingEngine } from "../src/engine.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const engine = new PipingEngine();
await engine.init();

// DN150 sch40 (ASME B36.10M: OD 168.3 mm, wall 7.11 mm), steel 7850, water 1000 kg/m3.
const OD = 0.1683, WT = 0.00711, ID = OD - 2 * WT, G = 9.80665;
const STEEL_A = (Math.PI / 4) * (OD ** 2 - ID ** 2);
const W = (STEEL_A * 7850 + (Math.PI / 4) * ID ** 2 * 1000) * G / 1000; // kN/m, pipe + contents

const pipe = (id, from, to) => ({ id, name: "L" + id, from, to, material: "a106GrB",
  kind: { kind: "pipe", dn: 150, schedule: "40", roughness_m: 4.5e-5, minor_loss_k: 0, insulation_thickness_m: 0, insulation_density_kg_m3: 0 } });
const pump = (id, from, to) => ({ id, name: "P-X", from, to, material: "a106GrB",
  kind: { kind: "pump", dn: 150, schedule: "40", curve: { shutoffHeadM: 34, designFlowM3S: 0.02, designHeadM: 28, npshRequiredM: 2.8 } } });
const node = (id, position, anchor = false) => ({ id, name: "N" + id, position,
  hydraulic: anchor ? { kind: "reservoir", total_head_m: 10 } : { kind: "junction", demand_m3_s: 0 },
  support: { kind: anchor ? "anchor" : "free" } });
const network = (nodes, edges, temperatureC = 21) => ({ version: 1, name: "invented", installTemperatureC: 21,
  fluid: { name: "Water", densityKgM3: 1000, dynamicViscosityPaS: 0.001, vaporPressurePa: 2300, specificHeatJKgK: 4180 },
  materials: { a106GrB: { alphaPerC: 1.21e-5, densityKgM3: 7850, eAmbientMpa: 202280, grade: "a106GrB", name: "ASTM A106 Gr. B", nu: 0.3, scMpa: 138, shMpa: 138, syMpa: 241 } },
  conditions: [{ id: "C1", name: "c", temperatureC, pressurePa: 0, cycles: 7000 }],
  nodes, edges, obstacles: [], stressData: { corrosionAllowanceM: 0 } });

const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const F = (l) => [l.fx, l.fy, l.fz], M = (l) => [l.mx, l.my, l.mz];
const near = (got, want, tol, what) => got.forEach((v, i) =>
  assert.ok(Math.abs(v - want[i]) <= tol, `${what}[${i}] got ${v}, statics ${want[i]}`));

async function solve(net) {
  const { bundle } = await engine.importText(JSON.stringify({ network: net }));
  const sets = bundle.evaluation.stress.nozzleLoadSets;
  assert.equal(sets?.length, 1);
  assert.equal(sets[0].converged, true);
  assert.equal(sets[0].splitSupportState, false);
  const row = (nodeId, operating, pumped = true) => {
    const hit = sets[0].loads.filter((l) => l.nodeId === nodeId && l.operating === operating && (l.pumpEdgeId !== undefined) === pumped);
    assert.equal(hit.length, 1, `one row N${nodeId} ope=${operating}`);
    assert.equal(hit[0].basis, "common");
    return hit[0].load;
  };
  return { row, stress: bundle.evaluation.stress };
}

// Cantilever: anchor N1 - pipe - [near flange N2 | pump | far flange N3] - pipe - N4 - pipe - N5 (free end).
// Statically determinate, so the loads follow from weights alone.
const cantilevers = {
  "horizontal +X, side leg (torsion + bending)": [[0, 0, 2], [2, 0, 2], [3, 0, 2], [5, 0, 2], [5, 1.5, 2]],
  "horizontal -X, side leg mirrored": [[0, 0, 2], [-2, 0, 2], [-3, 0, 2], [-5, 0, 2], [-5, -1.5, 2]],
  "horizontal +Y, side leg": [[0, 0, 2], [0, 2, 2], [0, 3, 2], [0, 5, 2], [-1.5, 5, 2]],
  "skew in plan, side leg": [[0, 0, 2], [1.2, 1.6, 2], [1.8, 2.4, 2], [3, 4, 2], [4.2, 3.1, 2]],
  "hanging (axial tension)": [[0, 0, 6], [0, 0, 4], [0, 0, 3], [0, 0, 1], [1.5, 0, 1]],
  "standing (axial compression)": [[0, 0, 0], [0, 0, 2], [0, 0, 3], [0, 0, 5], [1.5, 0, 5]],
};

for (const [name, p] of Object.entries(cantilevers)) for (const reversed of [false, true]) {
  test(`free pump flanges · ${name}${reversed ? " · pump edge reversed" : ""}`, async () => {
    const nodes = p.map((x, i) => node(i + 1, x, i === 0));
    const edges = [pipe(1, 1, 2), reversed ? pump(2, 3, 2) : pump(2, 2, 3), pipe(3, 3, 4), pipe(4, 4, 5)];
    const { row } = await solve(network(nodes, edges));
    const len = (a, b) => Math.hypot(...sub(p[a], p[b]));
    const mid = (a, b) => add(p[a], p[b]).map((v) => v / 2);
    const weight = (a, b) => ({ f: [0, 0, -W * len(a, b)], at: mid(a, b) });
    // Pipe on pump at the far flange N3 = resultant of the hanging tail about N3.
    const tail = [weight(2, 3), weight(3, 4)];
    const farF = tail.reduce((s, w) => add(s, w.f), [0, 0, 0]);
    const farM = tail.reduce((s, w) => add(s, cross(sub(w.at, p[2]), w.f)), [0, 0, 0]);
    const tol = 2e-3 * Math.abs(farF[2]) + 1e-6;
    for (const operating of [true, false]) {
      const far = row(3, operating), nearL = row(2, operating), anchor = row(1, operating, false);
      near(F(far), farF, tol, "far flange F");
      near(M(far), farM, 2e-3 * Math.hypot(...farM) + 1e-6, "far flange M");
      // Pump body as a free body: two nozzle loads + its own weight. The weight is the
      // only unknown: it must be vertical, downward, and act on the flange-to-flange line.
      const sum = add(F(nearL), F(far));
      near(sum.slice(0, 2), [0, 0], 1e-6, "pump body horizontal F");
      const pumpW = sum[2];
      assert.ok(pumpW > 0, "the pipes carry the pump weight upward, got " + pumpW);
      const c = mid(1, 2);
      const residual = add(add(M(nearL), M(far)), add(cross(sub(p[1], c), F(nearL)), cross(sub(p[2], c), F(far))));
      near(residual, [0, 0, 0], 1e-6, "pump body M about flange midpoint");
      // Whole line: pipe on anchor = everything hanging from it (anchor row is the reaction path).
      const all = [weight(0, 1), { f: [0, 0, -pumpW], at: c }, ...tail];
      near(F(anchor), all.reduce((s, w) => add(s, w.f), [0, 0, 0]), 3 * tol, "anchor F");
      near(M(anchor), all.reduce((s, w) => add(s, cross(sub(w.at, p[0]), w.f)), [0, 0, 0]), 3 * tol * 5, "anchor M");
      // Named actions, each along the outward normal of its flange (away from the pump).
      const axis = sub(p[2], p[1]).map((v) => v / len(1, 2));
      const out = { far: axis, near: axis.map((v) => -v) };
      const pull = { far: dot(F(far), out.far), near: dot(F(nearL), out.near) };
      const twist = { far: dot(M(far), out.far), near: dot(M(nearL), out.near) };
      if (name.startsWith("hanging")) assert.ok(pull.far > 0 && pull.near > 0, "both flanges in tension");
      else if (name.startsWith("standing")) assert.ok(pull.far < 0 && pull.near < 0, "both flanges in compression");
      else {
        assert.ok(Math.abs(pull.far) < 1e-6 && Math.abs(pull.near) < 1e-6, "no axial load");
        // Same torque flows through the pump: the two global vectors are opposite, so the
        // twist about each flange's own outward normal has the same sign and size.
        assert.ok(Math.abs(twist.far) > 0.3 && Math.abs(twist.far - twist.near) < 1e-6, "torsion passes through");
        assert.ok(Math.abs(twist.far - dot(farM, axis)) < 1e-3, "torsion sign from the side leg");
      }
    }
  });
}

test("restrained hot line: equal compression on both free flanges, opposite to the anchors", async () => {
  const p = [[0, 0, 2], [2, 0, 2], [3, 0, 2], [5, 0, 2]];
  const nodes = p.map((x, i) => node(i + 1, x, i === 0 || i === 3));
  const { row, stress } = await solve(network(nodes, [pipe(1, 1, 2), pump(2, 2, 3), pipe(3, 3, 4)], 121));
  const [s, d, a1, a4] = [row(2, true), row(3, true), row(1, true, false), row(4, true, false)];
  // Bar bounds, kN: pump as flexible as the pipe gives E·A·α·ΔT; a rigid pump that still
  // expands over its 1 m of the 5 m span gives 5/4 of that. The reported OPE modulus
  // ratio may scale the upper bound.
  const cap = 202280e3 * STEEL_A * 1.21e-5 * 100;
  const ratio = Math.max(1, ...stress.reactions.map((r) => r.reactionModulusRatio ?? 1));
  assert.ok(s.fx >= cap * 0.999 && s.fx <= cap * 1.25 * ratio * 1.001, `suction pushed toward +X, got ${s.fx} (bar ${cap})`);
  for (const [got, want, what] of [[d.fx, -s.fx, "discharge"], [a1.fx, -s.fx, "anchor N1"], [a4.fx, s.fx, "anchor N4"]])
    assert.ok(Math.abs(got - want) < 1e-5 * cap, `${what} fx ${got} vs ${want}`);
  for (const operating of [true, false]) {
    const [ns, nd] = [row(2, operating), row(3, operating)];
    assert.ok(Math.abs(ns.mx) < 1e-9 && Math.abs(nd.mx) < 1e-9 && Math.abs(ns.fy) < 1e-9 && Math.abs(nd.fy) < 1e-9);
    assert.ok(ns.fz + nd.fz > 0, "pump weight carried");
  }
  assert.ok(Math.abs(row(2, false).fx) < 1e-6 && Math.abs(row(3, false).fx) < 1e-6, "no sustained axial load");
});

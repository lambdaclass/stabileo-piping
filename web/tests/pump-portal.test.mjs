import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, structural_preview_json } from "../src/wasm/piping_wasm.js";
import { StructuralLayer } from "../src/structure.ts";
import { routeRack } from "../src/bypass-rack.ts";
import { solvePortal } from "../src/pump-portal.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const src = readFileSync(new URL("../../docs/examples/pump-rack-low.frame.txt", import.meta.url), "utf8");
const preview = () => JSON.parse(structural_preview_json(src)).data;
function crossbeam(data = preview(), angle = 0) {
  const layer = new StructuralLayer(data);
  layer.rotation.z = angle;
  layer.updateMatrixWorld(true);
  return routeRack(layer, "Station").beams.find((m) => m.id === 94);
}
const beam = crossbeam();
const rests = [40, 41].map((node, i) => ({
  node,
  bearing: { member: 94 },
  position: [2.45, i ? 1.31 : -1.31, 1],
}));
const loads = rests.map(({ node }, i) => ({
  node,
  member: 94,
  conditionId: "HOT",
  opeForceKn: [0.5, i ? 0.3 : -0.3, -2],
}));
const solve = (b = beam, s = rests, r = loads) => solvePortal(b, s, r, "opeForceKn");
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, x + " differs from " + y);
const L = 3.8,
  H = 0.64,
  a = 0.59,
  h = 0.36,
  E = 200e6;

test("symmetric portal under two vertical loads matches slope-deflection and beam deflection", () => {
  const p = solve();
  assert.deepEqual(
    p.combined.reactions.map((r) => r.sourceNode),
    [66, 67],
  );
  const P = 2,
    Ic = 2.00103275e-5,
    Ib = 5.0425344e-5,
    Ac = 0.00753,
    Ab = 0.005088;
  // Condense symmetric knee translations against the axial stiffness of the beam.
  const k = (4 * Ic) / H - ((6 * Ic) / H ** 2) ** 2 / ((12 * Ic) / H ** 3 + (2 * Ab) / L);
  const hog = (P * a * (L - a)) / (L + (2 * Ib) / k);
  const sag = (P * a * a * (3 * L - 4 * a)) / (6 * E * Ib) - (hog * a * (L - a)) / (2 * E * Ib);
  close(p.simple.peakKnm, P * a);
  close(p.vertical.diagram[0].momentKnm, -hog);
  close(p.vertical.diagram[1].momentKnm, P * a - hog);
  close(p.vertical.peakKnm, hog);
  for (const r of p.vertical.reactions) close(r.fz, P);
  for (const m of p.vertical.movement) close(m.seatMm[2], -1000 * (sag + (P * H) / (E * Ac)));
});

test("eccentric forces create torsion, moment jumps and rigid-arm motion without losing equilibrium", () => {
  const p = solve().combined;
  const Fx = 0.5,
    Ic = 5.513475e-5,
    G = E / 2.6,
    J = 1.98144e-7;
  // Same transverse force at each seat. No twist per length in the central segment.
  const rotation = (Fx * (H ** 2 / 2 + h * H)) / (E * Ic) + (Fx * h * a) / (G * J);
  close(p.loads[0].data.mx, h * 0.3);
  close(p.loads[0].data.my, h * Fx);
  close(p.diagram[1].momentKnm - p.diagram[2].momentKnm, h * 0.3);
  for (const r of p.reactions) {
    close(r.fx, -Fx);
    close(r.my, -Fx * (h + H));
  }
  for (const m of p.movement) {
    close(m.rotationRad[1], rotation);
    close(m.seatMm[0] - m.beamMm[0], 1000 * rotation * h);
  }
  for (const value of p.residual) close(value, 0);
});

test("rotating the steel, seats and forces together rotates all reactions and movements", () => {
  const rotate = ([x, y, z]) => [-y, x, z];
  const p = solve().combined;
  const q = solve(
    crossbeam(preview(), Math.PI / 2),
    rests.map((s) => ({ ...s, position: rotate(s.position) })),
    loads.map((r) => ({ ...r, opeForceKn: rotate(r.opeForceKn) })),
  ).combined;
  close(q.peakKnm, p.peakKnm);
  for (const [i, r] of p.reactions.entries()) {
    const t = q.reactions[i];
    [t.fx, t.fy, t.fz, t.mx, t.my, t.mz].forEach((v, j) => close(v, [-r.fy, r.fx, r.fz, -r.my, r.mx, r.mz][j]));
    rotate(p.movement[i].seatMm).forEach((v, j) => close(v, q.movement[i].seatMm[j]));
  }
});

test("connected frames, ambiguous seats and incomplete or mixed loads never produce an isolated check", () => {
  const data = preview();
  const other = data.members.find((m) => m.id === 1);
  other.nodeI = 66;
  assert.throws(() => solve(crossbeam(data)), /isolated/);
  assert.throws(() => solve(beam, rests, loads.slice(0, 1)), /complete/);
  assert.throws(() => solve(beam, rests, [loads[0], loads[0]]), /Missing/);
  assert.throws(() => solve(beam, rests, [loads[0], { ...loads[1], conditionId: "COLD" }]), /complete/);
  assert.throws(() => solvePortal(beam, rests, loads, "susHeldForceKn"), /Missing/);
  assert.throws(() => solve(beam, [rests[0], { ...rests[1], position: rests[0].position }]), /Separate/);
  assert.throws(() => solve(beam, [rests[0], { ...rests[1], position: [2.4, 1.31, 1] }]), /align/);
});

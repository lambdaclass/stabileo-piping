import { test } from "node:test";
import assert from "node:assert/strict";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { normalizeBundle } from "../../web/src/types.ts";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { stationNetwork } from "./assess.mjs";
import { checkLateral, lateralContact, lateralContactStation, lateralNodalLoads, loadMesh } from "./lateral-contact.mjs";

const settings = { windSpeedMS: 30, accelerationG: 0.1 };
const near = (a, b, tol, label = "") => assert.ok(Math.abs(a - b) <= tol, label + " " + a + " vs " + b);
// Written out here on purpose: does not use the module's own resultant.
function wrench(loads, positions) {
  const t = [0, 0, 0, 0, 0, 0];
  for (const [id, [fx, fy, fz, mx, my, mz]] of Object.entries(loads)) {
    const [x, y, z] = positions[id];
    [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx].forEach((v, i) => (t[i] += v));
  }
  return t;
}
const meshPositions = (mesh) => Object.fromEntries(mesh.network.nodes.map((n) => [n.id, n.position]));

test("nodal loads keep the inertia resultant for any spacing and reverse with direction", () => {
  const [fine, coarse] = [0.5, 2].map((s) => {
    const mesh = loadMesh(s);
    return wrench(lateralNodalLoads(mesh, { action: "Inertia", direction: "+Y" }, settings), meshPositions(mesh));
  });
  fine.forEach((v, i) => near(v, coarse[i], 1e-9, "component " + i));
  const mesh = loadMesh();
  for (const action of ["Wind", "Inertia"]) {
    const plus = lateralNodalLoads(mesh, { action, direction: "+X" }, settings);
    const minus = lateralNodalLoads(mesh, { action, direction: "-X" }, settings);
    for (const id of Object.keys(plus)) plus[id].forEach((v, i) => near(v, -minus[id][i], 1e-12, "N" + id));
  }
  // Bend corners stay unloaded, otherwise the engine straightens them.
  const loads = lateralNodalLoads(mesh, { action: "Wind", direction: "+Y" }, settings);
  for (const e of mesh.network.edges)
    if (toWasmNetwork({ ...mesh.network, nodes: [], edges: [e] }).edges[0].kind.bend_radius_m > 0) assert.ok(!(e.to in loads), "N" + e.to);
});

test("applied totals agree with the engine's own distributed loads", () => {
  const network = toWasmNetwork(normalizeBundle(stationNetwork()).network);
  const mesh = loadMesh();
  for (const [trial, command] of [
    [{ action: "Wind", direction: "+Y" }, { command: "solveWindAsce7", spec: { speedMS: 30, exposure: "C", direction: "+Y" } }],
    [{ action: "Inertia", direction: "+X" }, { command: "solveOccasional", loadCase: { name: "x", accelerationG: [0.1, 0, 0], nodalForcesN: [] } }],
  ]) {
    // The linear path is enough: its reactions sum to minus the engine's load.
    const { data } = JSON.parse(wasm.execute_command_json(JSON.stringify({ ...command, network, conditionIndex: 0, options: { useNonlinearContact: false } })));
    const engine = data.reactions.reduce((s, r) => s.map((v, i) => v - r.occForceKn[i]), [0, 0, 0]);
    const own = wrench(lateralNodalLoads(mesh, trial, settings), meshPositions(mesh));
    // The engine leaves out the lengths inside the N3 and N10 tees (about 0.3 %).
    engine.forEach((v, i) => near(own[i], v, 0.004 * Math.hypot(...engine), trial.action + " " + i));
  }
});

test("eight nonlinear states settle, balance the sent nodal forces and are not superposed", async () => {
  const r = await lateralContact();
  assert.deepEqual(JSON.parse(JSON.stringify(r)).cases.map((c) => c.id), r.cases.map((c) => c.id));
  assert.equal(r.cases.length, 8);
  assert.deepEqual(r.unsolved, []);
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.ok(r.meshChange < 1e-5);
  assert.deepEqual(r.reference.openNodes, [10, 30, 48]);
  const at = Object.fromEntries(r.supports.map((s) => [s.node, s.positionM]));
  for (const c of r.cases) {
    assert.equal(c.status, "hold");
    const applied = wrench(c.nodalLoads, r.loadNodesM);
    const before = wrench(r.reference.actions, at);
    wrench(c.actions, at).forEach((v, i) => near(v - before[i], applied[i], i < 3 ? 1e-5 : 1e-4, c.id + " " + i));
    for (const s of r.supports.filter((s) => s.type === "rest")) {
      const [x, y, z] = c.actions[s.node];
      assert.ok(z <= 1e-5 && Math.hypot(x, y) <= 0.3 * -z + 2e-5, c.id + " N" + s.node);
      if (c.openings[s.node] > 1e-9) near(z, 0, 1e-5, c.id + " open N" + s.node);
    }
    for (const w of r.reference.warnings) assert.ok(r.warnings.includes(w));
    for (const w of c.warnings) assert.ok(r.warnings.includes(w));
  }
  // N48 is open in OPE and bears again under wind.
  assert.ok(r.cases[0].reseated.includes(48) && r.cases[0].actions[48][2] < -0.01);
  // Opposite loads do not give opposite changes, so no linear sum can represent both.
  for (const i of [0, 2, 4, 6]) {
    const [p, m] = [r.cases[i], r.cases[i + 1]];
    assert.ok(Math.max(...r.supports.map((s) => Math.hypot(...[0, 1, 2].map((k) => p.delta[s.node][k] + m.delta[s.node][k])))) > 0.1, p.id);
  }
});

test("prescribed seat motion is solved with the lateral load, and tampered results are refused", async () => {
  const st = await lateralContactStation();
  const motion = Object.fromEntries(st.seats.map((s) => [s.node, [0, 0, 0]]));
  assert.throws(() => st.reference({ ...motion, 1: [0, 0, 0] }), /N1, which is not a steel seat/);
  assert.throws(() => st.reference({ ...motion, 31: [0, NaN, 0] }), /N31 needs three finite/);
  assert.throws(() => st.reference({ 31: [0, 0, 0] }), /three finite/);
  assert.throws(() => st.solveLateral({ action: "Wind", direction: "up" }), /Invalid lateral action/);
  motion[31] = [0.0005, 0, -0.001];
  const base = st.reference(motion);
  const r = st.solveLateral({ action: "Wind", direction: "-Y" }, motion, base);
  assert.ok(st.reference().actions[31][2] < -1, "N31 bears on the fixed seat");
  near(r.actions[31][2], 0, 1e-9, "N31 opens when lowered 1 mm");
  assert.ok(r.openings[31] > 0);
  assert.ok(r.equilibrium.forceResidualKn < 1e-5);

  const positions = new Map(st.mesh.network.nodes.map((n) => [n.id, n.position]));
  const check = (actions) => checkLateral(st.supports, positions, r.nodalLoads, base, { ...r, actions });
  const edit = (changes) => Object.fromEntries(Object.entries(r.actions).map(([id, a]) => [id, a.map((v, i) => v + (changes[id]?.[i] ?? 0))]));
  assert.throws(() => check(edit({ 1: [0.01] })), /Force change/);
  assert.throws(() => check(edit({ 1: [0, 0, 0, 0.01] })), /Moment change/);
  // Same resultant, but the extra pair breaks friction at N53 and is balanced at N54.
  assert.throws(() => check(edit({ 53: [3], 54: [-3] })), /exceeds friction/);
});

test("invalid settings are refused before solving", async () => {
  for (const bad of [{ windSpeedMS: 0 }, { accelerationG: NaN }, { spacingM: 10 }]) await assert.rejects(lateralContact(bad), /Invalid lateral settings|spacing/);
});

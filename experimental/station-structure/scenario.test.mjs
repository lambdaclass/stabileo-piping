import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assess, readFrame, stationFrame } from "./assess.mjs";
import { compact, lowestFactor, runScenario, solveSteel, splitMembers, steelScenario } from "./scenario.mjs";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, a + " vs " + b);
const result = await runScenario();
const baseline = await assess({ densityKgM3: 7850 });
const changed = (edit) => { const s = steelScenario(); edit(s); return runScenario(s); };
const E = 200000 * 1000; // kN/m2
const fixed = (nodeId) => ({ nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true });

test("all 118 source members are solved and every seat splits its beam", () => {
  assert.deepEqual(result.model, { sourceMembers: 118, frameMembers: 105, trussMembers: 13, fixedBases: 40, seats: 15, components: 16,
    nodes: 101 + 105 * 3, elements: 105 * 4 + 13, seatArms: 15 });
  for (const c of result.cases) assert.deepEqual(c.members.map((m) => m.member), Array.from({ length: 118 }, (_, i) => i + 1));
  const frame = readFrame(stationFrame()), seats = baseline.supports.filter((s) => s.role === "steel");
  const split = splitMembers(frame, seats, 1, [0, -1, 0]);
  assert.equal(Object.keys(split.elements).length, 118 + 15);
  for (const s of seats) {
    const n = split.nodes[split.feet[s.node]];
    s.footM.forEach((v, i) => near([n.x, n.y, n.z][i], v, 1e-12));
    assert.equal(Object.values(split.elements).filter((e) => [e.nodeI, e.nodeJ].includes(n.id)).length, 2);
  }
  assert.throws(() => splitMembers(frame, [{ node: 1, member: 14, fraction: 0.5 }], 1, [0, -1, 0]), /M14 is a truss/);
});

test("only the mapped share reaches the steel and the rest stays listed", () => {
  const nodes = (role) => result.notApplied[role].loads.map((s) => s.node);
  assert.deepEqual(nodes("equipment"), [4, 5, 6, 7, 17, 46]);
  assert.deepEqual(nodes("ambiguous"), [1, 3, 10, 14, 40, 41]);
  for (const c of result.cases) {
    const { equipment, ambiguous } = result.notApplied;
    c.applied.pipeKn.forEach((v, i) => near(v + equipment.totals[c.id][i] + ambiguous.totals[c.id][i], baseline.balance[c.id].all[i]));
    near(c.applied.steelWeightKn, baseline.totalWeightKn, 1e-8);
  }
});

test("base reactions carry each frame's statics from the baseline", () => {
  for (const c of result.cases) {
    assert.ok(Math.max(...c.equilibrium.linearResidual.map(Math.abs)) < 1e-8);
    assert.ok(c.equilibrium.maxComponentResidual < 1e-8);
    for (const [i, part] of c.components.entries()) for (const axis of [0, 1, 2])
      for (const order of ["linear", "secondOrder"])
        near(part.reactions.reduce((s, r) => s + r[order][axis], 0), baseline.components[i].baseDemand[c.id][axis], 1e-6);
  }
});

test("the N51 portal matches a hand cantilever with the pipe 240 mm above it", () => {
  const { loads } = baseline.supports.find((s) => s.node === 51);
  for (const c of result.cases) {
    const half = loads[c.id][0] / 2, h = 5.26, arm = 0.24;
    // Two equal columns, each bending about plant Y with the H strong axis.
    const inertia = (0.2 * 0.2 ** 3 - 0.191 * 0.17 ** 3) / 12;
    const tip = half * (h ** 3 / 3 + arm * h ** 2 / 2) / (E * inertia) * 1000;
    for (const node of [72, 73]) near(c.displacementsMm.find((d) => d.node === node).linear[0], tip, 1e-6);
    for (const r of c.components[8].reactions) near(r.linear[4], -half * (h + arm), 1e-8);
  }
});

test("a fixed-base column gives the Euler load and the P-Delta amplification", () => {
  const L = 5, I = 5e-5, P = 100, H = 1, n = 8;
  const nodes = {}, elements = {};
  for (let k = 0; k <= n; k++) nodes[k + 1] = { id: k + 1, x: 0, y: 0, z: L * k / n };
  for (let k = 1; k <= n; k++) elements[k] = { id: k, type: "frame", nodeI: k, nodeJ: k + 1, materialId: 1, sectionId: 1, localYx: 0, localYy: -1, localYz: 0 };
  const input = { nodes, elements, materials: { 1: { id: 1, e: 200000, nu: 0.3 } }, sections: { 1: { id: 1, a: 0.0075, iy: I, iz: 2 * I, j: 1e-6 } },
    supports: { 1: fixed(1) }, loads: [{ type: "nodal", data: { nodeId: n + 1, fx: H, fy: 0, fz: -P, mx: 0, my: 0, mz: 0 } }] };
  const euler = Math.PI ** 2 * E * I / (4 * L ** 2);
  near(lowestFactor(input) / (euler / P), 1, 1e-4);
  const u = solveSteel(input, { maxIterations: 50, tolerance: 1e-8 }, "column").second.displacements.find((d) => d.nodeId === n + 1).ux;
  const k = Math.sqrt(P / (E * I));
  near(u / (H * (Math.tan(k * L) - k * L) / (P * k)), 1, 1e-4);
});

test("mesh and seat models agree, and load height lowers the buckling factor", () => {
  for (const c of result.cases) {
    assert.ok(c.checks.refinedMeshMm < 1e-4);
    near(c.checks.refinedMeshFactor / c.buckling.factor, 1, 1e-3);
    // Same linear answer from two routes for the 240 mm offset.
    assert.ok(c.checks.transferLinearMm < 1e-6);
    assert.ok(c.checks.transferFactor > 1.5 * c.buckling.factor);
    // The whole assembly and its 16 separate frames give the same lowest factor.
    const lowest = Math.min(...c.components.map((p) => p.elasticBucklingFactor));
    near(lowest / c.buckling.factor, 1, 1e-6);
    assert.ok(c.secondOrder.b2Factor >= 1 && c.secondOrder.b2Factor < 1.1);
    assert.equal(c.members.filter((m) => m.type === "truss").every((m) => m.my === 0 && m.mz === 0), true);
  }
});

test("every baseline hold survives and nothing is approved", () => {
  assert.equal(result.status, "hold");
  assert.equal(result.verdict, null);
  assert.deepEqual(result.holds, baseline.holds);
  assert.deepEqual(result.pipeWarnings, baseline.pipeWarnings);
  assert.ok(result.assumedForSolve.every((id) => result.holds.some((h) => h.id === id)));
  assert.doesNotMatch(compact(result), /"(pass|passed|approved|utili[sz]ation|safe)"/i);
});

test("the report follows edited material, orientation and arm properties", async () => {
  const edited = await changed((s) => {
    s.material.eMPa = 100000;
    s.verticalMembersLocalY = [1, 0, 0];
    s.seat.armStiffnessFactor = 1;
  });
  const text = edited.assumptions.map((a) => a.text).join(" ");
  assert.match(text, /E 100000 MPa/);
  assert.match(text, /local Y \[1, 0, 0\]/);
  assert.match(text, /multiplied by 1\./);
  assert.deepEqual(edited.scenario.verticalMembersLocalY, [1, 0, 0]);
  assert.notEqual(edited.cases[0].peak.mm, result.cases[0].peak.mm);
});

test("a changed or incomplete scenario is refused", async () => {
  await assert.rejects(changed((s) => { s.sources = {}; }), /sources/);
  await assert.rejects(changed((s) => { s.sources.frame = s.sources.network; }), /source frame/);
  await assert.rejects(changed((s) => { s.verticalMembersLocalY = [0, 0, 1]; }), /local Y/);
  await assert.rejects(changed((s) => { s.secondOrder.tolerance = 1; }), /second-order/);
  await assert.rejects(changed((s) => { s.secondOrder.maxIterations = 0; }), /second-order/);
  await assert.rejects(changed((s) => s.bases.nodes.pop()), /exactly the 40 candidate/);
  await assert.rejects(changed((s) => { s.bases.restraint = "pinned"; }), /bases/);
  await assert.rejects(changed((s) => { s.material.eMPa = 0; }), /material/);
  await assert.rejects(changed((s) => { s.material.yieldMPa = 250; }), /strength/);
  await assert.rejects(changed((s) => { s.seat.offsetM = [0, 0, 0.2]; }), /seat offset/);
  await assert.rejects(changed((s) => { s.sources.frame.sha256 = "0"; }), /changed since/);
});

test("the CLI prints the same compact JSON each time", () => {
  const path = fileURLToPath(new URL("./scenario.mjs", import.meta.url));
  const text = execFileSync(process.execPath, [path, "--json"], { encoding: "utf8", maxBuffer: 1 << 24 });
  assert.equal(text.trim(), compact(result));
  assert.ok(text.length < 120000);
});

test("the two sensitivity studies scale separate actions and keep every equilibrium check", () => {
  assert.deepEqual(result.loadStudies.map((s) => s.factors), [{ pipe: 1.2, steel: 1 }, { pipe: 1, steel: 1.2 }]);
  for (const { factors, cases } of result.loadStudies) {
    assert.deepEqual(cases.map((c) => c.id), ["OPE", "SUS"]);
    for (const [i, c] of cases.entries()) {
      const base = result.cases[i];
      near(c.applied.steelWeightKn, factors.steel * baseline.totalWeightKn, 1e-8);
      c.applied.pipeKn.forEach((v, k) => near(v, baseline.balance[c.id].steel[k] * factors.pipe));
      assert.ok(c.equilibrium.maxComponentResidual < 1e-6);
      assert.ok(c.checks.transferLinearMm < 1e-6);
      near(c.checks.refinedMeshFactor / c.buckling.factor, 1, 1e-3);
      assert.notEqual(c.peak.mm, base.peak.mm);
    }
  }
});

test("uniform scaling multiplies linear movement and divides the elastic factor", async () => {
  const scaled = await changed((s) => { s.loadStudies = [{ pipe: 1.25, steel: 1.25 }]; });
  assert.deepEqual(scaled.notApplied, result.notApplied);
  assert.deepEqual(scaled.holds, result.holds);
  assert.deepEqual(scaled.cases, result.cases);
  for (const [i, c] of scaled.loadStudies[0].cases.entries()) {
    const base = result.cases[i];
    near(c.peak.linearMm / base.peak.linearMm, 1.25, 1e-7);
    near(c.buckling.factor / base.buckling.factor, 1 / 1.25, 1e-6);
    assert.ok(Math.abs(c.peak.mm - 1.25 * base.peak.mm) > 1e-5);
  }
});

test("load factors must be distinct positive numeric pairs", async () => {
  for (const row of [{ pipe: 1, steel: 1 }, { pipe: "1.2", steel: 1 }, { pipe: 1, steel: 0 },
    { pipe: NaN, steel: 1 }, { pipe: -1, steel: 1 }, { pipe: 2, steel: 2, wind: 1 },
    { pipe: 1.2, steel: 1 }, { pipe: 1.2 }]) {
    await assert.rejects(changed((s) => s.loadStudies.push(row)), /load factors/);
  }
});

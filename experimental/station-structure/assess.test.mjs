import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, components, rankProbe, readFrame, stationFrame, stationNetwork } from "./assess.mjs";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, a + " vs " + b);
const station = await assess({ densityKgM3: 7850 });
const row = (r, node) => r.supports.find((s) => s.node === node);
const ids = (r, role) => r.supports.filter((s) => s.role === role).map((s) => s.node);
const holds = (r) => r.holds.map((h) => h.id);
const partition = (r) => {
  for (const b of Object.values(r.balance))
    b.all.forEach((v, i) => near(b.steel[i] + b.equipment[i] + b.ambiguous[i], v));
};

test("every pipe support has one role and only seats over a beam are mapped", () => {
  assert.deepEqual(ids(station, "steel"), [11, 12, 22, 28, 30, 31, 48, 51, 52, 53, 54, 55, 56, 58, 59]);
  assert.deepEqual(ids(station, "equipment"), [4, 5, 6, 7, 17, 46]);
  assert.deepEqual(ids(station, "ambiguous"), [1, 3, 10, 14, 40, 41]);
  assert.equal(station.mapping.defaultToleranceMatches, 0);
  assert.equal(station.mapping.matches, 15);
  for (const s of station.supports.filter((s) => s.role === "steel")) {
    near(s.fraction, 0.5);
    [0, 0, 0.24].forEach((v, i) => near(s.offsetM[i], v));
    // 240 mm less half the beam depth, the 168.3 mm pipe radius and 50 mm insulation.
    near(s.bareGapM, 0.24 - 0.12 - 0.08415, 1e-6);
    near(s.insulatedGapM, 0.24 - 0.12 - 0.08415 - 0.05, 1e-6);
    const { offsetM } = station.mapping.seats.find((a) => a.pipeNode === s.node);
    offsetM.forEach((v, i) => near(v, s.offsetM[i]));
  }
});

test("pipe actions balance and no unmapped share disappears", () => {
  partition(station);
  const { OPE, SUS } = station.balance;
  for (const b of [OPE, SUS]) for (const i of [0, 1, 5]) near(b.all[i], 0, 1e-3);
  for (const i of [2, 3, 4]) near(OPE.all[i], SUS.all[i], 1e-3);
  near(OPE.all[2], -51.3288, 1e-3);
  near(OPE.steel[2], -29.352, 2e-3);
  near(row(station, 14).loads.OPE[2], -5.16, 2e-3);
});

test("section areas, steel weight and portal base moments agree with hand statics", () => {
  const area = [2 * 0.2 * 0.015 + 0.17 * 0.009, 2 * 0.14 * 0.012 + 0.216 * 0.008, 0.08 ** 2 - 0.068 ** 2, 0.045 ** 2 - 0.037 ** 2];
  area.forEach((a, i) => near(station.sections[i + 1].a, a, 1e-12));
  const portal = station.components.find((c) => c.seats.includes(51));
  near(portal.volumeM3, 2 * 5.26 * area[0] + 1.4 * area[1], 1e-12);
  near(portal.weightKn, portal.volumeM3 * 7850 * 9.80665 / 1000);
  for (const id of ["OPE", "SUS"]) {
    const [fx, fy, fz] = row(station, 51).loads[id];
    near(portal.baseDemand[id][2], portal.weightKn - fz);
    near(portal.baseDemand[id][3], 5.5 * fy);
    near(portal.baseMomentAboutBaseLine[id], -5.5 * fx);
  }
  near(station.totalWeightKn, station.totalVolumeM3 * 7850 * 9.80665 / 1000, 1e-8);
});

test("without a density there is no steel weight and base demand is pipe only", async () => {
  const r = await assess();
  assert.equal(r.totalWeightKn, null);
  near(r.totalVolumeM3, station.totalVolumeM3);
  near(r.components.reduce((s, c) => s + c.baseDemand.OPE[2], 0), -r.balance.OPE.steel[2]);
});

test("engine rank finds six free motions for each of 16 separate frames, at any modulus", () => {
  assert.deepEqual(station.connectivity, { components: 16, rigidModes: 96, engineModes: 96, solvable: false });
  assert.equal(rankProbe(readFrame(stationFrame()), 200000).modes, 96);
  const loose = readFrame(stationFrame().replace(/member (101|102|103) frame/g, "member $1 truss"));
  assert.equal(components(loose).length, 16);
  assert.ok(rankProbe(loose).modes > 96);
});

test("the station stays on hold and the solvers refuse the file", () => {
  assert.equal(station.verdict, null);
  assert.equal(station.status, "hold");
  assert.deepEqual(holds(station), ["material", "restraints", "ambiguous-supports", "equipment-path", "unloaded-steel", "seat-hardware",
    "actions", "friction-equilibrium", "bare-frame-scope"]);
  const reasons = { asDeclared: /material 1 does not exist/, linearProbe: /mechanism/, pdeltaProbe: /mechanism/,
    bareLinear: /line 3 \(section\)/, barePdelta: /line 3 \(section\)/, allSeats: /N1\b/ };
  assert.deepEqual(Object.keys(station.engineAttempts), Object.keys(reasons));
  for (const [key, reason] of Object.entries(reasons)) {
    assert.equal(station.engineAttempts[key].accepted, false);
    assert.match(station.engineAttempts[key].message, reason);
  }
  assert.ok(station.mapping.memberLoads.maxComponentError <= 1e-9);
  assert.ok(station.mapping.memberLoads.withMoment > 0);
  assert.ok(station.mapping.memberLoads.withHorizontalForce > 0);
});

test("removing a beam turns its seat into an unmapped action and splits the portal", async () => {
  const r = await assess({ frameText: stationFrame().replace(/^member 103 .*\n/m, "") });
  assert.equal(row(r, 53).role, "ambiguous");
  assert.deepEqual([r.connectivity.components, r.connectivity.engineModes], [17, 102]);
  partition(r);
  near(r.balance.OPE.all[2], station.balance.OPE.all[2]);
});

// Test-only records. They show that a hold follows the file, not the author.
test("declared data clears only its own hold and unknown records stop the run", async () => {
  const text = stationFrame().replace(/^(member .*)$/gm, "$1 materialId=1") + "\nmaterial 1 e=200000 nu=0.3\nsupport 1 1 fixed3d\n";
  const r = await assess({ frameText: text });
  assert.deepEqual(holds(r), holds(station).filter((id) => !["material", "restraints"].includes(id)));
  assert.equal(r.verdict, null);
  await assert.rejects(assess({ frameText: stationFrame() + '\ncase 1 D "Dead"\n' }), /Unreviewed frame record 'case'/);
  const network = stationNetwork();
  network.network.plantEquipment = [];
  assert.deepEqual(ids(await assess({ network }), "ambiguous"), [1, 3, 10, 14, 17, 40, 41, 46]);
});

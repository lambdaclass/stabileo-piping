import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assess, readFrame } from "./assess.mjs";
import { optionFrame, runSeatOption, seatOption } from "./scenario.mjs";
import { memberData, screen } from "./member-screen.mjs";

const r = await runSeatOption();
const frame = readFrame(optionFrame(r.option));
const original = await assess({ densityKgM3: 7850 });
const near = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) < tol, a + " vs " + b);

test("all six previously unassigned nodes are traceable with no change in pipe actions", () => {
  assert.equal(r.model.sourceMembers, 130);
  assert.equal(r.model.fixedBases, 47);
  assert.equal(r.model.components, 18);
  assert.equal(r.model.seats, 20);
  const rows = [...r.seats, ...r.notApplied.equipment.loads, ...r.notApplied.ambiguous.loads];
  assert.equal(rows.length, 27);
  for (const s of original.supports) {
    const row = rows.find((t) => t.node === s.node);
    assert.deepEqual(row.loads, s.loads);
    if (s.role === "steel") assert.equal(row.member, s.member);
    if (s.role === "ambiguous" && s.node !== 1) assert.equal(row.member, r.option.newSeats[s.node]);
  }
  assert.deepEqual(
    r.notApplied.ambiguous.loads.map((s) => s.node),
    [1],
  );
  assert.deepEqual(
    r.notApplied.equipment.loads.map((s) => s.node),
    [4, 5, 6, 7, 17, 46],
  );
  for (const s of r.seats) near(s.insulatedGapM, 0.02585);
  for (const c of r.cases) {
    c.applied.pipeKn.forEach((v, i) =>
      near(
        v + r.notApplied.equipment.totals[c.id][i] + r.notApplied.ambiguous.totals[c.id][i],
        original.balance[c.id].all[i],
      ),
    );
    near(c.applied.pipeKn[2], c.id === "OPE" ? -40.78153 : -47.695, 0.001);
  }
});

test("end checks retain member lengths, unresolved items and load combinations", () => {
  assert.equal(r.status, "hold");
  assert.equal(r.verdict, null);
  assert.deepEqual(
    r.loadStudies.map((s) => s.factors),
    [
      { pipe: 1.2, steel: 1.2 },
      { pipe: 1.5, steel: 1.2 },
    ],
  );
  for (const study of [r, ...r.loadStudies])
    for (const c of study.cases) {
      const q = c.capacity;
      assert.equal(q.results.length, 130);
      assert.equal(q.checked, 103);
      assert.equal(q.omitted, 27);
      assert.equal(q.ends, 750);
      assert.equal(q.highest.member, c.id === "OPE" ? 96 : 88);
      assert.equal(q.grossPeak.member, 60);
      assert.equal(q.grossPeak.peak, null);
      assert.ok(q.grossPeak.holds[0].includes("RHS"));
      assert.equal(q.refined.member, q.highest.member);
      near(q.refined.ratio, q.highest.peak.ratio, 1e-7);
      assert.ok(q.results.some((m) => m.holds.some((h) => h.includes("Tension D2"))));
      assert.ok(q.highest.holds.some((h) => h.includes("Torsion")));
      assert.ok(c.equilibrium.maxComponentResidual < 1e-6);
      assert.ok(c.checks.transferLinearMm < 1e-6);
      near(c.checks.refinedMeshFactor / c.buckling.factor, 1, 0.002);
      near(c.applied.steelWeightKn, 151.34104 * (study.factors?.steel ?? 1), 1e-5);
    }
  const m = memberData(frame, 7, r.scenario.material, r.option.strength);
  near(m.lb, 2);
  near(m.ky, 1);
  near(memberData(frame, 96, r.scenario.material, r.option.strength).ky, 2);
});

test("gross corner stress, tensile yielding, strong and weak shear use the same physical end", () => {
  const fixture = { ...frame, elements: { 7: frame.elements[7] } };
  const built = { input: fixture, origin: { 7: 7 }, armIds: new Set() };
  const force = {
    elementId: 7,
    nStart: 1200,
    nEnd: 0,
    myStart: 0,
    myEnd: 3,
    mzStart: 0,
    mzEnd: 2,
    vyStart: 0,
    vyEnd: 1,
    vzStart: 0,
    vzEnd: 6,
    mxStart: 0,
    mxEnd: 0,
  };
  const run = (fs) => screen(fixture, built, fs, r.scenario.material, r.option.strength);
  const q = run([force]),
    a = 2 * 0.14 * 0.012 + 0.008 * 0.136;
  near(q.highest.peak.axialKn, 0.9 * 250000 * a);
  near(q.highest.peak.ratio, 1200 / (0.9 * 250000 * a));
  assert.deepEqual(q.over, [7]);
  near(q.grossPeak.gross.stressMPa, 1200 / a / 1000);
  const bend = run([{ ...force, nStart: 0 }]).highest;
  const iy = (0.14 * 0.16 ** 3 - 0.132 * 0.136 ** 3) / 12,
    iz = (0.16 * 0.14 ** 3 - 0.136 * (0.14 ** 3 - 0.008 ** 3)) / 12;
  near(bend.gross.stressMPa, ((3 * 0.08) / iy + (2 * 0.07) / iz) / 1000);
  assert.equal(bend.peak.end, "End");
  assert.equal(bend.peak.vStrong, 6);
  assert.equal(bend.peak.vWeak, 1);
  assert.throws(() => run([]), /Missing/);
  assert.throws(() => run([force, force]), /Duplicate/);
  assert.throws(() => run([{ ...force, myEnd: NaN }]), /Incomplete/);
});

test("invalid alternatives cannot silently change mapping or omit steel checks", async () => {
  for (const patch of [
    { headerBoundary: 3 },
    { platform: { deckKPa: 0.5, liveKPa: [-1] } },
    { strength: { yieldMPa: 0 } },
    { frameSha256: "0" },
    { additionalBases: [] },
    { newSeats: {} },
    { loadStudies: [] },
    { loadStudies: [{ pipe: 1, steel: 1 }] },
  ])
    await assert.rejects(runSeatOption({ ...seatOption(), ...patch }), /Invalid|hash|candidate base|load paths/);
});

test("standalone option report carries exclusions, strengths, header loads and holds", () => {
  const html = execFileSync(process.execPath, [fileURLToPath(new URL("./report.mjs", import.meta.url)), "--seats"], {
    encoding: "utf8",
  });
  for (const text of [
    "External header · N1",
    "103 I/H",
    "27 square hollow",
    "Pipe increments withheld",
    "Base 22",
    "Base 23",
    "Proposed geometry",
    "Platform · M60",
    "1.676",
    "449.0 *",
    "263.6 *",
    "Above assumed yield of 250 MPa",
    "0.238",
    "M137",
    "Sliding shoes",
    "Member screening",
    "N14",
    "M125",
    "750 engine end checks",
    "ON HOLD",
    r.option.frameSha256,
    "No structural approval",
    "Tension D2",
    "Torsion",
    "gap 12",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /NaN|undefined|<script/);
});

test("all fourteen solves retain the physical tube, shoe and base results", () => {
  for (const c of [...r.cases, ...r.loadStudies.flatMap((s) => s.cases), ...r.lateral]) {
    const { rhs, bases, shoes } = c.capacity;
    assert.equal(rhs.results.length, 27);
    assert.equal(rhs.highest.member, 60);
    assert.equal(rhs.refined.member, 60);
    near(rhs.highest.ratio, rhs.refined.ratio, 1e-7);
    assert.equal(bases.results.length, 47);
    assert.deepEqual(bases.summary.flagged["footing-overlap"], [5, 6, 60, 61, 102, 111]);
    assert.equal(shoes.results.length, 20);
    assert.equal(shoes.verdict, null);
    assert.equal(bases.verdict, null);
    assert.equal(c.capacity.results.filter((m) => !m.peak).length, rhs.results.length);
    for (const m of rhs.results) assert.ok(!c.capacity.results.find((x) => x.member === m.member).peak);
  }
  for (const s of r.loadStudies)
    for (const c of s.cases) {
      assert.equal(c.capacity.bases.config.loadBasis, "factored");
      assert.ok(c.capacity.bases.results.every((b) => b.soil.bearingRatio === null));
    }
  assert.deepEqual(
    r.cases.map((c) => c.capacity.bases.summary.requiresAnchors.length),
    [21, 2],
  );
  assert.deepEqual(
    r.cases.map((c) => c.capacity.shoes.peakWeldNode),
    [14, 31],
  );
});

test("all eight lateral cases retain operating actions and withhold bilateral pipe increments", () => {
  const directions = ["+X", "-X", "+Y", "-Y"];
  for (const action of ["Wind", "Inertia"]) {
    const rows = r.lateral.filter((t) => t.action === action);
    assert.deepEqual(
      rows.map((t) => t.direction),
      directions,
    );
    for (const [i, c] of rows.entries()) {
      assert.equal(c.status, "hold");
      assert.equal(c.transferred, false);
      assert.deepEqual(c.openLoaded, [10, 30, 48]);
      assert.deepEqual(c.applied, r.cases[0].applied);
      assert.equal(Object.keys(c.delta).length, 27);
      assert.ok(c.equilibrium.maxComponentResidual < 1e-6);
      assert.ok(c.checks.refinedMeshMm < 1e-5);
      near(c.checks.refinedMeshFactor / c.buckling.factor, 1, 1e-5);
      const axis = i < 2 ? 0 : 1;
      assert.ok(c.steelForceKn[axis] * (i % 2 ? -1 : 1) > 0);
      near(c.steelForceKn[1 - axis], 0);
      if (action === "Inertia")
        near(Math.abs(c.steelForceKn[axis]), r.cases[0].applied.steelWeightKn * r.option.lateral.accelerationG);
      for (const [node, q] of Object.entries(c.delta)) {
        const original = originalAction(+node);
        q.forEach((v, k) => {
          near(v + rows[i ^ 1].delta[node][k], 0, 1e-7);
          near(v + original[k], c.combined[node][k]);
        });
      }
      for (const k of [0, 1, 2])
        near(
          c.capacity.bases.results.reduce((s, b) => s + b.reaction[k], 0) +
            c.applied.pipeKn[k] +
            c.steelForceKn[k] -
            (k === 2 ? c.applied.steelWeightKn : 0),
          0,
          1e-6,
        );
    }
    if (action === "Wind")
      assert.deepEqual(
        rows.map((c) => c.upliftBases),
        [[], [], [22], [23]],
      );
  }
  function originalAction(n) {
    return original.supports.find((s) => s.node === n).loads.OPE;
  }
});

test("the platform carries its tributary area and the seven new struts use the same loads", () => {
  for (const [index, reference] of r.platform.entries()) {
    const alt = r.bracedAlternative.platform[index];
    near(reference.addedKn, (reference.liveKPa + reference.deckKPa) * 9 * 1.1);
    near(alt.addedKn, reference.addedKn);
    assert.deepEqual(alt.applied.pipeKn, reference.applied.pipeKn);
    assert.ok(alt.applied.steelWeightKn > reference.applied.steelWeightKn);
    assert.equal(alt.capacity.results.filter((v) => v.member >= 131).length, 7);
    for (const c of [reference, alt]) {
      near(
        c.capacity.bases.results.reduce((sum, b) => sum + b.reaction[2], 0),
        c.applied.steelWeightKn + c.addedKn - c.applied.pipeKn[2],
        1e-6,
      );
      assert.ok(c.equilibrium.maxComponentResidual < 1e-6);
      assert.equal(c.capacity.rhs.highest.member, 60);
      near(c.capacity.rhs.highest.ratio, c.capacity.rhs.refined.ratio, 1e-6);
    }
    assert.ok(alt.capacity.rhs.highest.ratio < reference.capacity.rhs.highest.ratio);
  }
  const before = r.platform.at(-1),
    after = r.bracedAlternative.platform.at(-1);
  assert.ok(r.platform[1].capacity.rhs.highest.ratio < 1);
  assert.ok(r.platform[1].capacity.rhs.highest.firstYield.ratio > 1);
  assert.equal(after.capacity.bases.summary.requiresAnchors.length, 24);
  assert.deepEqual(before.upliftBases, [2, 4, 6]);
  assert.deepEqual(before.capacity.rhs.over, [60]);
  near(before.capacity.rhs.highest.ratio, 1.6755, 1e-4);
  assert.deepEqual(after.upliftBases, []);
  near(after.capacity.rhs.highest.ratio, 0.23778, 1e-4);
  assert.equal(r.bracedAlternative.verdict, null);
});

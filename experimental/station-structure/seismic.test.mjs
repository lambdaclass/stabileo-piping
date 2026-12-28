import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { cqc, demandG, oscillatoryG, stationDynamic } from "../../web/src/station-dynamic.ts";
import { stationNetwork } from "./assess.mjs";

const cli = fileURLToPath(new URL("./seismic.mjs", import.meta.url));
// The full study runs once, in its own process, while the direct solves below run here.
const study = promisify(execFile)(process.execPath, [cli, "--json"], { maxBuffer: 1 << 26 }).then((r) => JSON.parse(r.stdout));
study.catch(() => {}); // Reported by the tests that await it.
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, what + ": " + a + " vs " + b);
const network = () => normalizeBundle(stationNetwork()).network;

test("demand splits exactly and CQC has its two known limits", () => {
  for (const [t, g] of [[0, 0.1], [0.02, 0.1], [0.1, 0.25], [0.5, 0.25], [1, 0.125]]) near(demandG(t), g, 1e-12, "Sa " + t);
  for (const t of [0, 0.05, 0.3, 0.9, 1.2]) near(Math.hypot(oscillatoryG(t), 0.1), demandG(t), 1e-12, "split " + t);
  assert.equal(oscillatoryG(3), 0);
  near(cqc([3, 4], [10, 10]), 7, 1e-12, "coincident modes add");
  near(cqc([3, -4], [10, 10]), 1, 1e-12, "coincident modes cancel");
  near(cqc([3, 4], [1, 1000]), 5, 1e-3, "distant modes");
  assert.throws(() => demandG(-1), /period/);
});

test("unsupported networks are refused before solving", () => {
  const n = network();
  const bad = [
    [{ conditions: [...n.conditions, ...n.conditions] }, /one operating condition/],
    [{ nodes: n.nodes.map((x, i) => (i ? x : { ...x, imposedDisplacementM: [0, 0, 0.001] })) }, /separate study/],
    [{ nodes: n.nodes.map((x, i) => (i ? x : { ...x, support: { kind: "spring" } })) }, /kind spring/],
    [{ nodes: n.nodes.map((x) => (x.support.kind === "anchor" ? { ...x, support: { kind: "free" } } : x)) }, /no anchor/],
    [{ stressData: { ...n.stressData, snubbers: { 3: [{ direction: [1, 0, 0] }] } } }, /Snubbers/],
  ];
  for (const [change, why] of bad) assert.throws(() => stationDynamic({ ...n, ...change }), why);
});

let direct;
test("a direct spectrum solve without the split gives the same order of response", () => {
  const points = Array.from({ length: 1201 }, (_, i) => ({ periodS: i / 800, saG: demandG(i / 800) }));
  const reply = JSON.parse(wasm.execute_command_json(JSON.stringify({
    command: "solveResponseSpectrumOccasional", network: toWasmNetwork(network()), conditionIndex: 0,
    options: { useNonlinearContact: false }, modalOptions: { numModes: 130, dampingRatio: 0.05 },
    spectrum: { points, direction: [1, 0, 0], dampingRatio: 0.05, combinationRule: "cqc" },
  })));
  assert.equal(reply.status, "ok", reply.message);
  direct = reply.data;
});

test("the station record is on hold, balanced, converged and consistent", async () => {
  const r = await study;
  assert.deepEqual([r.format, r.status, r.verdict, r.synthetic], ["station-dynamic/1", "hold", null, true]);
  near(r.modal.totalMassKg, 5234.08, 0.1, "mass");
  near(r.modal.fundamentalHz, 0.8999, 1e-3, "first mode");
  assert.deepEqual(r.modal.adequate, { X: true, Y: true, Z: false });
  ["X", "Y", "Z"].forEach((a, i) => near(r.modal.modes.reduce((s, m) => s + m.mass[i], 0), r.modal.cumulativeMass[a], 1e-9, "mass " + a));
  assert.deepEqual(r.cases.map((c) => c.axis), ["X", "Y"]);
  for (const [i, c] of r.cases.entries()) {
    assert.equal(c.supports.length, 27);
    assert.ok(c.checks.converged && c.checks.reactionChangeKn < 1e-3);
    assert.ok(c.checks.modalStaticErrorM < 1e-3 * c.checks.modalStaticMaxM);
    // Pipe on support: the static shares add up to mass times acceleration.
    near(c.supports.reduce((s, x) => s + x.static[i], 0), (r.modal.totalMassKg * 9.80665 * 0.1) / 1000, 1e-4, "static " + c.axis);
    near(c.baseShearKn.amplitude, Math.hypot(c.baseShearKn.oscillatory, c.baseShearKn.static), 1e-12, "base shear");
    assert.ok(c.baseShearKn.ratio > 1);
    for (const s of c.supports) {
      s.amplitude.forEach((v, k) => near(v, Math.hypot(s.oscillatory[k], s.static[k]), 1e-9, "N" + s.node));
      const { type, opeKn } = r.supports.find((x) => x.node === s.node);
      assert.equal(s.contact === null, type === "anchor");
      if (s.contact === "may lift") assert.ok(s.amplitude[2] > -opeKn[2]);
    }
    assert.deepEqual(c.linearContactQuestioned, [10, 30, 31, 48]);
  }
  assert.ok(r.warnings.some((w) => /non-orthogonal/.test(w)));

  assert.ok(direct, "direct solve");
  const x = r.cases[0], plain = new Map(direct.occasional.reactions.map((q) => [q.nodeId, q.occForceKn]));
  near(plain.get(31)[2], x.supports.find((s) => s.node === 31).amplitude[2], 0.1, "N31");
  near(plain.get(46)[0], x.supports.find((s) => s.node === 46).amplitude[0], 0.15, "N46");
  const gaps = x.supports.map((s) => [s.node, Math.hypot(...s.amplitude.slice(0, 3).map((v, k) => v - plain.get(s.node)[k]))]).sort((a, b) => b[1] - a[1]);
  console.log("largest differences from the direct solve, kN", gaps.slice(0, 3), "base shear", direct.spectrum.baseShearKn[0]);
  assert.ok(gaps[0][1] < 0.6);
});

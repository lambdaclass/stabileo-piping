import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { stationNetwork } from "./assess.mjs";
import { thermalPath, THERMAL_PATH_SCHEMA } from "./thermal-path.mjs";

const script = fileURLToPath(new URL("./thermal-path.mjs", import.meta.url));
// Start both studies together. Each test awaits the one it needs.
const study = thermalPath();
const cli = promisify(execFile)(process.execPath, [script, "--json", "--steps", "4"], { maxBuffer: 1 << 26 });
study.catch(() => {});
cli.catch(() => {});
const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, label + ": " + a + " vs " + b);
const row = (step, node) => step.supports.find((s) => s.node === node);

test("the path covers installation, heating and cooling twice and stays on hold", async () => {
  const r = await study;
  assert.equal(r.schema, THERMAL_PATH_SCHEMA);
  assert.equal(r.status, "hold");
  assert.equal(r.synthetic, true);
  assert.equal(r.steps.length, 33);
  assert.deepEqual([0, 4, 8, 16, 24, 32].map((i) => r.steps[i].factor), [0, 0.5, 1, 0, 1, 0]);
  assert.deepEqual([0, 1, 8, 9, 16, 17, 32].map((i) => r.steps[i].leg), ["installation", "heating", "heating", "cooling", "cooling", "heating", "cooling"]);
  assert.deepEqual([0, 16, 17, 32].map((i) => r.steps[i].cycle), [0, 1, 2, 2]);
  assert.ok(r.limitations.length && r.warnings.some((w) => w.includes("other support equilibria was cut short")));
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test("every step balances the pipe weight and respects contact and Coulomb friction", async () => {
  const r = await study;
  let weight;
  for (const step of r.steps) {
    assert.equal(step.supports.length, 27);
    const total = Array(6).fill(0);
    for (const { node, type, mu, positionM: [x, y, z] } of r.supports) {
      const s = row(step, node);
      const [fx, fy, fz, mx, my, mz] = s.actionKn;
      [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx].forEach((v, k) => (total[k] += v));
      if (type === "anchor") continue;
      const name = "step " + step.index + " N" + node;
      assert.ok(fz <= 1e-6, name + " is in tension");
      const friction = Math.hypot(...s.frictionKn);
      if (s.state === "open") {
        assert.ok(friction === 0 && Math.abs(fx) + Math.abs(fz) === 0, name);
        assert.ok(s.openingM > 0, name);
      } else {
        assert.equal(s.openingM, 0);
        assert.ok(friction <= mu * -fz + 1e-6, name);
        if (s.state === "slide") near(friction, mu * -fz, 1e-6, name);
      }
    }
    weight ??= total;
    near(total[0], 0, 1e-4, "X");
    near(total[1], 0, 1e-4, "Y");
    total.forEach((v, k) => near(v, weight[k], k < 3 ? 1e-4 : 1e-3, "step " + step.index + " component " + k));
  }
  assert.ok(weight[2] < -1);
  assert.equal(r.checks.sensor.stateChanges, 0);
});

test("installation agrees with the independent sustained solve", async () => {
  const r = await study;
  assert.ok(r.comparison.installationToSheetSusKn < 1e-6);
});

test("friction leaves a different cold state and heating differs from cooling", async () => {
  const r = await study;
  const [cold] = r.memory.firstReturn;
  assert.equal(cold.node, 31);
  near(cold.differenceKn, 3.96, 0.05, "N31 first cold return");
  near(r.memory.residualShiftM, 0.00583, 0.0001, "residual shift");
  near(r.memory.halfHeating[0].differenceKn, 3.62, 0.1, "half thermal strain");
  // The second cycle still moves the cold state, by far less than the first.
  assert.ok(r.memory.lastCycleKn > 0.1 && r.memory.lastCycleKn < 0.2 * cold.differenceKn);
  // The first hot state is not the independent operating endpoint.
  assert.ok(r.comparison.firstHotToSheetOpe[0].differenceKn > r.refinement.atHotKn);
});

test("N30 and N48 lift and reseat while N10 stays open", async () => {
  const r = await study;
  const list = (cycle) => r.events.filter((e) => e.cycle === cycle).map((e) => e.leg + " N" + e.node + " " + e.event);
  assert.deepEqual(list(1), ["heating N30 lift", "heating N48 lift", "cooling N48 reseat", "cooling N30 reseat"]);
  assert.deepEqual(list(2), ["heating N30 lift", "cooling N30 reseat"]);
  assert.ok(r.steps.every((s) => row(s, 10).state === "open"));
});

test("without friction the same path returns to the installed state", () => {
  const { network } = normalizeBundle(stationNetwork());
  const net = toWasmNetwork(network);
  for (const n of net.nodes) if ("friction" in n.support) n.support.friction = 0;
  const request = { command: "reviewLoadPath", network: net, conditionId: "OPE1", stepsPerLeg: 2, cycles: 1 };
  const r = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  assert.equal(r.status, "ok", r.message);
  assert.ok(r.data.steps[2].maxShiftM > 1e-3);
  assert.ok(r.data.steps[4].maxShiftM < 1e-9);
});

test("the CLI writes the JSON record and bad inputs are refused", async () => {
  const { stdout } = await cli;
  const r = JSON.parse(stdout);
  assert.equal(r.schema, THERMAL_PATH_SCHEMA);
  assert.equal(r.path.stepsPerLeg, 4);
  for (const bad of [{ stepsPerLeg: 5 }, { stepsPerLeg: 34 }, { stepsPerLeg: 2 }, { cycles: 1 }, { cycles: 5 }, { stepsPerLeg: NaN }])
    await assert.rejects(thermalPath(bad), /Thermal path/);
});

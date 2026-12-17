// Run the same standalone stress request as the CLI, using the browser's actual engine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import init, { execute_command_json } from "../src/wasm/piping_wasm.js";

test("pressure alone cannot create excess sustained friction or a displacement range", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = readFileSync(new URL("../../docs/examples/pressure-contact.json", import.meta.url), "utf8");
  const { status, error, data } = JSON.parse(execute_command_json(request));
  assert.equal(status, "ok", error);
  assert.equal(data.converged, true);
  assert.equal(data.passed, false);
  const tip = id => data.conditionReactions.find(c => c.conditionId === id).reactions.find(r => r.nodeId === 2);
  const seated = tip("HIGH");
  assert.ok(Math.abs(seated.susForceKn[0] + 0.3 * seated.susForceKn[2]) < 1e-7);
  assert.ok(Math.abs(seated.susForceKn[0] - seated.opeForceKn[0]) < 1e-7);
  assert.equal(tip("LIFT").opeForceKn[2], 0);
  const pair = (a, b) => data.conditionRanges.find(r => r.fromCondition === a && r.toCondition === b);
  assert.equal(pair("LOW", "HIGH").verified, false);
  assert.ok(Math.abs(pair("LOW", "HIGH").edges[0].seMpa) < 1e-7);
  assert.equal(pair("HIGH", "LIFT").verified, true);
  assert.ok(Math.abs(pair("HIGH", "LIFT").edges[0].seMpa - 61.90668926) < 1e-7);
});

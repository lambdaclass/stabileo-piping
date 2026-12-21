import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { checkTeeStudy, crossing } from "../src/tee-study.ts";
import { restrainedTee } from "../../experimental/code-trace/restrained-tee-reference.mjs";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const net = restrainedTee(80, "up", 0, "vertical", "pin");
function run(network) {
  return JSON.parse(
    execute_command_json(
      JSON.stringify({
        command: "reviewTeeDirection",
        network,
        conditionId: "PUSH",
        options: { corrosionAllowanceM: 0.001 },
      }),
    ),
  );
}
test("An inclined tee redistributes loads across three legs without creating a verdict", () => {
  const r = run(net);
  assert.equal(r.status, "ok", r.message);
  const rows = checkTeeStudy(r.data, "PUSH", 1);
  assert.deepEqual(
    rows.filter(crossing).map((e) => e.edgeId),
    [8],
  );
  assert.ok(Math.abs(rows[0].base.seRatio - 0.995934788) < 1e-8);
  assert.ok(Math.abs(rows[0].directional.seRatio - 1.00354345) < 1e-8);
  assert.deepEqual(
    r.data.joints.map((j) => j.nodeId),
    [11],
  );
  assert.deepEqual(r.data.reactions.map((r) => r.nodeId).sort(), [33, 44]);
  assert.ok(!("passed" in r.data));
  assert.throws(() => checkTeeStudy(r.data, "UNRELATED", 1));
  assert.throws(() => checkTeeStudy(r.data, "PUSH", 0));
  for (const alter of [
    (s) => s.edges.push(s.edges[0]),
    (s) => (s.joints = []),
    (s) => (s.edges[1].base.saMpa = 0),
    (s) => (s.edges[1].directional.seRatio = null),
    (s) => s.reactions[1].base.opeForceKn.splice(0, 1),
    (s) => (s.reactions[0].directional.nodeId = 44 + 33),
    (s) => (s.susResidualKnm = 1e-4),
  ]) {
    const bad = structuredClone(r.data);
    alter(bad);
    assert.throws(() => checkTeeStudy(bad, "PUSH", 1), /Incomplete/);
  }
});
test("No proxy result for nonlinear restraints or an aligned control", () => {
  const withRest = structuredClone(net);
  withRest.nodes.find((n) => n.id === 44).support = { kind: "rest", friction: 0 };
  for (const model of [withRest, restrainedTee(80, "flat", 0, "vertical", "pin")]) {
    const r = run(model);
    assert.equal(r.status, "error");
    assert.ok(!r.data);
  }
});

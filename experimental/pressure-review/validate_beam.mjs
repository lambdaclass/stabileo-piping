// Capture only simultaneous, unrounded seat readings from the built web engine.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
import { initSync, execute_command_json } from "../../web/src/wasm/piping_wasm.js";

const file = (relative) => readFileSync(new URL(relative, import.meta.url));
initSync({ module: file("../../web/src/wasm/piping_wasm_bg.wasm") });
// Prevent edits to the example from silently breaking equivalence to the meshes.
const source = file("../../docs/examples/pressure-bend.json");
assert.equal(
  createHash("sha256").update(source).digest("hex"),
  "0a56b535833de23aaf3767f2602c3fb47cf03c997e1f48e020ba92698533793d",
);
for (const radius of [0.2286, 0.18, 0.31, "mixed", "three"]) {
  const input = radius==="three" ? file("../../docs/examples/pressure-three-rests.json") : source;
  if (radius==="three") assert.equal(createHash("sha256").update(input).digest("hex"),
    "129d902e8de1b9b7a43388beddeae8f5aeaf4575784a45550fefb35090f4a90b");
  const { network } = JSON.parse(input);
  const bends = network.edges.filter((e) => e.kind.bend_radius_m != null);
  assert.deepEqual(
    bends.map((e) => e.to),
    [3, 4],
  );
  const mixed = radius === "mixed";
  if (mixed) {
    bends[0].kind.bend_radius_m = 0.19;
    bends[1].kind.bend_radius_m = 0.275;
    network.nodes.find(n => n.id === 2).support.friction = 0.18;
    network.nodes.find(n => n.id === 5).support.friction = 0.42;
  } else if (typeof radius === "number") for (const e of bends) e.kind.bend_radius_m = radius;
  const row = { radius_m: radius };
  for (const n of [16, 32]) {
    const request = {
      command: "reviewPressureCycle",
      network,
      fromCondition: mixed ? "HIGH" : "LOW",
      toCondition: mixed ? "LOW" : "HIGH",
      wallContact: true,
      stepsPerLeg: n,
      cycles: 2,
    };
    if (radius === 0.2286)
      request.bendOpenings = bends.map((e) => ({
        nodeId: e.to,
        microRadPerMpa: 46.677356,
      }));
    const reply = JSON.parse(execute_command_json(JSON.stringify(request)));
    assert.equal(reply.status, "ok", reply.message);
    const seats = (data) => {
      assert.ok(!("verified" in data) && !("passed" in data));
      assert.equal(data.steps.length, 4 * n + 1);
      return data.steps.map(({ pressurePa, contacts }) => ({ pressurePa, contacts }));
    };
    const study = reply.data.wallContactStudy;
    assert.equal(study.harmonicOrder, 6);
    const trial = { base: seats(reply.data), wall: seats(study), adaptive: seats(study.adaptive), solves: study.adaptive.solves, elements: study.elements, refinement:study.refinement, warnings: reply.data.warnings };
    if (request.bendOpenings) trial.rotation = seats(reply.data.bendOpeningStudy);
    row[n] = trial;
  }
  writeFileSync(join(process.argv[2], "beam-" + radius + ".json"), JSON.stringify(row));
}

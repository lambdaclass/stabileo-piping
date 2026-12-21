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
  for (const target of ["HIGH", "LIFT"]) {
    assert.deepEqual(pair("LOW", target).edges[0].pressureChange, {fromPa: 10000, toPa: 1000000});
  }
  assert.equal(pair("HIGH", "LIFT").edges[0].pressureChange, undefined);
  assert.ok(Math.abs(pair("LOW", "HIGH").edges[0].seMpa) < 1e-7);
  assert.equal(pair("HIGH", "LIFT").verified, true);
  assert.ok(Math.abs(pair("HIGH", "LIFT").edges[0].seMpa - 61.90668926) < 1e-7);
});

test("operating stick cannot certify a stress bound when held sustained friction slides", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = JSON.parse(readFileSync(new URL("../../docs/examples/pressure-contact.json", import.meta.url), "utf8"));
  request.network.conditions = request.network.conditions.filter(c => c.id === "HIGH");
  // An operating-only force almost cancels the restrained pressure thrust.
  request.network.stressData.cases = { HIGH: { loads: { 2: [-7.45, 0, 0, 0, 0, 0] } } };
  const { status, error, data } = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(status, "ok", error);
  const tip = data.reactions.find(r => r.nodeId === 2);
  assert.ok(Math.abs(tip.opeForceKn[0]) < 0.01);
  assert.ok(Math.abs(tip.susForceKn[0] + 0.3 * tip.susForceKn[2]) < 1e-7);
  assert.equal(data.converged, true);
  assert.equal(data.certificate.linearCertified, true);
  assert.ok(data.certificate.maxRatioUpperBound == null);
  assert.match(data.certificate.note, /sliding friction/);
});

test("support sheet counts operating friction once, with zero horizontal dead load", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = JSON.parse(readFileSync(new URL("../../docs/examples/pressure-contact.json", import.meta.url), "utf8"));
  request.command = "supportLoadSheet";
  for (const conditionIndex of [0, 1]) {
    const { status, error, data } = JSON.parse(execute_command_json(JSON.stringify({ ...request, conditionIndex })));
    assert.equal(status, "ok", error);
    assert.equal(data.converged, true);
    const tip = data.supports.find(r => r.nodeId === 2);
    const fx = id => tip.loads[data.cases.findIndex(c => c.id === id)][0];
    assert.ok(Math.abs(fx("Do")) < 1e-7);
    assert.ok(fx("Ff") > 0.04);
    assert.ok(Math.abs(fx("Ff") - fx("OPE")) < 1e-7);
    assert.ok(data.supports.every(r => r.closureResidual < 1e-7));
  }
});

test("pressure-stiffened elbow keeps the displacement component separate from pressure review", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = JSON.parse(readFileSync(new URL("../../docs/examples/pressure-elbow.json", import.meta.url), "utf8"));
  for (const enableBourdon of [true, false]) {
    request.options.enableBourdon = enableBourdon;
    const { status, error, data } = JSON.parse(execute_command_json(JSON.stringify(request)));
    assert.equal(status, "ok", error);
    assert.equal(data.converged, true);
    assert.equal(data.passed, false);
    assert.equal(data.conditionRanges.length, 6);
    for (const pair of data.conditionRanges) {
      const pressure = id => request.network.conditions.find(c => c.id === id).pressurePa;
      assert.equal(pair.verified, pressure(pair.fromCondition) === pressure(pair.toCondition));
    }
    // Eight-chord virtual-work reference in pressure_elbow.rs.
    const hot = data.conditionRanges.find(r => r.fromCondition === "HOT_LOW" && r.toCondition === "HOT_HIGH");
    assert.ok(Math.abs(hot.edges.find(e => e.edgeId === 1).seMpa - 0.28155746) < 1e-7);
    const high = data.conditionReactions.find(c => c.conditionId === "HOT_HIGH").reactions.find(r => r.nodeId === 3);
    assert.ok(Math.abs(high.susForceKn[0] - (enableBourdon ? -0.02791562 : 0)) < 1e-7);
  }
});

test("moving guide changes contact face without clearing pressure review", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = readFileSync(new URL("../../docs/examples/pressure-guide.json", import.meta.url), "utf8");
  const { status, error, data } = JSON.parse(execute_command_json(request));
  assert.equal(status, "ok", error);
  assert.equal(data.usedNonlinearContact, true);
  assert.equal(data.converged, true);
  assert.equal(data.passed, false);
  // Signed reactions on the pipe from the two-sided compatibility calculation in pressure_elbow.rs.
  for (const [id, sus, ope] of [
    ["COLD_LOW", 0, 0.22168910],
    ["COLD_HIGH", -0.01106848, 0.20226210],
    ["HOT_LOW", 0, 0],
    ["HOT_HIGH", -0.01106848, -0.00657731],
  ]) {
    const tip = data.conditionReactions.find(c => c.conditionId === id).reactions.find(r => r.nodeId === 3);
    assert.ok(Math.abs(tip.susForceKn[0] - sus) < 1e-7, id + " SUS");
    assert.ok(Math.abs(tip.opeForceKn[0] - ope) < 1e-7, id + " OPE");
  }
  const { conditions } = JSON.parse(request).network;
  const pressure = id => conditions.find(c => c.id === id).pressurePa;
  assert.equal(data.conditionRanges.length, 6);
  for (const pair of data.conditionRanges) {
    assert.equal(pair.verified, pressure(pair.fromCondition) === pressure(pair.toCondition));
  }
});

test("a friction guide at the stick/slide boundary survives the return leg", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const request = readFileSync(new URL("../../docs/examples/guide-friction-boundary.json", import.meta.url), "utf8");
  const reply = JSON.parse(execute_command_json(request));
  assert.equal(reply.status, "ok", reply.message);
  const { steps } = reply.data;
  assert.equal(steps.length, 17);
  // Independent planar contact enumeration, layout 403. The two tangents
  // describe the same traction at the boundary, so check forces and travel.
  const guide = steps[12].contacts.find(c => c.nodeId === 4 && c.normal[0] === 1);
  assert.ok(Math.abs(guide.normalKn - 0.8408674680116) < 1e-8);
  assert.ok(Math.abs(guide.frictionKn[2] - 0.4204337340058) < 1e-8);
  assert.ok(Math.abs(guide.relativeM[2] + 0.0104438334178) < 1e-10);
  for (const step of steps) for (const c of step.contacts) {
    assert.ok(Math.hypot(...c.frictionKn) <= c.limitKn + 1e-8);
  }
});

test("the static solve cannot pass a guide carrying more than its friction limit", async () => {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const { network } = JSON.parse(readFileSync(new URL("../../docs/examples/guide-friction-boundary.json", import.meta.url), "utf8"));
  network.conditions = network.conditions.filter(c => c.id === "HIGH");
  const [, rest, corner, lower, upper] = network.nodes;
  rest.position = [5, 0, 0];
  corner.position = [6, 0, 0];
  corner.externalLoadKn[2] = 3.2;
  lower.position = [6, 0, 3];
  upper.position = [6, 0, 4.5];
  lower.support.clearance_m = upper.support.clearance_m = 0.0005;
  upper.support.friction = 0.3;
  lower.imposedDisplacementM = [0.0005, 0, 0.008];
  upper.imposedDisplacementM = [-0.001, 0, 0.008];
  const response = JSON.parse(execute_command_json(JSON.stringify({command: "solveStress", network, options: {enableBourdon: true}})));
  assert.equal(response.status, "ok", response.message);
  assert.equal(response.data.converged, true);
  const [fx, fy, fz] = response.data.reactions.find(r => r.nodeId === lower.id).opeForceKn;
  assert.ok(Math.abs(Math.abs(fx) - 2.04754) < 1e-4);
  assert.ok(Math.hypot(fy, fz) <= lower.support.friction * Math.abs(fx) + 1e-6);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initSync,
  execute_command_json,
  load_example_bundle_json,
  evaluate_network_json,
  structural_preview_json,
} from "../src/wasm/piping_wasm.js";
import { normalizeBundle, DEFAULT_CONSTRAINTS } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import {
  patterns,
  rank,
  route,
  readings,
  inspectPump,
  connections,
  installedAllowance,
  zeroFriction,
} from "../src/pump-routing.ts";
import { parseCatalog } from "../src/catalog.ts";
import { relocationClearance } from "../src/relocation-clearance.ts";
import { Matrix4, Vector3 } from "three";
import { StructuralLayer } from "../src/structure.ts";
import { routeRack } from "../src/bypass-rack.ts";
import { envelope } from "../src/envelopes.ts";
import { makeFrame } from "../src/viewer-parts.ts";
import { accessContext } from "../src/equipment-access.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const raw = (name) => readFileSync(new URL("../../docs/examples/" + name, import.meta.url), "utf8");
const base = normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data);
const search = { pumps: [4, 6], travel: [2, 0, 0], minInletDn: 6, minStraightM: 0.15, elbowUsd: 180 };
const solve = (network) => {
  const reply = JSON.parse(
    evaluate_network_json(
      JSON.stringify(toWasmNetwork(network)),
      JSON.stringify({
        ...DEFAULT_CONSTRAINTS,
        hydraulicOptions: { useFluidProperties: false, includeLossDetails: true },
      }),
    ),
  );
  assert.ok(reply.data, reply.message);
  return normalizeBundle(reply.data);
};
const plan = { offset: [2, 0, 0], angle: 90, inletFraction: 0.6, outletFraction: 0.5 };

test("a lower Annex F ratio still requires purchaser approval in JSON, Markdown and HTML", () => {
  const r = route(base.network, search, plan);
  const response = JSON.parse(
    execute_command_json(
      JSON.stringify({
        command: "generateReport",
        network: toWasmNetwork(r.network),
        constraints: DEFAULT_CONSTRAINTS,
      }),
    ),
  ).data;
  for (const check of response.evaluation.stress.pumpChecks) {
    const [hot, cold] = check.cases;
    assert.equal(cold.operating, false);
    assert.equal(hot.operating, true);
    assert.ok(cold.table5 < 1 && hot.table5 > 1 && hot.annexF < cold.table5);
    assert.equal(check.basis, "annexF");
    assert.equal(check.requiresPurchaserApproval, true);
    assert.equal(check.ratio, hot.annexF);
  }
  for (const text of [response.markdown, response.html]) {
    assert.match(text, /PURCHASER APPROVAL REQUIRED/);
    assert.match(text, /Pump cases/);
    assert.match(text, /API 610 Annex F requires purchaser approval/);
    assert.match(text, /Within Table 5/);
  }
  assert.equal(solve(r.network).evaluation.stress.pumpChecks[0].cases.length, 2);
});

test("standard offsets account for elbow trims, hydraulic losses and original K once", () => {
  const before = structuredClone(base.network);
  assert.equal(patterns(search).length, 54);
  const r = route(base.network, search, plan);
  assert.deepEqual(base.network, before);
  assert.equal(r.elbows, 8);
  assert.ok(r.legs.every((l) => l.angle === 90));
  assert.equal(r.legs[2].straightM, 1.275);
  assert.ok(Math.abs(r.legs[5].straightM - 0.6225) < 1e-12);
  const edges = r.routes[0].ids.map((i) => r.network.edges.find((e) => e.id === i));
  assert.deepEqual(
    edges.map((e) => e.kind.minorLossK ?? 0),
    [0.4, 0, 0],
  );
  assert.deepEqual(
    edges.flatMap((e) => e.hydraulicData?.fittings ?? []),
    Array(2).fill({ kind: "elbow90", radiusRatio: 1.5 }),
  );
  const hyd = solve(r.network).evaluation.hydraulics.edges;
  assert.ok(hyd.find((e) => e.edgeId === 3).minorLossK > 0.4);
  assert.ok(hyd.find((e) => e.edgeId === 18).minorLossK > 0);
  const diagonal = route(base.network, search, { ...plan, offset: [1, 0, 0], angle: 45, inletFraction: 0.7 });
  assert.ok(diagonal.legs.every((l) => Math.abs(l.angle - 45) < 1e-9));
  assert.ok(
    diagonal.network.edges.flatMap((e) => e.hydraulicData?.fittings ?? []).every((f) => f.kind === "elbow45"),
  );
  assert.throws(() => route(base.network, { ...search, minInletDn: 9 }, plan), /Suction/);
  assert.throws(() => route(base.network, { ...search, minStraightM: 0.65 }, plan), /spool/);
  assert.throws(() => patterns({ ...search, pumps: [4, 4] }), /distinct/);
  assert.throws(() => route(r.network, search, plan), /fittings/);
});

test("twin pump station checks branch valves, explicit pump centres and clearance on both routes", () => {
  const net = normalizeBundle(JSON.parse(raw("twin-pump-station.json"))).network;
  const cat = parseCatalog(raw("twin-pump-station.catalog.json"), net);
  for (const id of search.pumps) {
    const review = inspectPump(net, id, cat);
    assert.deepEqual(review.incoming, ["gate"]);
    assert.deepEqual(review.outgoing, ["check", "gate"]);
  }
  assert.deepEqual(inspectPump(base.network, 4).outgoing, []);
  assert.ok(solve(net).evaluation.stress.maxSeRatio > 1.16);
  const r = route(net, search, { ...plan, inletFraction: 0.7 }, cat);
  assert.deepEqual(r.network.stressData.pumps[4].centerM, [5.5, -2.5, 1]);
  const paths = connections(net, search.pumps).map((ids) =>
    r.routes.filter((r) => ids.includes(r.source)).flatMap((r) => r.ids),
  );
  const m = readings(solve(r.network), search.pumps, 8 * 180, paths);
  assert.ok(Math.abs(m.expansion - 0.233934) < 1e-5);
  assert.ok(Math.abs(m.nozzle - 1.5586) < 1e-4);
  assert.equal(m.decision, "Purchaser approval required");
  assert.equal(m.cases.length, 8);
  assert.ok(m.npsh > 0 && m.loss > 0.17);
  assert.deepEqual(relocationClearance(r, plan.offset, []).hits, []);
  const rack = { boxes: [{ id: "test", min: [5.4, 1.9, 0.9], max: [5.6, 2, 1.1] }] };
  assert.ok(relocationClearance(r, plan.offset, [], rack).hits.length > 0);
});

test("ranking respects screening status, scale, floating point ties and missing evidence", () => {
  const row = (cost, nozzle, loss, decision = "Table 5") => ({
    pattern: plan,
    metrics: { verdict: "pass", cost, nozzle, expansion: 0.2, loss, decision },
  });
  const a = row(100, 0.9, 0.2),
    b = row(130, 0.5, 0.3),
    c = row(75, 1.2, 0.1, "Purchaser approval required");
  assert.equal(rank([a, b, c], "cost")[0], a);
  assert.equal(rank([a, b, c], "nozzle")[0], b);
  assert.equal(rank([a, b, c], "balanced")[0], a);
  assert.equal(rank([a, row(100, 0.9, 0.2 - 1e-16)], "loss")[0], a);
  const missing = structuredClone(base);
  delete missing.evaluation.stress.pumpChecks;
  const result = readings(missing, search.pumps, 0, connections(base.network, search.pumps));
  assert.equal(result.nozzle, undefined);
  assert.equal(result.decision, "Not evaluated");
  assert.equal(result.dutyNeedsReview, true);
});

const stationExample = (suffix) => normalizeBundle(JSON.parse(raw("twin-pump-station" + suffix + ".json"))).network;

test("supported suction offsets meet Table 5 on both pumps including the zero-friction repeat", () => {
  const original = stationExample("");
  const net = stationExample("-table5");
  const trial = route(original, { ...search, travel: [-3, 0, 0] }, {
    offset: [-3, 0, 0], angle: 90, inletFraction: 1.2 / 1.7, outletFraction: 0.4 / 2.2,
  });
  // Same geometry without the two rests. Neither relocation alone nor Annex F is the target.
  const unsupported = solve(trial.network).evaluation;
  assert.ok(unsupported.stress.pumpChecks.some((p) => p.cases.some((c) => c.table5 > 1)));
  assert.ok(unsupported.longSpanEdges.length > 0);
  const expected = trial.network;
  expected.name = net.name;
  for (const node of expected.nodes) node.position = node.position.map((v) => Number(v.toFixed(6)));
  for (const [run, rest, y] of [[32, 40, -1.3], [36, 41, 1.3]]) {
    const edge = expected.edges.find((e) => e.id === run);
    expected.nodes.push({
      id: rest, position: [2.5, y, 1], support: { kind: "rest", friction: 0.3 },
      hydraulic: { kind: "junction", demandM3S: 0 },
    });
    // The original elbow and its K belong only to the downstream half.
    expected.edges.push({ ...structuredClone(edge), id: rest, from: rest });
    edge.to = rest;
    delete edge.kind.bendRadiusM;
    delete edge.hydraulicData;
  }
  const wire = (n) => JSON.parse(JSON.stringify(toWasmNetwork(n)));
  assert.deepEqual(JSON.parse(raw("twin-pump-station-table5.json")).network, wire(expected));
  const bundle = solve(net);
  const values = readings(bundle, search.pumps, 8 * 180, [[3, 32, 40, 33, 7, 34, 35], [5, 36, 41, 37, 9, 38, 39]]);
  assert.deepEqual(values.reasons, []);
  assert.equal(values.decision, "Table 5");
  assert.deepEqual(values.spans, []);
  assert.ok(values.flows.every((f) => Math.abs(f - 0.022) < 1e-8));
  assert.ok(values.npsh > 34 && Math.abs(values.loss - 0.18747) < 1e-4);
  assert.ok(Math.abs(values.expansion - 0.25292) < 1e-4);
  for (const id of [40, 41]) {
    const reaction = bundle.evaluation.stress.reactions.find((r) => r.nodeId === id);
    assert.ok(reaction.opeForceKn[2] > 0 && reaction.susForceKn[2] > 0);
  }
  const repeat = JSON.parse(execute_command_json(JSON.stringify({
    command: "solveStress", network: wire(net), options: { frictionEnvelope: true },
  })));
  assert.ok(repeat.data?.frictionEnveloped, repeat.message);
  for (const [stress, flags, targets] of [
    [bundle.evaluation.stress, [false], [0.90432, 0.79229]],
    [repeat.data, [false, true], [0.90439, 0.89615]],
  ]) {
    assert.ok(stress.converged && stress.maxRatio < 1);
    for (const [i, id] of search.pumps.entries()) {
      const pump = stress.pumpChecks.find((p) => p.edgeId === id);
      assert.equal(pump.cases.length, 4 * flags.length);
      for (const flag of flags) for (const operating of [true, false]) for (const basis of ["installed", "held"]) {
        const c = pump.cases.find((row) => row.conditionId === "OPE1" && row.operating === operating &&
          row.supportBasis === basis && row.frictionlessRepeat === flag);
        assert.equal(c.basis, "table5");
        assert.ok(c.passed && !c.requiresPurchaserApproval && Number.isFinite(c.table5) && c.table5 <= 1);
      }
      const peak = Math.max(...pump.cases.map((c) => c.table5));
      assert.ok(Math.abs(peak - targets[i]) < 1e-4);
      assert.equal(pump.nozzles.length, 2);
      const components = pump.nozzles.flatMap((n) =>
        ["fx", "fy", "fz", "mx", "my", "mz"].map((k) => Math.abs(n.applied[k]) / n.table[k]));
      assert.ok(Math.abs(Math.max(...components) - peak) < 1e-8);
    }
  }
});

test("supported station adds no proximity flags and leaves both outward motor paths clear", () => {
  const frame = JSON.parse(structural_preview_json(raw("twin-pump-station.frame.txt")));
  const layer = new StructuralLayer(frame.data);
  layer.updateMatrixWorld(true);
  const rack = routeRack(layer, "Station");
  assert.equal(rack.boxes.length, 91);
  assert.equal(rack.omitted, 0);

  function inspect(network) {
    const catalog = parseCatalog(raw("twin-pump-station.catalog.json"), network);
    const point = (id) => new Vector3(...network.nodes.find((n) => n.id === id).position);
    const volumes = catalog.envelopes.map((spec) => {
      if (spec.anchor === "node") return envelope(spec, new Matrix4().setPosition(point(spec.id)));
      const e = network.edges.find((e) => e.id === spec.id);
      return envelope(spec, makeFrame(point(e.from).lerp(point(e.to), 0.5), point(e.to).sub(point(e.from))));
    });
    const result = {
      network, affected: network.edges,
      contacts: new Set(network.nodes.map((n) => n.id)),
      ports: new Set([4, 5, 6, 7]),
    };
    const scan = relocationClearance(result, [0, 0, 0], volumes, rack);
    assert.ok(!scan.warnings.some((s) => s.startsWith("Incomplete clearance")));
    return { volumes, hits: scan.hits.sort() };
  }

  const net = stationExample("-table5");
  const { hits, volumes } = inspect(net);
  const baseline = inspect(stationExample("")).hits;
  assert.equal(baseline.length, 17);
  assert.deepEqual(hits, baseline);
  for (const [id, direction] of [[4, "-Y"], [6, "+Y"]]) {
    const ctx = accessContext(net, id, volumes, rack);
    const removal = ctx.inspect({ part: "motor", direction, start: 0, width: 0, height: 0, padding: 0.05, depth: 1.4 });
    assert.deepEqual(removal.hits, []);
  }
});

test("rest stations are measured from the header even on reversed suction pipes", () => {
  const joint = { ...search, travel: [-3, 0, 0], rests: { friction: 0.3, extraUsd: 35 } };
  const trial = {
    ...plan,
    offset: joint.travel,
    inletFraction: 0.7,
    outletFraction: 0.2,
    restFraction: 1 / 3,
  };
  assert.equal(patterns(joint).length, 288);
  assert.throws(() => patterns({ ...joint, rests: { friction: -0.1, extraUsd: 0 } }), /nonnegative/);
  const net = normalizeBundle(JSON.parse(raw("twin-pump-station.json"))).network;
  const initial = structuredClone(net);
  const r = route(net, joint, trial);
  assert.deepEqual(net, initial);
  assert.equal(r.rests.length, 2);
  assert.equal(r.elbows, 8);
  assert.equal(installedAllowance(joint, r.elbows, r.rests.length), 1510);
  assert.equal(r.legs.length, 14);
  const copy = zeroFriction(r.network);
  for (const rest of r.rests) {
    assert.equal(r.network.nodes.find((n) => n.id === rest.node).support.friction, 0.3);
    assert.equal(copy.nodes.find((n) => n.id === rest.node).support.friction, 0);
    assert.ok(Math.abs(rest.position[0] - 2.5) < 1e-9);
    assert.ok(Math.abs(Math.abs(rest.position[1]) - 1.31) < 1e-9);
  }
  const inlet = net.edges.find((e) => e.id === 3);
  [inlet.from, inlet.to] = [inlet.to, inlet.from];
  const reversed = route(net, joint, trial);
  assert.ok(Math.abs(reversed.rests[0].position[0] - r.rests[0].position[0]) < 1e-9);
  for (const proposal of [r, reversed]) {
    const chain = proposal.routes
      .find((x) => x.source === 3)
      .ids.map((id) => proposal.network.edges.find((e) => e.id === id));
    assert.equal(chain.length, 4);
    assert.equal(chain.flatMap((e) => e.hydraulicData?.fittings ?? []).length, 2);
    assert.equal(chain.filter((e) => e.kind.bendRadiusM).length, 2);
    assert.equal(
      chain.reduce((k, e) => k + (e.kind.minorLossK ?? 0), 0),
      inlet.kind.minorLossK ?? 0,
    );
  }
  assert.throws(() => route(net, joint, { ...trial, restFraction: 0.01 }), /elbow|spool/);
});

test("a cheap layout needing purchaser approval without friction ranks behind Table 5", () => {
  const metrics = { verdict: "pass", cost: 500, nozzle: 0.8, expansion: 0.2, loss: 0.2, decision: "Table 5" };
  const safer = { pattern: plan, metrics, frictionless: metrics };
  const cheap = {
    pattern: plan,
    metrics: { ...metrics, cost: 10 },
    frictionless: { ...metrics, nozzle: 1.2, decision: "Purchaser approval required" },
  };
  assert.equal(rank([cheap, safer], "cost")[0], safer);
});

test("a failed pump keeps conditional checks in the detail without an approval banner", () => {
  const reply = JSON.parse(execute_command_json(JSON.stringify({
    command: "generateReport", network: toWasmNetwork(stationExample("")), constraints: DEFAULT_CONSTRAINTS,
  })));
  assert.ok(reply.data, reply.message);
  const { evaluation, markdown, html } = reply.data;
  assert.ok(evaluation.stress.pumpChecks.some(p => p.passed === false && p.cases.some(c => c.requiresPurchaserApproval)));
  for (const text of [markdown, html]) {
    assert.match(text, /Purchaser approval required/);
    assert.doesNotMatch(text, /API 610 Annex F requires purchaser approval/);
  }
});

test("a remote ignored radius holds both pumps and their friction repeats", () => {
  const net = stationExample("-table5");
  const paths = [[3, 32, 40, 33, 7, 34, 35], [5, 36, 41, 37, 9, 38, 39]];
  const read = bundle => readings(bundle, search.pumps, 0, paths);
  const clear = read(solve(net));
  net.edges.find(e => e.id === 14).kind.bendRadiusM = 0.24;
  for (const trial of [net, zeroFriction(net)]) {
    const bundle = solve(trial);
    const stress = bundle.evaluation.stress;
    assert.deepEqual(stress.ignoredBendNodes, [14]);
    assert.ok(stress.pumpChecks.every(p => p.cases.every(c => c.passed)));
    const held = read(bundle);
    assert.equal(held.verdict, "incomplete");
    assert.equal(held.decision, "Incomplete");
    assert.equal(held.dutyNeedsReview, true);
    assert.deepEqual(held.ignoredBendNodes, [14]);
    assert.ok(held.reasons.some(n => /ignored bend radii at N14/i.test(n)));
    assert.equal(held.cases.length, 8);
    assert.ok(held.cases.every(c => c.geometryHeld && c.passed === null));
    assert.equal(held.nozzle, Math.max(...stress.pumpChecks.flatMap(p => p.cases.map(c => c.table5))));
    assert.ok(stress.pumpChecks.every(p => p.cases.every(c => c.passed)));
    const good = { pattern: plan, metrics: clear };
    const cheap = { pattern: plan, metrics: clear, frictionless: { ...held, cost: 0 } };
    assert.equal(rank([cheap, good], "cost")[0], good);
  }
});

test("the original station keeps API 610 failures and purchaser conditions with the geometry hold", () => {
  const net = stationExample("");
  net.edges.find(e => e.id === 14).kind.bendRadiusM = 0.24;
  const bundle = solve(net);
  const read = () => readings(bundle, search.pumps, 0, connections(net, search.pumps));
  const over = read();
  assert.deepEqual(over.ignoredBendNodes, [14]);
  assert.equal(over.verdict, "fail");
  assert.equal(over.decision, "Fail");
  assert.ok(over.nozzle > 1);
  assert.ok(over.cases.some(c => c.passed === false));
  assert.ok(over.cases.some(c => c.requiresPurchaserApproval && c.geometryHeld));
  assert.ok(over.cases.every(c => c.passed !== true));
  delete bundle.evaluation.stress.pumpChecks[0].cases;
  const partial = read();
  assert.equal(partial.decision, "Fail");
  assert.equal(partial.nozzle, undefined);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, structural_preview_json, evaluate_network_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle, DEFAULT_CONSTRAINTS } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { beamPatterns, patterns, route, zeroFriction } from "../src/pump-routing.ts";
import { solvePortal } from "../src/pump-portal.ts";
import { seatFeedback } from "../src/pump-seat-feedback.ts";
import { bearingLayouts, seatLoads } from "../src/pump-rack.ts";
import { StructuralLayer } from "../src/structure.ts";
import { routeRack } from "../src/bypass-rack.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const raw = (name) => readFileSync(new URL("../../docs/examples/" + name, import.meta.url), "utf8");
const net = normalizeBundle(JSON.parse(raw("twin-pump-station.json"))).network;
function placed(file, dx = 0, dz = 0) {
  const layer = new StructuralLayer(JSON.parse(structural_preview_json(raw(file))).data);
  layer.position.set(dx, 0, dz);
  layer.updateMatrixWorld(true);
  return routeRack(layer, "Station");
}
const low = placed("pump-rack-low.frame.txt");
const s = {
  pumps: [4, 6],
  travel: [-3, 0, 0],
  minInletDn: 6,
  minStraightM: 0.15,
  elbowUsd: 180,
  rests: { friction: 0.3, extraUsd: 35, maxGapM: 0.2 },
};
const p = { angle: 90, offset: [-3, 0, 0], inletFraction: 0.7, outletFraction: 0.2 };
const pick = { ...p, members: [94, 94] };
const layouts = (rack) => beamPatterns(net, s, p, undefined, rack);
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + " differs from " + y);

test("beam search excludes unseated layouts, stale IDs, missing steel and the original high rack", () => {
  assert.equal(patterns(s).length, 72);
  assert.ok(patterns(s).every((p) => p.restFraction === undefined));
  assert.throws(() => layouts(undefined), /Show a placed rack/);
  assert.throws(() => layouts({ ...low, omitted: 1 }), /incomplete/);
  assert.throws(() => layouts(placed("twin-pump-station.frame.txt")), /No qualifying beam/);
  assert.throws(() => route(net, s, p, undefined, low), /one beam per pump/);
  assert.throws(() => route(net, s, { ...pick, restFraction: 0.5 }, undefined, low), /one beam per pump/);
  assert.throws(() => route(net, s, { ...pick, members: [94, 93] }, undefined, low), /M93/);
  assert.throws(() => route(net, { ...s, rests: undefined }, pick, undefined, low), /one beam per pump/);
  assert.throws(() => patterns({ ...s, rests: { ...s.rests, maxGapM: NaN } }), /beam gap/);
  assert.throws(() => layouts(placed("pump-rack-low.frame.txt", 0, -0.1)), /No qualifying beam/);
  assert.throws(() => layouts(placed("pump-rack-low.frame.txt", 0, 0.07)), /No qualifying beam/);
  assert.throws(() => layouts(placed("pump-rack-low.frame.txt", 0.75)), /No qualifying beam/);
});

test("placed beam and insulation determine the actual station even on reversed suction runs", () => {
  const original = structuredClone(net);
  assert.deepEqual(layouts(low), [pick]);
  const trial = route(net, s, pick, undefined, low);
  assert.deepEqual(
    trial.rests.map((r) => r.position),
    [
      [2.45, -1.31, 1],
      [2.45, 1.31, 1],
    ],
  );
  assert.deepEqual(net, original);
  const reversed = structuredClone(net);
  for (const e of reversed.edges.filter((e) => [3, 5].includes(e.id))) [e.from, e.to] = [e.to, e.from];
  assert.deepEqual(route(reversed, s, pick, undefined, low).rests, trial.rests);
  const moved = route(net, s, pick, undefined, placed("pump-rack-low.frame.txt", 0.25, 0.02));
  for (const r of moved.rests) {
    close(r.position[0], 2.7);
    close(r.bearing.topM, 0.78);
    close(r.bearing.gapM, 1 - 0.78 - 0.1683 / 2 - 0.05);
    close(r.bearing.fraction, 0.8 / 3);
  }
});

test("intervening steel or a short beam excludes the whole paired layout", () => {
  const part = structuredClone(low);
  part.beams.find((b) => b.id === 94).b[1] = 1.4;
  assert.throws(() => layouts(part), /No qualifying beam/);
  const blocked = structuredClone(low);
  blocked.boxes.push({ id: "rack-95", min: [2.4, 1.2, 0.77], max: [2.5, 1.4, 0.8] });
  assert.throws(() => layouts(blocked), /No qualifying beam/);
});

test("multiple beams permit mixed layouts and the sample is bounded", () => {
  const pool = (n) => Array.from({ length: n }, (_, member) => ({ member }));
  assert.deepEqual(bearingLayouts([pool(2), pool(2)]), [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]);
  const choices = bearingLayouts([pool(20), pool(20), pool(20)]);
  assert.equal(choices.length, 8);
  assert.equal(new Set(choices.map((c) => c.join("-"))).size, 8);
  assert.deepEqual(choices.at(-1), [19, 19, 19]);
  assert.throws(() => bearingLayouts([pool(2), []]), /No qualifying beam/);
});

test("simultaneous pipe loads negate the support reactions of each condition and reject missing records", () => {
  const trial = route(net, s, pick, undefined, low);
  trial.network.conditions.push({ ...trial.network.conditions[0], id: "COLD", temperatureC: 40 });
  const raw = JSON.parse(
    evaluate_network_json(JSON.stringify(toWasmNetwork(trial.network)), JSON.stringify(DEFAULT_CONSTRAINTS)),
  ).data;
  const b = normalizeBundle(raw);
  const sets = b.evaluation.stress.conditionReactions;
  const loads = seatLoads(b, trial.rests);
  assert.equal(loads.length, 4);
  assert.notDeepEqual(loads[0].opeForceKn, loads[2].opeForceKn);
  for (const load of loads) {
    assert.equal(load.member, 94);
    const set = sets.find((c) => c.conditionId === load.conditionId);
    const r = set.reactions.find((r) => r.nodeId === load.node);
    for (const key of ["opeForceKn", "susForceKn", "susHeldForceKn"]) {
      assert.deepEqual(
        load[key],
        r[key]?.map((x) => -x),
      );
    }
  }
  const row = sets[0].reactions.find((r) => r.nodeId === 40);
  row.opeForceKn[0] = NaN;
  assert.throws(() => seatLoads(b, trial.rests), /Invalid reaction/);
  sets[0].reactions.push(row);
  assert.throws(() => seatLoads(b, trial.rests), /ambiguous beam reaction/);
  b.evaluation.stress.conditionReactions = [];
  assert.throws(() => seatLoads(b, trial.rests), /ambiguous reactions/);
});

function evaluated(network) {
  const response = JSON.parse(
    evaluate_network_json(JSON.stringify(toWasmNetwork(network)), JSON.stringify(DEFAULT_CONSTRAINTS)),
  );
  assert.equal(response.status, "ok", response.message);
  return normalizeBundle(response.data);
}
function forFeedback(frictionless = false, lift = false) {
  const { network, rests } = route(net, s, pick, undefined, low);
  if (lift) network.nodes.find((n) => n.id === 40).externalLoadKn = [0, 0, 10, 0, 0, 0];
  const bundle = evaluated(frictionless ? zeroFriction(network) : network);
  const beam = low.beams.find((b) => b.id === 94);
  const portal = solvePortal(beam, rests, seatLoads(bundle, rests), "opeForceKn");
  return { network, rests, pumps: s.pumps, portal, frictionless };
}

test("OPE portal feedback recovers reaction scaling and redistributed signed nozzle loads under sliding", () => {
  const input = forFeedback();
  const copy = structuredClone(input);
  const calls = [];
  const result = seatFeedback(input, (n) => calls.push(n));
  assert.deepEqual(input, copy);
  assert.equal(result.solves, calls.length);
  assert.equal(result.solves, result.history.length + 1);
  assert.ok(result.motionResidualM <= 1e-9 && result.forceResidualKn <= 1e-6);
  const { initial, final } = result;
  close(final.contacts[0].seatM[0], 0.000880017448);
  close(final.contacts[0].seatM[0], final.contacts[1].seatM[0]);
  assert.ok(initial.contacts[0].opeForceKn[0] > 0.5);
  assert.ok(final.contacts[0].opeForceKn[0] < 0.17);
  for (const [i, c] of final.contacts.entries()) {
    assert.equal(c.state, "loaded");
    const [fx, fy, fz] = c.opeForceKn;
    close(Math.hypot(fx, fy), -c.mu * fz);
    assert.ok(fx * (c.pipeM[0] - c.seatM[0]) + fy * (c.pipeM[1] - c.seatM[1]) > 0);
    copy.network.nodes.find((n) => n.id === c.node).imposedDisplacementM = c.seatM;
    for (let j = 0; j < 3; j++) close(final.next[3 * i + j], c.seatM[j]);
  }
  const replay = evaluated(copy.network).evaluation.stress;
  for (const c of final.contacts) {
    const reaction = replay.reactions.find((r) => r.nodeId === c.node);
    const held = reaction.susHeldForceKn ?? reaction.susForceKn;
    for (let j = 0; j < 3; j++)
      close(-reaction.opeForceKn[j], -held[j] + reaction.reactionModulusRatio * (c.opeForceKn[j] + held[j]));
  }
  for (const [i, p] of final.pumpsOpe.entries()) {
    const ratio = Math.max(
      ...replay.pumpChecks
        .find((c) => c.edgeId === p.pump)
        .cases.filter((c) => c.operating)
        .map((c) => c.table5),
    );
    close(ratio, p.table5);
    close(p.table5, initial.pumpsOpe[i].table5);
    assert.equal(p.loads.length, 4);
    close(p.mzKnm, (i === 0 ? -1 : 1) * 1.065528503);
    assert.ok(Math.abs(p.mzKnm - initial.pumpsOpe[i].mzKnm) > 0.26);
  }
});

test("Smooth seats match a scalar symmetric force-displacement intersection without iterative exchange", () => {
  const input = forFeedback(true);
  const { final } = seatFeedback(input);
  const vertical = (z) => {
    const n = zeroFriction(input.network);
    for (const r of input.rests) n.nodes.find((v) => v.id === r.node).imposedDisplacementM = [0, 0, z];
    const { reactions } = evaluated(n).evaluation.stress;
    const f = reactions.find((r) => r.nodeId === 40);
    const held = (f.susHeldForceKn ?? f.susForceKn)[2];
    return -held - (f.opeForceKn[2] - held) / f.reactionModulusRatio;
  };
  const delta = 1e-5;
  const f0 = vertical(0),
    slope = (vertical(delta) - f0) / delta;
  const unit = input.rests.map((s) => ({
    node: s.node,
    member: 94,
    conditionId: "OPE1",
    opeForceKn: [0, 0, 1],
  }));
  const compliance =
    solvePortal(input.portal.beam, input.rests, unit, "opeForceKn").combined.movement[0].seatMm[2] / 1000;
  const answer = f0 / (1 - slope * compliance);
  for (const c of final.contacts) {
    close(c.seatM[2], compliance * answer);
    close(c.opeForceKn[2], answer);
    close(Math.hypot(...c.opeForceKn.slice(0, 2)), 0);
  }
});

test("A lifted rest transfers zero while the loaded neighbour still moves its seat", () => {
  const { final } = seatFeedback(forFeedback(false, true));
  const free = final.contacts[0];
  assert.equal(free.state, "lifted");
  assert.ok(free.gapM > 0.009);
  assert.ok(Math.hypot(...free.seatM) > 0);
  close(Math.hypot(...free.opeForceKn), 0);
  assert.equal(final.contacts[1].state, "loaded");
  assert.ok(final.pumpsOpe[0].table5 > 1);
});

test("Refuse wrong basis, partial, modified or stale portal feedback inputs", () => {
  const input = forFeedback();
  const changed = (mutate, reason) => {
    const patch = structuredClone(input);
    mutate(patch);
    assert.throws(() => seatFeedback(patch), reason);
  };
  changed((i) => (i.portal.key = "susForceKn"), /Select OPE/);
  changed((i) => i.network.conditions.push(i.network.conditions[0]), /single-condition/);
  changed((i) => i.rests.pop(), /single portal/);
  changed((i) => (i.portal.points[0].force[1] += 0.1), /differ/);
  changed(
    (i) => (i.network.nodes.find((n) => n.id === 40).imposedDisplacementM = [0, 0, 0.01]),
    /prescribed/,
  );
  changed((i) => (i.pumps = [4, 4]), /distinct/);
  changed((i) => (i.pumps = [4, 100]), /Incomplete OPE/);
  changed((i) => (i.frictionless = true), /differ/);
});

test("portal feedback retains signed operating loads and withholds both pump checks for an ignored bend", () => {
  const input = forFeedback();
  input.network.edges.find(e => e.id === 14).kind.bendRadiusM = 0.24;
  const { initial, final } = seatFeedback(input);
  for (const state of [initial, final]) {
    assert.deepEqual(state.ignoredBendNodes, [14]);
    assert.equal(state.pumpsOpe.length, 2);
    for (const pump of state.pumpsOpe) {
      assert.equal(pump.loads.length, 4);
      assert.ok(pump.cases.every(c => c.passed === null && c.geometryHeld));
      assert.equal(pump.table5, Math.max(...pump.cases.map(c => c.table5)));
    }
  }
  close(final.pumpsOpe[0].mzKnm, -1.065528503);
  close(final.pumpsOpe[1].mzKnm, 1.065528503);
});

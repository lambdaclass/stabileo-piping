import { captureSurgeSettings, resolveSurgeRun } from "../src/surge-trace.ts";
import { checkSupportComparison } from "../src/surge-support.ts";
// The structural time history of a surge event through the wasm module the page loads.
// Needs web/src/wasm (npm run build:wasm).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import init, { execute_command_json } from "../src/wasm/piping_wasm.js";

const damper = { nodeId: 13, axis: [1, 0, 1], dampingNsM: 10000, deadbandMS: 0 };
const peak = (xs) => xs.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
let network;

function run(request) {
  const response = JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(response.status, "ok", response.error);
  return response.data;
}

function solve(modes, minReaches, dampers = [damper], net = network) {
  const data = run({
    command: "analyzeSurge",
    network: net,
    event: { kind: "valveClosure", edgeId: 11, closureTimeS: 0.05 },
    options: { minReaches, durationS: 0.2 },
    stress: { timeHistory: true, dynamicLoadFactor: 0, modes, dampers },
  });
  assert.equal(data.occasionalStress, undefined);
  const h = data.structuralHistory;
  assert.ok(Array.isArray(h.verificationIssues));
  assert.equal(h.verified, h.verificationIssues.length === 0);
  const expected = checks => !checks.length ? "notCompared" : checks.some(Boolean) ? "review" : "withinThreshold";
  checkSupportComparison(h,new Map());
  assert.equal(h.supportModeCheck, expected(h.supportSensitivity.map(row =>
    row.forceSensitive || row.momentSensitive || row.forceDifference.sensitive || row.momentDifference.sensitive)));
  assert.equal(h.damperModeCheck, expected(h.damperSummaries.filter(row => row.reduced).map(row =>
    row.forceSensitive || row.forceDifference.sensitive)));
  for (const edge of h.edgePeaks) assert.equal(edge.passed, h.verified && edge.ratio <= 1);
  assert.equal(h.timesS.length, data.steps + 1);
  assert.equal(h.governingRatio.length, h.timesS.length);
  assert.equal(h.damperForcesN.length, dampers.length);
  assert.equal(peak(h.governingRatio), peak(h.edgePeaks.map((e) => e.ratio)));
  assert.ok(h.supportPeaks.some((s) => peak(s.forceKn) > 0));
  for (const f of h.damperForcesN) assert.equal(f.length, data.steps);
  return h;
}

before(async () => {
  const binary = new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url);
  await init({ module_or_path: readFileSync(binary) });
  network = run({ command: "loadExample", name: "pump-to-vessel" });
});

test("a projected damper can require force review on an otherwise clear pump trip", () => {
  // A short straight line between reservoirs keeps all three cumulative masses above target.
  const line = structuredClone(network);
  line.nodes = line.nodes.filter(n => [1, 4, 5, 17].includes(n.id));
  line.nodes.forEach((n, i) => { n.position = [[0, 0, 0], [4, 0, 0], [5, 0, 0], [10, 0, 0]][i]; });
  line.nodes[3].hydraulic = { kind: "reservoir", total_head_m: 165 };
  for (const i of [1, 2]) line.nodes[i].support = { kind: "free" };
  line.edges = line.edges.filter(e => [1, 4, 17].includes(e.id));
  line.edges[0].to = 4;
  delete line.edges[0].kind.bend_radius_m;
  line.edges[2].from = 5;
  const options = { durationS: .000056, minReaches: 256, historyNodes: [1, 17], maxHistoryPoints: 100,
    demandModel: "orifice", fluidBulkModulusPa: 2190000000, recordWaveProfile: false };
  const stress = { timeHistory: true, recordSupportHistory: true, recordProbeMotion: true,
    modes: 32, damping: .03, dynamicLoadFactor: 0,
    dampers: [{ nodeId: 4, axis: [1, 0, 0], dampingNsM: 1e6, deadbandMS: 0 }] };
  for (const [inertiaKgM2, expected] of [[200, "withinThreshold"], [10, "review"]]) {
    const event = { kind: "pumpTrip", edgeId: 4, inertia: { inertiaKgM2, speedRpm: 1480 } };
    const request = captureSurgeSettings(event, options, stress, options.historyNodes);
    const data = run({ command: "analyzeSurge", network: line, event, options, stress });
    const h = data.structuralHistory;
    assert.deepEqual([data.pass, h.verified, h.supportModeCheck], [true, true, "withinThreshold"]);
    const resolve = () => resolveSurgeRun(request, data).resolved;
    const saved = resolve();
    assert.ok(["x", "y", "z"].every(k => saved.modalMass[k] >= saved.modalMass.target));
    assert.deepEqual(saved.damperMotion, [{ nodeId: 4, modalMotion: true, reducedModalMotion: true }]);
    assert.equal(h.damperModeCheck, expected);
    h.damperModeCheck = expected === "review" ? "withinThreshold" : "review";
    assert.equal(saved.damperModeCheck, expected);
    assert.throws(resolve, /damper mode comparison/);
    delete h.damperModeCheck;
    assert.equal(resolve().damperModeCheck, undefined);
  }
});

test("a damper acts only above its velocity deadband", () => {
  const bare = solve(20, 16, []);
  const idle = solve(20, 16, [{ ...damper, deadbandMS: 1e6 }]);
  assert.deepEqual(idle.maxDisplacementM, bare.maxDisplacementM);
  assert.equal(peak(idle.damperForcesN[0]), 0);
  const active = solve(20, 16);
  assert.ok(peak(active.damperForcesN[0]) > 0);
  assert.notDeepEqual(active.maxDisplacementM, bare.maxDisplacementM);
});

test("peaks hold under more modes and a coarser time step", () => {
  const base = solve(20, 16);
  assert.ok(base.reducedModes > 0 && base.reducedModes < 20);
  for (const h of [solve(40, 16), solve(20, 8)]) {
    for (const key of ["maxDisplacementM", "governingRatio"]) {
      assert.ok(Math.abs(peak(h[key]) / peak(base[key]) - 1) < 0.02, key);
    }
    assert.ok(Math.abs(peak(h.damperForcesN[0]) / peak(base.damperForcesN[0]) - 1) < 0.05);
  }
});

test("the model's own snubbers hold the pipe in the time history", () => {
  const held = structuredClone(network);
  held.stressData = { ...held.stressData, snubbers: { 13: [{ direction: [1, 0, 0] }] } };
  const free = solve(20, 16, []);
  const snubbed = solve(20, 16, [], held);
  const reaction = snubbed.supportPeaks.find((s) => s.nodeId === 13);
  assert.ok(Math.abs(reaction.forceKn[0]) > 0);
  assert.notEqual(peak(snubbed.maxDisplacementM), peak(free.maxDisplacementM));
});

test("support comparisons preserve both simultaneous peak sets from the smaller basis", () => {
  // Both solves stay on the initial 10 Hz mesh. Higher counts can refine the
  // standalone mesh differently from the reduced basis of a larger solve.
  const h = solve(4, 16);
  const reduced = solve(h.reducedModes, 16);
  const delta = h.damperSummaries[0].forceDifference;
  const differences = h.damperForcesN[0].map((v,i) => Math.abs(v - reduced.damperForcesN[0][i]));
  const k = differences.indexOf(peak(differences));
  assert.ok(Math.abs(delta.magnitudeN - differences[k]) < 1e-6);
  assert.ok(Math.abs(delta.timeS - (h.timesS[k] + h.timesS[k + 1]) / 2) < 1e-12);
  assert.equal(delta.fullN, h.damperForcesN[0][k]);
  assert.ok(Math.abs(delta.reducedN - reduced.damperForcesN[0][k]) < 1e-6);
  assert.equal(delta.sensitive, delta.magnitudeN > Math.max(0.001, 0.05 * peak(h.damperForcesN[0])));
  assert.ok(h.frequenciesHz.at(-1) < 10);
  assert.equal(h.reducedModes, 2);
  assert.equal(h.supportSensitivity.length, h.supportPeaks.length);
  assert.ok(h.supportSensitivity.length > 0);
  const norm = v => Math.hypot(...v);
  let differentTimes = false;
  for (const row of h.supportSensitivity) {
    const atNode = s => s.nodeId === row.nodeId;
    const force = h.supportPeaks.find(atNode), moment = h.supportMomentPeaks.find(atNode);
    assert.ok(norm(force.forceKn) >= norm(moment.forceKn));
    assert.ok(norm(moment.momentKnm) >= norm(force.momentKnm));
    differentTimes ||= force.timeS !== moment.timeS;
    for (const [small, standalone, full, vector, sensitive] of [
      [row.reducedForcePeak, reduced.supportPeaks.find(atNode), force, "forceKn", row.forceSensitive],
      [row.reducedMomentPeak, reduced.supportMomentPeaks.find(atNode), moment, "momentKnm", row.momentSensitive],
    ]) {
      const magnitude = norm(full[vector]);
      const difference = vector === "forceKn" ? row.forceDifference : row.momentDifference;
      const delta = norm(difference.full.map((x,i) => x - difference.reduced[i]));
      assert.ok(Math.abs(delta - difference.magnitude) < 1e-10);
      assert.ok(norm(difference.full) <= magnitude + 1e-10);
      assert.ok(norm(difference.reduced) <= norm(small[vector]) + 1e-10);
      assert.ok(delta + 1e-10 >= Math.abs(magnitude - norm(small[vector])));
      assert.equal(difference.sensitive, delta > Math.max(0.05 * magnitude, 1e-6));
      assert.ok(h.timesS.slice(1).some((t,i) => (t + h.timesS[i])/2 === difference.timeS));
      assert.equal(sensitive, Math.abs(magnitude - norm(small[vector])) > Math.max(0.05 * magnitude, 1e-6));
      assert.equal(small.nodeId, row.nodeId);
      assert.equal(small.timeS, standalone.timeS);
      for (const key of ["forceKn", "momentKnm"]) {
        small[key].forEach((x, i) => assert.ok(Math.abs(x - standalone[key][i]) < 1e-6, key));
      }
    }
  }
  assert.ok(differentTimes);
  const single = solve(1, 16);
  assert.deepEqual(single.supportSensitivity, []);
  assert.equal(single.supportMomentPeaks.length, single.supportPeaks.length);
});

test("damper summaries retain signed peaks, midpoint time and work in both axis directions", () => {
  const device = { ...damper, deadbandMS: 0.00025 };
  const direct = solve(8, 16, [device]);
  const reverse = solve(8, 16, [{ ...device, axis: [-2, 0, -2] }]);
  const [row] = direct.damperSummaries;
  assert.deepEqual(row.device, device);
  const forces = direct.damperForcesN[0], times = direct.timesS;
  const j = forces.findIndex(f => Math.abs(f) === peak(forces));
  assert.equal(row.full.peakForceN, forces[j]);
  assert.ok(Math.abs(row.full.peakTimeS - (times[j]+times[j+1])/2) < 1e-12);
  // Independent check from the inverse force law at active samples.
  const work = forces.reduce((sum, f, i) => sum + Math.abs(f) *
      (device.deadbandMS + Math.abs(f)/device.dampingNsM) * (times[i+1]-times[i]), 0);
  assert.ok(work > 0 && Math.abs(row.full.dissipatedEnergyJ/work - 1) < 1e-8);
  const flipped = reverse.damperSummaries[0];
  for (const basis of ["full","reduced"]) {
    assert.ok(Math.abs(row[basis].peakForceN + flipped[basis].peakForceN) < 1e-7);
    assert.ok(Math.abs(row[basis].dissipatedEnergyJ - flipped[basis].dissipatedEnergyJ) < 1e-8);
  }
  assert.equal(row.forceSensitive, Math.abs(peak(forces) - Math.abs(row.reduced.peakForceN)) >
    Math.max(0.001, 0.05*peak(forces)));
  const [single] = solve(1, 16, [device]).damperSummaries;
  assert.equal(single.reduced, null);
  assert.equal(single.forceSensitive, null);
  assert.equal(single.forceDifference, null);
});

test("a snubber adds a dynamic support history at an otherwise free probe",()=>{
  const model=structuredClone(network);
  assert.equal(model.nodes.find(n=>n.id===13).support.kind,"free");
  const request={command:"analyzeSurge",network:model,event:{kind:"valveClosure",edgeId:11,closureTimeS:.05},
    options:{minReaches:4,durationS:.2,historyNodes:[13,5,7]},
    stress:{timeHistory:true,recordProbeMotion:true,recordSupportHistory:true,dynamicLoadFactor:0,modes:8,damping:.03,dampers:[]}};
  const records=()=>run(request).structuralHistory.supportHistory;
  assert.deepEqual(records().map(r=>r.nodeId),[5,7]);
  model.stressData={...model.stressData,snubbers:{13:[{direction:[0,0,1]}]}};
  const withSnubber=records();
  assert.deepEqual(withSnubber.map(r=>r.nodeId),[5,7,13]);
  assert.equal(withSnubber[2].timesS.length,470);
  assert.ok(withSnubber[2].forceKn.some(v=>v[2]!==0));
});

test("finite spectrum and solver notices come from the final structural extraction",()=>{
  const {network,event,options} = JSON.parse(readFileSync(new URL("../../docs/examples/surge-line.json",import.meta.url)));
  for (const compact of [false,true]) {
    if (compact) {
      network.nodes[1].position[0]=.1;
      network.nodes[2].position[0]=.2;
    }
    const stress={timeHistory:true, modes:compact?48:4, damping:.03, dampers:[], dynamicLoadFactor:0, recordProbeMotion:true};
    const request={command:"analyzeSurge",network,event:{...event,startTimeS:0,closureTimeS:compact ? .0005 : .01},
      options:{...options,minReaches:compact?4:600,durationS:compact ? .0012 : .025},stress};
    const data=run(request);
    const h=data.structuralHistory;
    const saved=resolveSurgeRun(captureSurgeSettings(request.event,request.options,stress,[]),data);
    assert.equal(saved.resolved.retainedModes,compact?12:4);
    assert.deepEqual(h.modalDiagnostics,{nullModeCount:0,finiteSpectrumReported:compact,
      solver:[{code:"KnownIssue",severity:"warning"}]});
    assert.deepEqual(saved.resolved.modalDiagnostics,h.modalDiagnostics);
    assert.equal(h.warnings.some(w=>w.includes("Sturm count")),compact);
    assert.equal(JSON.stringify(saved).includes("Modal solver:"),false);
  }
});

test("each time history identifies the limiting spans separately from the frequency cap", () => {
  const check = (net, modes, durationS, minReaches, ids, capped) => {
    const event = {kind:"valveClosure",edgeId:11,closureTimeS:.05};
    const options = {durationS,minReaches,historyNodes:[10,11],maxHistoryPoints:100,demandModel:"orifice",fluidBulkModulusPa:2190000000};
    const stress = {timeHistory:true,modes,damping:.03,dynamicLoadFactor:0,recordProbeMotion:true,dampers:[]};
    const data = run({command:"analyzeSurge",network:net,event,options,stress});
    const h = data.structuralHistory, mesh = h.meshRefinement;
    assert.deepEqual(mesh.limitedEdgeIds, ids);
    assert.equal(mesh.highestHz, Math.max(...h.frequenciesHz));
    assert.equal(mesh.highestHz > mesh.targetHz, capped);
    assert.equal(mesh.targetHz, capped ? 10000 : 10);
    assert.deepEqual(h.verificationIssues, capped || ids.length ? ["spanMeshLimit"] : []);
    const receipt = resolveSurgeRun(captureSurgeSettings(event, options, stress, []), data);
    assert.deepEqual(receipt.resolved.meshRefinement, mesh);
    assert.notEqual(receipt.resolved.meshRefinement.limitedEdgeIds, mesh.limitedEdgeIds);
  };
  check(network,2,.2,4,[],false);
  const long = structuredClone(network);
  long.nodes.find(n => n.id===17).position[0] = 420;
  check(long,2,.2,4,[17],false);

  const line = structuredClone(network);
  line.nodes = line.nodes.filter(n => [1,10,11,17].includes(n.id));
  line.nodes.forEach((n,i) => {
    n.position = [i*.1,0,0];
    if (i===1 || i===2) n.support = {kind:"free"};
  });
  line.nodes[3].hydraulic = {kind:"reservoir",total_head_m:81};
  line.edges = line.edges.filter(e => [1,11,17].includes(e.id));
  line.edges[0].to = 10;
  delete line.edges[0].kind.bend_radius_m;
  line.edges[2].from = 11;
  check(line,12,.0002,128,[],true);

  line.nodes.forEach((n,i) => {
    n.position = [[0,0,0],[250,0,0],[251,0,0],[516,0,0]][i];
    n.support = {kind:"anchor"};
  });
  line.edges[0].id = 700;
  check(line,4,.01,4,[17,700],false);
});

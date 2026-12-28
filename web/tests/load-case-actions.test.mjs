import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { buildLoadCases, parseHydrotest, parseOccasional } from "../src/load-cases.ts";
import { buildReport, tableToHtml, tablesToCsv } from "../src/reports.ts";
import { Units } from "../src/units.ts";

initSync({module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url))});
const sample = (name = "rotation-bend") =>
  JSON.parse(readFileSync(new URL(`../../docs/examples/${name}.json`, import.meta.url))).network;

function solve(network, extra = false) {
  const run = (command, options) => {
    const reply = JSON.parse(execute_command_json(JSON.stringify({command, network, ...options})));
    assert.equal(reply.status, "ok", reply.message);
    return reply.data;
  };
  const bundle = normalizeBundle({network, evaluation: run("solveCoupled")});
  const occasional = extra ? [{source: "x", kind: "U", title: "Seismic X", result: parseOccasional(
    run("solveOccasional", {conditionIndex: 0, loadCase: {name: "X", accelerationG: [.3,0,0]}}), "X")}] : [];
  const hydro = extra ? parseHydrotest(run("solveHydrotest", {testPressurePa: 2e6}), bundle.network) : undefined;
  const set = buildLoadCases(bundle, occasional, hydro);
  const at = key => set.cases.find(c => c.key === key);
  return {set, at, bundle, mz: key => at(key).reactions.find(r => r.nodeId === 1).momentKnm[2]};
}

test("rotation-bend identifies its operating moment and preserves the combination in reports", () => {
  const net = sample();
  const {bundle, set, at, mz} = solve(net);
  assert.equal(at("ope:OPE1").combo, "W+T1+P1+Mop1");
  assert.equal(at("sus:OPE1").combo, "W+P1");
  assert.equal(at("exp:OPE1").combo, "L1−L2");
  assert.match(set.basic.find(b => b.name === "Mop1").description, /moments.*OPE1.*only/);
  assert.match(set.actionNote, /CAESAR II vector numbers/);
  const tables = buildReport("summary", bundle, set, new Units("SI"), []);
  for (const text of [tableToHtml(tables[0], String, "h2"), tablesToCsv(tables)]) {
    assert.ok(text.includes("W+T1+P1+Mop1"));
    assert.match(text, /MopN additional moment/);
    assert.equal(text.split("Mop1").length, 2);
  }
  net.stressData.cases.OPE1.loads[3].fill(0);
  const unloaded = solve(net);
  assert.equal(unloaded.at("ope:OPE1").combo, "W+T1+P1");
  assert.equal(mz("ope:OPE1").toFixed(3), "-8.000");
  assert.equal(mz("sus:OPE1"), unloaded.mz("sus:OPE1"));
  assert.ok(at("exp:OPE1").stresses[0].stressMpa > unloaded.at("exp:OPE1").stresses[0].stressMpa);
});

test("common loads add to OPE and survive SUS and HYD, only SUS enters the OCC combination", () => {
  const net = sample();
  const original = solve(net, true);
  net.nodes[2].externalLoadKn = [0,0,.2,0,0,2];
  const {at, mz} = solve(net, true);
  assert.equal(at("ope:OPE1").combo, "W+T1+P1+F1+M1+Mop1");
  assert.equal(at("sus:OPE1").combo, "W+P1+F1+M1");
  assert.equal(at("hyd").combo, "WW+HP+F1+M1");
  assert.equal(at("occonly:x").combo, "U1");
  assert.equal(at("occ:x").combo, "L2+L4");
  for (const key of ["ope:OPE1", "sus:OPE1", "hyd", "occ:x"])
    assert.equal((mz(key)-original.mz(key)).toFixed(3), "-2.000", key);
  assert.equal(mz("occonly:x"), original.mz("occonly:x"));
  delete net.stressData;
  const common = solve(net, true);
  for (const key of ["hyd", "sus:OPE1", "occ:x", "occonly:x"])
    assert.equal(mz(key), common.mz(key), key);
  net.nodes[2].externalLoadKn.fill(0);
  assert.equal(solve(net).at("ope:OPE1").combo, "W+T1+P1");
});

test("held SUS uses the same common actions after lift-off and EXP references stay stable", () => {
  const net = sample("pressure-contact");
  net.nodes[1].externalLoadKn = [0,0,.05,0,0,.01];
  const {at, set} = solve(net);
  assert.equal(at("ope:LOW").combo, "W+T1+P1+F1+M1");
  assert.equal(at("ope:LIFT").combo, "W+T3+P3+F1+M1+Fop3");
  assert.equal(at("sus:LIFT").combo, "W+P3+F1+M1");
  assert.equal(at("susHeld:LIFT").combo, "W+P3+F1+M1 (held)");
  assert.equal(at("exp:LIFT").combo, "L3−L6");
  assert.equal(at("range:LOW:LIFT").combo, "(L1−L4)−(L3−L6)");
  assert.equal(at("range:LOW:LIFT").displacementCombo, "L3−L1");
  assert.deepEqual(set.cases.filter(c => c.combo.includes("Fop3")).map(c => c.key), ["ope:LIFT"]);
  net.conditions.reverse();
  assert.equal(solve(net).at("ope:LIFT").combo, "W+T1+P1+F1+M1+Fop1");
});

test("prescribed motion overrides D1 per node, even at zero, but all-null rows do not", () => {
  const net = sample();
  const state = net.stressData.cases.OPE1;
  net.nodes[0].imposedDisplacementM = [.01,0,0];
  delete state.loads;
  for (const [rx, label, dx] of [[null,"D1",.01], [0,"Dop1",0], [.004,"Dop1",0]]) {
    state.movements = {1: [null,null,null,rx,null,null]};
    const {at,set} = solve(net);
    assert.equal(at("ope:OPE1").combo, `W+${label}+T1+P1`);
    assert.equal(at("sus:OPE1").combo, "W+P1");
    assert.deepEqual(set.basic.filter(b => b.name.startsWith("D")).map(b => b.name), [label]);
    const base = at("ope:OPE1").displacements.find(d => d.nodeId === 1).disp;
    assert.equal(base.translationM[0], dx);
    assert.equal(base.rotationRad[0], rx ?? 0);
  }
  net.nodes[2].support = {kind: "anchor"};
  net.nodes[2].imposedDisplacementM = [.02,0,0];
  assert.equal(solve(net).at("ope:OPE1").combo, "W+D1+Dop1+T1+P1");
});

test("opposing terms stay visible even if they cancel, and blank terms do not leak across cases", () => {
  const net = sample();
  net.nodes[2].externalLoadKn = [0,0,0,0,0,-8];
  net.conditions.unshift({...net.conditions[0], id:"cold"});
  net.stressData.cases.cold = {loads:{3:[0,0,0,0,0,0]}};
  const {at, mz} = solve(net);
  assert.equal(at("ope:cold").combo, "W+T1+P1+M1");
  assert.equal(at("ope:OPE1").combo, "W+T2+P2+M1+Mop2");
  assert.equal(at("sus:OPE1").combo, "W+P2+M1");
  assert.equal(Math.round(mz("ope:cold")), 8);
  assert.equal(Math.abs(Math.round(mz("ope:OPE1"))), 0);
  net.nodes[2].externalLoadKn = [1,0,0,0,0,0];
  net.stressData.cases.OPE1.loads[3] = [0,-1,0,0,0,8];
  const withForce = solve(net);
  assert.equal(withForce.at("ope:OPE1").combo, "W+T2+P2+F1+Fop2+Mop2");
  assert.equal(withForce.at("sus:OPE1").combo, "W+P2+F1");
});

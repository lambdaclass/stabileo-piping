import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initSync, execute_command_json, evaluate_network_json, import_text_and_solve_json, render_isometric_svg_json,
} from "../src/wasm/piping_wasm.js";

const read = name => readFileSync(new URL(name, import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const {network} = JSON.parse(read("../../docs/examples/rotation-bend.json"));
network.edges[1].kind.bend_radius_m = null;

// Keep the raw key pairs until they reach WASM, including escaped spellings.
const raw = fields => JSON.stringify({...network,stressData:"INPUTS"}).replace('"INPUTS"', () => fields);
const command = (name, net, options = "{}") =>
  execute_command_json('{"command":"' + name + '","network":' + net + ',"options":' + options + '}');
const keyError = /Duplicate numeric ID 1/;
const conditionError = /Duplicate operating condition key 'OPE1'/;
function reject(json, reason) {
  const r = JSON.parse(json);
  assert.equal(r.status, "error");
  assert.equal(r.data, undefined);
  assert.match(r.message, reason);
}
function ok(json) {
  const r = JSON.parse(json);
  assert.equal(r.status, "ok", r.message);
  return r.data;
}

for (const [name,run] of Object.entries({
  solve: net => command("solveStress", net),
  evaluate: net => evaluate_network_json(net, "{}"),
  direct: net => import_text_and_solve_json(net),
  bundle: net => import_text_and_solve_json('{"network":' + net + '}'),
  response: net => import_text_and_solve_json('{"data":{"network":' + net + '}}'),
})) {
  test(name + " rejects competing operating cases, sections, joints and edge inputs", () => {
    const loaded = '{"loads":{"3":[0,0,0,0,0,80]}}';
    const data = ok(run(raw('{"cases":{"OPE1":' + loaded + '}}')));
    assert.ok((data.evaluation?.stress ?? data).maxRatio > 1);
    for (const other of ["OPE1","OPE\\u0031"]) {
      reject(run(raw('{"cases":{"OPE1":' + loaded + ',"' + other + '":{}}}')), conditionError);
      reject(run(raw('{"cases":{"' + other + '":{},"OPE1":' + loaded + '}}')), conditionError);
    }

    const hot = {temperatureC:150,pressurePa:5e8};
    const thin = {odM:0.1143,wallM:0.001,fluidDensityKgM3:998};
    for (const [wrap, a, b] of [
      [pairs => '{"cases":{"OPE1":{"edges":{' + pairs + '}}}}', hot, {temperatureC:21,pressurePa:0}],
      [pairs => '{"sections":{' + pairs + '}}', thin, {...thin,wallM:0.006}],
      [pairs => '{"joints":{' + pairs + '}}', "threaded", "doubleWeldedSlipOnFlange"],
    ]) {
      const one = '"01":' + JSON.stringify(a), two = '"1":' + JSON.stringify(b);
      ok(run(raw(wrap(one))));
      reject(run(raw(wrap(one + "," + two))), keyError);
      reject(run(raw(wrap(two + "," + one))), keyError);
    }
  });
}

test("numeric overrides and drawing ratios retain unique keys and refuse alias collisions", () => {
  const net = raw("{}");
  for (const [name, field] of [
    ["solveHydraulics", "edgeTemperaturesC"], ["solveStress", "edgePressuresPa"],
    ["solveStress", "edgeTemperaturesC"], ["solveStress", "edgePressuresPaByCondition"],
    ["solveStress", "edgeTemperaturesCByCondition"], ["iso","edgeRatios"], ["iso","nodeRatios"],
  ]) {
    const run = value => {
      const options = '{"' + field + '":' + value + '}';
      return name === "iso" ? render_isometric_svg_json(net, options) : command(name, net, options);
    };
    const conditional = field.endsWith("ByCondition");
    const map = pairs => conditional ? '{"OPE1":' + pairs + '}' : pairs;
    ok(run(map('{"01":1}')));
    for (const key of ["1", "01", "+1"]) reject(run(map('{"1":1,"' + key + '":0}')), keyError);
    if (conditional) reject(run('{"OPE1":{"1":1},"OPE1":{"1":0}}'), conditionError);
  }
});

test("a second wall value cannot erase the cantilever overload", () => {
  const model = wallM => ({odM:0.1143,wallM,fluidDensityKgM3:998});
  const solve = sections => JSON.parse(evaluate_network_json(raw(JSON.stringify({
    cases:network.stressData.cases, sections,
  })), "{}"));
  const thin = solve({"01":model(.001)}), thick = solve({1:model(.006)});
  assert.equal(thin.data.evaluation.stress.maxRatio.toFixed(2),"19.28");
  assert.equal(thick.data.evaluation.stress.maxRatio.toFixed(2),"0.75");
  assert.equal(thin.data.evaluation.feasible,false);
  assert.equal(thick.data.evaluation.feasible,true);
  const ambiguous = solve({"01":model(.001),1:model(.006)});
  assert.equal(ambiguous.status,"error");
  assert.match(ambiguous.message,keyError);
});

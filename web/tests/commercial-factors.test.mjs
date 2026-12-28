import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { endCsv, members, probeText } from "../src/commercial-ends.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map((k) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + k + ".XML", import.meta.url), "utf8"),
);
function typed(type) {
  return input.replace(
    "</PIPINGELEMENT>",
    '<SIF NODE="20" TYPE="' + type + '" SIF_NUM="1"/></PIPINGELEMENT>',
  );
}
function command(command, opts) {
  const r = JSON.parse(execute_command_json(JSON.stringify({ command, ...opts })));
  assert.equal(r.status, "ok", r.message);
  return r.data;
}
test("Printed bending changes the diagnostic only, retaining the actual axial and torsional indices", () => {
  const data = JSON.parse(compare_caesar_exports(typed(11), output, false)).data;
  const [, sus, exp] = data.cases;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, JSON.stringify({ a, b }));
  const at = (c, n) => c.endFactors.find((f) => f.node === n && f.toward === (n === 10 ? 20 : 10));
  near(at(sus, 20).bending[0], 1.725);
  assert.equal(at(sus, 20).axial, 1);
  assert.deepEqual(at(exp, 10).bending, [1, 1]);
  const f = at(exp, 20);
  assert.deepEqual(f.bending, [2.3, 2.3]);
  assert.deepEqual(f.reported, [1, 1]);
  const end = members(exp).find((m) => m.a === 10 && m.b === 20).ends[1];
  const [fx] = end.get("End force").calculated,
    [mx, my, mz] = end.get("End moment").calculated;
  const d = 168.3,
    bore = d - 2 * 7.11,
    area = (Math.PI / 4) * (d * d - bore * bore),
    z = (Math.PI * (d ** 4 - bore ** 4)) / (32 * d);
  const stress = (i) =>
    Math.hypot((2.3 * Math.abs(fx) * 1e3) / area + (i * Math.hypot(my, mz) * 1e6) / z, (2.3 * mx * 1e6) / z);
  near(f.withReportedBendingMpa, stress(1));
  near(f.withUnitFactorsMpa, stress(2.3) / 2.3);
  assert.equal(at(sus, 20).withUnitFactorsMpa, undefined);
  const changed = output.replaceAll(/<SIF_(IN|OUT)_PLANE FROM="1" TO="1"/g, '<SIF_$1_PLANE FROM="4" TO="4"')
    .replaceAll(/<CODE_STRESS FROM="[^"]+" TO="[^"]+"/g, '<CODE_STRESS FROM="42" TO="42"');
  const alternative = JSON.parse(compare_caesar_exports(typed(11), changed, false)).data.cases[2];
  assert.notEqual(at(alternative, 20).withReportedBendingMpa, f.withReportedBendingMpa);
  assert.equal(at(alternative, 20).withUnitFactorsMpa, f.withUnitFactorsMpa);
  const csv = endCsv({ ...data, inputSha256: "demo", outputSha256: "demo" }, exp, {}).split(/\r?\n/);
  assert.ok(csv[0].endsWith("Unit factors at fixed actions (MPa)"));
  near(Number(csv.find(line => line.includes(',20,10,"End S_E"')).split(",").at(-1)), f.withUnitFactorsMpa);
  near(end.get("End S_E").calculated[0], stress(2.3));
});
test("An unresolved two-leg branch survives JSON, blocks sign-off, and is disclosed in exports", () => {
  const { network } = command("importCaesarXml", { content: typed(5) });
  assert.deepEqual(network.stressData.pendingBranchSifs, { 20: "weldedOnFitting" });
  const { audit } = command("auditStress", { network });
  assert.equal(audit.signable, false);
  assert.ok(audit.issues.some((x) => x.kind === "junctionOutOfRange" && x.items.includes("20")));
  for (const name of ["exportCii", "exportPcf"])
    assert.match(command(name, { network }).warnings.join(" "), /omits the unresolved .*N20/);
  const data = JSON.parse(compare_caesar_exports(typed(5), output, false)).data;
  const exp = data.cases[2];
  assert.deepEqual(exp.pendingBranchSifs, network.stressData.pendingBranchSifs);
  assert.match(endCsv({...data,inputSha256:"demo",outputSha256:"demo"}, exp, {}), /20,10,"End S_E".*weldedOnFitting/);
  const blank = command("importCaesarXml", { content: typed(0) }).network;
  assert.equal(blank.stressData?.pendingBranchSifs, undefined);
  assert.equal(command("auditStress", { network: blank }).audit.signable, true);
});

test("fitting checks distinguish an empty SIF entry from a branch without a modeled leg", () => {
  for (const [type, reason] of [[0, "blankSif"], [5, "missingBranch"], [11, null]]) {
    const result = JSON.parse(compare_caesar_exports(typed(type), output, false));
    assert.equal(result.status, "ok");
    const checks = (result.data.cases[2].fittingChecks ?? []).filter(([n]) => n === 20);
    assert.deepEqual(checks, reason ? [[20, 10, reason], [20, 30, reason]] : []);
  }
});

test("Historical tee uses only two matching input pipes and keeps the unresolved declaration", () => {
  const run = (type, xml = output) => JSON.parse(compare_caesar_exports(typed(type), xml, false)).data.cases;
  const [, sus, exp] = run(3);
  const get = c => c.endFactors.find(f => f.node === 20 && f.toward === 10);
  const f = get(exp);
  assert.equal(exp.pendingBranchSifs[20], "weldingTee");
  const i = 0.9 * ((168.3 - 7.11) / (6.2 * 7.11)) ** (2 / 3);
  assert.ok(Math.abs(f.historicalTee.factor - i) < 1e-9);
  assert.deepEqual(f.bending, [1, 1]);
  assert.equal(get(sus).historicalTee, undefined);
  assert.equal(get(run(5)[2]).historicalTee, undefined);
  assert.deepEqual(exp.rows, run(5)[2].rows);
  const changed = output.replaceAll(/<SIF_(IN|OUT)_PLANE FROM="1" TO="1"/g, '<SIF_$1_PLANE FROM="4" TO="4"');
  const other = get(run(3, changed)[2]);
  assert.notEqual(other.withReportedBendingMpa, f.withReportedBendingMpa);
  assert.deepEqual(other.historicalTee, f.historicalTee);
  const csv = endCsv({ vertical: "Y", inputSha256: "demo", outputSha256: "demo" }, exp, {}).split(/\r?\n/);
  assert.match(csv[0], /Historical tee trial/);
  assert.match(probeText(f), /Historical tee/);
  const row = csv.find(line => line.includes(',20,10,"End S_E"'));
  assert.deepEqual(row.split(",").slice(-2).map(Number), [f.historicalTee.factor, f.historicalTee.stressMpa]);
});

test("Installation sensitivity is explicit in Celsius even for Fahrenheit exports", () => {
  const trial = (c, xml = input) => JSON.parse(compare_caesar_trial(xml, output, JSON.stringify({ installationTemperatureC: c })));
  const base = trial(undefined).data;
  const at21 = trial(21).data;
  assert.deepEqual(at21.cases.map(c => c.rows), base.cases.map(c => c.rows));
  const at0 = trial(0).data;
  assert.match(at0.notes.join(" "), /installation temperature supplied by reviewer, 0.000 °C/);
  assert.doesNotMatch(at0.notes.join(" "), /Ambient temperature unavailable/);
  assert.notDeepEqual(at0.cases[0].rows, base.cases[0].rows);
  const imperial = input.replace('<TEMP LABEL="C" FACTOR="0.555556"/>', '<TEMP LABEL="F" FACTOR="1"/>')
    .replaceAll('TEMP_EXP_C1="85"', 'TEMP_EXP_C1="185"');
  const rows = (data) => data.cases.map(c => c.rows);
  assert.deepEqual(rows(trial(20.125, imperial).data), rows(trial(20.125).data));
  for (const v of [-273.15, 0.0001, "0"]) assert.equal(trial(v).status, "error");
});

// Source tokens that share a binary64 value must not share an identifier.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, import_text_and_solve_json, caesar_geometry_reference,
  compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const pairs = {
  geometry: caesar_geometry_reference,
  benchmark: (src, xml) => compare_caesar_exports(src, xml, false),
  trial: (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}'),
};
const add = row => input.replace("</PIPINGELEMENT>", row + "</PIPINGELEMENT>");
const load = (node, slot = "1") => add('<FORCESMOMENTS NODE_NUM="' + node +
  '"><VECTOR NUMBER="' + slot + '" FX="5000"/></FORCESMOMENTS>');
const named = output.replaceAll("W+T1+P1", "W+T1+P1+F1");
const almost = "20.000000000000001";
const near10 = "9.99999999999999999";
const underflow = "1e-500";

for (const [path, run] of Object.entries({ ...pairs, import: src => import_text_and_solve_json(src) })) {
  test(path + " · decimal tails cannot select a pipe, support, force, movement or vector slot", () => {
    assert.equal(Number(almost), 20);
    assert.equal(Number(underflow), 0);
    for (const [key, src] of [
      ["NODE_NUM", load(almost)], ["NODE_NUM", load("200000000000000001e-16")],
      ["NUMBER", load(20, "1.00000000000000001")],
      ["NODE_NUM", add('<DISPLACEMENTS NODE_NUM="' + almost + '"><VECTOR NUMBER="1" DX="0"/></DISPLACEMENTS>')],
      ["NODE", input.replace('NODE="10" TYPE=', 'NODE="' + near10 + '" TYPE=')],
      ["TYPE", input.replace('TYPE="0"', 'TYPE="' + underflow + '"')],
      ["CNODE", input.replace('CNODE="-1.010100"', 'CNODE="-' + underflow + '"')],
      ["FROM_NODE", input.replace('FROM_NODE="20"', 'FROM_NODE="' + almost + '"')],
      ["TO_NODE", input.replace('TO_NODE="20"', 'TO_NODE="' + almost + '"')],
      ["NODE1", add('<BEND RADIUS="381" NODE1="91.0000000000000001" ANGLE1="45"/>')],
    ]) {
      assert.notEqual(src, input);
      const r = JSON.parse(run(src, named));
      assert.equal(r.status, "error", key);
      assert.equal(r.data, undefined);
      assert.match(r.message, new RegExp("invalid numeric attribute " + key));
    }
  });

  test(path + " · integral decimals, signed exponents, true zeros and blank slots remain valid", () => {
    const control = JSON.parse(run(load(20), named));
    assert.equal(control.status, "ok", control.message);
    for (const node of ["20.000000", "0020", "+2.0000e+1", "200.00E-1", ".2e2", "  020.  "]) {
      const src = load(node, "10e-1").replace('TYPE="0"', 'TYPE="0e-500"')
        .replace('CNODE="-1.010100"', 'CNODE="0"')
        .replace("</PIPINGELEMENT>", '<RESTRAINT NODE="-1.010100" TYPE="-1.010100"/></PIPINGELEMENT>');
      const r = JSON.parse(run(src, named));
      assert.equal(r.status, "ok", r.message);
      if (path === "import") assert.deepEqual(r.data.network.stressData.cases, control.data.network.stressData.cases);
      else assert.deepEqual(r.data.cases, control.data.cases);
    }
  });
}

for (const [path, run] of Object.entries(pairs)) {
  test(path + " · printed node and element identifiers cannot round onto matching rows", () => {
    for (const [tag, key, old, value] of [
      ["NODE", "NUMBER", 20, almost], ["RESTRAINT", "NODE", 10, near10],
      ["ELEMENT", "FROM_NODE", 10, near10], ["ELEMENT FROM_NODE=\"10\"", "TO_NODE", 20, almost],
    ]) {
      const token = "<" + tag + " " + key + '="' + old + '"';
      const xml = output.replace(token, "<" + tag + " " + key + '="' + value + '"');
      assert.notEqual(xml, output);
      const r = JSON.parse(run(input, xml));
      assert.equal(r.status, "error", key);
      assert.equal(r.data, undefined);
      assert.match(r.message, new RegExp("missing or invalid " + key));
    }
    const whole = output.replace('<NODE NUMBER="20">', '<NODE NUMBER="200e-1">');
    const r = JSON.parse(run(input, whole));
    assert.equal(r.status, "ok", r.message);
    assert.deepEqual(r.data.cases, JSON.parse(run(input, output)).data.cases);
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports } from "../src/wasm/piping_wasm.js";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const demo = (part) => read("../../docs/examples/commercial-review/DEMO_" + part + ".XML").toString();
const input = demo("INPUT");
const output = demo("OUTPUT");
const compare = (xml) => JSON.parse(compare_caesar_exports(input, xml, false));

// Each literal targets the first matching nonzero component in the public output.
// For stress, use the physical end: the member maximum also includes the other end.
const fields = [
  { tag: "<FROM", key: "FX", value: "-1500.000", quantity: "End force", node: 10, index: 0, expected: -1.5 },
  {
    tag: "<TRANSLATIONS",
    key: "DX",
    value: "1.8000",
    quantity: "Translation",
    node: 20,
    index: 0,
    expected: 1.8,
  },
  { tag: "<CODE_STRESS", key: "FROM", value: "14", quantity: "End S_L", node: 10, index: 1, expected: 14 },
  {
    tag: '<FORCES UNITS="N."',
    key: "FX",
    value: "1500",
    quantity: "Force",
    node: 10,
    index: 0,
    expected: 1.5,
  },
];

test("the public output provides all four nonzero reference components", () => {
  const result = compare(output);
  assert.equal(result.status, "ok", result.message);
  assert.equal(result.data.cases.flatMap((c) => c.rows).length, 214);
  for (const { quantity, node, index, expected } of fields) {
    const row = result.data.cases[index].rows.find((r) => r.quantity === quantity && r.node === node);
    assert.ok(row && Math.abs(row.reference[0] - expected) < 1e-9, quantity);
  }
});

for (const { tag, key, value, quantity } of fields) {
  const attr = (number) => `${key}="${number}"`;
  const original = `${tag} ${attr(value)}`;
  for (const [reason, replacement] of [
    ["invalid", attr("not-a-number")],
    ["empty", attr("")],
    ["NaN", attr("NaN")],
    ["infinite", attr("-Inf")],
    ["overflow", attr("1e999")],
    ["duplicate, zero first", `${attr("0")} ${attr(value)}`],
    ["duplicate, zero last", `${attr(value)} ${attr("0")}`],
  ]) {
    test(`output rejects ${reason} ${key} in ${quantity}`, () => {
      const xml = output.replace(original, `${tag} ${replacement}`);
      assert.notEqual(xml, output, `fixture lacks ${original}`);
      const result = compare(xml);
      assert.equal(result.status, "error", `accepted ${replacement} in ${quantity}`);
      assert.equal(result.data, undefined);
      assert.match(result.message, new RegExp(`\\b${key}\\b`));
    });
  }
}

for (const group of ["TRANSLATIONS", "ROTATIONS", "CODE_STRESS", "FROM", "TO"]) {
  test(`two ${group} blocks cannot select one component group by document order`, () => {
    const xml = output.replace(new RegExp(`<${group} [^>]+/>`), "$&$&");
    assert.notEqual(xml, output);
    const result = compare(xml);
    assert.equal(result.status, "error");
    assert.equal(result.data, undefined);
    assert.match(result.message, new RegExp("duplicate " + group));
  });
}

// An internal solver number must behave like a foreign output number.
// All inputs and invented results derive from the public DEMO.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const bend = (station = "") => input.replace(/<PIPINGELEMENT FROM_NODE="20"[^>]+>/,
  tag => tag + '<BEND RADIUS="381" ' + station + '/>' +
  '<FORCESMOMENTS NODE_NUM="30"><VECTOR NUMBER="1" FX="100"/></FORCESMOMENTS>');
const loaded = output.replaceAll("W+T1+P1", "W+T1+P1+F1");
const read = text => {
  const r = JSON.parse(text);
  assert.equal(r.status, "ok", r.message);
  return r.data;
};
const directed = (data, i, a, b) => data.cases[i].rows.filter(r => r.node === a && r.to === b);
const absent = (data, id) => {
  for (const c of data.cases) {
    assert(!c.rows.some(r => r.node === id || r.to === id), c.name + " compared generated N" + id);
    assert(!c.endFactors?.some(r => r.node === id || r.toward === id), "End factors at N" + id);
  }
};
const comparable = data => data.cases.map(({ rows, endFactors, tangentEnds }) => ({ rows, endFactors, tangentEnds }));

// Only the SUS table changes. Motion rows, counts and unrelated load cases stay intact.
function changeSus(table, node) {
  const re = new RegExp("<" + table + '_REPORT [^>]*LOADCASE="CASE 2 [^]*?</' + table + "_REPORT>");
  const xml = loaded.replace(re, block => block.replace('FROM_NODE="20" TO_NODE="30"',
    'FROM_NODE="20" TO_NODE="' + node + '"'));
  assert.notEqual(xml, loaded);
  return xml;
}

// The invented intermediate actions deliberately do not balance. If the
// station is absent, the printed ends across it must still be withheld.
const split = node => loaded.replace(/<(STRESS|GLOBAL_FORCE)_REPORT [^]*?<\/\1_REPORT>/g,
  block => block.replace('NUM_ELEMENTS="7"', 'NUM_ELEMENTS="8"')
    .replace(/<ELEMENT FROM_NODE="20" TO_NODE="30"[^]*?<\/ELEMENT>/, part =>
      part.replace('TO_NODE="30"', 'TO_NODE="' + node + '"') +
      part.replace('FROM_NODE="20"', 'FROM_NODE="' + node + '"')));

for (const [label, compare] of [
  ["benchmark", (src, xml) => compare_caesar_exports(src, xml, false)],
  ["trial", (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}')],
]) {
  const run = (xml, src = bend()) => read(compare(src, xml));
  test(label + " · motion needs a source station even when the mesh uses its number", () => {
    const at = n => loaded.replaceAll('<NODE NUMBER="50">','<NODE NUMBER="'+n+'">');
    const foreign = run(at(999));
    const meshOnly = loaded.replace(/<NODE NUMBER="(\d+)">/g, (_, id) =>
      '<NODE NUMBER="' + (80 + Number(id)) + '">');
    const mismatch = JSON.parse(compare(bend(), meshOnly));
    assert.equal(mismatch.status, "error");
    assert.match(mismatch.message, /share no displacement nodes/);
    for (const n of [90, 100, 130, 160]) {
      const result = run(at(n));
      assert(result.cases[0].unmatched.includes("Motion N" + n));
      assert.deepEqual(comparable(result), comparable(foreign));
    }
    const real = run(at(90), bend('NODE1="90" ANGLE1="45"'));
    assert(real.cases[0].rows.some(r => r.quantity === "Translation" && r.node === 90));
  });
  test(label + " · a SUS stress end cannot use a generated tangent or split the EXP run", () => {
    const foreign = run(changeSus("STRESS", 999)), r = run(changeSus("STRESS", 90));
    assert(directed(foreign, 2, 20, 30).some(x => x.quantity === "S_E"));
    assert(directed(foreign, 2, 30, 20).some(x => x.quantity === "End S_E"));
    absent(r, 90);
    assert(r.cases[1].unmatched.some(x => x.includes("90")));
    assert.deepEqual(comparable(r), comparable(foreign));
  });

  test(label + " · a SUS action cannot use a generated tangent or split the OPE actions", () => {
    const foreign = run(changeSus("GLOBAL_FORCE", 999)), r = run(changeSus("GLOBAL_FORCE", 90));
    for (const [a,b] of [[20,30],[30,20]])
      assert.deepEqual(directed(foreign, 0, a, b).map(x => x.quantity), ["End force", "End moment"]);
    absent(r, 90);
    assert(r.cases[1].unmatched.some(x => x.includes("90")));
    assert.deepEqual(comparable(r), comparable(foreign));
  });

  test(label + " · a generated arc point cannot hide unbalanced intermediate actions", () => {
    const foreign = run(split(999)), r = run(split(100));
    assert(foreign.cases[1].unmatched.some(x => x.includes("unbalanced actions")));
    assert(directed(foreign, 1, 20, 30).some(x => x.quantity === "S_L"));
    absent(r, 100);
    assert(r.cases[1].unmatched.some(x => x.includes("unbalanced actions")));
    assert.deepEqual(comparable(r), comparable(foreign));
  });

  test(label + " · an explicit physical arc station still supplies directed ends", () => {
    const r = run(split(90), bend('NODE1="90" ANGLE1="45"'));
    for (const other of [20,30]) {
      const quantities = i => directed(r, i, 90, other).map(x => x.quantity);
      assert.deepEqual(quantities(0), ["End force", "End moment"]);
      assert(quantities(1).includes("End S_L"));
      assert(quantities(2).includes("End S_E"));
    }
  });
}

test("reducer trial · a generated midpoint cannot become a reported stress or action end", () => {
  const src = readFileSync(new URL("../../docs/examples/commercial-review/DEMO_REDUCER_INPUT.XML", import.meta.url), "utf8");
  const run = n => read(compare_caesar_trial(src,
    output.replaceAll('FROM_NODE="10" TO_NODE="20"', 'FROM_NODE="10" TO_NODE="' + n + '"'),
    '{"inferReducers":true}'));
  const r = run(90), foreign = run(999);
  assert(foreign.cases[1].rows.some(x => x.quantity === "End S_L"));
  absent(r, 90);
  assert.deepEqual(comparable(r), comparable(foreign));
});

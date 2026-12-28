// Synthetic hanger declarations on the public DEMO. No browser required.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, import_text_and_solve_json, caesar_geometry_reference,
  compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";
import { withSusReactions } from "./commercial-reaction-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const add = attrs => input.replace("</PIPINGELEMENT>", "<HANGER " + attrs + "/>\n</PIPINGELEMENT>");
const labeled = output.replaceAll("W+T1+P1", "W+T1+P1+H").replaceAll("W+P1", "W+P1+H");
const compare = {
  geometry: caesar_geometry_reference,
  benchmark: (src, xml) => compare_caesar_exports(src, xml, false),
  trial: (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}'),
};
const data = 'NUM_HGR="1" HOT_LOAD="1000" COLD_LOAD="1000"';
const invalid = [data, 'NODE="-1.010100" ' + data, 'NODE="0" ' + data, 'NODE="-20" ' + data,
  'NODE="0"', 'NODE="-20"', 'COLD_LOAD="0"', 'HOT_LOAD="0"', 'NUM_HGR="1"', 'CNODE="30"', 'TAG="H-20"'];
const empty = ["", 'CNODE="0"', 'NODE="-1.010100" CNODE="-1.010100" NUM_HGR="-1.010100" ' +
  'COLD_LOAD="-1.010100" HOT_LOAD="-1.010100" TAG="  "'];

function importWarnings(attrs) {
  const r = JSON.parse(import_text_and_solve_json(add(attrs)));
  assert.equal(r.status, "ok", r.message);
  return r.data.warnings.filter(w => w.code === "ciiRestraintSkipped");
}

test("ordinary XML import warns on each populated hanger without a valid destination", () => {
  for (const attrs of invalid) {
    const warnings = importWarnings(attrs);
    assert.equal(warnings.length, 1, attrs);
    assert.match(warnings[0].message, /HANGER.*NODE/);
    assert.equal(warnings[0].line, 6);
  }
  for (const attrs of [...empty, 'NODE="20" ' + data]) assert.deepEqual(importWarnings(attrs), []);
});

for (const [path, run] of Object.entries(compare)) {
  test(path + " · missing hanger nodes cannot become an empty H term or disappear from stiffness", () => {
    for (const attrs of invalid) {
      for (const xml of [output, labeled]) {
        const r = JSON.parse(run(add(attrs), xml));
        assert.equal(r.status, "error", attrs);
        assert.equal(r.data, undefined);
        assert.match(r.message, /input line 6: .*HANGER.*NODE/);
      }
    }
  });

  test(path + " · empty hanger slots leave the pair unchanged", () => {
    const baseline = JSON.parse(run(input, labeled));
    assert.equal(baseline.status, "ok", baseline.message);
    for (const attrs of empty) {
      const r = JSON.parse(run(add(attrs), labeled));
      assert.equal(r.status, "ok", r.message);
      assert.deepEqual(r.data.cases, baseline.data.cases);
      if (path !== "geometry") assert.deepEqual(r.data.replayBasis.gravity, baseline.data.replayBasis.gravity);
    }
  });
}

test("fractional hanger nodes are never rounded onto the pipe, even on generic import", () => {
  const src = add('NODE="20.5" ' + data);
  for (const run of [s => import_text_and_solve_json(s), ...Object.values(compare)]) {
    const r = JSON.parse(run(src, output));
    assert.equal(r.status, "error");
    assert.match(r.message, /invalid numeric attribute NODE on <HANGER>/);
  }
});

test("a design report cannot replace a missing input destination or mask a second broken hanger", () => {
  const design = '<HANGER_REPORT NUM_HANGERS="1"><HANGER NODE="20" NUMREQUIRED="1" VERT_MOVEMENT="-40" ' +
    'HOT_LOAD="7000" TH_INSTALL_LOAD="6000" SPRING_RATE="250" LOAD_CNVCON="4.448222" ' +
    'MOVEMENT_CNVCON="25.4" SPRING_CNVCON="1.751269"/></HANGER_REPORT>';
  const xml = withSusReactions(labeled.replace("</PIPINGMODEL>", design + "</PIPINGMODEL>"),
    [[20, "Spring hanger", 0, -1000, 0]]);
  const valid = add('NODE="20" ' + data);
  const extra = valid.replace("</PIPINGELEMENT>", "<HANGER " + data + "/></PIPINGELEMENT>");
  for (const run of [compare.benchmark, compare.trial]) {
    const complete = JSON.parse(run(valid, xml));
    assert.equal(complete.status, "ok", complete.message);
    assert.equal(complete.data.replayBasis.gravity[0].restraints, 3);
    assert.match(JSON.parse(run(valid, output)).message, /HANGER_REPORT/);
    for (const src of [add(data), extra]) {
      const r = JSON.parse(run(src, xml));
      assert.equal(r.status, "error");
      assert.match(r.message, /input line [67]: .*HANGER.*NODE/);
    }
  }
});

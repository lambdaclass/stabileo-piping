// Source node identities on the public DEMO. No browser required.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, caesar_geometry_reference, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const insert = (from, record, src = input) =>
  src.replace(new RegExp('<PIPINGELEMENT FROM_NODE="' + from + '"[^>]+>'), tag => tag + record);
const bend = (node, angle = 0, extra = "") =>
  '<BEND RADIUS="381" NODE1="' + node + '" ANGLE1="' + angle + '" ' + extra + '/>';
const onArc = output.replaceAll('<NODE NUMBER="50">', '<NODE NUMBER="91">');
const force = '<FORCESMOMENTS NODE_NUM="50"><VECTOR NUMBER="1" FX="100"/></FORCESMOMENTS>';
const loaded = output.replaceAll("W+T1+P1", "W+T1+P1+F1");

const motion = (r, id) => r.data.cases[0].rows.find(row => row.quantity === "Translation" && row.node === id);
function welded(reverse, both, angle = 0) {
  // Two 381 mm tangents meet at N35. Expanding the first one joins N35 to N30.
  const first = both ? bend(35, 90) : '<BEND RADIUS="381"/>';
  const split = insert(20, first).replace('NUMELT="7"', 'NUMELT="8"')
    .replace(/<PIPINGELEMENT FROM_NODE="30"[^]*?<\/PIPINGELEMENT>/, tag => {
      const part = tag.replace('DELTA_Y="2000"', 'DELTA_Y="381"');
      return part.replace('TO_NODE="40"', 'TO_NODE="35"') + part.replace('FROM_NODE="30"', 'FROM_NODE="35"');
    });
  const src = insert(35, bend(35, angle), split);
  if (!reverse) return src;
  const elements = /<PIPINGELEMENT [^]*?<\/PIPINGELEMENT>/g;
  const rows = src.match(elements);
  return src.replace(elements, () => rows.pop());
}

for (const [path, run] of [
  ["geometry", caesar_geometry_reference],
  ["benchmark", (src, xml) => compare_caesar_exports(src, xml, false)],
  ["trial", (src, xml) => compare_caesar_trial(src, xml, '{"frictionless":true}')],
]) {
  const read = (src, xml = output) => JSON.parse(run(src, xml));
  test(path + " · an unrelated pipe endpoint cannot double as a bend station", () => {
    for (const [node, angle] of [[50, 0], [50, 45], [20, 0], [30, 0], [40, 90]]) {
      const result = read(insert(20, bend(node, angle)));
      assert.equal(result.status, "error", "station N" + node);
      assert.match(result.message, new RegExp("Ambiguous BEND station N" + node));
    }
    const r = read(insert(20, bend(50) + force), loaded);
    assert.equal(r.status, "error");
    assert.match(r.message, /Ambiguous BEND station N50/);
  });

  test(path + " · one station number cannot select two different points", () => {
    for (const src of [
      insert(20, bend(91, 0, 'NODE2="91" ANGLE2="45"')),
      insert(20, bend(91, 45, 'NODE2="91" ANGLE2="0"')),
      insert(40, bend(91), insert(20, bend(91))),
    ]) {
      const result = read(src, onArc);
      assert.equal(result.status, "error");
      assert.match(result.message, /Ambiguous BEND station N91/);
    }
  });

  test(path + " · welded tangents keep their load destination in either element order", () => {
    const atWeld = output.replaceAll('<NODE NUMBER="50">', '<NODE NUMBER="35">');
    for (const reverse of [false, true]) {
      const wrong = read(welded(reverse, false, 15), atWeld);
      assert.equal(wrong.status, "error");
      assert.match(wrong.message, /Ambiguous BEND station N35/);
      for (const both of [false, true]) {
        const src = welded(reverse, both);
        const r = read(src, atWeld);
        assert.equal(r.status, "ok", r.message);
        if (path === "geometry") continue;
        assert(r.data.notes.some(n => /Review BEND station N35.*N30/.test(n)));
        assert(!motion(r, 35));
        assert(r.data.cases[0].unmatched.includes("Motion N35"));
        const at = n => read(insert(35, force.replace('NODE_NUM="50"', 'NODE_NUM="' + n + '"'), src), loaded);
        const target = motion(at(30), 30).calculated;
        assert.notDeepEqual(target, motion(r, 30).calculated);
        assert.deepEqual(motion(at(35), 30).calculated, target);
      }
    }
  });

  test(path + " · keep a unique original endpoint and flag unconfirmed stations", () => {
    const turn = dx => input.replace('DELTA_X="0" DELTA_Y="2000"', 'DELTA_X="' + dx + '" DELTA_Y="2000"');
    const skew = 2000 * Math.tan(.01 * Math.PI / 180);
    for (const [dx, radius] of [[skew, 381], [0, 3000]]) {
      // 90° specified on an 89.99° arc, or a tangent longer than the adjacent run.
      const tag = bend(30, 90).replace('RADIUS="381"', 'RADIUS="' + radius + '"');
      const r = read(insert(20, tag, turn(dx)));
      assert.equal(r.status, "ok", r.message);
      if (path !== "geometry") {
        const control = read(insert(20, '<BEND RADIUS="' + radius + '"/>', turn(dx)));
        assert.deepEqual(motion(r, 30).calculated, motion(control, 30).calculated);
        assert(r.data.notes.some(n => /Review BEND station N30/.test(n)));
      }
    }
    for (const src of [insert(20, bend(30, 45), turn(skew)), insert(20, bend(30, 90), turn(-skew))]) {
      const r = read(src);
      assert.equal(r.status, "error");
      assert.match(r.message, /Ambiguous BEND station N30/);
    }
  });

  if (path !== "geometry") test(path + " · a shallow far angle cannot redirect N30 to mid-arc", () => {
    const shallow = input.replace('DELTA_X="0" DELTA_Y="2000"',
      'DELTA_X="2000" DELTA_Y="' + 2000 * Math.tan(.9 * Math.PI / 180) + '"');
    const at = station => read(insert(20, '<BEND RADIUS="10000" ' + station + '/>', shallow));
    const far = motion(at(""), 30).calculated;
    assert.deepEqual(motion(at('NODE1="30" ANGLE1="0.9"'), 30).calculated, far);
    assert.deepEqual(motion(at('NODE1="30" ANGLE1="0.91"'), 30).calculated, far);
    const station = angle => read(insert(20, '<BEND RADIUS="10000" NODE1="91" ANGLE1="' + angle + '"/>', shallow), onArc);
    const middle = motion(station(.45), 91).calculated;
    assert.notDeepEqual(middle, far);
    const near = motion(station(0), 91).calculated;
    assert.notDeepEqual(near, middle);
    assert.deepEqual(motion(station(.0001), 91).calculated, near);
    assert.deepEqual(motion(station(-2.0202), 91).calculated, middle);
    for (const angle of [.1, .85, .9, .91, -2.0205]) {
      const r = station(angle);
      assert.equal(r.status, "ok", r.message);
      assert(!motion(r, 91), "no physical reading at " + angle);
      assert(r.data.cases[0].unmatched.includes("Motion N91"));
      if (angle === .91) assert(r.data.notes.some(n => /Review BEND station N91/.test(n)));
    }
  });

  test(path + " · tangent endpoints, aliases and repeated declarations of one point remain usable", () => {
    // The two legs meet at 90 degrees. With a length of 381 mm the corresponding
    // tangent is absorbed by the 381 mm radius, as decided by the importer.
    for (const src of [
      insert(20, bend(20)).replace('DELTA_X="1500"', 'DELTA_X="381"'),
      insert(20, bend(40, 90)).replace('DELTA_Y="2000"', 'DELTA_Y="381"'),
      insert(20, bend(30, 90)),
      insert(20, bend(91, 0, 'NODE2="91" ANGLE2="0"')),
      insert(20, bend(91, 45, 'NODE2="91" ANGLE2="-2.0202"')),
    ]) {
      const r = read(src);
      assert.equal(r.status, "ok", r.message);
    }
    const clean = insert(20, bend(91));
    const pipe = read(clean), station = read(clean, onArc);
    assert.equal(pipe.status, "ok", pipe.message);
    assert.equal(station.status, "ok", station.message);
    if (path !== "geometry") {
      assert.notDeepEqual(motion(pipe, 50).calculated, motion(station, 91).calculated);
    }
  });
}

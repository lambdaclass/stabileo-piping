// Synthetic fragments exercise the stand-alone reader used by the offline rerun kit.
// The browser uses the checked Rust reference instead.
import test from "node:test";
import assert from "node:assert/strict";
import { readOutput } from "../src/rotation-pair.mjs";

const label = 'LOADCASE="CASE 1 (OPE) W+T1"';
const force = '<FORCES FX="25" FY="0" FZ="-1250" UNITS="N." CNVCON="4.448222"/>';
const rest = '<RESTRAINT NODE="5" TYPE="Rigid +Z">' + force + '</RESTRAINT>';
const translation = '<TRANSLATIONS DX="-1.0101" DY="2" DZ="0" UNITS="mm." CNVCON="25.4"/>';
const rotation = '<ROTATIONS RX="0" RY="0" RZ="90" UNITS="deg."/>';
const node = '<NODE NUMBER="5">' + translation + rotation + '</NODE>';
const motion = '<DISPLACEMENT_REPORT ' + label + ' NUM_NODES="1">' + node + '</DISPLACEMENT_REPORT>';
const loads = '<RESTRAINT_REPORT ' + label + ' NUM_RESTRAINTS="1">' + rest + '</RESTRAINT_REPORT>';

test("A repeat of a complete metric report cannot double the reaction or discard a legitimate second restraint", () => {
  const guide = rest.replace("Rigid +Z", "Rigid GUI").replace("-1250", "0");
  const both = loads.replace('NUM_RESTRAINTS="1"', 'NUM_RESTRAINTS="2"').replace(rest, rest + guide);
  const expected = readOutput(motion + both);
  const reordered = both.replace('FX="25" FY="0"', 'FY="0" FX="25"');
  assert.deepEqual(readOutput(motion + both + reordered + motion), expected);
  assert.deepEqual(expected[0].restraints.map(r => r.force), [[0.025, 0, -1.25], [0.025, 0, 0]]);
  assert.deepEqual(expected[0].motion.get(5).translation, [-1.0101 * 0.001, 0.002, 0]);
  assert.equal(expected[0].motion.get(5).rotation[2], Math.PI / 2);
  assert.throws(() => readOutput(both + both.replace(rest + guide, guide + rest)), /conflicting copies/);
});

test("Conflicting copies fail before aggregation, even if forces cancel or displacement nodes are disjoint", () => {
  for (const [block, from, to, reason] of [
    [loads, "-1250", "1250", /RESTRAINT_REPORT.*conflicting/],
    [loads, 'TYPE="Rigid +Z"', 'TYPE="Rigid GUI"', /RESTRAINT_REPORT.*conflicting/],
    [motion, 'DY="2"', 'DY="2.000001"', /DISPLACEMENT_REPORT.*conflicting/],
    [motion, 'NUMBER="5"', 'NUMBER="7"', /DISPLACEMENT_REPORT.*conflicting/],
  ]) {
    const changed = block.replace(from, to);
    assert.notEqual(changed, block);
    for (const xml of [block + changed, changed + block]) assert.throws(() => readOutput(xml), reason);
  }
  assert.throws(() => readOutput(motion + loads.replace("CASE 1", "CASE 01").replace("W+T1", "W+T2")), /case/i);
});

test("Declared direct row counts must be valid even on empty reports. Omitted counts remain optional", () => {
  for (const [xml, field] of [[motion, "NUM_NODES"], [loads, "NUM_RESTRAINTS"]]) {
    const attr = field + '="1"';
    for (const count of ["", "-1", "0", "2", "1.0", "bad"])
      assert.throws(() => readOutput(xml.replace(attr, field + '="' + count + '"')), new RegExp(field));
    assert.deepEqual(readOutput(xml.replace(attr, "")), readOutput(xml));
  }
  const empty = '<DISPLACEMENT_REPORT LOADCASE="CASE 2 (SUS) W" NUM_NODES="0"/>';
  assert.deepEqual(readOutput(empty + motion), readOutput(motion));
  assert.throws(() => readOutput(empty.replace('"0"', '"1"') + motion), /NUM_NODES/);
  assert.throws(() => readOutput(motion.replace(node, "<OTHER>" + node + "</OTHER>")), /NUM_NODES/);
});

test("Reject duplicate groups and attributes, invalid IDs, malformed rows and incompatible metric factors", () => {
  for (const xml of [
    motion.replace(translation, translation + translation),
    motion.replace(node, node + node).replace('NUM_NODES="1"', 'NUM_NODES="2"'),
    loads.replace(force, force + "<MOMENTS/><MOMENTS/>"),
    motion.replace(rotation, rotation + rotation),
    loads.replace(force, force + force),
    loads.replace('FY="0"', 'FY="0" FY="1"'),
    motion.replace('NUMBER="5"', 'NUMBER="5.5"'),
    loads.replace('NODE="5"', 'NODE=""'),
    motion.replace(node, '<NODE NUMBER="5"/>'),
    loads.replace("</RESTRAINT>", ""),
    motion.replace('CNVCON="25.4"', 'CNVCON="2.54"'),
    loads.replace('CNVCON="4.448222"', 'CNVCON="0.004448222"'),
  ]) assert.throws(() => readOutput(xml));
  const legacy = (motion + loads).replaceAll(/ CNVCON="[^"]*"/g, "");
  assert.deepEqual(readOutput(legacy), readOutput(motion + loads));
});

test("Commented and CDATA rows contribute no loads. Two model blocks cannot form one comparison", () => {
  const model = body => "<PIPINGMODEL>" + body + "</PIPINGMODEL>";
  const wrap = body => '<CAESARII XML_TYPE="Output">' + body + "</CAESARII>";
  const noise = "<!--" + loads + "--><![CDATA[" + loads + "]]>";
  assert.deepEqual(readOutput(wrap(model(noise + motion + loads))), readOutput(motion + loads));
  assert.throws(() => readOutput(wrap(model(motion) + model(loads))), /PIPINGMODEL/);
  assert.throws(() => readOutput(wrap(model(motion)) + loads), /models/);
});

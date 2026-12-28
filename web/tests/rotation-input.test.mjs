// The metric reader and the imported model must see the same section on the same run.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { readInput, readOutput, pressureStretch } from "../src/rotation-pair.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const demo = (name) => read("../../docs/examples/commercial-review/DEMO_" + name + ".XML").toString();
const xml = demo("INPUT");
const cases = readOutput(demo("OUTPUT"));
const imported = (content) => JSON.parse(execute_command_json(JSON.stringify({ command: "importCaesarXml", content })));
const ids = (rows) => rows.map(({ from, to }) => [from, to]);
const original = readInput(xml);

function wall(source, from, attribute) {
  const changed = source.replace(new RegExp('(FROM_NODE="' + from + '"[^>]*?)WALL_THICK="7.11"'), "$1" + attribute);
  assert.notEqual(changed, source);
  return changed;
}

function checkSections(source, expected) {
  const result = imported(source);
  assert.equal(result.status, "ok", result.message);
  const { edges, stressData } = result.data.network;
  const { elements } = readInput(source);
  assert.deepEqual(ids(edges), ids(original.elements));
  assert.deepEqual(ids(elements), ids(edges));
  for (const [i, edge] of edges.entries()) {
    const mm = stressData.sections[edge.id].wallM * 1000;
    assert.ok(Math.abs(mm - expected[i]) < 1e-9);
    assert.equal(elements[i].WALL_THICK, expected[i], 'Wall thickness in mm for ' + edge.from + ' to ' + edge.to);
  }
}

const changed = wall(xml, 60, 'WALL_THICK="10.97"');
const expected = [7.11, 7.11, 7.11, 7.11, 7.11, 10.97, 7.11];
const stretch = (source) => pressureStretch(readInput(source), cases);

test("A wall change on 60 to 70 affects the pressure diagnostic without changing any endpoint", () => {
  checkSections(xml, Array(7).fill(7.11));
  checkSections(changed, expected);
  assert.ok(Number.isFinite(stretch(xml)) && Number.isFinite(stretch(changed)));
  assert.notEqual(stretch(changed), stretch(xml));
});

for (const attribute of ["WALL_THICK='10.97'", 'WALL_THICK = "10.97"', "WALL_THICK = '10.97'"]) {
  test("A real section change cannot become an inherited value with " + attribute, () => {
    const source = wall(xml, 60, attribute);
    checkSections(source, expected);
    assert.equal(stretch(source), stretch(changed));
  });
}

test("Omitted and CAESAR blank wall fields inherit the last explicit change", () => {
  for (const attribute of ["", 'WALL_THICK="-1.010100"']) {
    checkSections(wall(changed, 70, attribute), [...expected.slice(0, -1), 10.97]);
  }
});

test("Single quotes and XML whitespace preserve units, node IDs, geometry and restraints", () => {
  const formatted = changed.replace(/([\w-]+)="([^"']*)"/g, "$1 = '$2'");
  assert.notEqual(formatted, changed);
  assert.deepEqual(readInput(formatted), readInput(changed));
});

for (const [label, before, comment] of [
  ["element", "<PIPINGELEMENT", '<PIPINGELEMENT FROM_NODE="90" TO_NODE="100" WALL_THICK="12"/>'],
  ["fittings", "</PIPINGELEMENT>", '<RIGID WEIGHT="22"/><BEND NODE1="77" ANGLE1="30"/>'],
  ["support and motion", "</PIPINGELEMENT>", '<RESTRAINT NODE="10" TYPE="0" CNODE="90"/><DISPLACEMENTS NODE_NUM="10"><VECTOR NUMBER="1" DX="10"/></DISPLACEMENTS>'],
  ["units", "<LENGTH ", '<LENGTH LABEL="in."/>'],
]) {
  test("A commented " + label + " record cannot change the input", () => {
    const source = xml.replace(before, "<!-- " + comment + " -->\n" + before);
    assert.notEqual(source, xml);
    assert.deepEqual(readInput(source), original);
  });
}

for (const duplicate of ['WALL_THICK="7.11"', "WALL_THICK = '10.97'"]) {
  test("Reject duplicate section attributes even when the second is " + duplicate, () => {
    const source = wall(xml, 60, 'WALL_THICK="7.11" ' + duplicate);
    const result = imported(source);
    assert.equal(result.status, "error");
    assert.match(result.message, /duplicate/i);
    assert.throws(() => readInput(source), /duplicate/i);
  });
}

test("character references, quoted delimiters, CDATA and processing instructions keep a section unambiguous", () => {
  const encoded = wall(xml, 60, 'WALL_THICK="1&#48;&#x2e;97" NOTE="> 10"');
  const noise = '<![CDATA[<RESTRAINT NODE="80" TYPE="0"/>]]><?note <PIPINGELEMENT FROM_NODE="50"/> ?>';
  checkSections(encoded, expected);
  assert.deepEqual(readInput(encoded.replace("<UNITS>", noise + "<UNITS>")), readInput(changed));
});

test("a malformed number must not be inherited and a detached record must not alter a model", () => {
  for (const value of ["", "NaN", "1E309", "12mm", "0x10"]) {
    const invalid = wall(changed, 70, 'WALL_THICK="' + value + '"');
    assert.equal(imported(invalid).status, "error");
    assert.throws(() => readInput(invalid), /WALL_THICK/);
  }
  assert.throws(() => readInput(xml.replace('FROM_NODE="10"', 'FROM_NODE="10.5"')), /FROM_NODE/);
  assert.throws(() => readInput(xml.replace('FROM_NODE="10"', "")), /endpoint/);
  assert.throws(() => readInput(xml + xml), /PIPINGMODEL/);
  assert.throws(() => readInput(xml + '<RESTRAINT NODE="80" TYPE="0"/>'), /models/);
  assert.throws(() => readInput(xml.replace("</PIPINGMODEL>", "")), /Malformed/);
  assert.throws(() => readInput(xml.slice(0, xml.indexOf("</PIPINGMODEL>"))), /Truncated/);
});

test("movement vectors use their own record and reject ambiguous vector numbers", () => {
  const motion = (v) => xml.replace("</PIPINGELEMENT>", "<DISPLACEMENTS NODE_NUM='10'>" + v + "</DISPLACEMENTS></PIPINGELEMENT>");
  const v = "<VECTOR NUMBER='1.0000' DX = '125' DY = '0' DZ='0'/>";
  const result = readInput(motion(v));
  assert.equal(result.travel[1], 0.125);
  assert.deepEqual(result.vectors, [{node:10, number:1, xyz:[0.125, 0, 0], block:1,
    present:[true,true,true,false,false,false], turn:false}]);
  assert.throws(() => readInput(motion(v + v)), /Duplicate VECTOR/);
});

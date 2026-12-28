import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lineDxf } from "../src/line-dxf.ts";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";
import { normalizeBundle } from "../src/types.ts";

const file = new URL("../../docs/examples/cooling-water-review.json", import.meta.url);
const net = normalizeBundle(JSON.parse(readFileSync(file, "utf8"))).network;
const all = lineSchedule(net, () => undefined);
const info = { project: net.name, title: "All runs", revision: "C2", warningCount: 3, networkSha256: "a".repeat(64) };

// Read group-code pairs, preserving blank DXF values and repeated subclass markers.
function read(dxf) {
  assert.match(dxf, /^(?:[ -~]*\r\n)+$/);
  assert.ok(dxf.endsWith("0\r\nEOF\r\n"));
  const lines = dxf.slice(0, -2).split("\r\n");
  assert.equal(lines.length % 2, 0);
  const records = [], header = new Map();
  let record, section;
  for (let i = 0; i < lines.length; i += 2) {
    assert.match(lines[i], /^\d+$/);
    const code = Number(lines[i]), value = lines[i + 1];
    if (code === 0) {
      if (value === "SECTION") section = lines[i + 3];
      if (value === "ENDSEC") section = undefined;
      record = { type: value, section, subclasses: [] };
      records.push(record);
    }
    if (code === 9) header.set(value, lines[i + 3]);
    if (code === 100) record.subclasses.push(value);
    record[code] = value;
  }
  assert.equal(records.filter(r => r.type === "EOF").length, 1);
  const entities = records.filter(r => r.section === "ENTITIES" && r.type !== "SECTION");
  const layer = name => entities.filter(e => e[8] === name);
  const labels = name => layer(name).filter(e => e.type === "TEXT").map(e => e[1]);
  return { header, records, entities, layer, labels };
}

test("R2000 exports every model axis 1:1 in mm, including components beyond the first sheet", () => {
  const source = structuredClone(all);
  const file = lineDxf(all, info);
  assert.equal(file, lineDxf(all, info));
  assert.deepEqual(all, source);
  const { header, records, entities, layer, labels } = read(file);
  assert.equal(header.get("$ACADVER"), "AC1015");
  assert.equal(header.get("$INSUNITS"), "4");
  assert.equal(header.get("$MEASUREMENT"), "1");
  const names = records.filter(r => r.type === "LAYER").map(r => r[2]);
  assert.deepEqual(names, ["0", "AXES", "COMPONENTS", "LENGTHS", "NODES", "SUPPORTS", "TRACE"]);
  const handles = records.filter(r => r[5] && r.section !== "HEADER").map(r => r[5]);
  assert.equal(new Set(handles).size, handles.length);
  const owner = records.find(r => r.type === "BLOCK_RECORD" && r[2] === "*Model_Space")[5];
  for (const e of entities) {
    assert.equal(e[330], owner);
    assert.ok(names.includes(e[8]));
    assert.ok(["LINE", "POINT", "TEXT"].includes(e.type));
    assert.equal(e.subclasses[0], "AcDbEntity");
  }
  assert.equal(layer("AXES").length, 18);
  assert.equal(layer("COMPONENTS").length, 1);
  assert.equal(labels("LENGTHS").length, 19);
  const axes = entities.filter(e => e.type === "LINE");
  for (const [i, row] of all.rows.entries()) {
    const line = axes[i];
    assert.equal(line[8], row.kind === "Pump" ? "COMPONENTS" : "AXES");
    for (const [code, node] of [[10, row.from], [11, row.to]]) {
      assert.deepEqual([0, 10, 20].map(k => +line[code + k]), node.position.map(v => v * 1000));
    }
    const length = labels("LENGTHS")[i].split(/\s+/);
    assert.deepEqual(length.slice(0, 4), ["E" + row.id, String(+(row.lengthM * 1000).toFixed(3)), "mm", "N" + row.from.id + "-N" + row.to.id]);
  }
  assert.equal(layer("NODES").filter(e => e.type === "POINT").length, net.nodes.length);
  assert.equal(new Set(labels("NODES")).size, net.nodes.length);
  assert.equal(labels("SUPPORTS").length, all.supports);
  assert.equal(labels("SUPPORTS").filter(s => s.startsWith("N4 ")).length, 1);
});

test("a planning spool retains its exact run IDs, original lengths and in-scope trace", () => {
  const line = lineGroups(all).find(g => g.number === "CW-101").schedule;
  const [spool] = planSpools(net, line, [4]);
  const { labels, layer } = read(lineDxf(spool.line, {
    ...info, title: line.name, spool: spool.id, breaks: [4, 6], draft: true, historyLabel: "Alternative B",
    check: "2 unresolved", designCheck: "No scenarios", nozzles: ["N1 IN"],
    welds: [
      { id: "W-1", node: 4, place: "shop", detail: "Joint A", source: "ISO-12" },
      { id: "W-2", node: 6, place: "field", detail: "Joint B", source: "ISO-13" },
    ],
  }));
  assert.deepEqual(labels("NODES"), ["N1", "N2", "N3", "N4"]);
  assert.equal(layer("AXES").length, 3);
  assert.equal(layer("COMPONENTS").length, 0);
  assert.match(labels("LENGTHS")[0], /^E1\s+600 mm/); // 371 mm between tangents
  const trace = labels("TRACE").join("\n");
  assert.match(labels("TRACE")[0], /REVIEW ONLY.*UNSAVED DRAFT/);
  assert.ok(layer("TRACE").every(e => +e[20] < 0 && +e[40] > 0));
  for (const token of ["REVIEW ONLY", "AXES", "NOT FOR CUTTING OR FABRICATION", "1:1 in mm", "WCS +Z up",
    "CW-101", spool.id, "C2", "UNSAVED DRAFT", info.networkSha256, "Import warnings 3", "Alternative B",
    "Planning splits N4", "W-1", "Joint A", "ISO-12", "2 unresolved", "No scenarios", "N1 IN"]) assert.ok(trace.includes(token), token);
  assert.doesNotMatch(trace, /W-2|N6|ISO-13/);
});

test("a 3D bend chord stays a chord and a vertical run retains its actual elevation", () => {
  const scope = structuredClone(all);
  scope.rows = scope.rows.slice(0, 2);
  const [chord, riser] = scope.rows;
  chord.kind = "Bend chord";
  chord.against = true;
  chord.from.position = [-2, 0.25, -1];
  chord.to.position = riser.from.position = [1, 0.25, 3];
  riser.to.position = [1, 0.25, 5];
  chord.lengthM = 5;
  riser.lengthM = 2;
  const { layer, labels } = read(lineDxf(scope, info));
  assert.deepEqual(layer("AXES").map(e => [10,20,30,11,21,31].map(c => +e[c])), [
    [-2000,250,-1000,1000,250,3000], [1000,250,3000,1000,250,5000],
  ]);
  assert.match(labels("LENGTHS")[0], /5000 mm.*Bend chord/);
  assert.match(labels("LENGTHS")[1], /2000 mm/);
  assert.equal(+layer("LENGTHS")[1][30], 4000);
  assert.equal(new Set(layer("NODES").filter(e => e.type === "TEXT").map(e => e[20])).size, 3);
});

test("Unicode, control codes, CAD escapes and long trace fields cannot inject DXF records", () => {
  const hostile = "Água 施工 💧\\U+1234 %%d ^I\r\n0\nEOF\n\u202e\x00\ud800" + "角".repeat(500);
  const { labels, records } = read(lineDxf(all, { ...info, project: hostile }));
  const trace = labels("TRACE");
  assert.ok(trace.every(t => t.length <= 240 && !/\\U\+[0-9A-F]{0,3}$/.test(t)));
  assert.ok(trace[2].includes("\\U+00C1gua \\U+65BD\\U+5DE5 \\U+D83D\\U+DCA7\\U+005CU+1234 \\U+0025\\U+0025d \\U+005EI"));
  assert.ok(trace[2].includes("\\U+FFFD"));
  assert.equal(trace.join("").split("\\U+89D2").length - 1, 500);
  assert.equal(records.filter(r => r.type === "ENDSEC").length, 4);
});

test("invalid coordinates, inconsistent endpoints and missing lengths block the entire scope", () => {
  assert.throws(() => lineDxf({ ...all, rows: [] }, info), /No runs/);
  for (const value of [undefined, [1, 2], [0, NaN, 0], [0, 0, Infinity], [0, 0, Number.MAX_VALUE]]) {
    const s = structuredClone(all);
    s.rows.at(-1).to.position = value;
    assert.throws(() => lineDxf(s, info), /Missing coordinates.*N18/);
  }
  for (const value of [undefined, NaN, 0, -1, 123]) {
    const s = structuredClone(all);
    s.rows.at(-1).lengthM = value;
    assert.throws(() => lineDxf(s, info), /length.*E17/);
  }
  const s = structuredClone(all);
  s.rows[1].from.position = [1, 2, 3];
  assert.throws(() => lineDxf(s, info), /Conflicting.*N2/);
  s.rows[1].id = 1;
  assert.throws(() => lineDxf(s, info), /duplicate run E1/);
});

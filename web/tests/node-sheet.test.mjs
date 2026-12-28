import { test } from "node:test";
import assert from "node:assert/strict";
import { nodeCells, nodeWorksheet, writeNodes } from "../src/node-sheet.ts";
import { parseSheetPaste, pipeRange } from "../src/pipe-sheet.ts";

function example() {
  return {
    nodes: Array.from({ length: 130 }, (_, i) => ({
      id: 10 + i * 3, name: "Point " + i, position: [i, 2, 3.123456789012345],
      support: { kind: "guide", friction: 0.3, clearanceM: 0.00012345678901234567 },
      hydraulic: { kind: "junction", demandM3S: 0.03 },
      externalLoadKn: [1, 0, 4, 0, 0, -10],
    })),
    edges: [{ id: 1, from: 10, to: 13 }, { id: 7, from: 13, to: 16 }],
    stressData: { cases: { HOT: { loads: { 10: [0, 0, 1, 2, 3, 4] } } } },
    linePlans: [{ name: "HOT" }],
  };
}
function paste(rows, i, j, text, draft = new Map()) {
  const { range, data } = parseSheetPaste(pipeRange(i, j), text);
  return writeNodes(rows, draft, range, data);
}

test("filtered fill across pages follows immutable IDs, preserving full precision and unrelated fields", () => {
  const net = example(), before = structuredClone(net);
  const rows = net.nodes.filter((_, i) => i % 2);
  const first = paste(rows, 58, 6, ".125");
  const draft = writeNodes(rows, first, pipeRange(62, 6, 58, 6));
  const candidate = nodeWorksheet(net).apply(draft);
  const expected = structuredClone(net);
  for (const node of expected.nodes) if (rows.slice(58, 63).some(n => n.id === node.id)) node.support.friction = 0.125;
  assert.deepEqual(candidate, expected);
  assert.equal(first.size, 1);
  candidate.nodes[0].externalLoadKn[0] = 99;
  assert.deepEqual(net, before);
  assert.throws(() => paste(rows, 64, 6, "1\n2", draft), /exceeds/);
  assert.throws(() => paste(rows, 0, 7, "a\tb", draft), /exceeds/);
  assert.throws(() => paste(rows, 0, 0, "a\tb\nc", draft), /rectangular/);
  assert.equal(draft.size, 5);
});

test("an invalid row, unsupported type or collapsed run blocks the whole candidate", () => {
  const net = example(), before = structuredClone(net), sheet = nodeWorksheet(net);
  const draft = paste(net.nodes, 0, 0, "New tag\t-2.3\r\nBad row\t2\r\n");
  assert.throws(() => sheet.apply(draft), /N13.*E7/);
  const both = paste(net.nodes, 2, 1, "4.25", draft);
  assert.equal(sheet.apply(both).nodes[1].position[0], 2);
  for (const value of ["", "2 m", "NaN", "3,1", "0x12", "1e-999", "1e999"])
    assert.throws(() => sheet.apply(paste(net.nodes, 4, 1, value, both)), /N22/);
  for (const value of ["Guide\t-1", "Guide\t1e-322", "Guide\t4\t-0.2", "rest\t2", "anchor\t\t.1", "spring\t\t\t0", "free\t\t\t55", "flexible", "", "unknown"])
    assert.throws(() => sheet.apply(paste(net.nodes, 4, 4, value, both)), /N22/);
  assert.deepEqual(net, before);
  assert.throws(() => sheet.apply(new Map([[999, nodeCells(net.nodes[0])]])), /Missing/);
  assert.throws(() => nodeWorksheet({ ...net, nodes: [...net.nodes, net.nodes[0]] }), /duplicate/);
});

test("changing simple kinds previews defaults and respects pasted blanks and units", () => {
  const net = example();
  net.nodes[0].support = { kind: "free" };
  const sheet = nodeWorksheet(net);
  const draft = paste(net.nodes, 0, 4, "guide\nLine stop\nspring\nAnchor");
  assert.deepEqual(draft.get(10).slice(5), ["3", "0.3", ""]);
  assert.deepEqual(draft.get(16).slice(5), ["", "", "100"]);
  const explicit = paste(net.nodes, 1, 5, "4.5\t0", draft);
  const candidate = sheet.apply(explicit);
  assert.deepEqual(candidate.nodes[1].support, { kind: "lineStop", clearanceM: 0.0045, friction: 0 });
  assert.deepEqual(candidate.nodes[3].support, { kind: "anchor" });
  assert.throws(() => sheet.apply(paste(net.nodes, 0, 4, "guide\t\t0.3")), /Gap/);
  assert.throws(() => sheet.apply(paste(net.nodes, 0, 1, "0.000")), /No changes/);
});

test("hidden structural data prevents support conversions and survives coordinate, tag and rate changes", () => {
  const net = example();
  net.nodes[0].support = { kind: "flexible", kTransKnM: [10, 20, 30], kRotKnmRad: [7, 8, 9] };
  net.nodes[1].support = { kind: "spring", rateKnM: 70, coldLoadKn: 1.2 };
  net.nodes[2].support = { kind: "lineStop", clearanceM: 0.001, friction: 0.3 };
  net.nodes[3].imposedDisplacementM = [0, 0, 0.01];
  Object.assign(net.stressData, { lineStopStiffnessKnM: { 16: 200 }, guideStops: { 22: 0 }, fixedDofs: { 25: [true] },
    snubbers: { 28: [{ direction: [0, 0, 1] }] }, nodeLinks: [{ a: 31, b: 34 }], bilinearStops: { 37: [] } });
  net.stressData.cases.HOT.movements = { 40: [0, 0, 1, 0, 0, 0] };
  const sheet = nodeWorksheet(net);
  const invalid = paste(net.nodes, 0, 4, Array(11).fill("Free").join("\n"));
  assert.equal(sheet.review(invalid).failures.size, 11);
  assert.throws(() => sheet.apply(invalid), /locked/);
  const renamed = paste(net.nodes, 0, 0, "Flex A\t-0.35");
  const rated = paste(net.nodes, 1, 7, "88.5", renamed);
  const expected = structuredClone(net);
  expected.nodes[0].name = "Flex A";
  expected.nodes[0].position[0] = -0.35;
  expected.nodes[1].support.rateKnM = 88.5;
  assert.deepEqual(sheet.apply(rated), expected);
});

import assert from "node:assert/strict";
import test from "node:test";
import { previewGroupTransform } from "../src/group-transform.ts";
import { line } from "./pressure-wall-models.mjs";

// On E2…E180 move N2 to exactly (0,0,0.25). N1 remains unselected.
// Its original segment approaches along Y, so it cannot fold back on E2.
function toward(y, second = null) {
  const model = line(180, 8);
  model.nodes[0].position = [0, y, .25];
  if (second !== null)
    model.nodes.push({ ...model.nodes[0], id: 205, position: [0, second, .25] });
  const select = new Set(model.edges.slice(1).map(e => e.id));
  return previewGroupTransform(model, select, {
    kind: "translate", offset: [-model.nodes[1].position[0], 0, .25],
  });
}

test("A group crossing a cell boundary keeps the inclusive distance test and first diagnostic", () => {
  for (const y of [-1e-6, -5e-7, 0, 5e-7, 1e-6]) {
    assert.throws(() => toward(y), /N2 would coincide with N1\./);
  }
  // N205 is closer and in the first cell visited. The earlier N1 wins.
  assert.throws(() => toward(1e-6, -5e-7), /N2 would coincide with N1\./);
  for (const y of [-1.00000001e-6, 1.00000001e-6]) {
    const { nodes, network } = toward(y);
    assert.deepEqual(nodes[0].after.position, [0, 0, .25]);
    assert.deepEqual(network.nodes.map(n => n.id), Array.from({ length: 181 }, (_, i) => i + 1));
  }
});

test("A copied group checks its new stations, with only its chosen attachment shared", () => {
  const net = line(200, 8);
  const before = structuredClone(net);
  const ids = new Set(net.edges.slice(0, 32).map(e => e.id));
  const copy = destination => previewGroupTransform(net, ids, {kind: "copy", source: 1, destination});
  assert.throws(() => copy(50), /N202 would coincide with N51\./);
  const draft = copy(201);
  assert.deepEqual(draft.nodes.map(c => c.after.id), Array.from({length: 33}, (_, i) => i + 201));
  assert.deepEqual(net, before);
});

test("Very large offsets preserve the original precision failure", () => {
  const net = line(180, 8);
  const ids = new Set(net.edges.map(e => e.id));
  assert.throws(() => previewGroupTransform(net, ids, {kind: "translate", offset: [1e30, 0, 0]}),
    /N1 would coincide with N2\./);
});

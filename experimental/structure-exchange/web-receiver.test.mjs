// Fast web checks. Run web-receiver.mjs for the additional native solve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { receiverFixture, Unavailable } from "./static-receiver.mjs";
import { loadReceiver, webInputs } from "./web-receiver.mjs";

let receiver, fixture, skip = false;
try {
  receiver = await loadReceiver();
  fixture = await receiverFixture();
} catch (error) {
  if (!(error instanceof Unavailable)) throw error;
  skip = error.message;
}

test("the receiving code panel preserves category, type and dead-load alternatives", { skip }, () => {
  const { cases } = webInputs(receiver, fixture);
  assert.deepEqual(cases.map(c => [c.sheetCase, c.type, c.category, c.alternatives]), [
    ["Do", "D", "permanent", "piping-dead-load"],
    ["De", "D", "permanent", "piping-dead-load"],
    ["Dt", "Dt", "other", undefined],
    ["Af", "T", "thermal", undefined],
    ["Ff", "Ff", "other", undefined],
  ]);
});

test("the web solver cuts four beams in each case and keeps the signs and offset moments", { skip }, () => {
  const { cases, inputs } = webInputs(receiver, fixture);
  assert.deepEqual(cases.map(c => c.records), [11, 11, 11, 10, 10]);
  for (const c of cases) {
    assert.equal(c.cuts, 4);
    assert.ok(c.maxLoadError < 1e-9, c.sheetCase);
    const input = inputs.get(c.caseId);
    assert.equal(Object.keys(input.nodes).length, 34);
    assert.equal(Object.keys(input.elements).length, 23);
    assert.equal(input.loads.length, c.records);
    assert.ok(input.loads.every(l => l.type === "nodal"));
  }
  // First beam lies 20 mm along +Y from the pipe. Its vertical dead
  // load alone produces a positive couple about X at the new node.
  const dead = inputs.get(1);
  const node = Object.values(dead.nodes).find(n => n.x === 10 && n.y === 8.52 && n.z === 1);
  const load = dead.loads.find(l => l.data.nodeId === node.id).data;
  assert.ok(load.fz < 0 && load.mx > 0);
  assert.ok(Math.abs(load.mx + 0.02 * load.fz) < 1e-12);
});

test("the real parser refuses invalid code and controls catch plausible but wrong transfers", { skip }, () => {
  const original = fixture.transfer.mergedModel;
  for (const [pattern, replacement, diagnostic] of [
    ["mode 3d", "mode invalid", /codeToModel rejected/],
    ['category="permanent"', 'category="thermal"', /case metadata/],
    [' alternatives="piping-dead-load"', "", /case metadata/],
    ['frame="global"', 'frame="local"', /load type or frame/],
    [" a=0.4 frame=", " a=0.3 frame=", /cut station/],
    [/ pz=-/, " pz=", /Signed load mismatch/],
    [/(load pointOnElement3d .*? mx=)/, "$1-", /Signed load mismatch/],
  ]) {
    const mergedModel = original.replace(pattern, replacement);
    assert.notEqual(mergedModel, original);
    assert.throws(() => webInputs(receiver, { ...fixture, transfer: { mergedModel } }), diagnostic);
  }
});

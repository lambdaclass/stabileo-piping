import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelHistory, parseAutosave, snapshotNetwork, writeAutosave } from "../src/history.ts";

const network = n => ({ name: "Example", nodes: [], edges: [], obstacles: [], conditions: [], n });
const snapshot = n => snapshotNetwork(network(n));
function fixture(count) {
  const h = new ModelHistory();
  h.reset(snapshot(1), {});
  for (let n = 2; n <= count; n++) h.record(snapshot(n), "Edit " + n, {});
  return h;
}
function reopen(data) {
  const result = new ModelHistory();
  result.reset(snapshotNetwork(data.network), {});
  assert.ok(result.restore(data));
  return result;
}

test("reload retains cursor, abandoned actions, unique revisions and redo after an identical solve", () => {
  const h = fixture(3);
  h.undo();
  assert.ok(!h.record(snapshot(2), "Same", {}));
  const saved = { network: network(2), ...h.serialize() };
  const restored = reopen(parseAutosave(JSON.stringify(saved)));
  assert.deepEqual(restored.journal, h.journal);
  assert.equal(restored.redoLabel, "Edit 3");
  restored.record(snapshot(4), "Branch", {});
  assert.equal(restored.redoLabel, null);
  assert.deepEqual(restored.journal.events.map(e => [e.action, e.from, e.to]), [
    ["Open", null, 1], ["Edit", 1, 2], ["Edit", 2, 3], ["Undo", 3, 2], ["Edit", 2, 4],
  ]);
  assert.equal(restored.previous(network(4)).length, 2);
  restored.reset(snapshot(2), {});
  assert.notEqual(restored.journal.modelId, h.journal.modelId);
  assert.equal(restored.journal.events.length, 1);
});

test("solving unchanged imported geometry updates the revision without adding an undo step", () => {
  const history = new ModelHistory();
  const notes = { importFormat: "cii" };
  history.reset(snapshot(1), notes, "geometry");
  assert.equal(history.record(snapshot(1), "Edit model", notes, "geometry"), false);
  assert.equal(history.record(snapshot(1), "Edit model", notes, "solved"), true);
  assert.equal(history.record(snapshot(1), "Edit model", notes, "solved"), false);
  assert.equal(history.current.state, "solved");
  assert.equal(history.undo(), null);
  assert.deepEqual(history.journal.events.map(e => [e.action, e.from, e.to, e.state]), [
    ["Open", null, 1, "geometry"], ["Recalculate", 1, 1, "solved"],
  ]);
  const saved = parseAutosave(JSON.stringify({ network: network(1), ...notes, ...history.serialize() }));
  const restored = new ModelHistory();
  restored.reset(snapshot(1), notes, "geometry");
  assert.equal(restored.restore(saved), false);
  restored.reset(snapshot(1), notes, "solved");
  assert.equal(restored.restore(saved), true);
  assert.deepEqual(restored.journal, history.journal);
});

test("a state change preserves the original edit and both neighbouring inputs on reload", () => {
  const history = new ModelHistory();
  const notes = { importFormat: "stress" };
  history.reset(snapshot(1), notes);
  history.record(snapshot(2), "Edit 2", notes, "geometry");
  history.record(snapshot(3), "Edit 3", notes);
  history.undo();
  assert.ok(history.record(snapshot(2), "Edit model", notes, "solved"));
  const saved = parseAutosave(JSON.stringify({ network: network(2), ...notes, ...history.serialize() }));
  const restored = new ModelHistory();
  restored.reset(snapshot(2), notes);
  assert.ok(restored.restore(saved));
  assert.equal(restored.undoLabel, "Edit 2");
  assert.equal(restored.redoLabel, "Edit 3");
  assert.equal(restored.undo().entry.snapshot, snapshot(1));
  assert.equal(restored.redo().state, "solved");
  assert.equal(restored.redo().snapshot, snapshot(3));
  assert.ok(restored.record(snapshot(3), "Edit model", notes, "geometry"));
  assert.equal(restored.current.state, "geometry");
  assert.equal(restored.undo().entry.revision, 2);
  assert.equal(restored.redo().state, "geometry");
});

test("legacy, damaged and mismatched autosaves cannot inject history into an accepted model", () => {
  const h = fixture(2);
  const target = fixture(1);
  const saved = parseAutosave(JSON.stringify({ network: network(1) }));
  assert.equal(saved.network.n, 1);
  assert.ok(!target.restore(saved));
  assert.ok(!target.restore({ ...saved, ...h.serialize() }));
  assert.ok(!h.restore({ ...h.serialize(), modelId: target.journal.modelId }));
  const damaged = h.serialize();
  damaged.history.entries[0].snapshot = "broken";
  assert.ok(!h.restore(damaged));
  assert.equal(h.current.revision, 2);
  assert.equal(h.undo().entry.snapshot, snapshot(1));
});

test("snapshot budget preserves both neighbours and the independent log stays bounded", () => {
  const h = fixture(140);
  for (let i = 0; i < 10; i++) h.undo();
  const saved = h.serialize();
  assert.equal(saved.history.events.length, 100);
  assert.equal(saved.history.entries.length, 21);
  const restored = reopen({ network: network(130), ...saved });
  assert.equal(restored.undo().entry.revision, 129);
  assert.equal(restored.redo().revision, 130);
  assert.equal(restored.redo().revision, 131);
  const large = snapshotNetwork({ ...network(141), field: "x".repeat(1_000_000) });
  h.record(large, "Large model", {});
  h.record(snapshot(142), "Next", {});
  assert.equal(h.serialize().history.entries.length, 1);
  assert.ok(JSON.stringify(h.serialize()).length < 1_000_000);
});

test("quota retries drop undo snapshots before the audit log and retain the last good autosave on failure", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  let quota = 1, stored;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    setItem(key, text) {
      assert.equal(key, "stabileo-piping.autosave.v1");
      const data = JSON.parse(text);
      if ((data.history?.entries.length ?? 0) > quota) throw new Error("full");
      stored = data;
    },
  } });
  const h = fixture(3);
  assert.equal(writeAutosave(h), "limited");
  assert.equal(reopen(stored).current.revision, 3);
  assert.equal(stored.history.events.length, 3);
  quota = 0;
  assert.equal(writeAutosave(h), "model-only");
  assert.equal(stored.network.n, 3);
  assert.equal(stored.history, undefined);
  quota = -1;
  h.record(snapshot(4), "New", {});
  assert.equal(writeAutosave(h), "unavailable");
  assert.equal(stored.network.n, 3);
});

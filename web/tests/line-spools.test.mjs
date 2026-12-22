import { test } from "node:test";
import assert from "node:assert/strict";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { planSpools } from "../src/line-spools.ts";

const network = (...runs) => ({
  name: "CW-01",
  materials: { cs: { name: "Steel" } },
  nodes: [...new Set(runs.flatMap(([a, b]) => [a, b]))].map((id) => ({
    id,
    position: [id, 0, 0],
    support: { kind: id === 2 ? "rest" : "free" },
  })),
  edges: runs.map(([from, to, kind = "pipe"], index) => ({
    id: index + 1,
    from,
    to,
    kind: { kind, dn: 100, schedule: "40" },
    material: "cs",
  })),
});
const schedule = (net) => lineSchedule(net, () => 0.0015);
const ids = (spools) => spools.map((s) => s.line.rows.map((row) => row.id).sort((a, b) => a - b));
const ends = (spools) => spools.map((s) => s.terminals);

test("Group by connectivity regardless of direction, preserving schedule data and the source", () => {
  const net = network([1, 2], [3, 2], [3, 4], [4, 5]);
  const line = schedule(net);
  const before = structuredClone({ net, line });
  const whole = planSpools(net, line, []);
  assert.deepEqual(ids(whole), [[1, 2, 3, 4]]);
  assert.equal(whole[0].line.supports, 1);
  const split = planSpools(net, line, [3]);
  assert.deepEqual(ids(split), [
    [1, 2],
    [3, 4],
  ]);
  assert.deepEqual(ends(split), [
    [1, 3],
    [3, 5],
  ]);
  assert.deepEqual(
    split.map((s) => s.id),
    ["SP-01", "SP-02"],
  );
  assert.deepEqual(
    split.map((s) => s.line.pipeLengthM),
    [2, 2],
  );
  assert.deepEqual(
    split.map((s) => s.line.supports),
    [1, 0],
  );
  assert.deepEqual(ids(planSpools(net, { ...line, rows: line.rows.toReversed() }, [3])), ids(split));
  assert.deepEqual({ net, line }, before);
});

test("A branch remains a boundary when only the through line is drawn", () => {
  const net = network([1, 2], [2, 3], [2, 4], [4, 5]);
  for (const e of net.edges) e.lineSpec = { number: e.id < 3 ? "A" : "B", service: "", pipingClass: "" };
  const line = schedule(net);
  assert.deepEqual(ids(planSpools(net, line, [])), [[1], [2], [3, 4]]);
  const scope = lineGroups(line).find((g) => g.number === "A").schedule;
  const split = planSpools(net, scope, []);
  assert.deepEqual(ids(split), [[1], [2]]);
  assert.deepEqual(ends(split), [
    [1, 2],
    [2, 3],
  ]);
  assert.equal(split[0].line.gaps, 1);
  assert.throws(() => planSpools(net, scope, [4]), /not on its pipe runs/);
  assert.throws(() => planSpools(net, scope, [2]), /already a spool boundary/);
});

test("A closed loop needs two breaks to produce two connected drawings", () => {
  const net = network([1, 2], [2, 3], [3, 4], [4, 1]);
  const line = schedule(net);
  assert.deepEqual(ends(planSpools(net, line, [])), [[]]);
  assert.deepEqual(ends(planSpools(net, line, [3])), [[3]]);
  const groups = planSpools(net, line, [3, 1]);
  assert.deepEqual(ends(groups), [
    [1, 3],
    [1, 3],
  ]);
  assert.deepEqual(ids(groups), [
    [1, 2],
    [3, 4],
  ]);
});

test("Leave equipment and recorded inline spans outside pipe groups and honor explicit joints", () => {
  const net = network(
    [1, 2],
    [2, 3, "pump"],
    [3, 4],
    [4, 5, "valve"],
    [5, 6],
    [6, 7],
    [7, 8],
    [8, 9],
    [9, 10],
    [10, 11],
  );
  net.stressData = {
    inlineComponents: { 6: { kind: "flange", massKg: 5 } },
    joints: { 8: "threaded" },
    ciiReducerMidpoints: [9],
    sections: { 10: { rigidMassKg: 1 } },
  };
  const groups = planSpools(net, schedule(net), []);
  assert.deepEqual(ids(groups), [[1], [3], [5], [7], [8], [9]]);
  assert.deepEqual(ends(groups), [
    [1, 2],
    [3, 4],
    [5, 6],
    [7, 8],
    [8, 9],
    [9, 10],
  ]);
  const only = network([1, 2, "pump"]);
  assert.deepEqual(planSpools(only, schedule(only), []), []);
});

test("Keep bend chords in the stock and stop at a different line number", () => {
  const net = network([1, 2], [2, 3], [3, 4]);
  net.stressData = { sections: { 2: { odM: 0.114, wallM: 0.006, bendArc: { radiusM: 1 } } } };
  net.edges[2].lineSpec = { number: "CW-02", service: "", pipingClass: "" };
  const groups = planSpools(net, schedule(net), []);
  assert.deepEqual(ids(groups), [[1, 2], [3]]);
  assert.equal(groups[0].line.pipeRuns, 2);
  assert.equal(groups[0].line.pipeLengthM, 2);
});

test("Reject missing, duplicate, redundant or stale break input", () => {
  const net = network([1, 2], [2, 3]);
  const line = schedule(net);
  for (const n of [NaN, 2.2, -1, "2", 4]) assert.throws(() => planSpools(net, line, [n]), /Choose a break node/);
  assert.throws(() => planSpools(net, line, [1]), /already a spool boundary/);
  assert.throws(() => planSpools(net, line, [2, 2]), /Duplicate/);
  net.edges[1].from = 1;
  assert.throws(() => planSpools(net, line, []), /Refresh/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { line } from "./pressure-wall-models.mjs";
import { normalizeBundle } from "../src/types.ts";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { draftNetwork, editablePipes, pasteBlock, typeCell } from "../src/pipe-sheet.ts";
import { pipeSchedulePreview } from "../src/pipe-sheet-preview.ts";
import { assignLine, withLineChanges } from "../src/line-spec.ts";
import { lineSchedule, lineGroups, lineListCsv, scheduleCsv, scheduleMatches } from "../src/line-schedule.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const model = () => normalizeBundle({ network: line(128, 8) }).network;
const matches = (s, q) => s.rows.filter(row => scheduleMatches(row, q));

test("Filtering a multi-page draft reuses the schedule and preserves rows and CSV", () => {
  const net = model(), rows = editablePipes(net);
  const tags = rows.map(r => "CW-" + String(r.id).padStart(3, "0")).join("\n");
  const draft = pasteBlock(rows, new Map(), 0, 0, tags);
  const lines = assignLine(net, new Map(), new Set([1, 120]), { number: "L1", service: "Steam", pipingClass: "" });
  const control = lineSchedule(withLineChanges(draftNetwork(net, draft, area).network, lines), area);
  let calls = 0;
  const preview = pipeSchedulePreview(net, () => false, (...args) => { calls++; return area(...args); });
  const first = preview(draft, lines);
  const initial = calls;
  assert.ok(initial > 0);
  assert.deepEqual(first.schedule, control);
  assert.deepEqual(first.changed, new Set(rows.map(r => r.id)));
  for (const query of ["", "CW", "CW-0", "CW-001", "Steam", "E120", "N2", "missing"]) {
    const { schedule } = preview(draft, lines);
    assert.deepEqual(matches(schedule, query), matches(control, query));
    assert.deepEqual(lineGroups(schedule), lineGroups(control));
  }
  assert.equal(calls, initial, "filters must not redo catalogue lookups");
  const source = { revision: "R1", networkSha256: "a".repeat(64), warningCount: 1 };
  const { schedule } = preview(draft, lines);
  assert.equal(scheduleCsv(schedule, source), scheduleCsv(control, source));
  assert.equal(lineListCsv(schedule, source), lineListCsv(control, source));
});

test("Edits, assignments and Undo track the two worksheet snapshots independently", () => {
  const net = model(), rows = editablePipes(net), draft = new Map(), lines = new Map();
  const preview = pipeSchedulePreview(net, () => false, area);
  const original = preview(draft, lines);
  const edited = typeCell(rows, draft, 0, 0, "Renamed");
  const renamed = preview(edited, lines);
  assert.equal(matches(renamed.schedule, "Renamed")[0].id, 1);
  const assigned = assignLine(net, lines, new Set([128]), { number: "L2", service: "Steam", pipingClass: "" });
  const combined = preview(edited, assigned);
  assert.deepEqual(combined.changed, new Set([1, 128]));
  assert.equal(matches(combined.schedule, "Steam")[0].id, 128);
  assert.deepEqual(preview(edited, lines), renamed);
  assert.deepEqual(preview(draft, lines), original);
  assert.equal(matches(original.schedule, "Renamed").length, 0);
});

test("An invalid draft or stale model cannot return a previous valid schedule", () => {
  const net = model(), snapshot = JSON.stringify(net), draft = new Map(), lines = new Map();
  let live = true;
  const preview = pipeSchedulePreview(net, () => !live || JSON.stringify(net) !== snapshot, area);
  const original = preview(draft, lines);
  const invalid = typeCell(editablePipes(net), draft, 0, 1, "invalid");
  assert.throws(() => preview(invalid, lines), /DN/);
  assert.deepEqual(preview(draft, lines), original);
  live = false;
  assert.throws(() => preview(draft, lines), /Model changed/);
  live = true;
  net.nodes[0].position[0] += 1;
  assert.throws(() => preview(draft, lines), /Model changed/);
});

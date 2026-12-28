import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { seatLayout } from "../src/seat-layout.ts";
import { projectMoving, projectSpring } from "../src/project-restraints.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const read = (ext) =>
  readFileSync(new URL("../../docs/examples/cooling-water-p101." + ext, import.meta.url), "utf8");
const net = normalizeBundle(JSON.parse(read("json"))).network,
  frame = read("frame.txt");
const snapshot = JSON.stringify(net);
const options = { conditionIndex: 0, node: 1, k: 50000, kr: 5000, source: "Synthetic comparison" };
test("Reactions redistribute on an isolated copy", () => {
  const r = projectSpring(net, options);
  assert.equal(r.status, "hold");
  assert.ok(r.cases[0].rows[0].changeKn > 0);
  assert.equal(JSON.stringify(net), snapshot);
});
test("Seven independent portals share one pipe cycle", () => {
  const { bases } = seatLayout(net, frame);
  const r = projectMoving(net, frame, {
    conditionIndex: 0,
    bases,
    eMPa: 200000,
    density: 7850,
    shear: 100000,
    stepsPerLeg: 4,
    cycles: 2,
  });
  assert.equal(r.cases.length, 5);
  assert.equal(r.cases[1].seats.length, 7);
  assert.equal(JSON.stringify(net), snapshot);
});
test("A spring trial cannot bypass support, stiffness or source checks", () => {
  for (const edit of [
    { node: 4 },
    { node: 999 },
    { k: 0 },
    { kr: Infinity },
    { source: " " },
    { conditionIndex: 1 },
  ])
    assert.throws(() => projectSpring(net, { ...options, ...edit }));
  const copy = structuredClone(net);
  copy.nodes.find((n) => n.id === 1).imposedDisplacementM = [0, 0, 0.001];
  assert.throws(() => projectSpring(copy, options), /prescribed motion/);
});
test("End actions balance and a stiff spring approaches the anchor", () => {
  const a = projectSpring(net, options),
    b = projectSpring(net, { ...options, k: 5e7, kr: 5e6 });
  for (const c of b.cases) {
    assert.ok(c.rows[0].changeKn < a.cases.find((d) => d.id === c.id).rows[0].changeKn / 100);
    assert.ok(c.residual.every((x) => Math.abs(x) < 1e-5));
  }
});
test("Refinement identifies the changing contact without inserting extra restraints", () => {
  const { bases } = seatLayout(net, frame);
  const o = {
    conditionIndex: 0,
    bases,
    eMPa: 200000,
    density: 7850,
    shear: 100000,
    stepsPerLeg: 16,
    cycles: 2,
  };
  const r = projectMoving(net, frame, o);
  assert.deepEqual(
    r.changes.map((c) => [c.node, c.step, c.original, c.refined]),
    [[17, 48, "seated · slide", "seated · stick"]],
  );
  const fine = projectMoving(net, frame, { ...o, stepsPerLeg: 32 });
  assert.equal(fine.changes.length, 0);
  assert.ok(fine.history.maxRefinementChangeKn < r.history.maxRefinementChangeKn);
  assert.equal(fine.external.length, 4);
  for (const delta of [
    { bases: [41, 41] },
    { bases: [999] },
    { cycles: 5 },
    { stepsPerLeg: 0 },
    { shear: NaN },
  ]) {
    assert.throws(() => projectMoving(net, frame, { ...o, ...delta }), /Check the fixed/);
  }
});

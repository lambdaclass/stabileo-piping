import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, load_example_bundle_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { drawOptions } from "../src/draw-pipe.ts";
import { sketchPoints, sketchPoint, cursorLeg } from "../src/pipe-sketch.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const net = normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data).network;
test("Slope follows travel in both directions, and the axis ruler inverts perspective before snapping", () => {
  const p = [0, 0, 0];
  const legs = [
    { axis: "X", distance: -4, grade: 2 },
    { axis: "Y", distance: 2, grade: -2 },
  ];
  assert.deepEqual(sketchPoints(p, legs), [p, [-4, 0, 0.08], [-4, 2, 0.04]]);
  const project = ([x, y, z]) => [(100 * x) / (1 + 0.1 * x), (100 * (y + z)) / (1 + 0.1 * x)];
  for (const leg of legs)
    assert.deepEqual(cursorLeg(p, leg.axis, leg.grade, 0.1, project, ...project(sketchPoint(p, leg))), leg);
  assert.equal(
    cursorLeg(p, "Z", 0, 0.1, ([x, y]) => [x, y], 12, 1),
    undefined,
  );
  for (const d of [NaN, Infinity, 1e300, 0, 1e-12])
    assert.throws(() => sketchPoint(p, { ...legs[0], distance: d }));
  assert.throws(() => sketchPoint(p, { ...legs[0], axis: "Z" }));
});
test("Explicit right-angle bridge matches automatic layout and uses the same interference checks", () => {
  const [automatic] = drawOptions(net, { from: 12, to: 14, viaZ: 6 });
  const [manual] = drawOptions(net, { from: 12, to: 14, corners: automatic.points.slice(1, -1) });
  assert.deepEqual(manual, automatic);
  assert.throws(() => drawOptions(net, { from: 12, to: 14, corners: [] }), /corner/);
  assert.throws(
    () =>
      drawOptions(net, {
        from: 12,
        to: 14,
        corners: [
          [11.5, 0, 3.3],
          [16, 0, 3.3],
          [16, 2.5, 3.3],
        ],
      }),
    /150 mm/,
  );
});
test("A sloping to vertical bend uses the actual angle for tangent take-up and requires its own loss", () => {
  const req = {
    from: 14,
    corners: [
      [20, 2.5, 3.2],
      [20, 2.5, 6.2],
    ],
    to: [24, 2.5, 6.12],
  };
  assert.throws(() => drawOptions(net, req), /loss K/);
  const [t] = drawOptions(net, { ...req, customBendK: 0.47 });
  const theta = Math.PI / 2 + Math.atan(0.02);
  const removed = (a) => 0.225 * (2 * Math.tan(a / 2) - a);
  assert.ok(Math.abs(t.length - (7 + Math.hypot(4, 0.08) - removed(Math.PI / 2) - removed(theta))) < 1e-9);
  assert.deepEqual(
    t.runs.map((r) => r.kind.minorLossK),
    [undefined, 0.47, undefined],
  );
  assert.deepEqual(
    t.runs.flatMap((r) => r.hydraulicData?.fittings ?? []),
    [{ kind: "elbow90", radiusRatio: 1.5 }],
  );
});

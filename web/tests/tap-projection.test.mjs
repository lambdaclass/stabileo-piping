import { test } from "node:test";
import assert from "node:assert/strict";
import { tapProjection, nearestTap, snapTap } from "../src/tap-projection.ts";
const site = { min: 0.225, max: 5.825, position: (at) => [at, 0, 0] };
test("Pick by distance on the physical run in either direction and with a perspective camera", () => {
  for (const slope of [0, 0.13, -0.14])
    for (const direction of [1, -1]) {
      const project = ([t]) => [380 + (direction * 60 * t) / (1 + slope * t), 70 + (50 * t) / (1 + slope * t)];
      const v = tapProjection(site, project);
      for (const at of [0.225, 0.6, 1, 2.8, 4.3, 5.825]) {
        const [x, y] = project(site.position(at));
        assert.ok(Math.abs(nearestTap([v], x, y).at - at) < 1e-10);
      }
    }
});
test("Do not choose a run behind another or infer a station on an end-on pipe", () => {
  const x = tapProjection(site, ([t]) => [50 * t, 100]),
    y = tapProjection(site, ([t]) => [60, 50 * t]);
  assert.equal(nearestTap([x, y], 60, 100), "ambiguous");
  assert.equal(nearestTap([x, y], 58, 101), "ambiguous");
  assert.equal(nearestTap([x, y], 55, 56).site, site);
  assert.equal(nearestTap([x, y], 20, 20), undefined);
  assert.equal(
    tapProjection(site, () => [0, 5]),
    undefined,
  );
  assert.equal(snapTap(site, 0.23, 0.5), 0.225);
  assert.equal(snapTap(site, 5.8, 0.5), 5.825);
  assert.equal(snapTap(site, 2.41, 0.25), 2.5);
});

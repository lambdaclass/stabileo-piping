import { test } from "node:test";
import assert from "node:assert/strict";
import { steelActions, lateralLoads, lateralTrials } from "./lateral.mjs";
const settings = { steelWindKPa: 0.5, windSpeedMS: 30, accelerationG: 0.1 };
test("wind on a four metre column projects onto its two distinct widths and acts uniformly", () => {
  const column = { id: 5, nodeI: 1, nodeJ: 2, sectionId: 1, localYx: 0, localYy: -1 };
  const frame = {
    nodes: { 1: { x: 0, y: 0, z: 0 }, 2: { x: 0, y: 0, z: 4 } },
    elements: { 5: column },
    preview: { sections: { 1: { b: 0.2, h: 0.4 } } },
    origin: { 5: 5 },
  };
  for (const [direction, total, qy, qz] of [
    ["+X", 0.4, 0, 0.1],
    ["-Y", 0.8, 0.2, 0],
  ]) {
    const rows = steelActions(frame, { action: "Wind", direction }, settings, 7850);
    assert.equal(Math.hypot(...rows[5].action), total);
    assert.equal(rows[5].centre[2], 2);
    const { data } = lateralLoads(frame, rows)[0];
    assert.equal(Math.abs(data.qXI), 0);
    assert.equal(data.qYI + 0, qy);
    assert.equal(data.qZI + 0, qz);
  }
});
test("lateral inputs reject missing, nonphysical and unknown options", () => {
  for (const change of [{ windSpeedMS: 0 }, { steelWindKPa: -1 }, { accelerationG: NaN }, { override: true }])
    assert.throws(() => lateralTrials({ ...settings, ...change }, []), /Invalid lateral/);
});

test("three full platform bays of tributary width plus two half widths preserve the centroid", async () => {
  const { platformLoads } = await import("./platform.mjs");
  const { readFrame, stationFrame } = await import("./assess.mjs");
  const loads = Object.values(platformLoads(readFrame(stationFrame()), 1));
  const total = loads.reduce((s, r) => s - r.action[2], 0);
  assert.ok(Math.abs(total - 9.9) < 1e-10);
  for (const [axis, v] of [11.5, -1.55, 2.96].entries())
    assert.ok(Math.abs(loads.reduce((s, r) => s - r.action[2] * r.centre[axis], 0) / total - v) < 1e-10);
});

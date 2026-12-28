import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, load_example_bundle_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { drawOptions } from "../src/draw-pipe.ts";
import { tapSites, stageTaps } from "../src/pipe-taps.ts";
import { levelGrip } from "../src/route-elevation.ts";
initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const fixture = () => normalizeBundle(JSON.parse(load_example_bundle_json("pump-to-vessel")).data).network;

test("Tie-ins retain the far elbow, section, hydraulic overrides and total K without changing the source", () => {
  const base = fixture(),
    edge = base.edges.find((e) => e.id === 15);
  edge.hydraulicData = { temperatureC: 70, pressureAbsPa: 233000 };
  edge.kind.minorLossK = 1.8;
  const copy = structuredClone(base),
    sites = tapSites(base);
  assert.equal(sites.get(15).max, 2.097);
  assert.equal(sites.get(14).min, 0.403);
  const { net, ids } = stageTaps(base, sites, [
    { edge: 12, at: 2.5 },
    { edge: 15, at: 1.25 },
  ]);
  assert.deepEqual(ids, [18, 19]);
  const [a, b] = net.edges.filter((e) => e.from === 19 || e.to === 19);
  assert.equal(a.id, 15);
  assert.equal(a.kind.bendRadiusM, undefined);
  assert.equal(b.kind.bendRadiusM, edge.kind.bendRadiusM);
  for (const e of [a, b]) {
    assert.equal(e.kind.minorLossK, 0.9);
    assert.deepEqual(e.hydraulicData, edge.hydraulicData);
    assert.equal(e.kind.dn, edge.kind.dn);
    assert.equal(e.material, edge.material);
  }
  assert.notEqual(a.hydraulicData, b.hydraulicData);
  assert.notEqual(a.hydraulicData, edge.hydraulicData);
  assert.notEqual(b.hydraulicData, edge.hydraulicData);
  const [route] = drawOptions(net, { from: 18, to: 19, viaZ: 6 });
  assert.deepEqual(route.conflicts, []);
  assert.deepEqual(base, copy);
});

test("Reject invalid, overlapping and duplicate tie-ins, ID exhaustion and unsafe assignments", () => {
  const base = fixture(),
    sites = tapSites(base),
    tap = { edge: 12, at: 2 };
  for (const at of [NaN, -1, Infinity, 0.149, 4.351])
    assert.throws(() => stageTaps(base, sites, [{ edge: 12, at }]), /needs/);
  assert.throws(() => stageTaps(base, sites, [tap, tap]), /different/);
  assert.throws(() => stageTaps(base, sites, [{ edge: 4, at: 0.1 }]), /No safe/);
  base.nodes.push({ ...base.nodes[0], id: 22, position: [9, 0, 3.2] });
  assert.throws(() => stageTaps(base, sites, [undefined, tap]), /overlaps/);
  base.nodes.pop();
  base.edges[0].id = 0xffffffff;
  assert.throws(() => stageTaps(base, tapSites(base), [tap]), /free model ID/);
  const catalog = { lines: [{ edge: 12 }], reducers: [{ edge: 13 }], envelopes: [{ anchor: "edge", id: 14 }] };
  base.edges.find((e) => e.id === 15).hydraulicData = { fittings: [{ kind: "elbow90", radiusRatio: 1.5 }] };
  const allowed = tapSites(base, catalog);
  for (const id of [12, 13, 14, 15]) assert.ok(!allowed.has(id));
  assert.ok(allowed.has(16));
});

test("The handle belongs to the longest horizontal leg at a common level", () => {
  assert.deepEqual(
    levelGrip([
      [0, 0, 0],
      [0, 0, 1],
      [3, 0, 1],
      [3, 1, 1],
      [3, 1, -1],
    ]),
    [1.5, 0, 1],
  );
  assert.equal(
    levelGrip([
      [0, 0, 1],
      [0, 0, 2],
    ]),
    undefined,
  );
  assert.equal(
    levelGrip([
      [0, 0, 1],
      [0, 3, 1],
      [0, 3, 2],
      [1, 3, 2],
    ]),
    undefined,
  );
});

test("a tie-in cannot duplicate hydraulic fittings added after picking the site", () => {
  const base = fixture(), sites = tapSites(base);
  const edge = base.edges.find(e => e.id === 15);
  edge.hydraulicData = { fittings: [{kind:"elbow90", radiusRatio:1.5}] };
  assert.throws(() => stageTaps(base, sites, [{edge:15, at:1.25}]), /safe tie-in/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { lineSchedule } from "../src/line-schedule.ts";
import { fittingRegister } from "../src/line-takeoff.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });

const node = (id, position, name) => ({
  id, name, position, support: { kind: "free" }, hydraulic: { kind: "junction", demandM3S: 0 },
});
const pipe = (id, from, to, extra = {}, more = {}) => ({
  id, from, to, material: "cs",
  kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, ...extra }, ...more,
});
const model = (nodes, edges, stressData) => ({
  name: "L", nodes, edges, stressData, materials: { cs: { name: "A106" } }, obstacles: [], conditions: [],
});
const register = (net, keep) => {
  const s = lineSchedule(net, area);
  return fittingRegister(net, keep ? { ...s, rows: s.rows.filter((r) => keep.includes(r.id)) } : s).slice(1);
};
const counted = (rows) => rows.reduce((n, r) => n + Number(r[4]), 0);

test("P-101 counts its modelled bends once each", () => {
  const net = normalizeBundle(JSON.parse(read("../../docs/examples/cooling-water-p101.json"))).network;
  const before = structuredClone(net);
  const rows = register(net);
  assert.deepEqual(net, before);
  const bends = net.edges.filter((e) => e.kind.bendRadiusM > 0).length;
  const modelled = rows.filter((r) => r[5] === "modelled");
  assert.equal(modelled.length, bends);
  assert.equal(counted(rows), bends);
  console.log("P-101", JSON.stringify({ rows: rows.length, counted: counted(rows), bends }));
});

test("Scope, shared items and missing evidence are not double counted", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [1, 0, 0], "=X"), node(3, [2, 0, 0]), node(4, [1, 1, 0]), node(5, [3, 0, 0])];
  const edges = [
    pipe(1, 1, 2, {}, { hydraulicData: { fittings: [{ kind: "teeRun" }, { kind: "elbow90", radiusRatio: 1.5 }] } }),
    pipe(2, 2, 3),
    pipe(3, 4, 2),
    pipe(4, 3, 5, { dn: 100 }),
  ];
  const net = model(nodes, edges, { branches: { 2: "weldingTee" } });
  const all = register(net);
  assert.equal(counted(all), 1);
  assert.equal(all[0][2], "'=X");
  assert.deepEqual(all.filter((r) => r[5] !== "recorded").map((r) => r[4]), ["", "", ""]);
  const other = register(net, [2, 3]);
  assert.equal(other[0][4], "", "counted by the line of E1");
  assert.match(other[0][6], /line of E1/);
  assert.match(other[0][7], /E1 \(outside line\)/);
  assert.equal(register(net, []).length, 0);
  assert.equal(register(model(nodes, edges))[0][5], "unconfirmed");
});

test("Imported arc chords make one bend and flange evidence is counted once", () => {
  const p = (a) => [Math.sin(a), 1 - Math.cos(a), 0];
  const nodes = [0, 1, 2].map((i) => node(i + 1, p((i * Math.PI) / 4)));
  const edges = [pipe(1, 1, 2), pipe(2, 2, 3)];
  const section = { odM: 0.168, wallM: 0.007, bendArc: { radiusM: 1, normal: [0, 0, 1], angleRad: Math.PI / 2 }, bendFlangedEnds: 2 };
  const net = model(nodes, edges, { sections: { 1: section, 2: section } });
  const rows = register(net);
  assert.deepEqual(rows.map((r) => [r[1].split(",")[0], r[4]]), [["Bend", "1"], ["Bend flanged ends", "2"]]);
  net.stressData.joints = { 1: "lapJointFlange" };
  assert.equal(register(net).find((r) => r[1] === "Bend flanged ends")[4], "");
});

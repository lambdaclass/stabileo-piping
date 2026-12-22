import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { lineSchedule } from "../src/line-schedule.ts";
import { lineTakeoff, TAKEOFF_JOINTS_HEADER, TAKEOFF_MATERIALS_HEADER } from "../src/line-takeoff.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const fixture = (file) => normalizeBundle(JSON.parse(read("../../docs/examples/" + file + ".json"))).network;
const fmt = (v) => (Number(v.toFixed(6)) + 0).toFixed(6).replace(/\.?0+$/, "");

const node = (id, position, support = { kind: "free" }) => ({
  id,
  position,
  support,
  hydraulic: { kind: "junction", demandM3S: 0 },
});
const pipe = (id, from, to, extra = {}) => ({
  id,
  from,
  to,
  material: "cs",
  kind: { kind: "pipe", dn: 150, schedule: "40", roughnessM: 4.5e-5, ...extra },
});
const model = (nodes, edges, extra = {}) => ({
  name: "L-100",
  nodes,
  edges,
  materials: { cs: { name: "A106 Gr. B" } },
  obstacles: [],
  conditions: [],
  ...extra,
});

test("P-101 takeoff stocks pipe by size and lists the pump separately, with no guessed welds", () => {
  const net = fixture("cooling-water-p101"),
    before = structuredClone(net);
  const s = lineSchedule(net, area);
  const t = lineTakeoff(net, s);
  assert.deepEqual(net, before, "the network is not mutated");
  assert.deepEqual(t, lineTakeoff(net, s), "deterministic");
  assert.deepEqual(t.materials[0], TAKEOFF_MATERIALS_HEADER);
  assert.equal(t.materials.length, 3, "header, one stock row, one pump row");
  const [stock, pump] = t.materials.slice(1);
  assert.deepEqual(stock.slice(0, 7), ["Pipe stock", "Pipe", "", "150", "40", "ASTM A106 Gr. B", "18"]);
  assert.equal(stock[7], fmt(s.pipeLengthM));
  assert.ok(Math.abs(parseFloat(stock[7]) - 28.6) < 1e-6, stock[7]);
  assert.equal(
    stock[8],
    [
      "E1",
      "E2",
      "E3",
      "E4",
      "E5",
      "E6",
      "E7",
      "E8",
      "E9",
      "E10",
      "E11",
      "E12",
      "E13",
      "E14",
      "E15",
      "E16",
      "E17",
      "E19",
    ].join(" "),
  );
  assert.deepEqual(pump.slice(0, 7), ["Component", "Pump", "P-101", "150", "40", "ASTM A106 Gr. B", "1"]);
  assert.equal(pump[7], "", "a pump is not pipe stock");
  assert.equal(pump[8], "E18");

  assert.deepEqual(t.joints[0], TAKEOFF_JOINTS_HEADER);
  // Only the pump nozzle nodes are candidates: no welds at bends, intermediate nodes,
  // supports or line ends.
  assert.deepEqual(
    t.joints.map((r) => r[0]),
    ["Node", "N19", "N20"],
  );
  const [j19, j20] = t.joints.slice(1);
  assert.equal(j19[1], "P-101 SUC");
  assert.equal(j19[2], "Connection to pump P-101 (E18)");
  assert.equal(j19[3], "joint type not recorded");
  assert.equal(j19[4], "E7, E18");
  assert.equal(j20[1], "P-101 DIS");
  assert.equal(j20[4], "E18, E19");
});

test("Branches, size changes, recorded joints, miters and flange spans are candidates; bends and supports are not", () => {
  const nodes = [
    node(1, [0, 0, 0]),
    node(2, [1, 0, 0]),
    node(3, [2, 0, 0]),
    node(4, [1, 1, 0]),
    node(5, [3, 0, 0]),
    node(6, [4, 0, 0]),
    node(7, [5, 0, 0], { kind: "rest", friction: 0.3 }),
  ];
  const edges = [
    pipe(1, 1, 2),
    pipe(2, 2, 3),
    pipe(3, 4, 2),
    pipe(4, 3, 5, { dn: 100 }),
    pipe(5, 5, 6, { dn: 100, bendRadiusM: 0.229 }),
    pipe(6, 6, 7, { dn: 100 }),
  ];
  const plain = lineTakeoff(model(nodes, edges), lineSchedule(model(nodes, edges), area));
  assert.deepEqual(
    plain.joints.map((r) => r[0]),
    ["Node", "N2", "N3"],
  );
  const [branch, size] = plain.joints.slice(1);
  assert.equal(branch[2], "Branch connection, type not recorded");
  assert.equal(branch[3], "uncertain");
  assert.equal(branch[4], "E1, E2, E3");
  assert.equal(size[2], "Size change DN150 / DN100 (no reducer entry)");
  assert.equal(size[3], "no reducer entry");
  assert.equal(size[4], "E2, E4");
  // N6 is a bend corner, N5 and N7 are intermediate/support nodes, N1 and N4 are line ends.
  for (const id of ["N1", "N4", "N5", "N6", "N7"]) assert.ok(!plain.joints.some((r) => r[0] === id), id);

  const typedEdges = structuredClone(edges);
  typedEdges[3].hydraulicData = { fittings: [{ kind: "transition" }] };
  const typed = model(nodes, typedEdges, {
    stressData: { branches: { 2: "weldingTee" }, joints: { 5: "threaded" }, miterBends: { 5: { joints: 2 } } },
  });
  const t = lineTakeoff(typed, lineSchedule(typed, area));
  assert.deepEqual(
    t.joints.map((r) => r[0]),
    ["Node", "N2", "N3", "N5", "N6"],
  );
  assert.equal(t.joints[1][2], "Welding tee branch connection");
  assert.equal(t.joints[1][3], "recorded branch");
  assert.equal(t.joints[2][2], "Size change DN150 / DN100");
  assert.match(t.joints[2][3], /hydraulic transition.*confirm fitting and location/);
  assert.equal(t.joints[3][2], "Threaded");
  assert.equal(t.joints[3][3], "recorded joint");
  assert.equal(t.joints[4][2], "Miter bend, 2 joints on E5");
  assert.equal(t.joints[4][3], "recorded");

  const flanged = model(nodes, edges, { stressData: { inlineComponents: { 5: { kind: "flange", massKg: 9 } } } });
  const f = lineTakeoff(flanged, lineSchedule(flanged, area));
  const span = f.materials.find((r) => r[0] === "Component");
  assert.deepEqual(span.slice(0, 7), ["Component", "Flange", "", "100", "40", "A106 Gr. B", "1"]);
  assert.equal(span[8], "E5");
  // The flange span ends are recorded joints, never welds; the bend corner stays out.
  assert.deepEqual(
    f.joints.map((r) => r[0]),
    ["Node", "N2", "N3", "N5", "N6"],
  );
  assert.equal(f.joints[3][2], "Flange pair on E5, not a weld");
  assert.equal(f.joints[3][3], "recorded component");
  assert.equal(f.joints[4][2], "Flange pair on E5, not a weld");
});

test("Both lists stay inside the given schedule and reference outside runs", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [1, 0, 0]), node(3, [2, 0, 0]), node(4, [1, 1, 0])];
  const edges = [pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 4, 2)];
  const net = model(nodes, edges);
  const full = lineSchedule(net, area);
  const head = { ...full, rows: full.rows.filter((r) => r.id !== 3) };
  const t = lineTakeoff(net, head);
  assert.equal(t.materials.length, 2);
  assert.deepEqual(t.materials[1].slice(0, 8), ["Pipe stock", "Pipe", "", "150", "40", "A106 Gr. B", "2", "2"]);
  assert.equal(t.materials[1][8], "E1 E2");
  assert.deepEqual(
    t.joints.map((r) => r[0]),
    ["Node", "N2"],
  );
  assert.equal(t.joints[1][4], "E1, E2, E3 (outside line)");
});

test("Unknown lengths and empty scopes stay explicit", () => {
  const nodes = [node(1, [0, 0, 0]), node(2, [1, 0, 0]), node(3, [2, 0, 0])];
  const edges = [pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 9)];
  const net = model(nodes, edges);
  const s = lineSchedule(net, area);
  assert.match(s.rows.flatMap((r) => r.gaps).join(), /N9 is missing/);
  const t = lineTakeoff(net, s);
  assert.equal(t.materials.length, 2);
  assert.equal(t.materials[1][6], "3", "the run without a length is still stock");
  assert.equal(t.materials[1][7], "2 (+E3 length unknown)");
  assert.equal(t.materials[1][8], "E1 E2 E3");
  const empty = lineTakeoff(net, { ...s, rows: [] });
  assert.deepEqual(empty.materials, [TAKEOFF_MATERIALS_HEADER]);
  assert.deepEqual(empty.joints, [TAKEOFF_JOINTS_HEADER]);
});

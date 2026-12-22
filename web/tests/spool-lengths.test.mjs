import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { lineSchedule, lineGroups } from "../src/line-schedule.ts";
import { spoolLengths, spoolLengthColumns } from "../src/spool-lengths.ts";

// Pure Node: no WASM, no engine. The metal-area catalogue is stubbed for the
// one size the fixture uses (DN150 Sch40, OD 168.3 mm, wall 7.11 mm).
const raw = readFileSync(new URL("../../docs/examples/cooling-water-review.json", import.meta.url)).toString();
const net = normalizeBundle(JSON.parse(raw)).network;
const area = (dn, schedule) =>
  dn === 150 && schedule === "40" ? (Math.PI / 4) * (0.1683 ** 2 - (0.1683 - 2 * 0.00711) ** 2) : undefined;

const COL = Object.fromEntries(spoolLengthColumns.map((name, i) => [name, i]));
const rowOf = (table, run) => table.find((r) => r[COL["Run"]] === "E" + run);

const node = (id, name, position) => ({
  id,
  name,
  position,
  hydraulic: { kind: "junction", demandM3S: 0 },
  support: { kind: "free" },
});
const pipe = (id, name, from, to, extra = {}) => ({
  id,
  name,
  from,
  to,
  kind: { kind: "pipe", dn: 100, schedule: "40", roughnessM: 0.000045, ...extra },
  material: "m1",
});
const synthetic = (nodes, edges, stressData) => ({
  version: 1,
  name: "Synthetic",
  installTemperatureC: 21,
  fluid: { name: "Water", densityKgM3: 1000, dynamicViscosityPaS: 0.001, vaporPressurePa: 2000 },
  materials: {
    m1: {
      name: "M1",
      grade: "g",
      eAmbientMpa: 200000,
      nu: 0.3,
      densityKgM3: 7850,
      alphaPerC: 1.2e-5,
      scMpa: 138,
      shMpa: 138,
      syMpa: 240,
    },
  },
  conditions: [],
  nodes,
  edges,
  obstacles: [],
  stressData,
});
const noCatalogue = () => undefined;

test("Cooling water fixture: header first, one row per run, straight pipe carries centreline as tangent-to-tangent", () => {
  const all = lineSchedule(net, area);
  const line = lineGroups(all).find((g) => g.number === "CW-102").schedule;
  const table = spoolLengths(net, line, []);
  assert.deepEqual(table[0], spoolLengthColumns);
  assert.equal(table.length, 1 + 11); // E19 plus E8..E17
  for (const row of table) assert.equal(row.length, spoolLengthColumns.length);
  const e19 = rowOf(table, 19),
    e9 = rowOf(table, 9);
  assert.equal(e19[COL["Type"]], "Pipe");
  assert.equal(e19[COL["Nodes"]], "N20-N8");
  assert.equal(e19[COL["DN"]], "150");
  assert.equal(e19[COL["Schedule"]], "40");
  assert.equal(e19[COL["Material"]], "ASTM A106 Gr. B");
  assert.equal(e19[COL["Centreline (mm)"]], "1650");
  assert.equal(e19[COL["Tangent deduction at from (mm)"]], "0");
  assert.equal(e19[COL["Tangent deduction at to (mm)"]], "0");
  assert.equal(e19[COL["Tangent-to-tangent (mm)"]], "1650");
  assert.equal(e9[COL["Centreline (mm)"]], "3500");
  for (const row of table.slice(1)) {
    assert.equal(row[COL["User end deduction at from (mm)"]], "n/a");
    assert.equal(row[COL["User end deduction at to (mm)"]], "n/a");
    assert.equal(row[COL["Deduction source"]], "");
    assert.equal(row[COL["Net after user end deductions (mm) - review only, not a fabrication cut length"]], "n/a");
    assert.doesNotMatch(row.join(" "), /NaN|Infinity/);
  }
  // The pump run is not straight pipe: no tangent columns, but its centreline is listed.
  const pump = rowOf(spoolLengths(net, all, []), 18);
  assert.equal(pump[COL["Type"]], "Pump");
  assert.equal(pump[COL["Centreline (mm)"]], "900");
  assert.equal(pump[COL["Tangent-to-tangent (mm)"]], "n/a");
  // Deterministic.
  assert.deepEqual(spoolLengths(net, line, []), table);
});

test("User end deductions and net appear only with both allowances and a source; out-of-scope runs are ignored", () => {
  const all = lineSchedule(net, area);
  const line = lineGroups(all).find((g) => g.number === "CW-102").schedule;
  const allow = [{ run: 19, fromMm: 30, toMm: 45.5, source: "Spool sheet 3" }];
  const e19 = rowOf(spoolLengths(net, line, allow), 19);
  assert.equal(e19[COL["User end deduction at from (mm)"]], "30");
  assert.equal(e19[COL["User end deduction at to (mm)"]], "45.5");
  assert.equal(e19[COL["Deduction source"]], "Spool sheet 3");
  assert.equal(
    e19[COL["Net after user end deductions (mm) - review only, not a fabrication cut length"]],
    "1574.5",
  );
  assert.match(e19[COL["Notes"]], /end deductions per Spool sheet 3/);
  // Runs of another line (E1 is CW-101) and unknown runs are out of scope: even
  // malformed entries for them are ignored, and nothing changes on this line.
  const ignored = [
    { run: 1, fromMm: -5, toMm: Number.NaN, source: "" },
    { run: 999, fromMm: 1, toMm: 2, source: "x" },
    { run: "8", fromMm: 1, toMm: 2, source: "x" },
    null,
  ];
  assert.deepEqual(spoolLengths(net, line, ignored), spoolLengths(net, line, []));
  // Invalid entries for active runs are rejected.
  assert.throws(
    () => spoolLengths(net, line, [{ run: 8, fromMm: -1, toMm: 5, source: "x" }]),
    /Invalid allowance for E8/,
  );
  assert.throws(
    () => spoolLengths(net, line, [{ run: 8, fromMm: 5, toMm: Number.POSITIVE_INFINITY, source: "x" }]),
    /Invalid allowance for E8/,
  );
  assert.throws(
    () => spoolLengths(net, line, [{ run: 8, fromMm: 5, toMm: 5, source: "   " }]),
    /Invalid allowance for E8/,
  );
  assert.throws(
    () => spoolLengths(net, line, [{ run: 8, fromMm: "5", toMm: 5, source: "x" }]),
    /Invalid allowance for E8/,
  );
  assert.throws(
    () =>
      spoolLengths(net, line, [
        { run: 8, fromMm: 5, toMm: 5, source: "a" },
        { run: 8, fromMm: 6, toMm: 6, source: "b" },
      ]),
    /Duplicate allowance entry for E8/,
  );
  assert.throws(() => spoolLengths(net, line, "nope"), /allowances must be an array/);
});

test("A 90 degree bend corner deducts R tan(theta/2) at the shared node on both adjoining runs", () => {
  const bend = synthetic(
    [node(1, "N1", [0, 0, 0]), node(2, "N2", [1, 0, 0]), node(3, "N3", [1, 1, 0])],
    [pipe(1, "L-1", 1, 2, { bendRadiusM: 0.3 }), pipe(2, "L-2", 2, 3)],
  );
  const line = lineSchedule(bend, noCatalogue);
  const table = spoolLengths(bend, line, [{ run: 2, fromMm: 100, toMm: 50, source: "WPS-12" }]);
  const e1 = rowOf(table, 1),
    e2 = rowOf(table, 2);
  // tangent = 0.3 * tan(45 deg) = 0.3 m = 300 mm at N2 for both runs.
  assert.equal(e1[COL["Tangent deduction at from (mm)"]], "0");
  assert.equal(e1[COL["Tangent deduction at to (mm)"]], "300");
  assert.equal(e1[COL["Tangent-to-tangent (mm)"]], "700");
  assert.equal(e2[COL["Tangent deduction at from (mm)"]], "300");
  assert.equal(e2[COL["Tangent deduction at to (mm)"]], "0");
  assert.equal(e2[COL["Tangent-to-tangent (mm)"]], "700");
  assert.equal(e2[COL["Net after user end deductions (mm) - review only, not a fabrication cut length"]], "550");
});

test("Recorded bend arcs are chords, fittings are not deducted, invalid lengths stay unknown", () => {
  const arc = synthetic([node(1, "N1", [0, 0, 0]), node(2, "N2", [0.15, 0.15, 0])], [pipe(1, "B-1", 1, 2)], {
    sections: {
      1: { odM: 0.1143, wallM: 0.00617, bendArc: { radiusM: 0.15, normal: [0, 0, 1], angleRad: Math.PI / 2 } },
    },
  });
  const arcRow = rowOf(spoolLengths(arc, lineSchedule(arc, noCatalogue), []), 1);
  assert.equal(arcRow[COL["Type"]], "Bend chord");
  assert.equal(arcRow[COL["Centreline (mm)"]], "212.13");
  assert.equal(arcRow[COL["Tangent deduction at from (mm)"]], "n/a");
  assert.equal(arcRow[COL["Tangent-to-tangent (mm)"]], "n/a");
  assert.match(arcRow[COL["Notes"]], /recorded bend arc chord, radius 150 mm, angle 90 deg/);

  // A run whose nodes coincide has no length: nothing is invented.
  const zero = synthetic([node(1, "N1", [0, 0, 0]), node(2, "N2", [0, 0, 0])], [pipe(1, "L-1", 1, 2)]);
  const zeroRow = rowOf(
    spoolLengths(zero, lineSchedule(zero, noCatalogue), [{ run: 1, fromMm: 10, toMm: 20, source: "s" }]),
    1,
  );
  assert.equal(zeroRow[COL["Centreline (mm)"]], "unknown");
  assert.equal(zeroRow[COL["Tangent-to-tangent (mm)"]], "unknown");
  assert.equal(
    zeroRow[COL["Net after user end deductions (mm) - review only, not a fabrication cut length"]],
    "unknown",
  );
  assert.match(zeroRow[COL["Notes"]], /has no length/);

  // A valve run lists its centreline but no straight length; an allowance net is not applicable.
  const withValve = synthetic(
    [node(1, "N1", [0, 0, 0]), node(2, "N2", [1, 0, 0]), node(3, "N3", [2, 0, 0])],
    [
      pipe(1, "L-1", 1, 2),
      {
        id: 2,
        name: "V-1",
        from: 2,
        to: 3,
        kind: { kind: "valve", dn: 100, schedule: "40", minorLossK: 0.3, massKg: 12 },
        material: "m1",
      },
    ],
  );
  const valve = rowOf(
    spoolLengths(withValve, lineSchedule(withValve, noCatalogue), [{ run: 2, fromMm: 10, toMm: 10, source: "s" }]),
    2,
  );
  assert.equal(valve[COL["Type"]], "Valve");
  assert.equal(valve[COL["Centreline (mm)"]], "1000");
  assert.equal(valve[COL["Tangent-to-tangent (mm)"]], "n/a");
  assert.equal(valve[COL["User end deduction at from (mm)"]], "10");
  assert.equal(valve[COL["Net after user end deductions (mm) - review only, not a fabrication cut length"]], "n/a");
});

test("A stale line schedule is rejected instead of reviewed against the wrong network", () => {
  const a = synthetic([node(1, "N1", [0, 0, 0]), node(2, "N2", [1, 0, 0])], [pipe(1, "L-1", 1, 2)]);
  const line = lineSchedule(a, noCatalogue);
  const b = synthetic([node(1, "N1", [0, 0, 0]), node(2, "N2", [1, 0, 0])], [pipe(7, "L-7", 1, 2)]);
  assert.throws(() => spoolLengths(b, line, []), /Refresh the line schedule before reviewing E1/);
});

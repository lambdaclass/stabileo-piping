import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { toWasmNetwork } from "../src/engine.ts";
import { lineSchedule, lineGroups } from "../src/line-schedule.ts";
import { lineSupports } from "../src/line-supports.ts";
import { registerCsv } from "../src/line-drawing.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const { network } = normalizeBundle(JSON.parse(read("../../docs/examples/industrial-station.json")));
const all = lineSchedule(network, () => undefined);
const discharge = lineGroups(all).find((g) => g.number === "HW-102").schedule;
const result = JSON.parse(
  execute_command_json(
    JSON.stringify({
      command: "supportLoadSheet",
      network: toWasmNetwork(network),
      conditionIndex: 0,
      sheetOptions: { occasional: [] },
    }),
  ),
);
assert.equal(result.status, "ok", result.message);
const sheet = result.data;

test("One pair of actions per support, scoped to the selected pipe ends", () => {
  const review = lineSupports(network, all, [sheet]);
  assert.equal(review.locations.length - 1, 27);
  assert.equal(review.csv.length - 1, 54);
  assert.deepEqual(
    review.rows.filter((r) => r[6] === "Lift-off").map((r) => r[0]),
    ["N30", "N48"],
  );
  assert.equal(review.rows.find((r) => r[0] === "N10")[6], "Open both");
  const part = lineSupports(network, discharge, [sheet]);
  assert.equal(part.locations.length - 1, 11);
  assert.ok(!part.csv.some((r) => r[0] === "N48"));
  for (const row of review.csv.slice(1)) {
    const s = sheet.supports.find((s) => "N" + s.nodeId === row[0]);
    const col = sheet.cases.findIndex((c) => c.id === row[8]);
    assert.deepEqual(row.slice(11, 17), s.loads[col]);
    if (row[8] === "OPE" && ["N30", "N48"].includes(row[0]))
      assert.ok(Math.abs(row[10] - (row[0] === "N30" ? 1.12284 : 0.04883)) < 1e-5);
  }
});
test("Labels determine SUS and OPE within each condition even when sheet columns are reordered", () => {
  const other = structuredClone(sheet);
  other.conditionId = "SECOND";
  other.cases.reverse();
  for (const s of other.supports) s.loads.reverse();
  const index = other.cases.findIndex((c) => c.id === "SUS");
  other.supports.find((s) => s.nodeId === 30).loads[index][2] = -123;
  const net = { ...network, conditions: [...network.conditions, { ...network.conditions[0], id: "SECOND" }] };
  const { csv } = lineSupports(net, discharge, [sheet, other]);
  const rows = csv.filter((r) => r[0] === "N30" && r[8] === "SUS");
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0][13], -123);
  assert.equal(rows[1][13], -123);
  assert.throws(() => lineSupports(net, discharge, [sheet, sheet]), /conditions/);
  assert.throws(() => lineSupports(net, discharge, [sheet]), /conditions/);
});
test("Inconsistent positions, loads, units, totals or convergence withhold support results", () => {
  for (const change of [
    (s) => (s.converged = false),
    (s) => (s.initialStiffnessOnly = true),
    (s) => (s.units.force = "N"),
    (s) => (s.supports[0].operatingReactionFactor = NaN),
    (s) => s.supports.push(s.supports[0]),
    (s) => s.supports.push({ ...s.supports[0], nodeId: 99999 }),
    (s) => s.supports.shift(),
    (s) => (s.supports[0].positionM[0] += 0.1),
    (s) => s.cases.push(s.cases.find((c) => c.id === "OPE")),
    (s) => (s.cases.find((c) => c.id === "SUS").reference = false),
    (s) => (s.supports[0].loads[s.cases.findIndex((c) => c.id === "OPE")][4] = NaN),
    (s) => (s.supports.find((r) => r.nodeId === 30).verticalSeat.operatingOpeningM = Infinity),
  ]) {
    const bad = structuredClone(sheet);
    change(bad);
    assert.throws(
      () => lineSupports(network, all, [bad]),
      /incomplete|inconsistent|Duplicate|ambiguous|Invalid/,
    );
  }
});
test("CSV keeps signed forces numeric and guards spreadsheet text", () => {
  const net = structuredClone(network);
  net.nodes.find((n) => n.id === 30).name = "=1+2";
  const review = lineSupports(net, discharge, [sheet]);
  const sus = review.csv.find((r) => r[0] === "N30" && r[8] === "SUS");
  assert.ok(sus[13] < 0);
  const csv = registerCsv(review.csv, {
    title: "HW-102",
    project: net.name,
    warningCount: 0,
    networkSha256: "test",
  });
  const row = csv.split("\r\n").find((r) => r.startsWith("N30,") && r.includes(",SUS,"));
  assert.ok(row.startsWith("N30,'=1+2,"));
  assert.ok(row.includes("," + sus[13] + ","));
});

test("Beam search honours visible geometry, insulation, duplicate candidates and competing evidence", () => {
  const n = network.nodes.find((n) => n.id === 30);
  const [x, y, z] = n.position;
  const beam = { id: 5, a: [x, y - 1, z - 0.24], b: [x, y + 1, z - 0.24], top: z - 0.12 };
  const paths = (beams, id = "N30") =>
    lineSupports(network, all, [sheet], { name: "Demo", beams, boxes: [], omitted: 0 }).pathRows.find(
      (r) => r[0] === id,
    );
  assert.deepEqual(paths([beam]).slice(4, 9), ["Beam candidate", "M5", "240", "35.85", "-14.15"]);
  assert.equal(paths([])[4], "Unassigned");
  assert.equal(paths([beam, { ...beam, id: 9 }])[4], "Ambiguous");
  assert.equal(paths([], "N46")[4], "Equipment");
  const above = { ...beam, a: [x, y + 1, z + 0.24], b: [x, y - 1, z + 0.24], top: z + 0.36 };
  assert.equal(paths([above])[4], "Unassigned");
  const off = { ...beam, a: [x + 1, y - 1, z - 0.24], b: [x + 1, y + 1, z - 0.24] };
  assert.equal(paths([off])[4], "Unassigned");
});

test("Specified axial rate reaches both sides of the load transfer and the CSV", () => {
  const solve = (command, net) => {
    const reply = JSON.parse(
      execute_command_json(
        JSON.stringify({
          command,
          network: toWasmNetwork(net),
          ...(command === "supportLoadSheet" ? { conditionIndex: 0, sheetOptions: { occasional: [] } } : {}),
        }),
      ),
    );
    assert.equal(reply.status, "ok", reply.message);
    return reply.data;
  };
  const reactions = ["long-run", "long-run-extra-rest"].map((name) => {
    const { network: net } = normalizeBundle(
      JSON.parse(read("../../experimental/pressure-review/stop-audit/repro/" + name + ".json")),
    );
    const id = net.nodes.at(-1).id;
    net.stressData = { lineStopStiffnessKnM: { [id]: 250000 } };
    const reaction = solve("solveCoupled", net).stress.reactions.find((r) => r.nodeId === id).opeForceKn;
    const scope = lineSchedule(net, () => undefined);
    const result = solve("supportLoadSheet", net);
    const { csv } = lineSupports(net, scope, [result]);
    const stop = result.supports.find((r) => r.nodeId === id);
    assert.equal(stop.lineStopStiffnessKnM, 250000);
    delete stop.lineStopStiffnessKnM;
    assert.throws(() => lineSupports(net, scope, [result]), /stiffness mismatch/);
    stop.lineStopStiffnessKnM = 10;
    assert.throws(() => lineSupports(net, scope, [result]), /stiffness mismatch/);
    const row = csv.find((r) => r[0] === "N" + id && r[8] === "OPE");
    assert.match(row[2], /axial 250000 kN\/m/);
    assert.match(row[csv[0].indexOf("Solver warnings")], /axial line-stop load/);
    for (const [i, v] of reaction.entries()) assert.ok(Math.abs(v + row[11 + i]) < 1e-8);
    return reaction[0];
  });
  assert.ok(Math.abs(reactions[0] - reactions[1]) < 1e-8);
  assert.ok(Math.abs(reactions[0] - 31.30743) < 1e-5);
});

test("HX-201 N31 exports raw pipe loads and the unapplied factor for the held SUS increment", () => {
  const { csv, actions, method, pathBasis } = lineSupports(network, all, [sheet]);
  const load = csv.find((r) => r[0] === "N31" && r[8] === "OPE");
  const factor = load[csv[0].indexOf("operatingReactionFactor")];
  assert.equal(factor, sheet.supports.find((s) => s.nodeId === 31).operatingReactionFactor);
  assert.ok(Math.abs(factor - 0.96401) < 1e-6);
  assert.match(load[csv[0].indexOf("Load basis")], /raw SUS and OPE/);
  assert.match(load[csv[0].indexOf("Solver notes")], /Raw reactions/);
  assert.ok(method.some((r) => r[1].includes("Raw reactions")));
  assert.match(pathBasis, /250 mm.*5 mm/);
  assert.equal(actions.find((r) => r[0] === "N31" && r[2] === "OPE").at(-1), String(+factor.toPrecision(7)));
  // Use the same stress inputs as the sheet, without the coupled profiles.
  const result = JSON.parse(execute_command_json(JSON.stringify({
    command: "solveStress", network: toWasmNetwork(network),
  })));
  const reaction = result.data.reactions.find((r) => r.nodeId === 31);
  const held = reaction.susHeldForceKn[2];
  assert.ok(Math.abs(held - reaction.susForceKn[2]) > 1);
  assert.ok(Math.abs(load[13] + 2.556793) < 1e-6);
  assert.ok(Math.abs(held + factor * (-load[13] - held) - reaction.opeForceKn[2]) < 1e-8);
});

test("Path totals and all 30 seat actions agree with the independent station transfer", async () => {
  const { assess, readFrame, stationFrame } = await import("../../experimental/station-structure/assess.mjs");
  const { StructuralLayer } = await import("../src/structure.ts");
  const { routeRack } = await import("../src/bypass-rack.ts");
  const layer = new StructuralLayer(readFrame(stationFrame()).preview);
  layer.place();
  const station = await assess();
  const review = lineSupports(network, all, [sheet], routeRack(layer, "HX-201"));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " vs " + b);
  assert.equal(review.beamRows.length - 1, 30);
  for (const id of ["OPE", "SUS"]) {
    for (const [role, key] of [["All paths", "all"], ["Beam candidate", "steel"], ["Equipment", "equipment"], ["Unassigned", "ambiguous"]]) {
      const row = review.totalsCsv.find((r) => r[1] === id && r[2] === role);
      assert.equal(row[3], key === "all" ? 27 : key === "steel" ? 15 : 6);
      near(row[5] - row[4], row[8]);
      station.balance[id][key].forEach((v, i) => near(v, row[6 + i]));
    }
    for (const s of station.supports) {
      const row = review.csv.find((r) => r[0] === "N" + s.node && r[8] === id);
      const index = review.csv[0].indexOf("Beam X m");
      if (s.role !== "steel") assert.deepEqual(row.slice(index, index + 7), Array(7).fill(""));
      else {
        s.footM.forEach((v, i) => near(v, row[index + i]));
        s.arm[id].forEach((v, i) => near(v + s.loads[id][i + 3], row[index + 3 + i]));
      }
    }
  }
});

test("Opposed loads retain uplift and downward magnitudes, and moments about a common origin", async () => {
  const { pathTotals, momentAt } = await import("../src/support-transfer.ts");
  const load = [2, -3, 4, 5, 6, 7];
  assert.deepEqual(momentAt(load, [4, 6, 8], [3, 4, 5]), [22, 8, 0]);
  const rows = pathTotals([
    { role: "Unassigned", position: [1, 0, 0], load: [0, 0, -3, 0, 0, 0] },
    { role: "Ambiguous", position: [2, 0, 0], load: [0, 0, 3, 0, 0, 0] },
  ]);
  assert.deepEqual(rows.at(-1).sums, [3, 3, 0, 0, 0, 0, -3, 0]);
  assert.throws(() => momentAt(load, [1e308, 1, 1], [0, 0, 0]), /Invalid moment/);
});

test("An ambiguous seat has no axis action, and a sub-millimetre offset is never rounded before transfer", () => {
  const [x, y, z] = network.nodes.find((n) => n.id === 31).position;
  const beam = { id: 1, a: [x, y - 1, z - 0.2399998], b: [x, y + 1, z - 0.2399998], top: z - 0.12 };
  const examine = (beams) => lineSupports(network, all, [sheet], { name: "A", beams, boxes: [], omitted: 0 });
  const result = examine([beam]);
  const ope = result.csv.find((r) => r[0] === "N31" && r[8] === "OPE");
  assert.ok(Math.abs(ope[result.csv[0].indexOf("Beam MX kN·m")] - (ope[14] - 0.2399998 * ope[12])) < 1e-12);
  const other = examine([beam, { ...beam, id: 2 }]);
  assert.equal(other.pathRows.find((r) => r[0] === "N31")[4], "Ambiguous");
  assert.ok(!other.beamRows.some((r) => r[0] === "N31"));
});

test("A changed load basis or diagnostic-only sheet cannot reach line review or structural export", () => {
  for (const edit of [
    s => s.axes.up = [0, 1, 0],
    s => s.signConvention = "forces on pipe",
    s => s.units.length = "mm",
    s => s.cases.find((c) => c.id === "OPE").reference = false,
    s => s.cases.find((c) => c.id === "SUS").category = "operatingTotal",
  ]) {
    const bad = structuredClone(sheet);
    edit(bad);
    assert.throws(() => lineSupports(network, all, [bad]));
    const reply = JSON.parse(execute_command_json(JSON.stringify({ command: "exportStabileoLoads", sheet: bad })));
    assert.equal(reply.status, "error");
  }
  assert.throws(() => lineSupports(network, all, [{ ...sheet, transferIssue: "Held by engine" }]), /Held by engine/);
});

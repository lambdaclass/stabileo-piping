import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { PipingEngine } from "../src/engine.ts";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { registerCsv, lineDrawing } from "../src/line-drawing.ts";
import { normalizeBundle } from "../src/types.ts";
import { checkPipingClasses, pipingClassRules } from "../src/piping-class.ts";

const file = (name) => readFileSync(new URL(name, import.meta.url));
initSync({ module: file("../src/wasm/piping_wasm_bg.wasm") });
const raw = file("../../docs/examples/cooling-water-review.json").toString();
const net = normalizeBundle(JSON.parse(raw)).network;
const info = { project: "Example", title: "CW-102", warningCount: 0, networkSha256: "a".repeat(64) };

test("Saved review reopens through live WASM with its registers and catches the demo discharge limit", async () => {
  const engine = new PipingEngine();
  assert.equal((await engine.init()).mode, "wasm");
  const { bundle } = await engine.importText(raw);
  assert.deepEqual(bundle.network, net);
  assert.equal(JSON.stringify(bundle.network), JSON.stringify(net));
  const pressures = new Map(bundle.evaluation.hydraulics.nodes.map((n) => [n.nodeId, n.pressurePa]));
  const rows = checkPipingClasses(bundle.network, pipingClassRules(net.pipingClasses), pressures);
  assert.equal(rows.filter((r) => r.status === "deviation" && r.line === "CW-102").length, 11);
  assert.equal(rows.filter((r) => r.status === "within" && r.line === "CW-101").length, 7);
  assert.equal(rows.find((r) => r.id === 18).status, "unassigned");
  const bad = JSON.parse(raw);
  bad.network.pipingClasses[0].limits[0].maxPressureBarG = -1;
  await assert.rejects(engine.importText(JSON.stringify(bad)), /pressure/i);
});

test("Sheets page by run and retain the true lengths on reverse projection", () => {
  const all = lineSchedule(net, area),
    line = lineGroups(all).find((g) => g.number === "CW-102").schedule;
  const pages = [0, 1].map((i) => lineDrawing(all, info, i));
  for (const row of all.rows) assert.equal(pages.filter((p) => p.includes(">E" + row.id + "</text>")).length, 1);
  assert.throws(() => lineDrawing(all, info, 2), /No runs/);
  for (const reverse of [true, false]) {
    const svg = lineDrawing(line, info, 0, reverse);
    assert.match(svg, /E19  ·  1650/);
    assert.doesNotMatch(svg, /NaN|Infinity/);
    assert.match(svg, /21.550 m pipe/);
  }
  line.rows[0].from.position = undefined;
  assert.throws(() => lineDrawing(line, info), /Missing coordinates/);
});

test("Hostile project, line and tag text stay inert in SVG and spreadsheet fields", () => {
  const all = lineSchedule(net, area),
    bad = { ...info, title: "<script>\u202eA\x7fB</script>", project: "=formula()" };
  const svg = lineDrawing(all, bad);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /&lt;script&gt;/);
  assert.doesNotMatch(svg, /[\u202e\x7f]/);
  const csv = registerCsv([["Tag"], ["=1+1"], ['hello,"there"']], bad);
  assert.match(csv, /'=1\+1,'=formula/);
  assert.ok(csv.includes('"hello,""there"""'));
});

test("HX-201 reopens from a network file with the same saved return plan and component records", async () => {
  const { planBasis } = await import("../src/line-plan.ts");
  const engine = new PipingEngine();
  await engine.init();
  const raw = file("../../docs/examples/industrial-station.json").toString();
  const { bundle } = await engine.importText(raw);
  const { network, evaluation } = bundle;
  const [plan] = network.linePlans;
  const line = lineGroups(lineSchedule(network, area)).find((g) => g.number === "HW-103").schedule;
  assert.equal(planBasis(network, line), plan.basis);
  assert.equal(line.pipeLengthM.toFixed(3), "39.400");
  assert.equal(network.plantEquipment.length, 2);
  const pressures = new Map(evaluation.hydraulics.nodes.map((n) => [n.nodeId, n.pressurePa]));
  const rows = checkPipingClasses(network, pipingClassRules(network.pipingClasses), pressures, area);
  assert.equal(rows.filter((r) => r.component?.sheet && !r.component.changes.length).length, 9);
  assert.deepEqual(
    rows.filter((r) => r.design?.status === "deviation").map((r) => r.id),
    [11],
  );
  assert.deepEqual(
    rows.filter((r) => r.status === "unassigned").map((r) => r.id),
    [4, 6],
  );
  for (const reverse of [false, true]) {
    const svg = lineDrawing(line, { ...info, ...plan, title: plan.line }, 0, reverse);
    for (const w of plan.welds) assert.ok(svg.includes('data-weld="' + w.id + '"'));
  }
});

// Run from web/ against a fresh build. The CSV consumer uses only Python's standard library.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { download, open, save } from "../../web/tests/workbench.mjs";

const checker = fileURLToPath(new URL("./check_loads.py", import.meta.url));

async function csvReader(t) {
  const dir = await mkdtemp(join(tmpdir(), "transient-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const check = async (...reports) => {
    const names = await Promise.all(reports.map(async (csv, i) => {
      const name = join(dir, i + ".csv");
      await writeFile(name, csv);
      if (csv.startsWith("{")) return ["--expect-run", name];
      return csv.startsWith("time_s,probe_node_id,") ? ["--timeline", name] : [name];
    }));
    const result = spawnSync("python3", ["-B", checker, ...names.flat()], { encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  };
  async function read(...files) {
    const r = await check(...files);
    assert.equal(r.status, 1, r.stderr || r.stdout);
    return JSON.parse(r.stdout);
  }
  return { check, read };
}

async function valveWithDamper(page) {
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  await page.click("#surge-add-device");
  const device = page.locator(".surge-device");
  await device.locator("select").selectOption("13");
  await device.locator("input").nth(3).fill("10000");
  const out = page.locator(".surge-results");
  async function solve(modes, reaches, sampling = {}) {
    for (const [key,v] of Object.entries({duration:0.2,tc:0.05,dlf:0,modes,reaches,probes:"10,11",...sampling}))
      await page.fill("#surge-"+key, String(v));
    const start = performance.now();
    await page.click(".surge-form button[type=submit]");
    await out.locator(".surge-trace").waitFor({ state:"attached" });
    return Math.round(performance.now() - start);
  }
  const get = name => download(page, () => out.getByRole("button",{name:"Export "+name+" CSV"}).click());
  const runRecord = () => download(page, () => out.getByRole("button", { name: "Export run record JSON" }).click());
  return { out, solve, get, runRecord };
}

test("external consumer keeps the revision, stress and modal checks separate", async t => {
  const { check, read } = await csvReader(t);
  const page = await open(t);
  const network = (await save(page)).network;
  // A deliberately awkward condition exercises CSV quoting and formula protection.
  network.conditions[0].id = '=case,"1"';
  network.name = "CSV run trace";
  await page.setInputFiles("#file-upload", { name: "run.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await page.locator("#network-title").filter({ hasText:network.name }).waitFor({ state:"attached" });
  const { out, solve, get, runRecord } = await valveWithDamper(page);
  await solve(8,16);
  const reactions = await get("reaction differences");
  const devices = await get("damper loads");
  const timeline = await get("timeline");
  const original = await runRecord();
  const linked = await read(reactions, devices, timeline, original);
  assert.equal(linked.expected_run_matched, true);
  assert.equal((await check(reactions, devices, original, original)).status, 2);
  assert.equal((await check(reactions, original)).status, 2);
  assert.equal(linked.timeline.samples, timeline.trim().split("\r\n").length - 1);
  assert.equal((await check(reactions, timeline.replace("stress_issues", "absent"))).status, 2);
  assert.equal((await check(reactions, timeline, timeline)).status, 2);
  assert.equal(linked.condition_id, "'"+network.conditions[0].id);
  assert.equal(linked.event, "valveClosure");
  assert.equal(linked.event_edge_id, 11);
  assert.equal(linked.comparisons.supports, "review");
  assert.ok(timeline.includes(linked.run_id + "," + linked.network_sha256));
  assert.ok((await out.locator(".surge-trace").innerText()).includes(linked.run_id.slice(0,12)));
  const lines = reactions.trim().split("\r\n");
  const bad = lines[1].split(",");
  bad[12] = "999999";
  for (const csv of [lines.slice(0,-1).join("\r\n"), [lines[0],lines[2],...lines.slice(2)].join("\r\n"),
      reactions.replace(lines[1],bad.join(",")), reactions.replace("stress_verified","absent"),
      reactions.replace("load_mode_check","absent"), reactions.replace(linked.run_id,"0".repeat(32))]) {
    const r = await check(csv);
    assert.equal(r.status, 2, r.stdout);
  }
  await solve(20,1);
  const coarse = await get("damper loads");
  // Even a complete, internally consistent set of older CSVs is stale.
  const stale = await check(reactions, devices, timeline, await runRecord());
  assert.equal(stale.status, 2);
  assert.match(stale.stderr, /run record mismatch for run_id/);
  const report = await read(coarse);
  assert.equal(report.network_sha256,linked.network_sha256);
  assert.notEqual(report.run_id,linked.run_id);
  assert.equal(report.stress_verified,false);
  assert.match(report.stress_issues,/coarseTimeStep/);
  assert.equal(report.over_limit,true);
  assert.equal((await check(reactions,coarse)).status,2);
  assert.equal((await check(coarse,timeline)).status,2);
  await solve(1,16);
  const single = await read(await get("damper loads"));
  assert.equal(single.comparisons.dampers,"notCompared");

  network.nodes.find(n => n.id === 17).position[0] = 420;
  network.name = "CSV mesh limit";
  await page.setInputFiles("#file-upload", { name: "mesh.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await page.locator("#network-title").filter({hasText:network.name}).waitFor({state:"attached"});
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  await solve(2,4);
  const cappedLoads = await get("reaction differences");
  const cappedTimeline = await get("timeline");
  const capped = await read(cappedLoads, cappedTimeline);
  assert.notEqual(capped.network_sha256,linked.network_sha256);
  assert.equal(capped.stress_verified,false);
  assert.match(capped.stress_issues,/spanMeshLimit/);
  const stripped = cappedLoads.replaceAll(`,false,${capped.stress_issues},`, ",true,,");
  assert.notEqual(stripped, cappedLoads);
  const invalid = await check(stripped, cappedTimeline);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /stress evidence/);
});

// Surge accepts numeric K only. Preserve the steady losses of all 13 fitted
// edges in an in-memory copy. Each reported K already includes the base K.
async function loadFixedLossStation(page, stretch = false) {
  await page.click("#example-summary");
  await page.click("[data-example=industrial-station]");
  await page.locator("#network-title").filter({ hasText: "HX-201" }).waitFor({ state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const { network, evaluation } = await save(page);
  const source = evaluation.hydraulics;
  assert.equal(source.converged, true);
  assert.equal(network.nodes.length, 63);
  assert.equal(network.edges.length, 63);
  const original = new Map(source.edges.map(e => [e.edgeId, e]));
  const fitted = network.edges.filter(e => e.hydraulicData?.fittings?.length);
  assert.equal(fitted.length, 13);
  for (const edge of fitted) {
    const k = original.get(edge.id).minorLossK;
    assert.ok(Number.isFinite(k) && k > 0);
    edge.kind.minor_loss_k = k;
    delete edge.hydraulicData.fittings;
  }
  network.name += " · fixed loss coefficients";
  if (stretch) {
    // Force the span discretization cap on the same topology. No comparison
    // to the original flows or utilization is valid after stretching the runs.
    for (const node of network.nodes) if (node.position[0] >= 14) node.position[0] += 240;
    network.name += " · mesh limit control";
  }
  await page.setInputFiles("#file-upload", { name: "hx-fixed.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await page.locator("#network-title").filter({ hasText: network.name }).waitFor({ state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  if (stretch) return;
  const fixed = (await save(page)).evaluation.hydraulics;
  assert.equal(fixed.converged, true);
  assert.equal(fixed.edges.length, network.edges.length);
  for (const edge of fixed.edges) {
    const baseline = original.get(edge.edgeId);
    for (const key of ["flowM3S", "headLossM"])
      assert.ok(Math.abs(edge[key] - baseline[key]) < 1e-10, "Changed steady " + key + " on E" + edge.edgeId);
  }
}

// This fixture has no quoted cells. The Python consumer parses the original CSVs.
function stationRows(csv) {
  assert.ok(!csv.includes('"'));
  const [header, ...lines] = csv.trim().split("\r\n");
  const keys = header.split(",");
  return lines.map(line => {
    const values = line.split(",");
    return Object.fromEntries(keys.map((key, i) => [key, values[i]]));
  });
}

// The X damper and probe share the bend midpoint at N13. With zero deadband
// the implicit midpoint velocity gives the signed force on the pipe directly.
function checkStationDamper(steps, full) {
  assert.deepEqual([full.axis_x, full.axis_y, full.axis_z], ["1", "0", "0"]);
  assert.equal(full.deadband_m_s, "0");
  assert.equal(full.damping_Ns_m, "10000");
  let peak = 0, peakTime, atDifference, energy = 0;
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1], b = steps[i];
    const dt = Number(b.time_s) - Number(a.time_s);
    const time = Number(a.time_s) + dt / 2;
    const dx = Number(b.probe_ux_m) - Number(a.probe_ux_m);
    const force = -10000 * dx / dt;
    energy -= force * dx;
    if (Math.abs(force) > Math.abs(peak)) {
      peak = force;
      peakTime = time;
    }
    if (time === Number(full.difference_time_s)) atDifference = force;
  }
  assert.equal(peakTime, Number(full.peak_time_s));
  assert.ok(Math.abs(peak - Number(full.peak_force_on_pipe_N)) < 1e-7);
  assert.ok(Math.abs(atDifference - Number(full.full_N)) < 1e-7);
  assert.ok(Math.abs(energy - Number(full.dissipated_energy_J)) < 1e-9);
}

test("HX-201 fixed-loss variant retains support, damper and stress warnings across exports", async t => {
  const { check, read } = await csvReader(t);
  const page = await open(t);
  page.setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1540, height: 1040 });
  await loadFixedLossStation(page);
  const { out, solve, get, runRecord } = await valveWithDamper(page);
  await page.click('button[data-layout="table"]');
  const elapsed = await solve(8, 4, { probes: "10,11,13", points: 100 });
  const summary = await out.innerText();
  assert.match(summary, /Column separation:.*edge 12/);
  assert.match(summary, /Peak stress is sensitive to the number of modes/);
  assert.match(summary, /Review support loads/);
  assert.match(summary, /Review damper loads/);

  const panel = out.locator(".surge-timeline");
  await panel.getByLabel("Timeline head probe").selectOption("13");
  await panel.getByLabel("Timeline motion component").selectOption("X");
  await panel.getByLabel("Shared steps only").check();
  await panel.locator(".st-stress button").click();
  assert.equal(await panel.getByLabel("Shared steps only").isChecked(), false);
  assert.equal(await panel.locator(".st-head td").first().textContent(), "—");
  assert.match(await panel.innerText(), /Unverified structural estimate/);
  if (process.env.HX_HISTORY_SHOT) {
    await page.mouse.move(0, 0);
    await panel.screenshot({ path: process.env.HX_HISTORY_SHOT });
  }

  const reactions = await get("reaction differences");
  const dampers = await get("damper loads");
  const timeline = await get("timeline");
  const receipt = await runRecord();
  if (process.env.HX_RECORD_SHOT) {
    await page.mouse.move(0, 0);
    await out.locator(".surge-trace").screenshot({ path: process.env.HX_RECORD_SHOT });
  }
  const report = await read(reactions, dampers, timeline, receipt);
  assert.equal(report.expected_run_matched, true);
  assert.deepEqual(JSON.parse(receipt).load_rows, { supports: 54, dampers: 2 });
  assert.equal(report.hydraulics.pass, false);
  assert.equal(report.hydraulics.column_separation, true);
  assert.ok(report.hydraulics.separation_time_s >= 0 && report.hydraulics.separation_time_s <= 0.2);
  assert.ok(report.hydraulics.violations > 0);
  assert.equal(report.condition_id, "OPE1");
  assert.equal(report.event, "valveClosure");
  assert.equal(report.event_edge_id, 11);
  assert.equal(report.stress_verified, false);
  assert.equal(report.stress_issues, "modeSensitive");
  assert.equal(report.over_limit, false);
  assert.equal(report.review_required, true);
  assert.deepEqual(report.comparisons, { supports: "review", dampers: "review" });
  assert.deepEqual(report.timeline, { probe_node_id: 13, samples: 2922 });
  const trace = await out.locator(".surge-trace").getAttribute("title");
  assert.ok(trace.includes(report.run_id) && trace.includes(report.network_sha256));

  const loads = stationRows(reactions);
  assert.equal(loads.length, 54);
  const nozzle = loads.find(r => r.node_id === "17" && r.quantity === "Force");
  assert.equal(nozzle.vector_review, "true");
  assert.equal(nozzle.peak_review, "false");
  const devices = stationRows(dampers);
  assert.equal(devices.length, 2);
  const full = devices.find(r => r.basis === "full");
  assert.equal(full.node_id, "13");
  assert.equal(full.modes, "8");
  assert.equal(devices.find(r => r.basis === "reduced").modes, "4");
  assert.ok(Number(full.reduced_N) > 0 && Number(full.full_N) < 0);

  const steps = stationRows(timeline);
  checkStationDamper(steps, full);
  const heads = steps.filter(r => r.head_recorded === "true").length;
  assert.equal(heads, 102);
  const peak = steps.find(r => Number(r.network_governing_ratio) === report.network_peak_stress_ratio);
  assert.equal(peak.probe_point, "bendMidpoint");
  assert.equal(peak.head_recorded, "false");
  assert.equal(peak.head_m, "");
  assert.equal((await panel.locator("output").getAttribute("title")).split(" ")[0], peak.time_s);
  assert.equal(await panel.locator(".st-motion td").first().getAttribute("title"), 1000 * Number(peak.probe_ux_m) + " mm");
  t.diagnostic(`HX-201 · submit to results ${elapsed} ms · ${loads.length} support rows · ${devices.length} damper rows` +
    ` · ${steps.length} steps · ${heads} heads · peak ${report.network_peak_stress_ratio} at ${peak.time_s} s`);

  // Even consistent load tables cannot override a warning retained by the timeline.
  const strip = csv => csv.replaceAll(",false,modeSensitive,", ",true,,");
  const invalid = await check(strip(reactions), strip(dampers), timeline);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /mixed timeline run, revision or stress evidence/);
});

test("HX-201 stretched spans retain the mesh warning even if every CSV drops it", async t => {
  const { check, read } = await csvReader(t);
  const page = await open(t);
  await loadFixedLossStation(page, true);
  const { solve, get, runRecord } = await valveWithDamper(page);
  await solve(4, 4, { probes: "10,11,13", points: 100 });
  const receipt = await runRecord();
  const tables = [await get("reaction differences"), await get("damper loads"), await get("timeline")];
  const result = await read(...tables, receipt);
  assert.equal(result.stress_verified, false);
  assert.match(result.stress_issues, /spanMeshLimit/);
  assert.equal(result.review_required, true);
  assert.equal(result.expected_run_matched, true);
  const stripped = tables.map(csv => csv.replaceAll(`,false,${result.stress_issues}`, ",true,"));
  for (const [i, table] of stripped.entries()) assert.notEqual(tables[i], table);
  const invalid = await check(...stripped, receipt);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /run record mismatch for stress_verified/);
});

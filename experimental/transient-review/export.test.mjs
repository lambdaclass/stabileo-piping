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
  const edited = JSON.parse(original);
  assert.equal(edited.support_histories, undefined);
  assert.equal(edited.resolved.supportModeCheck, "review");
  assert.equal(edited.resolved.reactingSupports * 2, edited.load_rows.supports);
  assert.equal(linked.support_mode_check, linked.comparisons.supports);
  assert.equal(linked.reacting_supports, edited.resolved.reactingSupports);
  const altered = JSON.parse(original);
  altered.resolved.supportModeCheck = "withinThreshold";
  const wrong = await check(reactions, devices, timeline, JSON.stringify(altered));
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /support comparison mismatch/);
  assert.equal(edited.resolved.damperModeCheck, linked.comparisons.dampers);
  assert.equal(linked.damper_mode_check, linked.comparisons.dampers);
  edited.resolved.damperModeCheck = linked.comparisons.dampers === "review" ? "withinThreshold" : "review";
  const mismatch = await check(reactions, devices, JSON.stringify(edited));
  assert.equal(mismatch.status, 2);
  assert.match(mismatch.stderr, /damper comparison mismatch/);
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
  assert.equal(linked.support_differences_check, "matched");
  assert.match(edited.support_differences_sha256, /^[a-f0-9]{64}$/);
  const reordered = [lines[0], ...lines.slice(1).reverse()].join("\r\n");
  assert.equal((await read(reordered, devices, original)).support_differences_check, "matched");
  const signed = lines.slice(1).find(line => line.split(",").slice(6,12).some(x => Number(x) !== 0));
  const flipped = signed.split(",");
  for (let k=6; k<12; k++) flipped[k] = String(-Number(flipped[k]));
  const swapped = await check(reactions.replace(signed, flipped.join(",")), devices, original);
  assert.equal(swapped.status, 2);
  assert.match(swapped.stderr, /support differences digest mismatch/);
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
  const single = await read(await get("damper loads"), await get("timeline"), await runRecord());
  assert.equal(single.comparisons.dampers,"notCompared");
  assert.equal(single.damper_mode_check,"notCompared");
  assert.equal(single.stress_verified,false);
  assert.match(single.stress_issues,/modeNotCompared/);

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
  const warnings = page.locator(".surge-structural-warnings");
  await warnings.locator("summary").click();
  const limit = warnings.locator("p").filter({hasText:"Dynamic mesh capped"});
  assert.match(await limit.innerText(), /64 divisions on edge\(s\) \[\d+.*Hz target/);
  if (process.env.SURGE_SHOTS) await limit.screenshot({path:process.env.SURGE_SHOTS+"/mesh.png"});
  const receipt = await runRecord();
  assert.doesNotMatch(receipt,/Dynamic mesh capped/);
  const tables = [await get("reaction differences"), await get("damper loads"), await get("timeline")];
  const result = await read(...tables, receipt);
  assert.equal(result.stress_verified, false);
  assert.match(result.stress_issues, /spanMeshLimit/);
  const mesh = JSON.parse(receipt).resolved.meshRefinement;
  const listed = JSON.parse((await limit.innerText()).match(/\[[0-9, ]+\]/)[0]);
  assert.deepEqual(mesh.limitedEdgeIds, [...new Set(listed)].sort((a,b)=>a-b));
  assert.deepEqual(result.mesh_refinement, mesh);
  assert.equal(result.review_required, true);
  assert.equal(result.expected_run_matched, true);
  const stripped = tables.map(csv => csv.replaceAll(`,false,${result.stress_issues}`, ",true,"));
  for (const [i, table] of stripped.entries()) assert.notEqual(tables[i], table);
  const invalid = await check(...stripped, receipt);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /run record mismatch for stress_verified/);
});

async function pumpTripDownloads(page) {
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","pump:4");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for(const [key,v] of Object.entries({duration:.001,wr2:1,rpm:1480,dlf:0,modes:2,reaches:4,probes:"5,7,13",points:100}))
    await page.fill("#surge-"+key,String(v));
  await page.click(".surge-form button[type=submit]");
  const get=name=>download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const receipt=await get("Export run record JSON");
  const reactions=await get("Export reaction differences CSV");
  const timeline=await get("Export timeline CSV");
  return { receipt, reactions, timeline };
}

test("a lateral branch holds stress verification while the reaction comparison remains available", async t => {
  const {read,check}=await csvReader(t);
  const page=await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1440,height:1280});
  const {network}=await save(page);
  network.nodes.find(n=>n.id===3).position[0]+=.35;
  network.name="Pump trip with a lateral at N3";
  await page.setInputFiles("#file-upload",{name:"lateral.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.locator("#network-title").filter({hasText:network.name}).waitFor({state:"attached"});
  const {receipt,reactions,timeline}=await pumpTripDownloads(page);
  const hold=page.locator(".surge-results .audit-summary").filter({hasText:"intensification factors"});
  assert.match(await hold.innerText(),/Unverified[\s\S]*factors at N3/);
  const linked=await read(reactions,timeline,receipt);
  assert.equal(linked.hydraulics.pass,true);
  assert.equal(linked.comparisons.supports,"withinThreshold");
  assert.equal(linked.stress_verified,false);
  assert.equal(linked.stress_issues,"unverifiedSif");
  assert.equal(linked.review_required,true);
  const run=JSON.parse(receipt);
  assert.deepEqual(run.resolved.unverifiedSifNodes,[3]);
  for(const ids of [undefined,[],[3,3],[-1],["3"],[true]]) {
    run.resolved.unverifiedSifNodes=ids;
    const r=await check(reactions,timeline,JSON.stringify(run));
    assert.equal(r.status,2);
    assert.match(r.stderr,/intensification factor/);
  }
  // A longer trace changes the independent support comparison. The stress
  // flag must follow the new run and every row of its signed reaction data.
  await page.fill("#surge-duration","0.2");
  await page.click(".surge-form button[type=submit]");
  const file=name=>download(page,()=>page.getByRole("button",{name,exact:true}).click());
  const second=JSON.parse(await file("Export run record JSON"));
  assert.notEqual(second.run_id,run.run_id);
  assert.deepEqual(second.resolved.unverifiedSifNodes,[3]);
  const csv=await file("Export support history CSV");
  const [header,...data]=csv.trimEnd().split("\r\n").map(row=>row.split(","));
  assert.equal(data.length,second.resolved.steps);
  assert.ok(data.length>300);
  for(const row of data) {
    assert.equal(row[header.indexOf("run_id")],second.run_id);
    assert.equal(row[header.indexOf("load_mode_check")],"review");
    assert.equal(row[header.indexOf("stress_issues")],"unverifiedSif");
    assert.equal(row[header.indexOf("stress_verified")],"false");
  }
  if(process.env.SURGE_SHOTS) {
    await hold.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await page.screenshot({path:process.env.SURGE_SHOTS+"/sif.png"});
  }
});

test("a quiet first millisecond keeps the modal mass warning in the independent load review", async t => {
  const {read,check}=await csvReader(t);
  const page=await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1440,height:1280});
  const {receipt,reactions,timeline}=await pumpTripDownloads(page);
  const linked=await read(reactions,timeline,receipt);
  assert.equal(linked.comparisons.supports,"withinThreshold");
  assert.equal(linked.stress_verified,true);
  assert.equal(linked.hydraulics.pass,true);
  assert.equal(linked.review_required,true);
  assert.deepEqual(linked.modal_mass,JSON.parse(receipt).resolved.modalMass);
  assert.equal(linked.modal_mass_check,"belowTarget");
  assert.deepEqual(linked.low_mass_axes,["X","Y","Z"]);
  const panel=page.locator(".surge-support");
  assert.match(await panel.innerText(),/X 17.1% · Y 20.6% · Z 1.0%/);
  assert.match(await page.locator(".surge-trace").innerText(),/X, Y, Z below 90% target/);
  const csvOnly=await read(reactions,timeline);
  assert.equal(csvOnly.modal_mass_source,"csvOnly");
  assert.deepEqual(csvOnly.modal_mass,linked.modal_mass);
  assert.equal(csvOnly.review_required,true);
  const run=JSON.parse(receipt);
  assert.equal(run.modal_mass_columns,true);
  assert.equal(linked.modal_mass_source,"runAndCsv");
  const mass=run.resolved.modalMass;
  const d=run.resolved.modalDiagnostics;
  assert.equal(run.modal_diagnostics_columns,true);
  assert.equal(linked.modal_diagnostics_source,"runAndCsv");
  assert.equal(csvOnly.modal_diagnostics_source,"csvOnly");
  const evidence=[String(d.nullModeCount),String(d.finiteSpectrumReported),d.solver.map(s=>s.code+":"+s.severity).join("|")];
  const changedRun=structuredClone(run);
  changedRun.resolved.modalDiagnostics.nullModeCount++;
  const mismatch=await check(reactions,timeline,JSON.stringify(changedRun));
  assert.equal(mismatch.status,2);
  assert.match(mismatch.stderr,/modal diagnostics/);
  for(const csv of [reactions,timeline]) {
    const [header,...rows]=csv.trimEnd().split("\r\n");
    assert.ok(header.endsWith(",modal_mass_x,modal_mass_y,modal_mass_z,modal_mass_target,"+
      "modal_null_mode_count,modal_finite_spectrum_reported,modal_solver_diagnostics"));
    for(const row of rows) {
      assert.deepEqual(row.split(",").slice(-7,-3).map(Number),[mass.x,mass.y,mass.z,mass.target]);
      assert.deepEqual(row.split(",").slice(-3),evidence);
    }
    const last=rows.at(-1).split(",");
    last[header.split(",").indexOf("modal_mass_x")]="1";
    rows[rows.length-1]=last.join(",");
    const changed=[header,...rows].join("\r\n")+"\r\n";
    const r=await check(csv===reactions?changed:reactions,csv===timeline?changed:timeline,receipt);
    assert.equal(r.status,2);
    assert.match(r.stderr,/modal mass/);
  }
  Object.assign(mass,{x:1,y:1,z:1});
  const altered=await check(reactions,timeline,JSON.stringify(run));
  assert.equal(altered.status,2);
  assert.match(altered.stderr,/modal mass/);
  if(process.env.SURGE_SHOTS) {
    await panel.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await panel.screenshot({path:process.env.SURGE_SHOTS+"/mass.png"});
  }
});

test("identical zero forces on a fixed axis and inside a deadband have distinct evidence", async t => {
  const { read, check } = await csvReader(t);
  const page = await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1520, height:1240});
  const { out, solve, get, runRecord } = await valveWithDamper(page);
  await page.click('button[data-layout="table"]');
  const devices = page.locator(".surge-device");
  await devices.first().locator("select").selectOption("5");
  await page.click("#surge-add-device");
  await devices.last().locator("select").selectOption("13");
  await devices.last().locator("input").nth(3).fill("10000");
  await devices.last().locator("input").nth(4).fill("200");
  await solve(8,4,{probes:"5,13"});
  const expected = [false,true].map((m,i)=>({nodeId:i?13:5,modalMotion:m,reducedModalMotion:m}));
  const record = await runRecord(), run = JSON.parse(record);
  assert.deepEqual(run.resolved.damperMotion,expected);
  assert.equal(run.resolved.steps,470);
  const raw = await get("damper loads");
  const reactions = await get("reaction differences");
  const report = await read(reactions,raw,record);
  assert.deepEqual(report.damper_motion,expected);
  assert.equal(report.damper_motion_check,"unprojected");
  assert.equal(report.comparisons.dampers,"withinThreshold");
  assert.equal(report.review_required,true);
  for (const row of stationRows(raw)) {
    assert.equal(Number(row.peak_force_on_pipe_N),0);
    assert.equal(Number(row.dissipated_energy_J),0);
  }
  assert.match(await out.locator(".surge-trace").innerText(),/Review damper axes/);
  const summary=out.locator(".audit-summary").filter({hasText:"Review damper axes"});
  assert.match(await summary.innerText(),/Damper 1 at N5.*No axial motion/);
  assert.doesNotMatch(await summary.innerText(),/N13/);
  const detail=out.locator(".surge-structural-warnings");
  await detail.locator("summary").click();
  assert.match(await detail.innerText(),/Damper at node 5 has no motion/);
  assert.match(await detail.innerText(),/Modal truncation/);
  assert.equal(await detail.locator("p").count(),run.structural_warning_count);
  assert.doesNotMatch(record,/Damper at node|Modal truncation/);
  await detail.locator("summary").click();
  const table=out.locator("table").filter({hasText:"Reduced peak (N)"});
  assert.match(await table.innerText(),/No axial motion in retained modes/);
  if (process.env.SURGE_SHOTS) {
    await table.screenshot({path:process.env.SURGE_SHOTS+"/devices.png"});
    await summary.screenshot({path:process.env.SURGE_SHOTS+"/damper-warning.png"});
  }
  const area=page.locator(".surge-refine");
  await area.getByRole("button",{name:"Compare with 16 modes"}).click();
  const comparison=JSON.parse(await download(page,()=>area.getByRole("button",{name:"Export mode comparison JSON"}).click()));
  const cells=area.locator("tr").filter({hasText:"Damper checks"}).locator(".sr-flag");
  assert.equal(await cells.count(),2);
  for (const [i,r] of comparison.runs.entries()) {
    assert.deepEqual(r.resolved.damperMotion,expected);
    assert.equal(r.resolved.damperModeCheck,r.dampers);
    assert.equal(r.resolved.retainedModes,8*(i+1));
    assert.match(await cells.nth(i).innerText(),/Damper 1 at N5/);
  }
  assert.equal(await runRecord(),record);
  if (process.env.SURGE_SHOTS) await area.locator("table").screenshot({path:process.env.SURGE_SHOTS+"/damper-modes.png"});
  delete run.resolved.damperMotion;
  assert.equal((await read(reactions,raw,JSON.stringify(run))).damper_motion_check,"unknown");
  run.resolved.damperMotion = expected.toReversed();
  assert.equal((await check(reactions,raw,JSON.stringify(run))).status,2);
  await devices.first().locator("button").click();
  assert.equal(await out.locator(".surge-trace,.surge-structural-warnings,.surge-refine").count(),0);
  await solve(8,4,{probes:"5,13"});
  const projected=await read(await get("reaction differences"),await get("damper loads"),await runRecord());
  assert.equal(projected.damper_motion_check,"projected");
  assert.doesNotMatch(await out.locator(".surge-trace").innerText(),/Review damper axes/);
});

test("an ignored bend at a support remains visible from the solve to the signed downloads",async t=>{
  const {read,check}=await csvReader(t);
  const page=await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1440,height:1280});
  const {network}=await save(page);
  network.nodes.find(n=>n.id===2).support={kind:"rest",friction:0};
  network.name="Pump trip with a supported corner at N2";
  await page.setInputFiles("#file-upload",{name:"corner.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.locator("#network-title").filter({hasText:network.name}).waitFor({state:"attached"});
  const {receipt,reactions,timeline}=await pumpTripDownloads(page);
  const hold=page.locator(".surge-results .audit-summary").filter({hasText:"Bend radii ignored"});
  assert.match(await hold.innerText(),/Unverified[\s\S]*ignored at N2/);
  const linked=await read(reactions,timeline,receipt);
  assert.equal(linked.stress_verified,false);
  assert.equal(linked.review_required,true);
  assert.ok(linked.stress_issues.split("|").includes("ignoredBend"));
  assert.deepEqual(linked.ignored_bend_nodes,[2]);
  const run=JSON.parse(receipt);
  assert.deepEqual(run.resolved.ignoredBendNodes,[2]);
  const csv=await download(page,()=>page.getByRole("button",{name:"Export support history CSV",exact:true}).click());
  const [header,...rows]=csv.trimEnd().split("\r\n").map(row=>row.split(","));
  assert.ok(rows.length);
  for(const row of rows) {
    assert.equal(row[header.indexOf("run_id")],run.run_id);
    assert.equal(row[header.indexOf("stress_issues")],linked.stress_issues);
    assert.equal(row[header.indexOf("stress_verified")],"false");
  }
  delete run.resolved.ignoredBendNodes;
  assert.equal((await check(reactions,timeline,JSON.stringify(run))).status,2);
  await page.fill("#surge-dlf","2");
  await page.click(".surge-form button[type=submit]");
  const warn=page.locator(".surge-results .occasional-bends");
  assert.match(await warn.innerText(),/ignored at N2/);
  const status=page.locator(".surge-results .result-summary").filter({hasText:"B31.3 occasional"});
  assert.equal(await status.locator(".verdict-badge").innerText(),"Unverified");
  if (process.env.SURGE_SHOTS) {
    await warn.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await page.screenshot({path:process.env.SURGE_SHOTS+"/bend.png"});
  }
});

test("a free bend can report motion but cannot cancel either saved support", async t => {
  const page = await open(t);
  const { check, read } = await csvReader(t);
  await page.setViewportSize({width:1290,height:2050});
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  await page.check("#surge-record-reactions");
  for (const [key,value] of Object.entries({duration:.1,tc:.05,dlf:0,modes:8,reaches:4,points:5,probes:"17,13,1"}))
    await page.fill("#surge-"+key, String(value));
  await page.click(".surge-form button[type=submit]");
  const get = name => download(page, () => page.getByRole("button",{name,exact:true}).click());
  const receipt = await get("Export run record JSON");
  const run = JSON.parse(receipt);
  const free = {nodeId:13,quantity:"supportHistory",reason:"noReaction"};
  assert.deepEqual(run.resolved.recordingOmissions, [free]);
  const loads = await get("Export reaction differences CSV");
  await page.getByLabel("Timeline head probe").selectOption("13");
  const clock = await get("Export timeline CSV");
  assert.match(clock, /,bendMidpoint,/);
  assert.deepEqual((await read(loads,clock,receipt)).recording_omissions,[free]);
  const dir = await mkdtemp(join(tmpdir(), "mixed-probes-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const expected = join(dir,"run.json"), history = join(dir,"history.csv");
  const verify = async (id, status) => {
    await writeFile(expected,JSON.stringify(run));
    const script = fileURLToPath(new URL("./check_support_history.py",import.meta.url));
    const r = spawnSync("python3",["-B",script,"--expect-run",expected,"--history",history,
      "--side","onPipe","--node",String(id)],{encoding:"utf8"});
    assert.ifError(r.error);
    assert.equal(r.status,status,r.stderr || r.stdout);
    const report = JSON.parse(r.stdout);
    assert.equal(report.transfer_authorized,false);
    assert.equal(report.valid,status === 1);
    if (report.valid) {
      assert.equal(report.history_rows,run.resolved.steps);
      assert.deepEqual(report.recording_omissions,[free]);
    }
  };
  for (const id of [17,1]) {
    await page.locator(".surge-support").getByLabel("Recorded support").selectOption(String(id));
    await writeFile(history,await get("Export support history CSV"));
    run.resolved.recordingOmissions = [free];
    await verify(id,1);
    run.resolved.recordingOmissions.push({...free,nodeId:id});
    await verify(id,2);
    assert.equal((await check(loads,clock,JSON.stringify(run))).status,2);
  }
  run.resolved.recordingOmissions = [free,{nodeId:13,quantity:"probeMotion",reason:"stationUnavailable"}];
  const rejected = await check(loads,clock,JSON.stringify(run));
  assert.equal(rejected.status,2);
  assert.match(rejected.stderr+rejected.stdout,/timeline motion/);
});

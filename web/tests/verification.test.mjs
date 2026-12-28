import {readFile} from "node:fs/promises";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildLoadCases, parseOccasional} from '../src/load-cases.ts';
import {buildReport, tablesToCsv} from '../src/reports.ts';
import {download, open, save} from './workbench.mjs';

async function load(page, name, edit) {
  const {network} = await save(page);
  network.name = name;
  edit(network);
  await page.setInputFiles('#file-upload', {
    name: 'verification.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({network})),
  });
  await page.locator('#network-title').filter({hasText: name}).waitFor({state: 'attached'});
}

async function openHistory(page) {
  await page.locator('#btn-open-surge').evaluate(button => button.click());
  await page.selectOption('#surge-event', 'valve:11');
  await page.check('#surge-history');
  await page.fill('#surge-duration', '0.2');
  await page.fill('#surge-tc', '0.05');
  await page.fill('#surge-dlf', '0');
}

async function solveHistory(page, modes, reaches) {
  await page.fill('#surge-modes', String(modes));
  await page.fill('#surge-reaches', String(reaches));
  await page.click('.surge-form button[type=submit]');
  const results = page.locator('.surge-results');
  await results.getByText('Peak combined stress by edge', {exact:true}).waitFor({state:'attached'});
  return results;
}

test('bilinear stop history reports the initial stiffness limit independently of pressure', async t => {
  const page = await open(t);
  await load(page, 'Surge with a bilinear stop', network => {
    network.nodes[0].support = {kind:'flexible',k_trans_kn_m:[0,0,0],k_rot_knm_rad:[1e5,0,0]};
    network.stressData = {...network.stressData,
      fixedDofs:{1:[true,true,true,false,true,true]},
      bilinearStops:{1:[{dof:3,yieldLoad:100,secondStiffness:10}]}};
  });
  await openHistory(page);
  const result = await solveHistory(page, 20, 16);
  const badges = result.locator('.audit-summary strong');
  assert.match(await badges.first().innerText(), /^Hydraulics/);
  assert.equal(await badges.nth(1).innerText(), 'Unverified');
  assert.match(await result.innerText(), /Bilinear stops use initial stiffness only/);
  assert.equal(await result.getByRole('cell', {name:'Within limit',exact:true}).count(), 0);
  assert.ok(await result.getByRole('cell', {name:'Unverified',exact:true}).count());
});

test('transient review separates pressure and stress, retains overloads and clears on refinement', async t => {
  const page = await open(t);
  await openHistory(page);
  const result = await solveHistory(page, 20, 1);
  const badges = result.locator('.audit-summary strong');
  assert.match(await badges.first().innerText(), /^Hydraulics/);
  assert.equal(await badges.nth(1).innerText(), 'Unverified');
  assert.match(await result.innerText(), /time step is too large/);
  assert.ok(await result.getByRole('cell', {name:'Over limit',exact:true}).count());
  assert.ok(await result.getByRole('cell', {name:'Unverified',exact:true}).count());
  assert.equal(await result.getByRole('cell', {name:'Within limit',exact:true}).count(), 0);
  await solveHistory(page, 20, 16);
  const peaks = result.locator("table").filter({hasText: "Mode check"});
  assert.equal(await peaks.count(), 2);
  assert.match(await peaks.first().innerText(), /Full \(kN\)/);
  assert.match(await peaks.last().innerText(), /Full \(kN·m\)/);
  for (const table of await peaks.all()) {
    assert.match(await table.innerText(), /Review|Below threshold/);
  }
  assert.doesNotMatch(await result.innerText(), /Unverified|time step is too large/);
  assert.ok(await result.getByRole('cell', {name:'Within limit',exact:true}).count());
  await solveHistory(page, 1, 16);
  assert.match(await result.innerText(), /Support loads not compared/);
  assert.ok(await result.getByRole('cell', {name:'Not compared',exact:true}).count());
  assert.equal(await result.getByRole('cell', {name:'Below threshold',exact:true}).count(), 0);
});

const reviewColumns = ["stress_verified", "stress_issues", "load_mode_check",
  "modal_mass_x", "modal_mass_y", "modal_mass_z", "modal_mass_target",
  "modal_null_mode_count", "modal_finite_spectrum_reported", "modal_solver_diagnostics"];

test('the mesh cap is visible at the top of the history and in the computed DLF review', async t => {
  const page = await open(t);
  await load(page, 'Long span', net => { net.nodes.find(n => n.id === 17).position[0] = 420; });
  await openHistory(page);
  await page.check('#surge-dlf-modal');
  const result = await solveHistory(page, 2, 4);
  assert.match(await result.locator('.audit-summary').nth(1).innerText(), /mesh reached its refinement limit/);
  assert.match(await result.innerText(), /64 divisions on edge.*17/);
  assert.match(await result.innerText(), /Verify the frequencies before accepting/);
  assert.doesNotMatch(await result.innerText(), /Within limit/);
  const button = result.getByRole('button', {name: 'Export reaction differences CSV'});
  const csv = await download(page, () => button.click());
  const [header,...loads] = csv.trim().split(/\r?\n/).map(line => line.split(','));
  assert.deepEqual(header.slice(-reviewColumns.length), reviewColumns);
  assert.ok(loads.length > 0);
  assert.ok(loads.every(row => row[header.indexOf("stress_verified")] === 'false' && row[header.indexOf("stress_issues")].split('|').includes('spanMeshLimit')));
});

test('vertical shafts keep the loads in plant axes without a horizontal pump verdict', async t => {
  const page = await open(t);
  await load(page, 'Vertical shaft', net => {
    net.stressData = {...net.stressData, pumps: {4: {shaftAxis:[0,0,1]}}};
  });
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator('#pump-result-grid');
  await panel.locator('select').selectOption('4');
  const body = await panel.innerText();
  assert.match(body, /NOT EVALUATED/);
  assert.match(body, /shaft axis is vertical/);
  assert.match(body, /Plant axes/);
  assert.doesNotMatch(body, /X shaft|T5 pass|Annex F only/);
  const suction = panel.locator('table tbody').first();
  const applied = await suction.locator('tr').first().locator('td').allTextContents();
  assert.ok(Number(applied[3]) > 0, 'applied force resultant is retained');
  assert.ok((await suction.locator('tr').nth(1).locator('td').allTextContents()).every(v => v === '—'));
  await panel.locator('select').selectOption('6');
  assert.match(await panel.innerText(), /X shaft/);
});

test('occasional reports preserve verification through the case list, summary and CSV', () => {
  const bundle = {
    network: {nodes: [], edges: [], conditions: []},
    evaluation: {stress: {elements: [], reactions: [], displacements: [], unverifiedSifNodes: []}},
  };
  const units = {head: name => name, fmt: String};
  for (const [verified, ratio, verdict] of [[false, 0.8, 'INCOMPLETE'], [undefined, 0.8, 'INCOMPLETE'], [false, 1.2, 'FAIL'], [true, 0.8, 'PASS']]) {
    const result = parseOccasional({verified, passed:true, kFactor: 1.33,
      edges: [{edgeId: 4, totalStressMpa: ratio*100, allowableMpa: 100, ratio, passed:true}],
      reactions:[{nodeId:1, occForceKn:[1,2,3], occMomentKnm:[0,0,0], combinedForceKn:[1,2,4], combinedMomentKnm:[0,0,0]}],
    }, 'Wind');
    assert.equal(result.passed, verified === true);
    assert.equal(result.edges[0].passed, verified === true);
    const set = buildLoadCases(bundle, [{source: 'wind', kind: 'WIN', title: 'Wind', result}]);
    const key = 'occ:wind';
    const row = set.cases.find(lc => lc.key === key);
    assert.equal(row.codeCheck.includes('Unverified'), !verified);
    const tables = buildReport('summary', bundle, set, units, [key]);
    assert.equal(tables[0].rows.at(-1).at(-1).text, verdict);
    assert.ok(tablesToCsv(tables).includes(verdict));
    assert.equal(buildReport('elements', bundle, set, units, [key])[0].caption, row.codeCheck);
    for (const source of ['occonly:wind', key]) {
      const reactions = buildReport('restraints', bundle, set, units, [source]);
      assert.equal(tablesToCsv(reactions).includes('Unverified load case'), !verified);
    }
  }
});

test('pressure cycle remains unverified through save, stress report and CSV', async t => {
  const page = await open(t);
  await load(page, 'Pressure cycle', network => {
    const first = {...network.conditions[0],id:'LOW',temperatureC:network.installTemperatureC,pressurePa:500000};
    network.conditions = [first,{...first,id:'HIGH',pressurePa:1000000}];
  });
  const bundle = await save(page);
  assert.equal(bundle.evaluation.overallPass,false);
  assert.equal(bundle.evaluation.stress.conditionRanges[0].verified,false);
  assert.match(bundle.report,/INCOMPLETE \(range\)/);
  assert.match(bundle.report,/Pressure differs on E/);
  const set = buildLoadCases(bundle, []);
  const key = 'range:LOW:HIGH';
  const row = set.cases.find(lc => lc.key === key);
  assert.equal(row.verified,false);
  const tables = buildReport('summary',bundle,set,{head:name=>name,fmt:String},[key]);
  assert.match(tablesToCsv(tables),/INCOMPLETE/);
  if (process.env.STUDY_SHOTS) {
    await page.setViewportSize({width: 1440, height: 1024});
    await page.click("#tab-button-issues");
    await page.getByRole("button", {name: "Review pressure changes"}).click();
    for (let i = 0; i < 10; i++) await page.locator("#inspector-resize").press("ArrowUp");
    await page.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await page.screenshot({path: process.env.STUDY_SHOTS + "/pressure-ranges.png"});
  }
});

test('an unverified pressure cycle alone is incomplete, while a real overload still fails', async t => {
  const page = await open(t);
  for (const [temperatureC, verdict] of [[60, 'incomplete'], [350, 'fail']]) {
    await load(page, 'Pressure review ' + temperatureC, network => {
      network.obstacles = [];
      network.stressData = {};
      network.nodes = [0, 2, 4].map((x, i) => ({
        id: i+1, position: [x, 0, 0], support: {kind: 'anchor'},
        hydraulic: i ? {kind: 'junction', demand_m3_s: i === 2 ? 0.001 : 0} : {kind: 'reservoir', total_head_m: 80},
      }));
      network.edges = [1, 2].map(id => ({
        id, from: id, to: id+1, material: network.edges[0].material,
        kind: {...network.edges[0].kind, bend_radius_m: undefined},
      }));
      const first = {...network.conditions[0], id: 'A', pressurePa: 1000000, temperatureC};
      network.conditions = [first, {...first, id: 'B', temperatureC: 40, pressurePa: 500000}];
    });
    const {evaluation, report} = await save(page);
    assert.equal(evaluation.feasible, false);
    assert.equal(evaluation.overallPass, false);
    assert.equal(evaluation.stress.conditionRanges[0].verified, false);
    assert.equal(evaluation.designVerdict, verdict, JSON.stringify(evaluation.violations));
    const review = page.locator('#issues-list [data-severity="range"]');
    assert.match(await review.textContent(), /Incomplete.*Review.*Operating range/s);
    assert.match(report, new RegExp('Design Check:[*][*] ' + verdict.toUpperCase()));
    assert.equal((report.match(/\| Masked \|/g) ?? []).length, 2);
    for (const {pressureChange} of evaluation.stress.conditionRanges[0].edges) {
      assert.equal(pressureChange.fromPa, 1000000);
      assert.equal(pressureChange.toPa, 500000);
      assert.ok(Number.isFinite(pressureChange.sharedHydraulicPa));
    }
    if (verdict === "incomplete") {
      await page.click("#tab-button-issues");
      await review.getByRole("button", {name: "Review pressure changes"}).click();
      const body = page.locator("#report-body");
      await body.getByText("Pressure changes · A → B").waitFor();
      assert.equal(await body.locator("tbody tr").count(), 2);
      const csv = await download(page, () => page.click("#btn-report-csv"));
      assert.match(csv, /E1,Masked,10,5,-5,/);
      assert.match(csv, /E2,Masked,10,5,-5,/);
      await page.evaluate(() => { window.print = () => window.dispatchEvent(new Event("afterprint")); });
      await page.click("#btn-report-print");
      assert.match(await page.textContent("#print-root"), /Pressure changes · A → B/);
      assert.equal(await page.locator("#print-root [data-pressure-edge]").count(), 0);
      await body.locator('[data-pressure-edge="2"]').click();
      assert.equal(await page.inputValue("#quick-select"), "edge:2");
      await load(page, "Equal pressures", network => {
        network.conditions[1].pressurePa = network.conditions[0].pressurePa;
      });
      assert.equal(await page.locator('#report-select option[value="pressureRanges"]').evaluate(option => option.hidden), true);
      assert.equal(await page.locator("#report-select").inputValue(), "summary");
      assert.equal(await body.locator("[data-pressure-edge]").count(), 0);
      assert.equal(await page.getByRole("button", {name:"Review pressure changes"}).count(), 0);
    }
  }
});

test("delayed quadratic closure plots signed valve flow and clears its CSV on edit", async t => {
  const page = await open(t);
  await openHistory(page);
  await page.fill("#surge-start","0.04");
  await page.fill("#surge-exponent","2");
  const results = await solveHistory(page, 8, 16);
  await results.getByRole("img",{name:/Valve E11.*L\/s/}).waitFor();
  const button = results.getByRole("button",{name:"Export valve flow CSV"});
  const [header,...samples] = (await download(page, () => button.click())).trim().split(/\r?\n/);
  assert.equal(header, "time_s,edge_id,flow_m3_s");
  const rows = samples.map(s => s.split(",").map(Number));
  assert.ok(rows.length > 10);
  assert.ok(rows.every(([t,id,q]) => id === 11 && Number.isFinite(q) && (t < 0.09 || q === 0)));
  assert.ok(rows.some(([t,,q]) => t > 0.02 && t < 0.04 && q > 0));
  assert.ok(rows.some(([t,,q]) => t > 0.09 && q === 0));
  await page.fill("#surge-exponent","1");
  assert.equal(await button.count(),0);
});

test("both hydraulic reference projects reproduce the valve samples without a structural solve", async t => {
  const page = await open(t);
  for (const [model, flow] of [["line",8.38886], ["branch",8.11659]]) {
    const file = `../docs/examples/surge-${model}.json`;
    const {network, options, event} = JSON.parse(await readFile(file, "utf8"));
    await page.setInputFiles("#file-upload", file);
    await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
    await page.locator("#btn-open-surge").evaluate(button => button.click());
    await page.selectOption("#surge-event", "valve:" + event.edgeId);
    await page.selectOption("#surge-demand", options.demandModel);
    await page.fill("#surge-probes", "1e0");
    assert.equal(await page.locator("#surge-probes").evaluate(input => input.checkValidity()), false);
    await page.fill("#surge-probes", "99999");
    assert.equal(await page.locator("#surge-probes").evaluate(input => input.checkValidity()), false);
    for (const [id, v] of Object.entries({
      tc:event.closureTimeS, start:event.startTimeS, exponent:event.exponent,
      reaches:options.minReaches, speed:options.waveSpeedMS, duration:options.durationS,
      points:options.maxHistoryPoints, probes:"," + options.historyNodes.join(", ") + ",", dlf:0,
    })) await page.fill("#surge-" + id, String(v));
    await page.click(".surge-form button[type=submit]");
    const results = page.locator(".surge-results");
    const button = results.getByRole("button", {name:"Export valve flow CSV"});
    await button.waitFor({timeout:10000});
    assert.equal(await results.locator(".surge-chart").first().locator("path.series").count(), options.historyNodes.length);
    const readable = await results.locator(".surge-chart").evaluateAll(charts => charts.map(chart => {
      const labels = [...chart.querySelectorAll("text.tick")];
      const unit = labels.find(label => ["H (m)", "L/s"].includes(label.textContent)).getBBox();
      return labels.filter(label => label.textContent.endsWith(" s")).every(label => {
        const box = label.getBBox();
        return box.x + box.width <= chart.viewBox.baseVal.width;
      }) && unit.y + unit.height < labels[4].getBBox().y;
    }));
    assert.deepEqual(readable, [true, true]);
    const csv = await download(page, () => button.click());
    const samples = csv.trim().split(/\r?\n/).slice(1).map(line => line.split(",").map(Number));
    assert.equal(samples.length, 3001);
    assert.ok(Math.abs(samples[200][2] * 1000 - flow) < 0.00001);
    assert.ok(samples[299][2] > 0);
    assert.equal(samples[300][2], 0);
    await page.fill("#surge-speed", "1100");
    assert.equal(await button.count(), 0);
  }
});

test("damper loads CSV ties both bases to device inputs and disappears on removal", async t => {
  const page = await open(t);
  await openHistory(page);
  await page.click("#surge-add-device");
  const device = page.locator(".surge-device");
  await device.locator("select").selectOption("13");
  const inputs = device.locator("input");
  await inputs.nth(2).fill("1");
  await inputs.nth(3).fill("10000");
  await inputs.nth(4).fill("0.25");
  const out = await solveHistory(page, 8, 16);
  const button = out.getByRole("button", {name:"Export damper loads CSV"});
  const contents = await download(page, () => button.click());
  const [header,...rows] = contents.trim().split(/\r?\n/).map(s => s.split(","));
  assert.equal(header[12], "dissipated_energy_J");
  assert.deepEqual(header.slice(-reviewColumns.length), reviewColumns);
  assert.equal(rows.length, 2);
  for (const [i,r] of rows.entries()) {
    assert.deepEqual(r.slice(0,7).map(Number), [1,13,1,0,1,10000,0.00025]);
    assert.equal(r[8], i ? "reduced" : "full");
    assert.equal(+r[9], i ? 4 : 8);
    assert.ok(+r[11] > 0 && +r[11] < 0.2 && +r[12] > 0);
    assert.equal(r.length,header.length);
    assert.ok(+r[13] > 0 && +r[13] < 0.2);
    assert.equal(Math.abs(+r[15] - +r[14]), +r[16]);
    assert.equal(r[17], String(+r[16] > Math.max(0.05 * Math.abs(+rows[0][10]),0.001)));
    assert.equal(r[7] === 'Review', r[17] === 'true' || r[18] === 'true');
    assert.equal(r[header.indexOf("load_mode_check")], r[7] === 'Review' ? 'review' : 'withinThreshold');
  }
  assert.equal(await out.getByText("Review damper loads", {exact:true}).count(), rows[0][7] === "Review" ? 1 : 0);
  const table = out.locator("table").filter({hasText:"Energy (J)"});
  assert.match(await table.innerText(), /N13/);
  assert.ok((await table.innerText()).includes(Number(rows[0][10]).toFixed(3)));
  await solveHistory(page, 20, 1);
  const [coarseHeader,...coarse] = (await download(page, () => button.click())).trim().split(/\r?\n/).map(s=>s.split(","));
  assert.deepEqual(coarseHeader,header);
  assert.equal(coarse.length,2);
  assert.ok(coarse.every(row => row[header.indexOf("stress_verified")] === 'false' &&
    row[header.indexOf("stress_issues")].split("|").includes('coarseTimeStep')));
  await device.getByRole("button",{name:"Remove"}).click();
  assert.equal(await button.count(),0);
});

test("support difference export preserves the simultaneous signed vectors and clears on edits", async t => {
  const page = await open(t);
  await openHistory(page);
  const result = await solveHistory(page, 8, 16);
  const exportButton = result.getByRole("button",{name:"Export reaction differences CSV"});
  const csv = await download(page, () => exportButton.click());
  const [header,...rows] = csv.trim().split(/\r?\n/).map(line => line.split(","));
  assert.equal(header[14],"vector_review");
  assert.deepEqual(header.slice(-reviewColumns.length), reviewColumns);
  const table = result.locator(".reaction-differences tbody");
  assert.equal(await table.locator("tr").count(),rows.length);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.length, header.length);
    assert.equal(row[header.indexOf("load_mode_check")], 'review');
    assert.deepEqual(row.slice(3,5), ["4","8"]);
    assert.ok(+row[5] > 0 && +row[5] < 0.2);
    const magnitude = Math.hypot(...[0,1,2].map(i => row[i+9] - row[i+6]));
    assert.ok(Math.abs(magnitude-row[12]) < 1e-9);
    assert.equal(row[14], String(magnitude > Math.max(0.05*row[13],1e-6)));
  }
  const flagged = rows.filter(r => r[14] === "true");
  assert.equal(await table.locator("tr.sensitive").count(),flagged.length);
  assert.ok(flagged.length);
  await page.fill("#surge-modes","1");
  assert.equal(await exportButton.count(),0);
  await solveHistory(page, 1, 16);
  assert.equal(await exportButton.count(),0);
  assert.match(await result.innerText(), /Support loads not compared/);
});

test('initial-slope support loads remain inspectable without a structural transfer', async t => {
  const page = await open(t);
  await load(page, 'Support transfer with a bilinear stop', network => {
    network.nodes[0].support = {kind:'flexible',k_trans_kn_m:[0,0,0],k_rot_knm_rad:[1e5,0,0]};
    network.stressData = {...network.stressData,
      fixedDofs:{1:[true,true,true,false,true,true]},
      bilinearStops:{1:[{dof:3,yieldLoad:100,secondStiffness:10}]}};
  });
  await page.locator("#btn-open-checks").evaluate(button => button.click());
  await page.locator("#checks-results .verdict-badge.incomplete").first().waitFor({state:"attached"});
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption('#report-select','supportLoads');
  await page.waitForSelector('#btn-report-sheet-json:enabled');
  assert.ok(await page.isDisabled('#btn-report-stabileo'));
  const result=JSON.parse(await download(page,()=>page.click('#btn-report-sheet-json')));
  for(const sheet of [result].flat()) {
    assert.ok(sheet.supports.length);
    assert.equal(sheet.initialStiffnessOnly,true);
    assert.ok(sheet.warnings.some(w => /Unverified occasional cases omitted.*Seismic/.test(w)));
    assert.ok(sheet.cases.some(c => c.id === "SUS"));
    assert.ok(!sheet.cases.some(c => /^E[0-9]+$/.test(c.id)));
    assert.match(sheet.transferIssue,/initial stiffness/);
    assert.equal(sheet.stabileoFragment,undefined);
  }
  assert.match(await page.locator("#report-body").textContent(), /Unverified occasional cases omitted.*Seismic/);
  await page.fill('#stabileo-dx','1');
  await page.getByText(/Stabileo export unavailable.*initial stiffness/).first().waitFor({state:"attached"});
  assert.ok(await page.isDisabled('#btn-report-stabileo'));
});

test("duplicate conditions and stale pressure cases explain the error and preserve the open model", async t => {
  const page = await open(t);
  const original = await save(page);
  for (const [mutate, reason] of [
    [net => net.conditions.push({...net.conditions[0], pressurePa: 3000000}), /Duplicate operating condition id/],
    [net => net.stressData = {cases:{High:{edges:{1:{pressurePa:3000000, temperatureC:60}}}}}, /unknown operating condition 'High'/],
  ]) {
    const network = structuredClone(original.network);
    mutate(network);
    network.name = "Rejected input";
    await page.setInputFiles("#file-upload", {
      name:"bad-case.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
    });
    await page.locator(".toast.fail").filter({hasText:reason}).waitFor();
    assert.deepEqual((await save(page)).network, original.network);
  }
});

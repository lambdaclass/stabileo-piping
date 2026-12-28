import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, download, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const storage = "stabileo-piping.print-templates.v1";
const stored = page => page.evaluate(key => localStorage.getItem(key), storage);
const titles = page => page.locator("#print-root .report-title").allTextContents();
const summary = page => page.locator("#print-root .report-block").first().locator("tbody tr").allTextContents();
const setup = page => page.click("#btn-report-template");

async function project(page, network, client) {
  await page.setInputFiles("#file-upload", { name: "review.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({network, reportInfo: {client, revision:"B", preparedBy:"Demo"},
      importWarnings:["Check <b>anchors</b>"]})) });
  await page.waitForFunction(n => document.querySelector("#network-title").textContent === n, network.name);
  await page.waitForSelector("#btn-report-print:enabled", {state:"attached"});
  await page.click('[data-workspace="deliverables"]');
}

async function start(t) {
  const page = await open(t);
  page.setDefaultTimeout(30000);
  await page.evaluate(() => {
    window.printCalls = 0;
    window.print = () => { window.printCalls++; };
  });
  return page;
}

async function print(page) {
  const before = await page.evaluate(() => window.printCalls);
  await page.click("#btn-report-print");
  await page.waitForFunction(n => window.printCalls === n + 1, before);
}

test("SUS detail retains the global verdict, pressure changes and warnings without a support solve", async t => {
  const page = await start(t);
  const network = line(200,8);
  network.conditions[0].temperatureC = 350;
  await project(page, network, "First <i>client</i>");
  const {evaluation} = await save(page);
  const name = "Stress <em>review</em>";
  await setup(page);
  await page.click("#pt-summary");
  await page.check("#pt-detail input[value=elements]");
  for (const type of ["OPE","EXP","HYD","OCC"]) await page.uncheck("#pt-types input[value="+type+"]");
  assert.match(await page.textContent("#pt-preview"), /SUS · 2 of 7 cases/);
  await page.check("#pt-header");
  await page.fill("#pt-name", name);
  await page.click("#pt-save");
  await page.click("#pt-apply");
  assert.deepEqual(JSON.parse(await stored(page)), [{name, tables:["elements"],types:["SUS"],titleFields:true}]);
  assert.ok((await page.textContent("#print-selection")).includes(name));

  let workers = 0;
  await page.route("**/worksheet-solve.worker-*.js", route => { workers++; return route.fallback(); });
  await print(page);
  assert.equal(workers, 0);
  const root = page.locator("#print-root");
  const scope = await root.locator(".print-scope").textContent();
  assert.match(await root.locator(".print-meta").textContent(), /Design FAIL/);
  assert.match(scope, /Omitted tables .*Support load sheet/);
  assert.match(scope, /Printing skips their preparation and omits their load and transfer warnings/);
  assert.match(scope, /WARN · L7 \(EXP\) · INCOMPLETE .*LOW → HIGH/);
  assert.match(scope, /Excluded from detail .*OPE, EXP, OCC, HYD/);
  assert.match(scope, /Check <b>anchors<\/b>/);
  assert.match(scope, /First <i>client<\/i>.*Prepared by Demo/);
  assert.ok(scope.includes(name));
  assert.match(scope, /Sign-off has not been verified/);
  assert.equal(await root.locator(".print-scope :is(i,em,b)").count(), 0);
  assert.ok(evaluation.issues.some(i => i.severity === "fail"));
  for (const {message} of evaluation.issues) assert.ok(scope.includes(message), message);
  const before = await summary(page);
  assert.equal(before.length, 7);
  const [global, changes, ...details] = await titles(page);
  assert.deepEqual([global,changes], ["Stress summary","Pressure changes · LOW → HIGH"]);
  assert.equal(details.length, 2);
  for (const title of details) assert.match(title, /^Element stresses .*\(SUS\)/);

  // The complete CSV still computes the sheets, and leaves the PDF selection intact.
  const csv = await download(page, () => page.click("#btn-report-csv-all"));
  assert.equal(workers, 1);
  assert.match(csv, /Support load envelope — all conditions/);
  assert.match(csv, /Displacements — .*\(EXP\)/);
  await setup(page);
  await page.click("#pt-all");
  await page.click("#pt-apply");
  await print(page);
  assert.deepEqual(await summary(page), before);
  assert.match((await titles(page)).join(" "), /Support load envelope/);
  assert.doesNotMatch(await root.textContent(), /First <i>client/);

  // Different case numbers and another title block. Only options carry over.
  const contact = JSON.parse(await readFile(new URL("../../docs/examples/pressure-contact.json", import.meta.url)));
  await project(page, contact.network, "Second client");
  await setup(page);
  assert.equal(await page.inputValue("#pt-picker"), "");
  await page.selectOption("#pt-picker", name);
  await page.click("#pt-apply");
  await print(page);
  const second = await root.textContent();
  assert.match(second, /Second client/);
  assert.doesNotMatch(second, /First <i>client/);
  const expected = await root.locator(".report-block").first().locator("tbody tr").evaluateAll(rows =>
    rows.filter(r => r.cells[2].textContent === "SUS").map(r => r.cells[0].textContent));
  assert.ok(expected.length > 2);
  const actual = (await titles(page)).filter(s => s.startsWith("Element stresses"));
  assert.deepEqual(actual.map(s => s.match(/(L\d+) \(SUS\)/)?.[1]), expected);
});

test("missing types stay explicit in print and global tables follow every condition", async t => {
  const page = await start(t);
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/pressure-contact.json", import.meta.url)));
  await project(page, network, "Fixture");
  await setup(page);
  for (const type of ["SUS","OPE","EXP","OCC","HYD"]) await page.uncheck("#pt-types input[value="+type+"]");
  assert.ok(await page.isDisabled("#pt-apply"));
  await page.check("#pt-types input[value=HYD]");
  assert.match(await page.textContent("#pt-preview"), /No matching load cases/);
  await page.click("#pt-apply");
  await print(page);
  assert.match(await page.textContent("#print-root .print-scope"), /HYD · 0 of .*No matching load cases/);
  const printed = await titles(page);
  for (const c of network.conditions) assert.ok(printed.includes("Support load sheet — " + c.name));
  assert.ok(printed.includes("Input echo — operating conditions"));
  assert.ok(!printed.some(title => /^(Element stresses|Restraint loads|Displacements) —/.test(title)));
  const pdf = await page.pdf({printBackground:true,preferCSSPageSize:true});
  assert.match(pdf.toString("latin1"), /\/Type\s*\/Page\b/);

  await setup(page);
  await page.click("#pt-summary");
  await page.click("#pt-cancel");
  await print(page);
  assert.deepEqual(await titles(page), printed);
  await setup(page);
  await page.click("#pt-summary");
  await page.click("#pt-apply");
  await print(page);
  assert.deepEqual(await titles(page), printed.filter(s => /^(Stress summary|Pressure changes)/.test(s)));
  assert.match(await page.textContent("#print-root .print-scope"), /No case detail tables selected/);
});

test("local presets have explicit update and deletion and survive failed reads or writes", async t => {
  const page = await start(t);
  await page.click('[data-workspace="deliverables"]');
  await setup(page);
  await page.fill("#pt-name", "Overview");
  await page.click("#pt-save");
  await page.click("#pt-summary");
  assert.equal(await page.textContent("#pt-save"), "Update");
  await page.click("#pt-save");
  const saved = await stored(page);
  assert.deepEqual(JSON.parse(saved)[0].tables, []);
  await page.click("#pt-all");
  await page.fill("#pt-name", "Overview");
  await page.click("#pt-save");
  assert.match(await page.textContent("#pt-status"), /already used/);
  assert.equal(await stored(page), saved);
  await page.selectOption("#pt-picker", "Overview");
  await page.click("#pt-delete");
  assert.deepEqual(JSON.parse(await stored(page)), []);
  await page.evaluate(key => localStorage.setItem(key, "invalid"), storage);
  await page.fill("#pt-name","Field");
  await page.click("#pt-save");
  assert.match(await page.textContent("#pt-status"), /another window/);
  await page.keyboard.press("Escape");
  await setup(page);
  assert.match(await page.textContent("#pt-status"), /Cannot read/);
  await page.fill("#pt-name","New");
  assert.ok(await page.isDisabled("#pt-save"));
  await page.click("#pt-summary");
  await page.click("#pt-apply");
  assert.equal(await stored(page), "invalid");
  assert.ok(await page.isVisible("#print-selection"));
});

test("a summary preserves applied spring stroke failures separately from the design verdict", async t => {
  const page = await start(t);
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
  await project(page, network, "Rack");
  await page.selectOption("#report-select", "hangers");
  const panel = page.locator("#hanger-stroke");
  assert.match(await panel.locator(".stroke-status").textContent(), /Travel 0\.5778.*mm/);
  await panel.locator("[name=up]").fill("0.01");
  await panel.locator("[name=down]").fill("0.01");
  await panel.locator("[name=source]").fill("DWG <i>17</i>");
  await panel.locator("button[type=submit]").click();
  const cells = await page.locator("#report-body tbody tr").filter({hasText:"Up travel exceeded"})
    .locator("td").allTextContents();
  assert.equal(cells[1], "HOT");
  assert.ok(Number(cells[5]) < -0.56);
  await setup(page);
  await page.click("#pt-summary");
  assert.match(await page.textContent("#pt-preview"), /Support load sheets are outside this extract/);
  await page.click("#pt-apply");
  await print(page);
  assert.deepEqual(await titles(page), ["Stress summary"]);
  assert.match(await page.textContent("#print-root .print-meta"), /Design PASS/);
  const scope = page.locator("#print-root .print-scope");
  const text = await scope.textContent();
  assert.match(text, /Separate checks, including spring travel, may fail independently/);
  assert.match(text, /FAIL · Remaining spring stroke .*Node 3 .*Condition HOT .*Up travel exceeded/);
  assert.ok(text.includes("Up remaining (mm) " + cells[5]));
  assert.match(text, /DWG <i>17<\/i>/);
  assert.equal(await scope.locator("i").count(), 0);
  await panel.locator("[data-stroke=undo]").click();
  await print(page);
  assert.match(await scope.textContent(), /Limits missing/);
  assert.doesNotMatch(await scope.textContent(), /Up travel exceeded|DWG/);
});

test("omitted nozzle notes, failed and unverified cases remain tied to their actual sources", async t => {
  const page = await start(t);
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/rotation-bend.json", import.meta.url)));
  for (const edge of network.edges) edge.kind.bend_radius_m = 10;
  network.stressData.cases.OPE1.loads["3"][5] = 80;
  await project(page, network, "Bend");
  await page.selectOption("#report-select", "nozzles");
  await page.fill("#nozzle-tag", "V-101 <i>1</i>");
  await page.click("#nozzle-assign button[type=submit]");
  const notes = await page.locator("#report-body td.tone-warn").allTextContents();
  assert.equal(notes.length, 2);
  await setup(page);
  await page.click("#pt-summary");
  await page.check("#pt-detail input[value=elements]");
  for (const type of ["SUS","EXP","HYD","OCC"]) await page.uncheck("#pt-types input[value="+type+"]");
  await page.click("#pt-apply");
  await print(page);
  const scope = page.locator("#print-root .print-scope");
  const text = await scope.textContent();
  assert.match(text, /Checks and warnings · available results/);
  assert.doesNotMatch(text, /entire model/);
  assert.match(text, /Support load sheets are outside this extract/);
  const printed = await titles(page);
  assert.equal(printed.length, 2);
  assert.match(printed[1], /^Element stresses .*\(OPE\)/);
  const rows = await summary(page);
  assert.match(rows[1], /INCOMPLETE/);
  assert.match(rows[2], /FAIL/);
  assert.match(text, /WARN · L2 \(SUS\) · INCOMPLETE .*OPE1.*Governing E/);
  assert.match(text, /FAIL · L3 \(EXP\) .*OPE1.*Governing E/);
  assert.doesNotMatch(text, /WARN · L1 \(OPE\)/);
  for (const [i, type] of ["OPE","SUS"].entries()) {
    assert.ok(text.includes("V-101 <i>1</i> · Vessel · N1 · OPE1 · " + type + " · Model · " + notes[i]));
  }
  assert.equal(await scope.locator("i").count(), 0);
  await setup(page);
  await page.click("#pt-all");
  await page.click("#pt-apply");
  await print(page);
  assert.doesNotMatch(await scope.textContent(), /Review findings from omitted detail|outside this extract/);
  assert.deepEqual(await page.locator("#print-root .report-block").filter({hasText:"Nozzle load schedule ·"})
    .locator("td.tone-warn").allTextContents(), notes);
});

test("a summary-only extract retains the static preview label without support tables", async t => {
  const page = await open(t);
  await page.route("**/*.wasm", route => route.abort());
  await page.reload();
  await page.waitForSelector('#solve-status[data-state="preview"]');
  await page.evaluate(() => {
    window.printCalls = 0;
    window.print = () => { window.printCalls++; };
  });
  await page.click('[data-workspace="deliverables"]');
  await setup(page);
  await page.click("#pt-summary");
  await page.click("#pt-apply");
  await print(page);
  assert.match(await page.textContent("#print-root .print-meta"), /Static preview · Saved results without a new calculation/);
  assert.deepEqual(await titles(page), ["Stress summary"]);
});

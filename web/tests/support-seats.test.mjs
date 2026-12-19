import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildReport, tableToHtml, tablesToCsv } from "../src/reports.ts";
import { open, download } from "./workbench.mjs";

test("seats pair independent reference totals by node and condition, never by force", () => {
  const condition = '=x"><span>';
  const states = [
    ["closed", "open", "Lift-off"],
    ["open", "closed", "Seats"],
    ["open", "open", "Open both"],
    ["closed", "closed", "Closed both"],
    ["unknown", "open", "Unknown"],
  ];
  const cases = [{ id: "Ff", reference: false }, { id: "OPE", reference: true }, { id: "SUS", reference: true }];
  const support = { nodeId: 1, tag: "N1", supportType: "guide", positionM: [0, 0, 0], closureResidual: 0,
    operatingReactionFactor: 1, loads: cases.map(() => [0, 0, 0, 0, 0, 0]) };
  const sheets = states.map(([sustained, operating], i) => ({
    conditionId: i ? String(i) : condition, axes: {verticalAxis: "Z"}, notes: [], warnings: [], cases,
    supports: [{...support, verticalSeat: { sustained, operating }}, {...support, nodeId: 2, tag: "N2"}],
  }));
  const bundle = {network: {nodes: [], edges: []}, evaluation: {stress: {unverifiedSifNodes: []}}};
  const u = {head: name => name, fmt: (_, v) => v == null ? "—" : String(v)};
  const [seats, loads] = buildReport("supportLoads", bundle, {cases: []}, u, [], {sheets});
  assert.deepEqual(seats.rows.map(row => row[5].text), states.map(([, , change]) => change));
  assert.deepEqual(loads.rows.map(row => row.at(-1).text), ["—", "Open", "Closed", "—", "—", "—"]);
  assert.equal(seats.rows.at(-1)[6].text, "—");
  assert.match(tableToHtml(seats), /data-support-condition="=x&quot;&gt;&lt;span&gt;"/);
  assert.doesNotMatch(tableToHtml(seats, () => "", "h2"), /<button/);
  assert.ok(tablesToCsv([seats]).includes(`"'=x""><span>"`));
});

test("support report locates a lifted seat and carries the same states into JSON and CSV", async t => {
  const page = await open(t);
  const path = "../docs/examples/pressure-contact.json";
  const {network} = JSON.parse(await readFile(path, "utf8"));
  await page.setInputFiles("#file-upload", path);
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.selectOption("#quick-select", "node:1");
  await page.click("#btn-isolate");
  assert.ok(await page.isVisible("#isolation-note"));
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption("#report-select", "supportLoads");
  await page.waitForSelector("#btn-report-sheet-json:enabled");
  const summary = page.locator("#report-body .report-block").first();
  assert.match(await summary.innerText(), /Vertical seats/);
  const rows = summary.locator("tbody tr");
  assert.equal(await rows.count(), 3);
  assert.deepEqual(await rows.locator("td:nth-child(6)").allTextContents(), ["Closed both", "Closed both", "Lift-off"]);
  const sheets = JSON.parse(await download(page, () => page.click("#btn-report-sheet-json")));
  const rest = sheets.find(s => s.conditionId === "LIFT").supports.find(s => s.nodeId === 2);
  assert.equal(rest.verticalSeat.gapId, rest.gaps[0].gapId);
  assert.equal(rest.verticalSeat.sustained, "closed");
  assert.equal(rest.verticalSeat.operating, "open");
  const liftMm = rest.verticalSeat.operatingOpeningM * 1000;
  assert.ok(liftMm > 0);
  assert.equal(await rows.last().locator("td").last().textContent(), liftMm.toFixed(4));
  const csv = await download(page, () => page.click("#btn-report-csv"));
  assert.match(csv, /LIFT,2[^\n]+,Closed,Open,Lift-off,0.0000,/);
  await page.click("#btn-units");
  assert.match(await summary.innerText(), /OPE opening \(in\)/);
  assert.equal(await rows.last().locator("td").last().textContent(), (liftMm / 25.4).toFixed(4));
  const current = await page.inputValue("#case-select");
  await summary.locator('[data-support-node="2"][data-support-condition="LIFT"]').click();
  assert.equal(await page.inputValue("#quick-select"), "node:2");
  assert.ok(await page.isHidden("#isolation-note"));
  assert.equal(await page.inputValue("#case-select"), current);
  const side = page.locator("#review-side");
  assert.match(await side.innerText(), /Sheet · LIFT/);
  assert.match(await side.textContent(), /N2 · Lift-off/);
  const overlay = page.locator(".review-overlay");
  await overlay.locator('.mark-open[data-node="2"]').waitFor();
  assert.match(await overlay.textContent(), /N2 · OPE open/);
  await side.getByLabel("Seat overlay case").selectOption("sustained");
  await overlay.locator('.mark-seated[data-node="2"]').waitFor();
  assert.match(await overlay.textContent(), /N2 · SUS closed/);
  assert.equal(await page.inputValue("#case-select"), current);
  await side.getByRole("button", {name:"Full table"}).click();
  await summary.waitFor();
  assert.ok(await side.isHidden());
  assert.equal(await overlay.locator("g").count(), 0);
  await page.locator('#report-body [data-support-node="2"][data-support-condition="LIFT"][data-support-reference="SUS"]').click();
  assert.equal(await side.getByLabel("Seat overlay case").inputValue(), "sustained");
  await overlay.locator('.mark-seated[data-node="2"]').waitFor();
  await side.getByRole("button", {name:"Close side review"}).click();
  assert.equal(await overlay.locator("g").count(), 0);
});

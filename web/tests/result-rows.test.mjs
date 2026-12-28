import test from "node:test";
import assert from "node:assert/strict";
import { open, download, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const pipes = "#hydraulics-edges-table";
const nodes = "#hydraulics-nodes-table";
const motion = "#displacements-table";
const counts = p => p.evaluate(ids => ids.map(id => document.querySelector(id).tBodies[0].rows.length), [pipes, nodes, motion]);

async function inView(locator) {
  const fraction = await locator.evaluate(row => new Promise(resolve => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.intersectionRatio);
    });
    observer.observe(row);
  }));
  assert.ok(fraction > 0, "Selected result should be visible on first open");
}

async function upload(p, suffix) {
  const network = line(200, 8);
  network.name += suffix;
  network.edges[199].name = "Pipe " + suffix;
  network.nodes[200].name = "End " + suffix;
  network.conditions[1].temperatureC = 90;
  await p.setInputFiles("#file-upload", {
    name: "demo.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await p.waitForSelector("#btn-export-md:enabled", {state: "attached"});
}

test("hidden hydraulic grids activate independently with current units, selection and revision", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width: 1580, height: 970});
  await upload(p, "A");
  assert.deepEqual(await counts(p), [0, 0, 0]);
  await p.selectOption("#quick-select", "edge:200");
  await p.click('[data-workspace="results"]');
  await p.click('[data-result-grid="hydraulics"]');
  assert.deepEqual(await counts(p), [200, 0, 0]);
  const selected = id => p.locator(id + ' tr.selected [aria-pressed="true"]');
  assert.match(await selected(pipes).innerText(), /Pipe A/);
  await inView(selected(pipes));
  await p.selectOption("#quick-select", "node:201");
  await p.click('[data-mode="head"]');
  assert.deepEqual(await counts(p), [200, 201, 0]);
  assert.match(await selected(nodes).innerText(), /End A/);
  await inView(selected(nodes));
  const pressure = p.locator(nodes + ' [data-select-node="201"] td:nth-child(4)');
  const bar = await pressure.textContent();
  await p.click("#btn-toggle-inspector");
  await p.click("#btn-units");
  assert.deepEqual(await counts(p), [0, 0, 0]);
  await p.click("#btn-toggle-inspector");
  assert.deepEqual(await counts(p), [0, 201, 0]);
  assert.match(await p.innerText("#hydraulic-pressure-heading"), /psi g/);
  await inView(selected(nodes));
  if (process.env.TABLE_SHOTS) await p.screenshot({path:process.env.TABLE_SHOTS + "/pressure.png"});
  assert.notEqual(await pressure.textContent(), bar);
  assert.match(await selected(nodes).innerText(), /End A/);
  await inView(selected(nodes));
  await p.click("#btn-toggle-inspector");
  await upload(p, "B");
  assert.deepEqual(await counts(p), [0, 0, 0]);
  await p.locator("#btn-show-hydraulics").evaluate(b => b.click());
  assert.deepEqual(await counts(p), [200, 0, 0]);
  assert.match(await p.innerText(pipes), /Pipe B/);
  assert.doesNotMatch(await p.innerText(pipes), /Pipe A/);
  await p.click('[data-htab="nodes"]');
  assert.match(await p.innerText(nodes), /End B/);
});

test("CSV and print include the full selected motion before the Supports table is opened", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width: 1580, height: 970});
  await upload(p, "C");
  const before = await save(p);
  await p.selectOption("#case-select", "ope:LOW");
  await p.selectOption("#case-select", "ope:HIGH");
  await p.click("#btn-units");
  await p.click('[data-workspace="deliverables"]');
  await p.selectOption("#report-select", "displacements");
  await p.selectOption("#report-case-select", "ope:HIGH");
  const title = await p.textContent("#report-body .report-title");
  assert.match(title, /Displacements .*OPE/);
  const reportRows = p.locator("#report-body tbody tr");
  assert.equal(await reportRows.count(), 201);
  const expected = await reportRows.last().locator("td").allTextContents();
  assert.equal(expected[0], "201 End C");
  const csv = await download(p, () => p.click("#btn-report-csv"));
  assert.ok(csv.includes(expected.join(",")));
  await p.evaluate(() => { window.print = () => { window.printReady = true; }; });
  await p.click("#btn-report-print");
  await p.waitForFunction(() => window.printReady);
  const printed = p.locator("#print-root .report-block").filter({has: p.getByText(title, {exact: true})});
  assert.equal(await printed.locator("tbody tr").count(), 201);
  assert.deepEqual(await printed.locator("tbody tr").last().locator("td").allTextContents(), expected);
  assert.deepEqual(await counts(p), [0, 0, 0]);
  await p.selectOption("#quick-select", "node:201");
  await p.click("#tab-button-supports");
  assert.deepEqual(await counts(p), [0, 0, 201]);
  await inView(p.locator(motion + " tr.selected button"));
  assert.deepEqual(await p.locator(motion + " tr.selected td.num").allTextContents(), expected.slice(2));
  assert.equal(await p.locator(motion + " tr.selected button").getAttribute("aria-pressed"), "true");
  assert.deepEqual((await save(p)).network, before.network);
});

test("leaving the group editor clears its highlights before the first hydraulic visit", async t => {
  const p = await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width: 1580, height: 970});
  await upload(p, "Group");
  const toggle = id => p.locator('#project-tree button[data-edge="' + id + '"]').click({modifiers:["ControlOrMeta"]});
  await toggle(1);
  await toggle(2);
  assert.equal(await p.locator("#run-selection .run-list button").count(), 2);
  assert.equal(await p.locator("#line-table tr.group-picked").count(), 2);
  assert.deepEqual(await counts(p), [0, 0, 0]);
  await p.click('[data-workspace="results"]');
  await p.click('[data-result-grid="hydraulics"]');
  const picked = p.locator(pipes + " tr.group-picked");
  assert.equal(await p.locator(pipes+" tbody tr").count(), 200);
  assert.ok(await p.isHidden("#run-selection"));
  assert.equal(await picked.count(), 0);
});

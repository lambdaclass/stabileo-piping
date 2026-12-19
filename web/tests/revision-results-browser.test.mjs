import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";

async function results(page) {
  await page.click('[data-workspace="model"]');
  await page.click("#btn-compare-revisions");
  await page.getByLabel("Revision view").selectOption("results");
}

function upload(page, data, name = "old.json") {
  return page.getByLabel("Baseline file").setInputFiles({
    name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
}

test("compare solved history, filter signed bars, focus a run and a node, then invalidate on undo", async t => {
  const page = await open(t);
  const original = await save(page);
  await page.evaluate(() => {
    const input = document.querySelector("#op-temp");
    input.value = "94";
    input.dispatchEvent(new Event("input"));
  });
  await page.waitForSelector("#btn-undo:enabled");
  await results(page);
  const panel = page.locator(".revision-results");
  const rows = panel.locator("tbody tr");
  await rows.first().waitFor();
  const top = rows.first();
  assert.ok(await top.locator(".revision-track span").evaluate(el => el.style.width === "50%"));
  const direction = await top.getAttribute("data-direction");
  assert.ok(["up", "down"].includes(direction));
  await page.getByLabel("Revision direction").selectOption(direction);
  assert.equal(await panel.locator("tbody tr:not([data-direction=" + direction + "])").count(), 0);
  const edge = await top.locator("button").innerText();
  await page.getByLabel("Filter by ID or name").fill(edge);
  await top.locator("button").click();
  assert.equal(await page.inputValue("#quick-select"), "edge:" + edge.slice(1));
  await page.getByLabel("Filter by ID or name").clear();
  await page.getByLabel("Revision direction").selectOption("all");
  await page.getByLabel("Revision metric").selectOption("force");
  const node = await top.locator("button").innerText();
  await top.locator("button").click();
  assert.equal(await page.inputValue("#quick-select"), "node:" + node.slice(1));
  assert.equal((await save(page)).network.conditions[0].temperatureC, 94);
  await page.click("#btn-undo");
  await panel.waitFor({ state: "detached" });
  await page.waitForFunction(
    temp => Number(document.querySelector("#op-temp").value) === temp, original.network.conditions[0].temperatureC,
  );
});

test("saved JSON is solved afresh and incompatible cases or failed solves clear prior results", async t => {
  const page = await open(t);
  const original = await save(page);
  const baseline = { ...original, evaluation: { stress: { converged: false, elements: [] } } };
  await results(page);
  await upload(page, baseline);
  const panel = page.locator(".revision-results");
  await panel.locator("tbody tr").first().waitFor();
  assert.equal(await panel.locator("tbody tr:not([data-direction=same])").count(), 0);
  await page.getByLabel("Revision metric").selectOption("flow");
  assert.equal(await panel.locator("tbody tr").count(), original.network.edges.length);
  const different = structuredClone(baseline);
  different.network.conditions[0].id = "Different";
  await upload(page, different);
  await page.getByText(/No common operating condition ID/).waitFor();
  assert.equal(await panel.count(), 0);
  const invalid = structuredClone(baseline);
  invalid.network.edges[0].to = 999999;
  await upload(page, invalid);
  await page.getByText(/999999/).first().waitFor();
  assert.equal(await panel.count(), 0);
  assert.deepEqual((await save(page)).network, original.network);
  assert.equal(await page.isDisabled("#btn-undo"), true);
});

test("late baseline reads cannot replace newer results or restore a closed panel", async t => {
  const page = await open(t);
  const original = await save(page);
  await results(page);
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function () {
      if (this.name !== "slow.json") return read.call(this);
      return new Promise(resolve => { window.releaseRead = () => resolve("invalid JSON"); });
    };
  });
  await upload(page, original, "slow.json");
  await page.waitForFunction(() => !!window.releaseRead);
  await upload(page, original);
  const panel = page.locator(".revision-results");
  await panel.waitFor();
  await page.evaluate(() => window.releaseRead());
  assert.equal(await panel.isVisible(), true);
  assert.match(await page.innerText(".review-panel"), /Design verdict/);
  await upload(page, original, "slow.json");
  await page.keyboard.press("F5");
  await page.waitForSelector(".revision-output", { state: "detached" });
  await page.evaluate(() => window.releaseRead());
  assert.equal(await panel.count(), 0);
});

test("a later shared condition cannot substitute for a different hydraulic reference", async t => {
  const page = await open(t);
  const {network} = await save(page);
  network.name = "Two operating conditions";
  const first = network.conditions[0];
  network.conditions = [{...first, id:"A"}, {...first, id:"B", temperatureC:90}];
  await page.setInputFiles("#file-upload", {
    name: "current.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({network})),
  });
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name, network.name);
  await results(page);
  network.conditions[0].id = "C";
  await upload(page, {network});
  const panel = page.locator(".revision-results");
  await panel.locator("tbody tr").first().waitFor();
  const selector = page.getByLabel("Revision condition");
  assert.equal(await selector.inputValue(), "B");
  await page.getByLabel("Revision metric").selectOption("flow");
  assert.ok(await selector.isHidden());
  assert.match(await panel.innerText(), /same first operating condition ID/);
  assert.equal(await panel.locator("tbody tr").count(), 0);
});

test("revisions show vector distances and catalog metal quantities with signed CSV deltas", async t => {
  const page = await open(t);
  const old = await save(page);
  old.network.nodes.find(n => n.id === 14).position[2] += 1.5;
  await results(page);
  await upload(page, old);
  const metric = page.getByLabel("Revision metric");
  await metric.selectOption("force");
  const axis = page.getByLabel("Revision component");
  await axis.selectOption("distance");
  const first = page.locator(".revision-results tbody tr").first();
  assert.ok(Number(await first.locator("td").nth(3).innerText()) > 0);
  assert.doesNotMatch(await first.locator("td").nth(3).innerText(), /^\+/);
  assert.equal(await first.getAttribute("data-direction"), "distance");
  assert.equal(await first.locator(".revision-track span").evaluate(el => el.style.width), "100%");
  await axis.selectOption("z");
  assert.equal(await page.locator(".revision-results th").nth(3).innerText(), "Δ");
  await metric.selectOption("flow");
  assert.ok(await axis.isHidden());
  await page.getByLabel("Revision view").selectOption("quantities");
  await page.getByLabel("Pipe quantity").selectOption("mass");
  const total = page.locator(".quantity-table tr:last-child td:last-child");
  assert.ok(Math.abs(Number(await total.innerText()) + 23.485678) < .001);
  const csv = await download(page, () => page.getByText("All quantities CSV").click());
  assert.match(csv, /150,40,a106,.*,-23\.485678\n/);
  await page.getByLabel("Revision view").selectOption("inputs");
  assert.equal(await page.locator(".quantity-table").count(), 0);
});

test("length changes that cancel to display precision have a neutral total", async t => {
  const page = await open(t);
  const {network} = await save(page);
  network.name = "Three pipe groups";
  const pipe = network.edges.find(e => e.kind.kind === "pipe");
  network.edges = [100, 150, 200].map((dn, i) => ({
    ...pipe, id:i+1, from:i+1, to:i+2, kind:{...pipe.kind, dn, bend_radius_m:null},
  }));
  network.nodes = [0, 1.1, 2.3, 5].map((x,i) => ({
    id:i+1, position:[x,0,0], support:{kind:i===0 ? "anchor" : "free"},
    hydraulic:i===0 ? {kind:"reservoir",total_head_m:80} : {kind:"junction",demand_m3_s:0},
  }));
  await page.setInputFiles("#file-upload", {
    name:"three.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network})),
  });
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await results(page);
  await page.getByLabel("Revision view").selectOption("quantities");
  network.nodes[1].position[0] = 1;
  network.nodes[2].position[0] = 2;
  await upload(page, {network});
  const deltas = page.locator(".quantity-table tbody tr td:last-child");
  await deltas.last().waitFor();
  assert.deepEqual(await deltas.allTextContents(), ["+0.1", "+0.2", "-0.3", "0"]);
  assert.equal(await deltas.last().getAttribute("data-change"), null);
});

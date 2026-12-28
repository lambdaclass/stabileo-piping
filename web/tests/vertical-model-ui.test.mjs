import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, download } from "./workbench.mjs";
import { verifyPairs } from "./vertical-model-oracle.mjs";

async function example() {
  const { network } = JSON.parse(await readFile(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url), "utf8"));
  network.name = "P-101V · Vertical shaft · Two operating conditions";
  network.edges.find(e => e.id === 18).name = "P-101V";
  network.stressData.pumps[18].shaftAxis = [0, 0, 1];
  network.conditions = [24, 47].map((temperatureC, i) => ({
    ...network.conditions[0], id:i ? "HOT" : "COOL", name: i ? "Hot circulation" : "Cool circulation", temperatureC,
  }));
  network.nodes.find(n => n.id === 20).externalLoadKn = [0, 0, 0.74, 0, 0, 0];
  return network;
}

async function load(t, network) {
  const page = await open(t);
  await page.setViewportSize({width:1440, height:960});
  await page.setInputFiles("#file-upload", {
    name:"vertical.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
  });
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator("#pump-result-grid");
  await panel.getByRole("button", {name:"Review model pairs…"}).waitFor();
  return {page, panel};
}

test("review every simultaneous vertical pair, including held SUS, without approving the model", async t => {
  const network = await example();
  const {page, panel} = await load(t, network);
  const previous = await panel.innerText();
  assert.match(previous, /NOT EVALUATED/);
  assert.doesNotMatch(previous, /governing case first/);
  const dialog = page.locator(".vm-review");
  const capture = async id => {
    if (process.env.PUMP_SHOTS) await dialog.screenshot({path: process.env.PUMP_SHOTS + "/" + id + ".png"});
  };
  await panel.getByRole("button", {name:"Review model pairs…"}).click();
  assert.equal(await dialog.locator(".vm-error").innerText(), "");
  const save = dialog.locator(".vp-export");
  assert.ok(await save.isHidden());
  await dialog.locator("[name=family]").selectOption("OH3");
  await dialog.locator("[name=mounting]").selectOption("anchored");
  await dialog.locator("[name=steel]").check();
  const review = dialog.locator("button[type=submit]");
  await review.click();
  assert.ok(await save.isHidden());
  await dialog.locator("[name=confirmed]").check();
  await review.click();
  await capture("04-vertical-model");
  assert.match(await dialog.innerText(), /6 pairs reviewed · 1 above/);
  assert.match(await dialog.locator(".vm-selected").innerText(), /HOT · SUS · held · Model/);
  assert.match(await dialog.locator(".vp-outcome").innerText(), /limit exceeded/);
  const record = JSON.parse(await download(page, () => save.click()));
  assert.equal(record.format, "piping-vertical-review/v1");
  assert.match(record.network_sha256, /^[0-9a-f]{64}$/);
  assert.equal(record.pump.suctionAzimuthDeg, 180);
  assert.equal(record.pump.suction.nodeId, 19);
  assert.equal(record.pump.discharge.nodeId, 20);
  assert.equal(record.reviewOnly, true);
  assert.equal(record.signOff, false);
  assert.equal(record.rows[record.selectedIndex].review.route, "aboveLimit");
  assert.ok(Math.abs(record.rows[record.selectedIndex].review.maxComponentRatio - 1.02928131584) < 1e-7);
  assert.deepEqual(record.rows.filter(r => r.review.route !== "aboveLimit").map(r => r.review.route), Array(5).fill("table5"));
  await verifyPairs(network, record.rows);
  await dialog.getByRole("button",{name:"HOT · SUS · installed · Model"}).press("Enter");
  await capture("05-vertical-installed");
  assert.match(await dialog.locator(".vp-outcome").innerText(), /Within Table 5/);
  const second = JSON.parse(await download(page, () => save.click()));
  assert.deepEqual(second.rows, record.rows);
  assert.equal(second.rows[second.selectedIndex].basis, "installed");
  await dialog.locator("[name=family]").selectOption("OH6");
  assert.ok(await save.isHidden());
  assert.equal(await dialog.locator(".vp-cards,.vm-exceeded").count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.equal(await panel.innerText(), previous);
});

test("a vertical shaft alone cannot establish opposing inline flanges", async t => {
  const net = await example();
  net.stressData.pumps[18].centerM[1] += 0.05;
  const {panel, page} = await load(t, net);
  await panel.getByRole("button", {name:"Review model pairs…"}).click();
  const dlg = page.locator(".vm-review");
  assert.match(await dlg.innerText(), /Offset pumps need separate review/);
  assert.ok(await dlg.locator("form").isHidden());
  if (process.env.PUMP_SHOTS) await dlg.screenshot({path:process.env.PUMP_SHOTS+"/06-vertical-offset.png"});
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, save } from "./workbench.mjs";

const solved = page => page.waitForSelector("#btn-export-md:enabled", { state: "attached" });

test("Move validates and previews guide friction, applies with Enter and undoes without moving the point", async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = (await save(page)).network;
  await page.selectOption("#quick-select", "node:12");
  const panel = page.locator(".move-draft");
  const friction = panel.getByLabel("Friction μ");
  const submit = panel.locator("[type=submit]");
  await page.click("#btn-move-node");
  const gap = panel.getByLabel("Gap (mm)");
  await gap.press("Tab");
  assert.ok(await friction.evaluate(input => input === document.activeElement));
  assert.ok(await submit.isDisabled());
  for (const invalid of ["", "-0.1"]) {
    await friction.fill(invalid);
    assert.match(await panel.innerText(), /friction coefficient/);
    assert.ok(await submit.isDisabled());
  }
  await friction.fill("0");
  assert.ok(await submit.isEnabled());
  await friction.press("Escape");
  assert.ok(await panel.isHidden());
  assert.deepEqual((await save(page)).network, before);
  await page.click("#btn-move-node");
  await friction.fill("0.18");
  await friction.press("Enter");
  await solved(page);
  const expected = structuredClone(before);
  expected.nodes.find(n => n.id === 12).support.friction = 0.18;
  assert.deepEqual((await save(page)).network, expected);
  assert.equal(await page.inputValue("#ed-n-sup-param"), "0.18");
  await page.click("#btn-undo");
  await solved(page);
  assert.deepEqual((await save(page)).network, before);
});

test("Move resets support fields between pipe ends and preserves spring cold load", async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Thermal movement"));
  await solved(page);
  const before = (await save(page)).network;
  await page.selectOption("#quick-select", "edge:2");
  await page.click("#btn-move-node");
  const panel = page.locator(".move-draft");
  const endpoint = panel.getByLabel("Moving node");
  const rate = panel.getByLabel("Rate (kN/m)");
  const friction = panel.getByLabel("Friction μ");
  await endpoint.selectOption("2");
  await friction.fill("0.15");
  await panel.getByLabel("Whole run").check();
  assert.ok(await panel.locator(".move-support").isHidden());
  await panel.getByLabel("Whole run").uncheck();
  assert.equal(await friction.inputValue(), "0");
  await endpoint.selectOption("3");
  assert.ok(await friction.isHidden());
  assert.equal(await rate.inputValue(), "80");
  await rate.fill("0");
  assert.match(await panel.innerText(), /spring rate above 0 kN\/m/);
  assert.ok(await panel.locator("[type=submit]").isDisabled());
  await rate.fill("95.5");
  await rate.press("Enter");
  await solved(page);
  const expected = structuredClone(before);
  const spring = expected.nodes.find(n => n.id === 3).support;
  spring["rate_kn_m" in spring ? "rate_kn_m" : "rateKnM"] = 95.5;
  assert.deepEqual((await save(page)).network, expected);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";

test("Moving seats runs a live HX-201 trial, cancels, filters and exports unrounded actions", async (t) => {
  const p = await open(t);
  await p.setViewportSize({ width: 1480, height: 1020 });
  p.setDefaultTimeout(30000);
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station-seats]");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "130");
  if (!(await p.isVisible("#structure-moving"))) await p.click("#structure-panel summary");
  await p.click("#structure-moving");
  const d = p.locator("#moving-seats");
  const shot = async (n) => {
    if (!process.env.STATION_SHOTS) return;
    await p.mouse.move(2, 2);
    await d.screenshot({ path: join(process.env.STATION_SHOTS, n + ".png") });
  };
  await d.waitFor();
  assert.equal(await d.locator("fieldset tbody tr").count(), 20);
  assert.equal(await d.locator("[data-count]").textContent(), "47");
  assert.equal(await d.locator("[data-run]").isEnabled(), false);
  await d.locator("[name=confirm]").check();
  await shot("40-setup");
  await d.locator("[data-run]").click();
  await d.getByText("Cancel solve").click();
  assert.equal(await d.locator("[data-save]").isVisible(), false);
  await d.locator("[name=density]").fill("7850");
  assert.equal(await d.locator("[data-run]").isEnabled(), false);
  await d.locator("[name=confirm]").check();
  await d.locator("[data-run]").click();
  await d.locator("[data-save]").or(d.locator("[role=alert]:not(:empty)")).waitFor({ timeout: 240000 });
  assert.equal(await d.locator("[role=alert]").textContent(), "");
  await shot("41-results");
  const result = JSON.parse(await download(p, () => d.locator("[data-save]").click()));
  assert.equal(result.status, "hold");
  assert.equal(result.verdict, null);
  assert.equal(result.seats.length, 20);
  assert.equal(result.external.length, 7);
  assert.ok(Math.abs(result.seats.find((s) => s.node === 31).after[2] + 2.1237) < 1e-4);
  assert.ok(result.replay.forceResidualKn <= 1e-6);
  assert.ok(result.replay.motionResidualM <= 1e-9);
  await d.getByLabel("Contact changes only").check();
  const changed = d.locator("[data-node]:visible");
  assert.equal(await changed.count(), 1);
  assert.equal(await changed.getAttribute("data-node"), "48");
  await d.locator("summary").first().click();
  await shot("42-contact");
  await d.locator("[data-reset]").click();
  assert.equal(await d.locator("[data-save]").isVisible(), false);
  assert.equal(await d.locator("[data-run]").isEnabled(), false);
  await d.locator(".icon-close").click();
});

test("Changing the structural placement invalidates an active worker", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station-seats]");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "130");
  if (!(await p.isVisible("#structure-moving"))) await p.click("#structure-panel summary");
  await p.click("#structure-moving");
  const d = p.locator("#moving-seats");
  await d.locator("[name=confirm]").check();
  await d.locator("[data-run]").click();
  // Simulate a concurrent placement edit while the modal owns focus.
  await p.locator("#ref-x").evaluate(input => {
    input.value = "0.15";
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  await d.getByText(/Network or steel changed/).waitFor();
  assert.equal(await d.locator("[data-save]").isVisible(),false);
  assert.equal(await d.locator("[data-run]").isEnabled(),false);
  await d.locator(".icon-close").click();
});

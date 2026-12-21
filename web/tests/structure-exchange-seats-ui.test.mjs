import { test } from "node:test";
import assert from "node:assert/strict";
import { open, download } from "./workbench.mjs";

test("Build a multi-condition rack at interior seats, navigate operating cases and invalidate offsets", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 1040 });
  await page.setInputFiles("#file-upload", "../docs/examples/rack-bays.json");
  await page.waitForFunction(() =>
    document.querySelector("#network-title").textContent.startsWith("Transfer header"),
  );
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption("#report-select", "supportLoads");
  await page.fill("#stabileo-tol", "160");
  await page.locator("#stabileo-tol").press("Tab");
  await page.setInputFiles("#stabileo-model-file", "../docs/examples/rack-bays.stabileo.txt");
  await page.locator("#stabileo-model-name").filter({ hasText: "rack-bays.stabileo" }).waitFor();
  await page.waitForSelector("#btn-report-stabileo:enabled");
  await page.click("#btn-structure-exchange");
  const box = page.locator("#structure-exchange");
  const consent = box.locator("[data-offsets]");
  await consent.check();
  await box.locator("[data-gravity]").check();
  await box.locator("[data-feedback-run]").click();
  await box.locator("[data-feedback]:visible,[role=alert]:not(:empty)").first().waitFor();
  assert.equal(await box.locator("[role=alert]").innerText(), "");
  const slots = box.locator("[data-all-cases] button");
  assert.equal(await slots.count(), 4);
  assert.match(await box.locator("[data-stations]").innerText(), /M5 at 3.5 m/);
  if (process.env.STUDY_SHOTS) await box.screenshot({ path: process.env.STUDY_SHOTS + "/rack-bays.png" });
  await slots.filter({ hasText: "ope:COLD" }).click();
  assert.match(await box.locator("[data-feedback] [data-contact]").innerText(), /ope:COLD/);
  const json = JSON.parse(await download(page, () => box.locator("[data-feedback-export]").click()));
  assert.equal(json.stations.length, 4);
  assert.equal(json.conditions.length, 2);
  await consent.uncheck();
  assert.ok(await box.locator("[data-feedback-export]").isHidden());
  assert.ok(await box.locator("[data-all-cases]").isHidden());
});

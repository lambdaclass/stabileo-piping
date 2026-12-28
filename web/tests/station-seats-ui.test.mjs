import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";

test("HX-201 seat alternative leaves only the header anchor unassigned", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1540, height: 980 });
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station-seats]");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "130");
  const shot = async (name, area = p) => {
    if (!process.env.STATION_SHOTS) return;
    await p.mouse.move(2, 2);
    await p.waitForTimeout(450);
    await area.screenshot({ path: join(process.env.STATION_SHOTS, name + ".png") });
  };
  if (!(await p.isVisible("#rack-check"))) await p.click("#structure-panel summary");
  await p.click("#rack-check");
  await p.check("#rack-insulated");
  await p.selectOption("#rack-scope", "all");
  await p.fill("#rack-margin", "0");
  await p.click("#rack-run");
  await p
    .locator("#rack-count")
    .filter({ hasText: /^0 pairs · 54 pipes \+ 6 envelopes × 130 profiles/ })
    .waitFor();
  await shot("24-clear");
  await p.click("#rack-close");
  if (process.env.STATION_SHOTS) {
    await p.click("#structure-panel summary");
    await p.click("#display-menu summary");
    for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
      await p.uncheck("[data-display=" + key + "]");
    await p.click("[data-finish=cad]");
    await p.click("#display-menu summary");
    await shot("20-option");
  }
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const d = p.locator("#line-drawings");
  const click = (name) => d.getByRole("button", { name, exact: true }).click();
  await d.getByLabel("Drawing line").selectOption({ label: "All runs" });
  await click("Supports");
  await d.locator(".ld-support").waitFor();
  await click("Load paths");
  const tally = await d.locator(".ld-tally").innerText();
  assert.match(tally, /Unassigned · 1\b/);
  assert.match(tally, /Equipment · 6/);
  assert.match(tally, /Beam candidate · 20/);
  assert.equal(await d.getByRole("cell", { name: "25.85", exact: true }).count(), 20);
  await shot("21-seat-geometry", d);
  await click("Path totals");
  await shot("22-seat-totals", d);
  const csv = await download(p, () => click("Export totals CSV"));
  assert.match(csv, /OPE,Beam candidate,20,.*-40\.78153/);
  await click("Beam actions");
  assert.equal(await d.locator("tbody tr").count(), 40);
});

test("Braced platform retains the station and scans the seven extra struts", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1560, height: 990 });
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station-braced]");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "137");
  if (!(await p.isVisible("#rack-check"))) await p.click("#structure-panel summary");
  await p.click("#rack-check");
  await p.check("#rack-insulated");
  await p.selectOption("#rack-scope", "all");
  await p.fill("#rack-margin", "0");
  await p.click("#rack-run");
  const count = await p.innerText("#rack-count");
  assert.match(count, /^0 pairs · 54 pipes \+ 6 envelopes × 137 profiles/);
  await p.click("#rack-close");
  if (process.env.STATION_SHOTS) {
    await p.click("#display-menu summary");
    for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
      await p.uncheck("[data-display=" + key + "]");
    await p.click("[data-finish=cad]");
    await p.click("#display-menu summary");
    await p.mouse.move(2, 2);
    await p.waitForTimeout(600);
    await p.screenshot({ path: join(process.env.STATION_SHOTS, "32-braced.png") });
  }
});

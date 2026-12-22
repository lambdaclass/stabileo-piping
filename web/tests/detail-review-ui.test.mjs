import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { download, open, save } from "./workbench.mjs";
const output = process.env.DETAIL_SHOTS;
const artifact = async (name, content) => {
  if (output) await writeFile(join(output, name), content);
};
const shot = async (d, name) => {
  if (output) await d.screenshot({ path: join(output, name + ".png") });
};
const ready = (p) => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const button = (d, name) => d.getByRole("button", { name, exact: true });
async function load(t) {
  const p = await open(t);
  p.setDefaultTimeout(14000);
  await p.setViewportSize({ width: 1540, height: 990 });
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-review.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  await p.click('[data-workspace="model"]');
  return p;
}
async function reviewed(t) {
  const p = await load(t);
  const before = await save(p);
  const d = p.locator("#piping-classes");
  await p.click("#btn-piping-classes");
  await button(d, "Class rules").click();
  for (const [i, name, line, pressure] of [
    [1, "Blocked outlet", "CW-102", "6.5"],
    [2, "Inlet high pressure", "CW-101", "4"],
  ]) {
    await button(d, "Add design scenario row").click();
    for (const [field, value] of Object.entries({
      name,
      line,
      pressure,
      temperature: "40",
      source: "P-101 · demonstration only",
    }))
      await d.getByLabel("Scenario " + i + " " + field, { exact: true }).fill(value);
  }
  await button(d, "Apply rules").click();
  await ready(p);
  await p.click("#btn-piping-classes");
  await button(d, "Line check").click();
  assert.equal(await d.locator("tr[data-design-status=deviation]").count(), 11);
  assert.equal(await d.locator("tr[data-design-status=within]").count(), 7);
  await d.getByLabel("Filter runs").fill("E19");
  await shot(d, "01-class");
  await button(d, "Cancel").click();
  const e = p.locator("#plant-equipment");
  await p.click("#btn-plant-equipment");
  await button(e, "Edit").last().click();
  await e.locator("details:not([open]) summary").first().click();
  for (const [key, value] of [
    ["source", "Illustrative limits · P-101 demo"],
    ["fx", "1"],
    ["my", "0.8"],
  ])
    await e.locator("[name=limit-" + key + "]").fill(value);
  await button(e, "Update row").click();
  await e.locator("[data-apply]").click();
  await ready(p);
  const after = await save(p);
  assert.deepEqual(after.evaluation.hydraulics.edges, before.evaluation.hydraulics.edges);
  assert.deepEqual(after.evaluation.stress.nozzleLoadSets, before.evaluation.stress.nozzleLoadSets);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  assert.deepEqual((await save(p)).network, after.network);
  return { p, after };
}
test("P-101 pressure scenarios and signed equipment loads survive a project reload", async (t) => {
  const { p, after } = await reviewed(t);
  const e = p.locator("#plant-equipment");
  await p.click('[data-workspace="model"]');
  await p.click("#btn-plant-equipment");
  await e.locator("[data-loads]").click();
  await shot(e, "02-loads");
  assert.match(await e.innerText(), /Over FX/);
  const csv = await download(p, () => e.locator("[data-load-export]").click());
  assert.match(csv, /HX-201/);
  await artifact("loads.csv", csv);
  await artifact("review.json", JSON.stringify({ network: after.network }, null, 2) + "\n");
});
test("CW-102 spool plan persists, undoes and prints with both checks and the matching nozzle loads", async (t) => {
  const { p, after } = await reviewed(t);
  const d = p.locator("#line-drawings");
  const show = async () => {
    await p.click('[data-workspace="deliverables"]');
    await p.click("#btn-line-drawings");
    await d.getByLabel("Drawing line").selectOption({ label: "CW-102" });
  };
  await show();
  await d.locator('circle[data-node="13"]').first().click();
  const splits = d.getByLabel("Spool break nodes");
  assert.equal(await splits.inputValue(), "N13");
  await button(d, "Lengths").click();
  await d.getByLabel("Allowance run").selectOption("8");
  await d.locator("[name=from]").fill("10000");
  await d.locator("[name=to]").fill("5");
  await d.locator("[name=source]").fill("Demo detail D-01");
  await button(d, "Set deductions").click();
  assert.match(await d.innerText(), /positive straight length/);
  assert.ok(await d.locator("[data-export]").isDisabled());
  await d.locator("[name=from]").fill("10");
  await button(d, "Set deductions").click();
  assert.ok(await d.locator("[data-package]").isDisabled());
  await shot(d, "03-lengths");
  await d.locator("[data-apply]").click();
  await ready(p);
  const applied = await save(p);
  assert.deepEqual(applied.network.linePlans[0].breaks, [13]);
  assert.deepEqual(applied.network.linePlans[0].allowances, [
    { run: 8, fromMm: 10, toMm: 5, source: "Demo detail D-01" },
  ]);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, after.network);
  await p.click("#btn-redo");
  await ready(p);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  const saved = await save(p);
  assert.deepEqual(saved.network, applied.network);
  await artifact("detailed-project.json", JSON.stringify({ network: saved.network }, null, 2) + "\n");
  await show();
  assert.equal(await splits.inputValue(), "N13");
  assert.equal(await d.getByLabel("Spool scope").locator("option").count(), 3);
  await shot(d, "04-plan");
  const svg = await download(p, () => d.locator("[data-export]").click());
  await artifact("CW-102.svg", svg);
  const sha = svg.match(/MODEL +([a-f0-9]{64})/)[1];
  const take = async (name, action) => {
    const text = await download(p, action);
    assert.ok(text.includes(sha), name + " model hash differs");
    await artifact(name, text);
    return text;
  };
  const html = await take("CW-102.html", () => d.locator("[data-package]").click());
  for (const part of ["HX-201", "Over FX", "Demo detail D-01", "Blocked outlet", "SP-02"])
    assert.ok(html.includes(part), part);
  for (const tab of ["Lengths", "Materials", "Joints", "Spool list"]) {
    await button(d, tab).click();
    const csv = await take("CW-102-" + tab.replace(" ", "-").toLowerCase() + ".csv", () =>
      d.locator("[data-export]").click(),
    );
    if (tab === "Lengths") assert.match(csv, /Demo detail D-01/);
  }
  await d.locator(".icon-close").click();
  await p.click('[data-workspace="model"]');
  await p.click("#btn-plant-equipment");
  const e = p.locator("#plant-equipment");
  await e.locator("[data-loads]").click();
  await take("equipment-loads.csv", () => e.locator("[data-load-export]").click());
  await p.keyboard.press("Escape");
  await p.click("#btn-piping-classes");
  const classes = p.locator("#piping-classes");
  await button(classes, "Line check").click();
  await take("class-results.csv", () => button(classes, "Export results CSV").click());
  await p.keyboard.press("Escape");
  const changed = structuredClone(saved.network);
  changed.name = "Updated geometry · HX-201";
  changed.plantEquipment.at(-1).projectionM += 0.05;
  await p.setInputFiles("#file-upload", {
    name: "edited.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network: changed })),
  });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Updated geometry"));
  await ready(p);
  await show();
  assert.match(await d.innerText(), /geometry or connections changed/);
  assert.ok(await d.locator("[data-package]").isDisabled());
  assert.ok(await d.locator("[data-export]").isDisabled());
  await d.locator("[data-reset]").click();
  assert.ok(await d.locator("[data-package]").isDisabled());
  await d.locator("[data-apply]").click();
  await ready(p);
  assert.equal((await save(p)).network.linePlans, undefined);
  const report = await p.context().browser().newPage();
  await report.setViewportSize({ width: 1540, height: 990 });
  await report.setContent(html, { waitUntil: "load" });
  assert.equal(await report.locator('figure img[alt*=" · Sheet "]').count(), 3);
  for(const id of ["SP-01","SP-02"])
    assert.ok(await report.locator('figure img[alt*="'+id+' · Spool detail "]').count() >= 1);
  assert.ok(await report.locator("figure img").evaluateAll((images) => images.every((i) => i.naturalWidth > 0)));
  if (output) await report.screenshot({ path: join(output, "05-package.png") });
  await report.close();
});

test("P-101 wall and corrosion rules persist in the class CSV and the offline line package", async (t) => {
  const p = await load(t);
  const before = await save(p);
  await p.click("#btn-piping-classes");
  const d = p.locator("#piping-classes");
  await button(d, "Class rules").click();
  await d.getByLabel("Size 1 minimum remaining wall").fill("5.25");
  assert.ok(await button(d, "Apply rules").isDisabled());
  await d.getByLabel("Size 1 mill tolerance").fill("12.5");
  await d.getByLabel("Size 1 minimum corrosion").fill("1");
  await shot(d, "06-wall-rule");
  await button(d, "Line check").click();
  await d.getByLabel("Filter runs").fill("E1");
  assert.match(await d.innerText(), /Remaining wall 5.22125 mm below 5.25 mm minimum/);
  assert.match(await d.innerText(), /Short by 0\.02875 mm/);
  await shot(d, "07-wall-deviation");
  await button(d, "Apply rules").click();
  await ready(p);
  const saved = await save(p);
  assert.equal(saved.network.pipingClasses[0].sizes[0].millTolerancePct, 12.5);
  assert.deepEqual(saved.evaluation.stress.nozzleLoadSets, before.evaluation.stress.nozzleLoadSets);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  await p.click('[data-workspace="model"]');
  await p.click("#btn-piping-classes");
  await button(d, "Line check").click();
  const csv = await download(p, () => button(d, "Export results CSV").click());
  assert.match(csv, /Catalogue,7.11,12.5,Network,1,1,5.22125,5.25,Deviation/);
  await button(d, "Cancel").click();
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const line = p.locator("#line-drawings");
  await line.getByLabel("Drawing line").selectOption({ label: "CW-101" });
  const html = await download(p, () => button(line, "Line package HTML").click());
  assert.match(html, /Wall and corrosion allowances/);
  assert.match(html, /5\.22125<\/td><td>5\.25<\/td><td>Deviation/);
  await artifact("CW-101-wall.html", html);
  await artifact("wall-review.csv", csv);
  await artifact("P-101-wall.json", JSON.stringify({ network: saved.network }, null, 2) + "\n");
});

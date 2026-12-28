import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { open, download } from "./workbench.mjs";

test("HX-201 distinguishes cancelling Load tests from reselecting revised evidence at the same path", async t => {
  const page = await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({ width:1480, height:1080 });
  await page.click("#example-summary");
  await page.click("[data-example=industrial-station-seats]");
  await page.waitForFunction(() => document.querySelector("#structure-count").textContent === "130");
  if (!(await page.isVisible("#station-studies"))) await page.click("#structure-panel summary");
  await page.click("#station-studies");
  const dialog = page.locator("#hx-studies");
  const tab = name => dialog.getByText(name, { exact:true }).click();
  await tab("Support stiffness");
  const input = dialog.getByLabel("Load tests");
  const save = dialog.locator("[data-save]");
  const run = dialog.locator("[data-run]");
  const result = dialog.locator("section");
  const exportReport = async () => JSON.parse(await download(page, () => save.click()));
  async function solve(id) {
    await run.click();
    await dialog.locator("[data-save]:visible, [role=alert]:not(:empty)").first().waitFor({ timeout:480000 });
    assert.equal(await dialog.locator("[role=alert]").textContent(), "");
    const report = await exportReport();
    assert.equal(report.evidence.evidenceId,id);
    assert.ok((await result.innerText()).includes(id));
    assert.equal(report.evidence.synthetic,true);
    assert.equal(report.verdict,null);
    assert.equal(report.stiffness.applied.pump.translationKnM,report.evidence.stiffness.pump.translationKnM);
    return report;
  }

  const source = new URL("../../docs/examples/industrial-station.stiffness.json", import.meta.url);
  const evidence = JSON.parse(await readFile(source,"utf8"));
  const dir = await mkdtemp(join(tmpdir(),"station-reselect-"));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const path = join(dir,"evidence.json");
  evidence.id = "HX-201-A";
  await writeFile(path,JSON.stringify(evidence));
  await input.setInputFiles(path);
  const first = await solve(evidence.id);

  // A dismissed picker retains the very same File object and the original study.
  await input.dispatchEvent("cancel", { bubbles:true });
  assert.ok(await save.isVisible());
  await tab("Thermal cycles");
  await tab("Support stiffness");
  assert.deepEqual(await exportReport(),first);

  // In Chromium a native path can emit cancel instead of change after overwrite.
  // Increase the pump's measured displacements in the synthetic series by 5%.
  evidence.id = "HX-201-B";
  for (const series of evidence.series.filter(s => s.group === "pump" && s.component.startsWith("f")))
    for (const run of [series.fit,series.heldOut])
      for (const pair of run.pairs) pair[1] *= 1.05;
  await writeFile(path,JSON.stringify(evidence));
  await input.setInputFiles(path);
  const state = async () => ({
    selected: await input.evaluate(async f => JSON.parse(await f.files[0].text()).id),
    saved: await save.isVisible(),
    previous: (await result.innerText()).includes(first.evidence.evidenceId),
    run: await run.innerText(),
  });
  const immediate = await state();
  await tab("Thermal cycles");
  await tab("Support stiffness");
  const empty = { selected:evidence.id, saved:false, previous:false, run:"Run study" };
  assert.deepEqual({ immediate, restored:await state() }, { immediate:empty, restored:empty });

  const second = await solve(evidence.id);
  const ratio = first.stiffness.applied.pump.translationKnM / second.stiffness.applied.pump.translationKnM;
  assert.ok(Math.abs(ratio-1.05) < 1e-10);
  await tab("Thermal cycles");
  await tab("Support stiffness");
  assert.deepEqual(await exportReport(),second);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";

const ready = (p) => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
test("A stop rate changes the actual reaction and survives history, saves and resets", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1450, height: 920 });
  const { network } = JSON.parse(
    readFileSync("../experimental/pressure-review/stop-audit/repro/long-run.json"),
  );
  await p.setInputFiles("#file-upload", {
    name: "stop.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })),
  });
  const waitForModel = async () => {
    await p.waitForFunction(() =>
      document.querySelector("#network-title").textContent.includes("gapped line stop"),
    );
    await ready(p);
    await p.selectOption("#quick-select", "node:2");
  };
  await waitForModel();
  const settings = p.locator("#ed-n-stop-k");
  const change = async (value) => {
    await settings.fill(value);
    await settings.press("Tab");
    await ready(p);
  };
  const force = (b) => b.evaluation.stress.reactions.find((r) => r.nodeId === 2).opeForceKn[0];
  const initial = await save(p);
  assert.equal(await settings.inputValue(), "");
  await change("0");
  assert.equal(await settings.inputValue(), "");
  assert.equal(force(await save(p)), force(initial));
  await change("250000");
  const edited = await save(p);
  assert.equal(edited.network.stressData.lineStopStiffnessKnM[2], 250000);
  assert.ok(Math.abs(force(edited) - force(initial)) > 1);
  await p.click("#btn-undo");
  await ready(p);
  assert.equal(force(await save(p)), force(initial));
  await p.click("#btn-redo");
  await ready(p);
  assert.equal(force(await save(p)), force(edited));
  await p.reload();
  await waitForModel();
  assert.equal(await settings.inputValue(), "250000");
  assert.equal(force(await save(p)), force(edited));
  assert.ok((await p.innerText("#ed-n-stop-force")).includes(force(edited).toFixed(3)));
  if (process.env.STATION_SHOTS) {
    writeFileSync(join(process.env.STATION_SHOTS, "N2-stop.json"), JSON.stringify(edited, null, 2));
    while (await p.locator("#toast-stack .toast").count())
      await p.locator("#toast-stack .toast .toast-title").first().click();
    await p.mouse.move(1, 1);
    await p.waitForTimeout(500);
    await p.screenshot({ path: join(process.env.STATION_SHOTS, "19-stop-rate.png") });
  }
  await p.click('[data-workspace="deliverables"]');
  await p.click("#deliverables-toggle");
  await p.click('[data-network-command="exportPcf"]');
  await p.waitForSelector("#command-download:visible");
  assert.match(
    await p.innerText("#command-result"),
    /omits the entered axial stiffness of line stop N2 \(250000 kN\/m\)/,
  );
  await p.click("#command-tool [data-close-tool]");
  await p.selectOption("#quick-select", "node:2");
  await change("");
  const reset = await save(p);
  assert.equal(reset.network.stressData?.lineStopStiffnessKnM, undefined);
  assert.equal(force(reset), force(initial));
  await p.click("#tab-button-supports");
  const cell = p.locator('#supports-table [data-sup-node="2"][data-sup="axial"]');
  assert.equal(await cell.inputValue(), "");
  await cell.fill("250000");
  await cell.press("Tab");
  await ready(p);
  assert.equal(force(await save(p)), force(edited));
  assert.equal(await settings.inputValue(), "250000");
  if (process.env.STATION_SHOTS) {
    await p.mouse.move(1, 1);
    await p
      .locator("#supports-table")
      .screenshot({ path: join(process.env.STATION_SHOTS, "20-grid-rate.png") });
  }
  await p.selectOption("#ed-n-sup", "rest");
  assert.match(await p.innerText("#toast-stack"), /N2.*Line stop replaced[\s\S]*250000 kN\/m/);
  await ready(p);
  assert.equal((await save(p)).network.stressData?.lineStopStiffnessKnM, undefined);
  assert.ok(await settings.isHidden());
  await p.click("#btn-undo");
  await ready(p);
  const restored = await save(p);
  assert.equal(restored.network.stressData.lineStopStiffnessKnM[2], 250000);
  assert.equal(force(restored), force(edited));
});

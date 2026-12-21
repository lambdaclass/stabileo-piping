// Run from web/ after building the workbench.
import { test } from "node:test";
import assert from "node:assert/strict";
import { open, download } from "../../web/tests/workbench.mjs";
import { restrainedTee } from "./restrained-tee-reference.mjs";

test("Code trace identifies the current directional model and clears it on a new aligned model", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1450, height: 1020 });
  for (const plane of ["up", "flat"]) {
    const network = restrainedTee(80, plane, 0, "vertical", "pin");
    await page.setInputFiles("#file-upload", {
      name: "tee.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ network })),
    });
    await page.waitForFunction(
      (name) => document.querySelector("#network-title").textContent === name,
      network.name,
      { timeout: 8000 },
    );
    await page.click('[data-workspace="results"]');
    await page.click("#btn-code-trace");
    const panel = page.locator(".code-trace");
    await panel.locator(".ct-picked").waitFor({ timeout: 8000 });
    const alert = panel.locator(".ct-inclined");
    const json = JSON.parse(await download(page, () => panel.getByText("Trace JSON").click()));
    assert.deepEqual(json.directionalTeeNodes,plane==="up" ? [11] : []);
    assert.ok(!json.warnings.some(w=>w.includes("branch flexibility uses k_ib")));
    assert.equal(await alert.count(), plane === "up" ? 1 : 0);
    if (plane === "up") {
      assert.match(await alert.innerText(), /Directional tee flexibility · N11/);
      await panel.getByRole("button", { name: /Expansion/ }).click();
      if (process.env.STUDY_SHOTS) {
        const box = await page.locator("#inspector-resize").boundingBox();
        if (box.y > 530) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2, 480, { steps: 6 });
          await page.mouse.up();
        }
        await page.waitForTimeout(450);
        await page.screenshot({ path: process.env.STUDY_SHOTS + "/tee-note.png" });
      }
    }
  }
});

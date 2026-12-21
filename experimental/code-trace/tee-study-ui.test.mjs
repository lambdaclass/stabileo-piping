// Run from web/ after rebuilding WASM and the workbench.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download } from "../../web/tests/workbench.mjs";
import { restrainedTee } from "./restrained-tee-reference.mjs";

for (const [angle, restraint, load, base, dir] of [
  ["down", "anchor", "combined", 1.03487, 0.91185],
  ["up", "pin", "vertical", 0.99593, 1.00354],
]) {
  test("Compare tee flexibility, export signed actions and discard obsolete trials · " + angle, async (t) => {
    const page = await open(t);
    await page.setViewportSize({ width: 1500, height: 1100 });
    const network = restrainedTee(80, angle, 0, load, restraint);
    await page.setInputFiles("#file-upload", {
      name: "tee.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ network })),
    });
    await page.waitForFunction(
      (name) => document.querySelector("#network-title").textContent === name,
      network.name,
    );
    await page.click('[data-workspace="results"]');
    await page.click("#btn-code-trace");
    const panel = page.locator(".code-trace");
    await panel.locator(".ct-picked").waitFor();
    const grip = await page.locator("#inspector-resize").boundingBox();
    if (grip.y > 540) {
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(grip.x + grip.width / 2, 490, { steps: 6 });
      await page.mouse.up();
    }
    assert.ok(await page.getByText("Fixed head · H 70.0 m", { exact: true }).count());
    const before = await panel.locator(".ct-picked").innerText();
    const box = panel.locator(".td-panel");
    await box.locator("summary").click();
    const allowance = box.getByLabel(/corrosion/),
      run = box.getByRole("button", { name: "Compare", exact: true });
    await allowance.fill("1");
    await run.click();
    await page.waitForFunction(() => !document.querySelector(".td-controls button").disabled);
    const out = await box.locator(".td-output").innerText();
    assert.match(out, /1 run crosses/);
    const exported = JSON.parse(await download(page, () => box.getByText("Study JSON").click()));
    const edges = exported.study.edges;
    assert.ok(Math.abs(Math.max(...edges.map((e) => e.base.seRatio)) - base) < 0.00001);
    assert.ok(Math.abs(Math.max(...edges.map((e) => e.directional.seRatio)) - dir) < 0.00001);
    assert.equal(exported.study.options.corrosionAllowanceM, 0.001);
    assert.equal(exported.study.conditionId, "PUSH");
    assert.ok(!("passed" in exported.study));
    assert.equal(await panel.locator(".ct-picked").innerText(), before);
    const shot = async (name) => {
      if (process.env.STUDY_SHOTS) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(process.env.STUDY_SHOTS, name + "-" + angle + ".png") });
      }
    };
    await shot("direction");
    await box.getByText(/Support reactions on pipe/).click();
    const r = exported.study.reactions.find((r) => r.nodeId === 44);
    assert.ok(r);
    assert.ok(
      (await box.locator(".td-output").innerText()).includes(
        Number(r.directional.opeForceKn[2].toPrecision(5)).toString(),
      ),
    );
    await shot("reaction");
    await allowance.fill("-1");
    await run.click();
    assert.match(await box.locator(".td-output").innerText(), /nonnegative/);
    assert.equal(await box.locator(".td-overview").count(), 0);
    assert.equal(await box.getByText("Study JSON").isVisible(), false);
    await allowance.fill("1");
    await run.click();
    await allowance.fill("2");
    await page.waitForTimeout(400);
    assert.equal(await box.locator(".td-output").innerText(), "");
    assert.equal(await box.getByText("Study JSON").isVisible(), false);
  });
}

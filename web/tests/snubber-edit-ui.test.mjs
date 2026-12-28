import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, export_cii_json } from "../src/wasm/piping_wasm.js";
import { open, save } from "./workbench.mjs";
import { checkRecord } from "../src/calculation-record.ts";

const read = file => readFileSync(new URL(file, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const devices = doc => doc.network.stressData?.snubbers?.[3];

function thrust(doc) {
  const response = JSON.parse(execute_command_json(JSON.stringify({
    command: "solveOccasional", network: doc.network,
    loadCase: { name: "Synthetic tip thrust", nodalForcesN: [[3, [3000, 6500, 0]]] },
  })));
  assert.equal(response.status, "ok", response.message);
  assert.equal(response.data.verified, true);
  return response.data;
}

for (const format of ["json", "cii"]) {
  test(format + " · editing the axial snubber leaves the skew direction and occasional overload intact", async t => {
    const { network } = JSON.parse(read("../../docs/examples/rotation-bend.json"));
    network.edges[1].kind.bend_radius_m = null;
    network.name = "Synthetic tip snubbers";
    network.stressData = { snubbers: { 3: [{ direction: [-1, -0.00004, 0] }, { direction: [-2, 0, 0] }] } };
    const source = format === "json" ? JSON.stringify({ network })
      : JSON.parse(export_cii_json(JSON.stringify(network), "{}")).data.cii;
    const page = await open(t);
    page.setDefaultTimeout(18000);
    await page.setViewportSize({ width: 1430, height: 1010 });
    const title = await page.textContent("#network-title");
    await page.setInputFiles("#file-upload", {
      name: "tip." + format, mimeType: "text/plain", buffer: Buffer.from(source),
    });
    await page.waitForFunction(title => document.querySelector("#network-title").textContent !== title, title);
    await ready(page);
    await page.selectOption("#quick-select", "node:3");
    const axial = page.locator("#ed-n-snb-0");
    assert.ok(await axial.isChecked());
    const before = await save(page);
    assert.equal(devices(before).length, 2);
    assert.equal(thrust(before).passed, true);
    const tilted = devices(before).find(d => d.direction[1] !== 0);
    assert.ok(tilted.direction[0] < 0 && tilted.direction[1] < 0);
    await axial.uncheck();
    await ready(page);
    const edited = await save(page);
    assert.deepEqual(devices(edited), [tilted]);
    assert.equal(edited.network.nodes.find(n => n.id === 3).support.kind, "free");
    assert.ok(await checkRecord(edited));
    const result = thrust(edited);
    assert.equal(result.passed, false);
    assert.ok(result.governingRatio > 1 && result.reactions.find(r => r.nodeId === 3).occForceKn[0] < -1);
    await page.click("#btn-undo");
    await ready(page);
    assert.deepEqual(devices(await save(page)), devices(before));
    await page.click("#btn-redo");
    await ready(page);
    const restored = await save(page);
    assert.deepEqual(devices(restored), [tilted]);
    assert.equal(thrust(restored).governingRatio, result.governingRatio);
    await page.selectOption("#quick-select", "node:3");
    assert.equal(await axial.isChecked(), false);
    const detail = axial.locator("xpath=../..").locator("..").locator(".field-hint");
    assert.match(await detail.innerText(), /Retained.*XYZ.*-0\.00004/);
    if (process.env.SNUBBER_SHOTS) {
      await page.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
      await axial.scrollIntoViewIfNeeded();
      await page.mouse.move(3, 3);
      await page.screenshot({ path: process.env.SNUBBER_SHOTS + "/" + format + ".png" });
    }
  });
}

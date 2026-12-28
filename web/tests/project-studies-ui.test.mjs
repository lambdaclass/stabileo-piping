import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { open, download, save } from "./workbench.mjs";
const shot = (p, id) =>
  process.env.STATION_SHOTS && p.screenshot({ path: join(process.env.STATION_SHOTS, id + ".png") });
test("Imported PCF carries project and warnings through the study", async (t) => {
  const p = await open(t);
  await p.setViewportSize({ width: 1480, height: 960 });
  await p.setInputFiles("#file-upload", "../docs/examples/transfer-header.pcf");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent === "CW-204");
  await p.locator('[data-workspace="analysis"]').click();
  if (process.env.STATION_SHOTS) {
    await p.waitForTimeout(900);
    await shot(p, "55-pcf");
  }
  await p.click("#btn-project-studies");
  assert.equal(await p.isVisible("#project-studies"), false);
  await p.click("#tab-button-issues");
  await p.click("#btn-import-boundaries");
  const modal = p.locator("#import-audit");
  await modal.getByRole("button", { name: "N10", exact: true }).click();
  await p.selectOption("#ed-n-sup", "anchor");
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const original = await save(p);
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-project-studies");
  const d = p.locator("#project-studies");
  await d.locator("[data-run]").click();
  await d.locator("[role=alert]:not(:empty)").waitFor();
  assert.match(await d.locator("[role=alert]").innerText(), /temperature/i);
  const r = await study(p, "lateral", "56-pcf-wind");
  assert.equal(r.project, "CW-204");
  assert.equal(r.source.format, "pcf");
  assert.deepEqual(r.source.records, original.importWarningRecords);
  assert.equal(r.result.cases.filter((c) => c.solved).length, 8);
  await d.locator("[name=windSpeedMS]").fill("42");
  assert.ok(await d.locator("[data-save]").isHidden());
  await d.locator("[data-kind=moving]").click();
  assert.ok(await d.locator("[data-run]").isDisabled());
  await d.locator(".icon-close").click();
  assert.deepEqual((await save(p)).network, original.network);
});
async function study(p, kind, name) {
  const d = p.locator("#project-studies");
  await d.locator("[data-kind=" + kind + "]").click();
  await d.locator("[data-run]").click();
  await d.locator("[data-save]:visible,[role=alert]:not(:empty)").waitFor({ timeout: 45000 });
  assert.equal(await d.locator("[role=alert]").innerText(), "");
  await p.mouse.move(3, 3);
  await shot(d, name);
  const r = JSON.parse(await download(p, () => d.locator("[data-save]").click()));
  const html = await download(p, () => d.locator("[data-print]").click());
  if (kind === "dynamic") {
    const { modal, cases } = r.result;
    assert.deepEqual(modal.targetAxes, ["X", "Y"]);
    const records = [
      modal.modalDiagnostics,
      ...cases.flatMap((c) => [c.modalDiagnostics.coarse, c.modalDiagnostics.fine]),
    ];
    assert.equal(records.length, 5);
    assert.equal(r.result.status, "hold");
    const visible = await d.innerText();
    for (const label of ["Mass", "X · coarse", "X · fine", "Y · coarse", "Y · fine"]) {
      assert.ok(visible.includes(label));
      assert.ok(html.includes("<td>" + label + "</td>"));
    }
    for (const text of [visible, html]) {
      assert.match(text, /90% mass target applies to X and Y.*Z participation.*reference only/);
      assert.doesNotMatch(text, /Diagnostics unavailable/);
      for (const record of records) for (const { code } of record.solver) assert.ok(text.includes(code));
    }
  }
  assert.ok(html.includes(r.networkSha256));
  assert.ok(html.includes("NO DESIGN APPROVAL"));
  assert.ok(!html.includes("<script"));
  if (process.env.STATION_SHOTS) {
    const path = join(process.env.STATION_SHOTS, name);
    writeFileSync(path + ".html", html);
    writeFileSync(path + ".json", JSON.stringify(r, null, 2));
  }
  assert.equal(r.study.kind, kind);
  assert.equal(r.status, "hold");
  assert.equal(r.result.verdict, null);
  assert.match(r.networkSha256, /^[0-9a-f]{64}$/);
  return r;
}
test("Cooling water project uses its own geometry, temperature, anchor and spectrum", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({ width: 1520, height: 1120 });
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("P-101"));
  await p.setInputFiles("#structure-file", "../docs/examples/cooling-water-p101.frame.txt");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "21");
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-project-studies");
  const d = p.locator("#project-studies");
  await d.locator("[data-run]").click();
  await d.locator("[name=cycles]").fill("1");
  assert.equal(await d.locator("[data-save]").isVisible(), false);
  const thermal = await study(p, "thermal", "57-cooling-thermal");
  assert.equal(thermal.result.steps.length, 17);
  await d.locator("[data-kind=moving]").click();
  await d.locator("[name=stepsPerLeg]").fill("16");
  const moving = await study(p, "moving", "58-cooling-seats");
  assert.equal(moving.result.seats.length, 7);
  assert.match(await d.innerText(), /seated · stick/);
  await d.locator("[name=stepsPerLeg]").fill("32");
  const fine = await study(p, "moving", "61-cooling-refined");
  assert.equal(fine.result.changes.length, 0);
  assert.equal(moving.networkSha256, thermal.networkSha256);
  assert.equal(moving.steel.name, "cooling-water-p101.frame.txt");
  const spring = await study(p, "spring", "59-cooling-spring");
  assert.equal(spring.result.options.node, 1);
  const dyn = await study(p, "dynamic", "60-cooling-seismic");
  assert.equal(dyn.result.cases.length, 2);
  await d.locator(".icon-close").click();
  await p.click('[data-workspace="model"]');
  if (process.env.STATION_SHOTS) {
    if (!(await p.isVisible("#structure-fit"))) await p.click("#structure-panel summary");
    await p.click("#structure-fit");
    await p.mouse.move(3, 3);
    await p.waitForTimeout(700);
    await shot(p, "63-portals");
  }
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-project-studies");
  await d.locator("[data-kind=moving]").click();
  await p.locator("#ref-x").evaluate((input) => {
    input.value = "0.15";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await d.locator("[data-run]").click();
  assert.match(await d.locator("[role=alert]").textContent(), /changed/);
});
test("A CII imported from a synthetic station carries its own thermal history and source warnings", async (t) => {
  const { readFileSync } = await import("node:fs");
  const { initSync, execute_command_json } = await import("../src/wasm/piping_wasm.js");
  const { toWasmNetwork } = await import("../src/engine.ts");
  const { normalizeBundle } = await import("../src/types.ts");
  initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
  const net = normalizeBundle(
    JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url))),
  ).network;
  const r = JSON.parse(
    execute_command_json(JSON.stringify({ command: "exportCii", network: toWasmNetwork(net) })),
  );
  assert.equal(r.status, "ok");
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({ width: 1480, height: 1040 });
  await p.setInputFiles("#file-upload", {
    name: "P101-example.cii",
    mimeType: "text/plain",
    buffer: Buffer.from(r.data.cii),
  });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("P101-example"));
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-project-studies");
  const q = await study(p, "thermal", "62-cii");
  assert.equal(q.source.format, "cii");
  assert.ok(q.source.records.length > 0);
  assert.equal(q.condition.temperatureC, 32);
  assert.equal(q.result.steps.length, 33);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const edge = (data, id) => data.network.edges.find(e => e.id === id);
const minPressure = data => Math.min(...data.evaluation.hydraulics.nodes.map(n => n.pressurePa));

async function station(t, id, prepare = () => {}) {
  const p = await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({ width: 1570, height: 990 });
  const data = JSON.parse(readFileSync("../docs/examples/industrial-station.json", "utf8"));
  data.network.name = "Station control";
  prepare(data);
  await p.setInputFiles("#file-upload", {
    name: "station.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent === "Station control");
  await ready(p);
  await p.selectOption("#quick-select", "edge:" + id);
  return p;
}

async function edit(p, id, value) {
  await p.fill("#ed-e-" + id, value);
  await p.press("#ed-e-" + id, "Tab");
  await ready(p);
}

async function shot(p, name) {
  if (!process.env.RUN_EDITOR_SHOTS) return;
  await p.mouse.move(2, 2);
  await p.screenshot({ path: join(process.env.RUN_EDITOR_SHOTS, name + ".png") });
}

function throttle(data) {
  edge(data, 11).kind.control = {
    type: "throttle", opening: 0.3306, flowCoeff: { kv: 119.9 }, characteristic: "linear",
  };
}

test("renaming a throttle preserves the opening, minimum pressure, failing verdict and undo", async t => {
  const p = await station(t, 11, throttle);
  const before = await save(p);
  assert.equal(before.evaluation.designVerdict, "fail");
  assert.ok(minPressure(before) < 0);
  await edit(p, "name", "V-1234");
  const after = await save(p);
  const expected = structuredClone(before.network);
  edge({ network: expected }, 11).name = "V-1234";
  assert.deepEqual(after.network, expected);
  assert.equal(minPressure(after), minPressure(before));
  assert.equal(after.evaluation.designVerdict, "fail");
  assert.equal(Number(await p.inputValue("#ed-e-vopening")), 33.06);
  await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
  await p.locator("#ed-e-vopening").scrollIntoViewIfNeeded();
  await shot(p, "station-fixed");
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, before.network);
});

test("a throttle cannot silently open on invalid input or lose its coefficient", async t => {
  const p = await station(t, 11, throttle);
  const before = await save(p);
  for (const bad of ["", "115", "-2", "1e-999"]) {
    await edit(p, "vopening", bad);
    assert.equal(Number(await p.inputValue("#ed-e-vopening")), 33.06);
  }
  await p.selectOption("#ed-e-vcoeff-unit", "none");
  assert.equal(await p.inputValue("#ed-e-vcoeff-unit"), "kv");
  await edit(p, "vcoeff", "");
  await edit(p, "vfl", "2");
  assert.deepEqual((await save(p)).network, before.network);
  await edit(p, "vopening", "33.1");
  const opened = await save(p);
  assert.equal(edge(opened, 11).kind.control.opening, 0.331);
  assert.ok(minPressure(opened) > 0);
  assert.equal(opened.evaluation.designVerdict, "pass");
  await edit(p, "vopening", "100");
  await p.selectOption("#ed-e-vcoeff-unit", "none");
  await ready(p);
  assert.equal(edge(await save(p), 11).kind.control.flowCoeff, undefined);
  await p.selectOption("#ed-e-vcoeff-unit", "cv");
  await edit(p, "vcoeff", "123.456");
  assert.deepEqual(edge(await save(p), 11).kind.control.flowCoeff, { cv: 123.456 });
});

test("the pump editor restores both original heads after an invalid change", async t => {
  const p = await station(t, 4);
  const before = await save(p);
  for (const [key, bad] of [["dhead", "110"], ["dhead", ""], ["shutoff", "60"]]) {
    await edit(p, key, bad);
    assert.equal(await p.inputValue("#ed-e-shutoff"), "110");
    assert.equal(await p.inputValue("#ed-e-dhead"), "85");
  }
  await p.locator(".toast").filter({ hasText: "Shutoff head must exceed design head" }).last().waitFor();
  await shot(p, "station-head");
  assert.deepEqual((await save(p)).network, before.network);
  await edit(p, "shutoff", "116.25");
  assert.equal(edge(await save(p), 4).kind.curve.shutoffHeadM, 116.25);
});

test("an inline component is size locked both on Line and in the inspector", async t => {
  const p = await station(t, 21);
  const before = await save(p);
  await p.click("#tab-button-line");
  for (const id of ["dn", "sched", "mat"]) assert.ok(await p.isDisabled("#ed-e-" + id));
  for (const [id, value] of [["dn", "100"], ["sch", "80"]]) {
    const cell = p.locator('#line-table [data-edit="' + id + '"][data-edge="21"]');
    assert.ok(await cell.isDisabled());
    await cell.evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
    assert.equal(await cell.inputValue(), id === "dn" ? "150" : "40");
  }
  assert.deepEqual((await save(p)).network, before.network);
});

test("single pipe edits preserve insulation, miter data and the live edge for the hydraulic dialog", async t => {
  const p = await station(t, 1, data => {
    const kind = edge(data, 1).kind;
    kind.insulation_thickness_m = 0.0254;
    kind.insulation_density_kg_m3 = 0;
    data.network.stressData.miterBends = { "1": { joints: 3 } };
  });
  const before = await save(p);
  assert.equal(await p.inputValue("#ed-e-ins"), "25.4");
  assert.equal(await p.inputValue("#ed-e-miter"), "3");
  await edit(p, "name", "RUN-101");
  const expected = structuredClone(before);
  edge(expected, 1).name = "RUN-101";
  assert.deepEqual((await save(p)).network, expected.network);
  await p.click("#btn-ed-hydraulics");
  await p.fill("#ph-edge-t", "67");
  await p.click("#process-hydraulics-save");
  await p.waitForSelector("#process-hydraulics-save", { state: "hidden" });
  await ready(p);
  assert.equal(edge(await save(p), 1).hydraulicData.temperatureC, 67);
  await edit(p, "bend", "");
  await edit(p, "miter", "1.5");
  assert.equal(await p.inputValue("#ed-e-bend"), "0.2525");
  assert.equal(await p.inputValue("#ed-e-miter"), "3");
  await edit(p, "bend", "0");
  assert.ok(await p.isDisabled("#ed-e-miter"));
  await edit(p, "bend", "0.2525");
  assert.equal(await p.inputValue("#ed-e-miter"), "0");
  assert.equal((await save(p)).network.stressData.miterBends?.[1], undefined);
});

test("a catalog key cannot silently select a different grade in the project", async t => {
  const p = await station(t, 1, data => {
    const materials = data.network.materials;
    materials.a106.name = "Project pipe";
    materials.a106GrB = { ...materials.a106, name: "Custom grade" };
    materials["catalog:custom"] = { ...materials.a106, name: "Local material" };
  });
  const select = p.locator("#ed-e-mat");
  assert.ok(await select.locator('option[value^="catalog:"]').count() > 1);
  assert.equal(await select.locator('option[value="catalog:a106GrB"]').count(), 0);
  await select.selectOption("catalog:custom");
  await ready(p);
  assert.equal(edge(await save(p), 1).material, "catalog:custom");
});

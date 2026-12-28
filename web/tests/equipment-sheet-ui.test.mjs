import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const paste = (input, text) => input.evaluate((el, value) => {
  el.focus();
  const data = new DataTransfer();
  data.setData("text/plain", value);
  el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}, text);

async function setup(t, example = "industrial-station") {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1480, height: 920 });
  if (example === "industrial-station") {
    await p.click("#example-summary");
    await p.click("[data-example=industrial-station]");
    await p.locator("#network-title").filter({ hasText: "HX-201" }).waitFor();
  } else {
    await p.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/cooling-water-p101.json", import.meta.url)));
    await p.locator("#network-title").filter({ hasText: "P-101" }).waitFor();
  }
  await ready(p);
  const original = await save(p);
  await p.click("#btn-plant-equipment");
  const register = p.locator("#plant-equipment"), d = p.locator("#equipment-sheet");
  const cell = name => d.getByLabel(name, { exact: true });
  const batch = register.locator("[data-batch]"), stage = d.locator("[data-stage]");
  const apply = register.locator("[data-apply]");
  return { p, original, register, d, cell, batch, stage, apply };
}

test("HX-201 shared geometry can be corrected and committed in one revision without changing reactions", async t => {
  const { p, original, register, d, cell, batch, stage, apply } = await setup(t);
  await batch.click();
  assert.ok(await stage.isDisabled());
  assert.match(await d.locator(".es-geometry").innerText(), /N17.*HW-102.*18\.000/);
  await cell("N17 Length").press("Enter");
  assert.ok(await cell("N46 Length").evaluate(el => el === document.activeElement));
  await p.keyboard.press("Shift+Enter");
  await p.keyboard.press("Tab");
  assert.ok(await cell("N17 Projection").evaluate(el => el === document.activeElement));
  await paste(cell("N17 Length"), "3100\t450\r\n3100\t500\r\n");
  assert.ok(await stage.isDisabled());
  assert.match(await d.locator(".es-changes").innerText(), /50 mm from/);
  assert.ok(await apply.isDisabled());
  if (process.env.EQUIPMENT_SHOTS) await d.screenshot({ path: process.env.EQUIPMENT_SHOTS + "/invalid.png" });
  await cell("N46 Projection").fill("450");
  assert.ok(await stage.isEnabled());
  assert.match(await d.locator(".es-changes").innerText(), /Length 3200 → 3100 mm/);
  await paste(cell("N17 Tag"), "broken\tIN\nragged");
  assert.equal(await cell("N17 Tag").inputValue(), "HX-201");
  assert.equal(await cell("N46 Projection").inputValue(), "450");
  assert.ok(await stage.isDisabled());
  assert.match(await d.getByRole("status").innerText(), /Nothing pasted/);
  await d.locator("[data-dismiss]").click();
  await d.locator("[data-undo]").click();
  assert.ok(await stage.isDisabled());
  await d.locator("[data-redo]").click();
  assert.ok(await stage.isEnabled());
  if (process.env.EQUIPMENT_SHOTS) await d.screenshot({ path: process.env.EQUIPMENT_SHOTS + "/valid.png" });
  await stage.click();
  await d.waitFor({ state: "detached" });
  assert.ok(await apply.isEnabled());
  assert.ok(await register.locator("[data-export]").isDisabled());
  assert.ok(await register.locator("[data-loads]").isDisabled());
  await apply.click();
  await ready(p);
  const edited = await save(p);
  const expected = original.network.plantEquipment.map(row => ({ ...row, lengthM: 3.1, projectionM: 0.45 }));
  assert.deepEqual(edited.network.plantEquipment, expected);
  assert.deepEqual(edited.evaluation.hydraulics.edges, original.evaluation.hydraulics.edges);
  assert.deepEqual(edited.evaluation.stress.reactions, original.evaluation.stress.reactions);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, original.network);
  await p.click("#btn-redo");
  await ready(p);
  assert.deepEqual((await save(p)).network, edited.network);
});

test("nozzle ID changes require explicit limit review, Escape and close discard both drafts", async t => {
  const { p, original, register, d, cell, batch, stage, apply } = await setup(t);
  await register.getByRole("button", { name: "Edit", exact: true }).first().click();
  assert.ok(await batch.isDisabled());
  await register.locator("[data-cancel]").click();
  await batch.click();
  await paste(cell("N17 Nozzle"), "IN-A\nin-a");
  assert.ok(await stage.isDisabled());
  assert.match(await d.locator(".es-changes").innerText(), /Duplicate nozzle/);
  await cell("N46 Nozzle").fill("OUT-B");
  assert.ok(await stage.isDisabled());
  await d.locator("[data-confirm]").check();
  assert.ok(await stage.isEnabled());
  await cell("N46 FX").fill("0");
  assert.ok(await stage.isDisabled());
  assert.equal(await d.locator("[data-confirm]").isChecked(), false);
  await d.locator("[data-clear]").click();
  assert.equal(await cell("N46 Source").inputValue(), "");
  assert.equal(await cell("N46 MY").inputValue(), "");
  assert.equal(await cell("N17 MY").inputValue(), "5");
  await p.keyboard.press("Escape");
  await d.waitFor({ state: "detached" });
  assert.ok(await apply.isDisabled());
  await batch.click();
  assert.equal(await cell("N46 MY").inputValue(), "5");
  await paste(cell("N17 Tag"), "HX-202\nHX-202");
  await d.locator("[data-confirm]").check();
  await stage.click();
  assert.ok(await apply.isEnabled());
  await register.locator("[data-close]").click();
  assert.deepEqual((await save(p)).network, original.network);
});

test("register two new nozzles by TSV at free P-101 terminals and reject all overflow", async t => {
  const { p, cell, d, batch, stage, apply } = await setup(t, "cooling-water-p101");
  await p.setViewportSize({ width: 1024, height: 730 });
  await batch.click();
  const first = cell("N1 Tag");
  const text = "V-101\tOUT\tvessel\t1400\t1400\t350\nHX-201\tIN\texchanger\t900\t3200\t350";
  await paste(cell("N18 Tag"), text);
  assert.equal(await cell("N18 Tag").inputValue(), "");
  assert.ok(await stage.isDisabled());
  await paste(first, text);
  assert.ok(await stage.isEnabled());
  await cell("N18 MZ").fill("12");
  assert.ok(await stage.isDisabled());
  await cell("N18 Source").fill("Demo only · Rev 2");
  assert.ok(await stage.isEnabled());
  if (process.env.EQUIPMENT_SHOTS) await d.screenshot({ path: process.env.EQUIPMENT_SHOTS + "/free.png" });
  await stage.click();
  await apply.click();
  await ready(p);
  const items = (await save(p)).network.plantEquipment;
  assert.deepEqual(items.map(r => [r.nodeId, r.dn, r.tag, r.nozzle]), [[1, 150, "V-101", "OUT"], [18, 150, "HX-201", "IN"]]);
  assert.deepEqual(items[1].limits, { source: "Demo only · Rev 2", mz: 12 });
});

test("a worksheet cannot stage against a changed project, and keeps its edits for inspection", async t => {
  const { p, batch, d, cell, stage, apply } = await setup(t, "cooling-water-p101");
  await batch.click();
  const tag = cell("N1 Tag");
  await paste(tag, "V-101\tOUT\tvessel\t1400\t1400\t350");
  await tag.fill("V-102");
  await tag.press("Control+z");
  assert.equal(await tag.inputValue(), "V-101");
  await tag.fill("V-103");
  await tag.press("Control+z");
  assert.equal(await tag.inputValue(), "V-101");
  await tag.press("Control+Shift+z");
  assert.equal(await tag.inputValue(), "V-103");
  await p.locator("#op-temp").evaluate(field => {
    field.value = "95";
    field.dispatchEvent(new Event("input"));
  });
  await stage.click();
  assert.ok(await stage.isDisabled());
  assert.match(await d.getByRole("status").innerText(), /Model changed/);
  assert.equal(await tag.inputValue(), "V-103");
  await d.locator("[data-cancel]").click();
  assert.ok(await apply.isDisabled());
  assert.ok(await batch.isDisabled());
});

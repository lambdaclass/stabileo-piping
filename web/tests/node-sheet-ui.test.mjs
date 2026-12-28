import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { open, save } from "./workbench.mjs";

const ready = page => page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const paste = (cell, text) => cell.evaluate((el, text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }));
}, text);
const shot = async (page, name) => {
  if (!process.env.NODE_SHEET_SHOTS) return;
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(process.env.NODE_SHEET_SHOTS, name + ".png") });
};

async function worksheet(t) {
  const page = await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({ width: 1550, height: 990 });
  const original = (await save(page)).network;
  await page.locator("#toast-stack .toast").filter({ hasText: "Model saved" }).first().click();
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const sheet = page.locator("#node-sheet");
  const cell = name => sheet.getByLabel(name, { exact: true });
  const button = name => sheet.getByRole("button", { name, exact: true });
  return { page, sheet, original, cell, button, apply: button("Apply & solve"), filter: cell("Filter nodes") };
}

test("node worksheet checks hidden rows and applies a filtered range as one solved history entry", async t => {
  const { page, sheet, original, cell, button, apply, filter } = await worksheet(t);
  await filter.fill("RACK");
  await paste(cell("N12 Support"), "Guide\t6.5\t0.22\r\nRest\t\t-0.2\r\n");
  assert.ok(await apply.isDisabled());
  assert.match(await sheet.locator("strong").innerText(), /N13.*Friction/);
  await shot(page, "node-sheet-errors");
  await filter.fill("N12");
  assert.ok(await apply.isDisabled());
  await sheet.locator(".node-changes button[data-invalid=true]").click();
  const bad = cell("N13 Friction μ");
  assert.ok(await bad.evaluate(el => el === document.activeElement));
  await bad.fill("0.2");
  await cell("N13 Support").fill("Free");
  await cell("N12 Tag").fill("RACK_GUIDE");
  await cell("N12 Tag").press("Tab");
  assert.ok(await cell("N12 X · m").evaluate(el => el === document.activeElement));
  await cell("N12 X · m").fill("11.7");
  await cell("N12 X · m").press("Enter");
  assert.ok(await cell("N13 X · m").evaluate(el => el === document.activeElement));
  await filter.fill("Rest");
  await cell("N3 Friction μ").fill("0.18");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  assert.equal(await sheet.locator("input[data-selected]").count(), 3);
  await button("Fill range").click();
  assert.equal(await cell("N6 Friction μ").inputValue(), "0.18");
  await button("Undo edit").click();
  assert.equal(await cell("N6 Friction μ").inputValue(), "0.3");
  await cell("N3 Friction μ").click();
  await cell("N6 Friction μ").click({ modifiers: ["Shift"] });
  await button("Fill range").click();
  await filter.fill("");
  assert.match(await sheet.locator("summary").innerText(), /4 nodes.*No cell errors/);
  await shot(page, "node-sheet-preview");
  await apply.click();
  await sheet.waitFor({ state: "detached" });
  await ready(page);
  const expected = structuredClone(original);
  for (const node of expected.nodes) {
    if ([3, 4, 6].includes(node.id)) node.support.friction = 0.18;
    if (node.id === 12) {
      node.name = "RACK_GUIDE";
      node.position[0] = 11.7;
      node.support.clearance_m = 0.0065;
      node.support.friction = 0.22;
    }
  }
  assert.deepEqual((await save(page)).network, expected);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network, original);
  await page.click("#btn-redo");
  await ready(page);
  assert.deepEqual((await save(page)).network, expected);
  await page.click("#btn-history");
  const log = page.locator("#edit-history");
  await log.waitFor();
  assert.equal(await log.locator("tbody tr").count(), 4);
  assert.match(await log.innerText(), /Edit 4 items/);
});

test("a rejected solve leaves the worksheet open, and Cancel leaves the model and undo stack intact", async t => {
  const { page, sheet, original, cell, button, apply } = await worksheet(t);
  await cell("N1 Support").fill("Free");
  await button("Fill column down").click();
  await apply.click();
  await sheet.locator("strong[data-error=true]").waitFor();
  assert.ok(await apply.isDisabled());
  assert.match(await sheet.locator("strong").innerText(), /no support or anchor/);
  assert.equal(await cell("N17 Support").inputValue(), "Free");
  await shot(page, "node-sheet-rejected");
  await button("Undo edit").click();
  assert.equal(await cell("N17 Support").inputValue(), "Anchor");
  await button("Cancel").click();
  assert.ok(await page.isDisabled("#btn-undo"));
  assert.deepEqual((await save(page)).network, original);
});

test("a preset spring keeps its cold load and rejects a pasted type conversion", async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1460, height: 930 });
  await page.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Thermal movement"));
  await ready(page);
  const expected = (await save(page)).network;
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const sheet = page.locator("#node-sheet");
  const type = sheet.getByLabel("N3 Support", { exact: true });
  assert.ok(await type.evaluate(el => el.readOnly));
  await paste(sheet.getByLabel("N2 Support", { exact: true }), "Guide\nFree");
  assert.match(await sheet.locator("strong").innerText(), /N3.*Cold load.*locked/);
  assert.ok(await sheet.getByText("Apply & solve").isDisabled());
  await sheet.getByText("Undo edit").click();
  await sheet.getByLabel("N3 Spring · kN/m").fill("92");
  await sheet.getByText("Apply & solve").click();
  await sheet.waitFor({ state: "detached" });
  await ready(page);
  const spring = expected.nodes.find(n => n.id === 3).support;
  assert.equal(spring.cold_load_kn, 0.7);
  spring.rate_kn_m = 92;
  assert.deepEqual((await save(page)).network, expected);
});

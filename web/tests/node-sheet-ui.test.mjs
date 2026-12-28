import { readFileSync } from "node:fs";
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

async function rackWorksheet(t) {
  const page = await open(t);
  await page.setViewportSize({ width: 1460, height: 930 });
  await page.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.includes("Thermal movement"));
  await ready(page);
  const expected = (await save(page)).network;
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const sheet = page.locator("#node-sheet");
  return {page,sheet,expected};
}

test("a preset spring keeps its cold load and rejects a pasted type conversion", async t => {
  const {page,sheet,expected} = await rackWorksheet(t);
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

test("filtered paste undo restores both tags without shortening an earlier guide gap", async t => {
  const { page, sheet, original, cell, button, apply, filter } = await worksheet(t);
  await filter.fill("RACK");
  const gap = cell("N12 Gap · mm"), a = cell("N12 Tag"), b = cell("N13 Tag");
  const tags = async () => [await a.inputValue(), await b.inputValue()];
  const prior = await tags();
  await gap.focus();
  await page.keyboard.type("65");
  await a.focus();
  await paste(a, "ROW_A\nROW_B");
  await filter.focus();
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await gap.inputValue(), "65");
  assert.deepEqual(await tags(), ["ROW_A", "ROW_B"]);
  await b.focus();
  await page.keyboard.press("Meta+z");
  assert.deepEqual(await tags(), prior);
  assert.equal(await gap.inputValue(), "65");
  await page.keyboard.press("Control+Shift+z");
  assert.deepEqual(await tags(), ["ROW_A", "ROW_B"]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  assert.ok(await apply.isDisabled());
  await page.keyboard.press("Control+y");
  assert.equal(await gap.inputValue(), "65");
  await button("Redo edit").click();
  await button("Undo edit").click();
  assert.deepEqual(await tags(), prior);
  await gap.focus();
  await page.keyboard.type("70");
  assert.ok(await button("Redo edit").isDisabled());
  await page.keyboard.press("Control+z");
  assert.equal(await gap.inputValue(), "65");
  await shot(page, "gap-undo");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  const project = await save(page), edited = project.network;
  const expected = structuredClone(original);
  expected.nodes.find(n => n.id === 12).support.clearance_m = 0.065;
  assert.deepEqual(edited, expected);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network, original);
  await page.setInputFiles("#file-upload", {name:"gap.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify(project))});
  await page.waitForFunction(() => document.querySelector("#btn-redo").disabled);
  await ready(page);
  assert.deepEqual((await save(page)).network, edited);
});

test("undo after a paste across pages preserves every hidden cell and the earlier gap", async t => {
  const page = await open(t);
  page.setDefaultTimeout(20000);
  const { network: net } = JSON.parse(readFileSync(new URL("../../docs/examples/blocked-corridor.json", import.meta.url)));
  const count = 132;
  net.name = "Long worksheet";
  net.obstacles = [];
  net.edges = Array.from({ length:count-1 }, (_,i) => ({ ...net.edges[0], id:i+1, from:i+1, to:i+2 }));
  net.nodes = Array.from({ length:count }, (_,i) => ({
    id:i+1, position:[i,0,3], name:(i%2 ? "BATCH_" : "keep_")+(i+1),
    hydraulic:i===0 ? net.nodes[0].hydraulic : {kind:"junction",demand_m3_s:i===count-1 ? .003 : 0},
    support:i===1 ? {kind:"guide",clearance_m:.003,friction:0} : i===count-1 || i%8===0 ? {kind:"anchor"} : {kind:"free"}
  }));
  await page.setInputFiles("#file-upload",{name:"demo.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:net}))});
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("Long worksheet"));
  await ready(page);
  const original = (await save(page)).network;
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const sheet = page.locator("#node-sheet"), cell = name => sheet.getByLabel(name,{exact:true});
  await cell("Filter nodes").fill("batch");
  await cell("N2 Gap · mm").focus();
  await page.keyboard.type("65");
  await cell("N2 Tag").focus();
  await paste(cell("N2 Tag"),Array.from({length:66},(_,i)=>"B"+i).join("\n"));
  assert.equal(await cell("N132 Tag").inputValue(), "B65");
  await page.keyboard.press("Meta+z");
  assert.equal(await cell("N132 Tag").inputValue(), "BATCH_132");
  await sheet.getByRole("button",{name:"Apply & solve"}).click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  original.nodes[1].support.clearance_m = 0.065;
  assert.deepEqual((await save(page)).network, original);
});

for (const rate of [80,92]) test("correct a blocked type without undo and keep " + rate + " kN/m", async t => {
  const {page,sheet,expected:original} = await rackWorksheet(t);
  const at = sheet.getByLabel("N2 Support", {exact:true});
  const spring = sheet.getByLabel("N3 Spring · kN/m");
  const apply = sheet.getByText("Apply & solve");
  if (rate === 92) await spring.fill("92");
  await at.click();
  await paste(at,"Guide\nFree");
  assert.ok(await apply.isDisabled());
  assert.match(await sheet.locator("strong").innerText(), /N3.*Cold load.*locked/);
  assert.equal(await spring.inputValue(), String(rate));
  if (rate === 92) await shot(page,"spring-rejected");
  await at.click();
  await paste(at,"Guide\nSpring");
  assert.equal(await spring.inputValue(), String(rate));
  assert.ok(await apply.isEnabled());
  const preview = sheet.locator(".node-changes");
  assert.equal(await preview.locator("button").count(),rate === 80 ? 1 : 2);
  assert.match(await preview.innerText(), /Line stop.*Guide/);
  if (rate === 92) assert.match(await preview.innerText(), /80.*92/);
  await page.keyboard.press("ControlOrMeta+z");
  assert.ok(await apply.isDisabled());
  assert.equal(await spring.inputValue(),String(rate));
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.ok(await apply.isEnabled());
  if (rate === 92) await shot(page,"spring-corrected");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  const expected = structuredClone(original);
  expected.nodes.find(n => n.id === 2).support.kind = "guide";
  expected.nodes.find(n => n.id === 3).support.rate_kn_m = rate;
  assert.equal(expected.nodes.find(n => n.id === 3).support.cold_load_kn,0.7);
  const solved = await save(page);
  assert.ok(solved.evaluation);
  assert.deepEqual(solved.network,expected);
  await page.reload();
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network,original);
  await page.click("#btn-redo");
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
});

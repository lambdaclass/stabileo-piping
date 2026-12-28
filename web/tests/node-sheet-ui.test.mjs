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

async function longWorksheet(t, prepare) {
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
  prepare?.(net);
  await page.setInputFiles("#file-upload",{name:"demo.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:net}))});
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("Long worksheet"));
  await ready(page);
  const original = (await save(page)).network;
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const sheet = page.locator("#node-sheet"), cell = name => sheet.getByLabel(name,{exact:true});
  return { page, original, sheet, cell };
}

test("pasting across pages shows the active cell and resets both preview and grid scrolling", async t => {
  const { page, original, sheet, cell } = await longWorksheet(t);
  await page.setViewportSize({ width: 1440, height: 960 });
  const grid = sheet.locator(".sheet-scroll"), preview = sheet.locator(".node-changes");
  const top = list => list.evaluate(el => el.scrollTop);
  const first = async () => {
    assert.equal(await top(preview), 0);
    assert.match(await preview.locator("button").first().textContent(), /^N2(?=Tag)/);
  };
  const tag = cell("N119 Tag");
  await cell("N2 Tag").focus();
  await paste(cell("N2 Tag"), Array.from({length:118}, (_,i) => "PS-" + (102+i)).join("\n"));
  assert.match(await sheet.locator(".sheet-selection").innerText(), /N2 → N119.*118 × 1/);
  assert.ok(await top(grid) > 0);
  assert.ok(await tag.evaluate(el => {
    const box = el.closest(".sheet-scroll").getBoundingClientRect(), cell = el.getBoundingClientRect();
    return document.activeElement === el && cell.top >= box.top && cell.bottom <= box.bottom;
  }));
  await first();
  await shot(page, "batch-layout");
  await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await top(preview) > 0);
  await sheet.locator('[data-action="more"]').click();
  assert.equal(await top(preview), 0);
  assert.match(await preview.locator("button").first().textContent(), /^N42(?=Tag)/);
  await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await top(preview) > 0);
  await tag.fill("PS-219A");
  await first();
  await page.keyboard.press("Control+z");
  assert.equal(await tag.inputValue(), "PS-219");
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await tag.inputValue(), "PS-219A");
  assert.ok(await tag.evaluate(el => document.activeElement === el));
  await sheet.locator('[data-action="prev"]').click();
  assert.equal(await top(grid), 0);
  assert.equal(await cell("N2 Tag").inputValue(), "PS-102");
  await sheet.locator('[data-action="cancel"]').click();
  assert.deepEqual((await save(page)).network, original);
});

test("undo after a paste across pages preserves every hidden cell and the earlier gap", async t => {
  const { page, original, sheet, cell } = await longWorksheet(t);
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

test("correcting a line stop typo keeps the pasted gap and friction empty until reviewed", async t => {
  const {page,sheet,expected} = await rackWorksheet(t);
  const cell = label => sheet.getByLabel("N2 " + label,{exact:true});
  const type = cell("Support"), gap = cell("Gap · mm"), friction = cell("Friction μ");
  const apply = sheet.getByText("Apply & solve");
  await paste(type,"Lin stop\t\t");
  await type.click();
  await type.pressSequentially("Line stop");
  for (const input of [gap,friction]) {
    assert.equal(await input.inputValue(),"");
    assert.equal(await input.getAttribute("aria-invalid"),"true");
  }
  assert.ok(await apply.isDisabled());
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await type.inputValue(),"Lin stop");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.equal(await type.inputValue(),"Line stop");
  await shot(page,"blank-parameters");
  await gap.fill("1.5");
  assert.ok(await apply.isDisabled());
  await friction.fill("0");
  assert.ok(await apply.isEnabled());
  await shot(page,"explicit-parameters");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  const after = structuredClone(expected);
  after.nodes.find(n=>n.id===2).support.clearance_m = .0015;
  assert.deepEqual((await save(page)).network,after);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
});

const storedDraft = page => page.evaluate(() =>
  Object.keys(sessionStorage).filter(k => k.startsWith("stabileo-piping.node-draft.")));

async function reopenSheet(page) {
  await page.reload();
  await ready(page);
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
}

test("reload the unapplied draft, recheck blanks, undo recovery and apply one revision", async t => {
  const {page,sheet,expected} = await rackWorksheet(t);
  const cell = name => sheet.getByLabel(name,{exact:true});
  await cell("N3 Spring · kN/m").fill("92");
  await paste(cell("N2 Support"),"Lin stop\t\t");
  await page.reload();
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
  assert.equal((await storedDraft(page)).length,1);
  await page.getByRole("button",{name:"Open worksheet",exact:true}).click();
  const review = sheet.getByText("Review draft",{exact:true});
  assert.ok(await review.isVisible());
  assert.ok(await sheet.locator(".sheet-scroll").evaluate(el=>el.inert));
  const apply = sheet.getByText("Apply & solve");
  assert.ok(await apply.isDisabled());
  await shot(page,"draft-offer");
  await review.click();
  const spring = cell("N3 Spring · kN/m");
  assert.equal(await spring.inputValue(),"92");
  assert.equal(await cell("N2 Support").inputValue(),"Lin stop");
  await sheet.getByText("Undo edit").click();
  assert.equal(await spring.inputValue(),"80");
  assert.deepEqual(await storedDraft(page),[]);
  await sheet.getByText("Redo edit").click();
  await cell("N2 Support").fill("Line stop");
  assert.equal(await cell("N2 Gap · mm").inputValue(),"");
  assert.ok(await apply.isDisabled());
  await cell("N2 Gap · mm").fill("1");
  await cell("N2 Friction μ").fill("0");
  await shot(page,"draft-reviewed");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  const after = structuredClone(expected);
  after.nodes.find(n=>n.id===3).support.rate_kn_m = 92;
  assert.deepEqual((await save(page)).network,after);
  assert.deepEqual(await storedDraft(page),[]);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
  await reopenSheet(page);
  assert.equal(await review.count(),1);
  assert.ok(await review.isHidden());
  assert.equal(await spring.inputValue(),"80");
});

test("reload recovery never auto-applies and discard or explicit cancellation clears only the draft", async t=>{
  const {page,cell,sheet,original,button} = await worksheet(t);
  await cell("N1 Tag").fill("Temporary tag");
  await reopenSheet(page);
  await button("Later").click();
  await sheet.waitFor({state:"detached"});
  assert.equal((await storedDraft(page)).length,1);
  await page.click("#btn-node-sheet");
  await button("Discard draft").click();
  assert.deepEqual(await storedDraft(page),[]);
  assert.equal(await cell("N1 Tag").inputValue(),original.nodes[0].name);
  await cell("N1 Tag").fill("Kept through navigation");
  await reopenSheet(page);
  await button("Review draft").click();
  assert.equal(await cell("N1 Tag").inputValue(),"Kept through navigation");
  await page.keyboard.press("Escape");
  await sheet.waitFor({state:"detached"});
  assert.deepEqual(await storedDraft(page),[]);
  assert.deepEqual((await save(page)).network,original);
  assert.ok(await page.isDisabled("#btn-undo"));
});

test("a storage failure leaves the worksheet usable and shows the loss of reload recovery", async t=>{
  const {page,cell,sheet,apply,button} = await worksheet(t);
  await cell("N1 Tag").fill("Draft A");
  await sheet.getByText(/Draft saved for reload/).waitFor();
  await page.evaluate(()=>{
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if(this===sessionStorage) throw new DOMException("Quota","QuotaExceededError");
      return write.call(this,k,v);
    };
  });
  await cell("N2 Tag").focus(); // End the first typing group.
  await cell("N1 Tag").fill("Draft B");
  await sheet.getByText(/Draft recovery unavailable/).waitFor();
  assert.deepEqual(await storedDraft(page),[]);
  assert.ok(await apply.isEnabled());
  await button("Undo edit").click();
  assert.equal(await cell("N1 Tag").inputValue(),"Draft A");
  await button("Cancel").click();
});

test("extend a filtered selection from the focused support after undo and redo", async t => {
  const {page, sheet, cell, apply, filter, original} = await worksheet(t);
  await filter.fill("Rest");
  const first = cell("N3 Friction μ");
  const selected = () => sheet.locator("input[data-selected]").evaluateAll(fields =>
    fields.map(field => field.getAttribute("aria-label")));
  await first.focus();
  await page.keyboard.type("0.16");
  for (const key of ["Control+z", "Control+Shift+z"]) {
    await page.keyboard.press(key);
    assert.ok(await first.evaluate(el => el === document.activeElement));
    assert.deepEqual(await selected(), ["N3 Friction μ"]);
    await page.keyboard.press("Shift+ArrowDown");
    assert.deepEqual(await selected(), ["N3 Friction μ", "N4 Friction μ"]);
    await first.focus();
  }
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Shift+ArrowDown");
  await paste(sheet.locator("tbody input:focus"), "0.19\n0.18");
  await shot(page, "undo-selection");
  await apply.click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  const expected = structuredClone(original);
  expected.nodes.find(n => n.id === 3).support.friction = 0.19;
  expected.nodes.find(n => n.id === 4).support.friction = 0.18;
  assert.deepEqual((await save(page)).network, expected);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network, original);
});

test("guide to line stop across filtered pages shows the gap direction and preserves stored metres", async t => {
  const ids = [118,120,122,124,126,128,130];
  const {page,original,sheet,cell} = await longWorksheet(t, net => {
    for (const id of ids) net.nodes[id-1].support = {
      kind:"guide", clearance_m:0.0012345678901234567 + (id-118)*0.0001, friction:0,
    };
  });
  await page.setViewportSize({width:1480,height:990});
  const expected = structuredClone(original);
  for (const id of ids) expected.nodes[id-1].support.kind = "lineStop";
  const gap = original.nodes[117].support.clearance_m;
  assert.notEqual(gap, Number((gap*1000).toPrecision(14))/1000);
  await cell("Filter nodes").fill("batch");
  const source = cell("N118 Support");
  await source.focus();
  await paste(source, "Line stop");
  await source.focus();
  for (let i=1; i<ids.length; i++) await page.keyboard.press("Shift+ArrowDown");
  await sheet.getByRole("button",{name:"Fill range"}).click();
  const rows = sheet.locator(".node-changes button");
  assert.equal(await rows.count(),ids.length);
  for (const id of ids) {
    const row = rows.filter({hasText:"N"+id});
    assert.match(await row.innerText(), /lateral → axial/);
    assert.ok((await row.innerText()).includes(String(+(original.nodes[id-1].support.clearance_m*1000).toPrecision(14))+" mm"));
  }
  await shot(page,"gap-direction");
  await sheet.getByRole("button",{name:"Apply & solve"}).click();
  await sheet.waitFor({state:"detached"});
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
  await page.click("#btn-undo");
  await ready(page);
  assert.deepEqual((await save(page)).network,original);
  await page.click("#btn-redo");
  await ready(page);
  assert.deepEqual((await save(page)).network,expected);
});

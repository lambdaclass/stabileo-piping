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
  const menu = async inputType => assert.equal(await tag.evaluate((el, inputType) =>
    el.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true })), inputType), false);
  await menu("historyUndo");
  assert.equal(await tag.inputValue(), "V-101");
  await menu("historyRedo");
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

test("a compressor with two end nozzles is an atomic drawing change, independent of exchanger limits", async t => {
  const {p, original, register, d, cell, batch, stage, apply}=await setup(t);
  const edit=()=>register.getByRole("button",{name:"Edit",exact:true}).first().click();
  const shot=async name=>{
    if(!process.env.COMPRESSOR_SHOTS) return;
    await p.waitForSelector("#toast-stack .toast",{state:"detached"});
    await p.waitForTimeout(600);
    await p.screenshot({path:process.env.COMPRESSOR_SHOTS+"/"+name+".png"});
  };
  await batch.click();
  await paste(cell("N17 Tag"),"K-201\tIN\tcompressor\t1200\t3800\t400\nK-201\tOUT\tcompressor\t1200\t3800\t400");
  assert.ok(await stage.isDisabled());
  await paste(cell("N17 Axis"),"0\t0\taxial-\n0\t0\taxial-");
  assert.match(await d.locator(".es-changes").innerText(),/does not match/);
  await cell("N46 Direction").fill("axial+");
  assert.ok(await d.locator("[data-confirm]").isVisible());
  assert.ok(await stage.isDisabled());
  for (const id of [17,46]) {
    await cell("N"+id+" Source").click();
    await d.locator("[data-clear]").click();
    assert.equal(await cell("N"+id+" Axis").inputValue(),"0");
  }
  assert.ok(await stage.isEnabled());
  await stage.click();
  await apply.click();
  await ready(p);
  const saved=await save(p);
  const expected=original.network.plantEquipment.map(({limits,...row},i)=>({
    ...row,kind:"compressor",tag:"K-201",lengthM:3.8,
    compressor:{axisDeg:0,stationM:0,direction:i?"axial+":"axial-"},
  }));
  assert.deepEqual(saved.network,{...original.network,plantEquipment:expected});
  assert.deepEqual(saved.evaluation.stress.reactions,original.evaluation.stress.reactions);
  assert.deepEqual(saved.evaluation.hydraulics.edges,original.evaluation.hydraulics.edges);
  await p.selectOption("#quick-select","node:17");
  await p.click("#btn-zoom-selection");
  await p.selectOption("#quick-select","");
  await shot("casing");
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,original.network);
  await p.click("#btn-redo");
  await ready(p);
  assert.deepEqual((await save(p)).network,saved.network);
  await p.setInputFiles("#file-upload",{
    name:"station-compressor.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(saved)),
  });
  await p.waitForSelector("#btn-undo:disabled",{state:"attached"});
  await ready(p);
  assert.deepEqual((await save(p)).network.plantEquipment,expected);
  await p.click("#btn-plant-equipment");
  const [file]=await Promise.all([p.waitForEvent("download"),register.locator("[data-export]").click()]);
  const stream=await file.createReadStream();
  let csv="";
  for await (const chunk of stream) csv+=chunk;
  assert.match(csv,/Compressor axis/);
  assert.match(csv,/20.3,5,7/);
  assert.ok(csv.includes('"axial-"') && csv.includes('"axial+"'));
  await edit();
  const f=name=>register.locator('[name="'+name+'"]');
  assert.equal(await f("kind").inputValue(),"compressor");
  await shot("nozzles");
  await register.locator("button[type=submit]").click();
  assert.ok(await apply.isDisabled());
  await edit();
  await f("axis").fill("60");
  assert.ok(await register.locator("button[type=submit]").isDisabled());
  await register.locator("[data-axis]").click();
  assert.equal(await f("axis").inputValue(),"0");
  await f("kind").selectOption("exchanger");
  await f("length").fill("3200");
  await register.locator("button[type=submit]").click();
  await apply.click();
  await ready(p);
  const converted=(await save(p)).network.plantEquipment;
  assert.ok(converted.every(row=>row.kind==="exchanger" && !row.compressor && !row.limits));
});

test("individual compressor entries keep the pipe face and clear limits on reorientation", async t=>{
  const {p,register,apply}=await setup(t,"cooling-water-p101");
  const f=name=>register.locator('[name="'+name+'"]');
  await f("terminal").selectOption("18");
  await f("kind").selectOption("compressor");
  await f("tag").fill("K-102");
  await f("direction").selectOption("axial-");
  await f("station").fill("0");
  await register.locator("[data-axis]").click();
  await register.locator("details summary").click();
  await f("limit-source").fill("Demo 1");
  await f("limit-fx").fill("10");
  await register.locator("button[type=submit]").click();
  await apply.click();
  await ready(p);
  const saved=await save(p);
  assert.equal(saved.network.plantEquipment[0].limits.fx,10);
  await p.click("#btn-plant-equipment");
  await register.getByRole("button",{name:"Edit",exact:true}).click();
  assert.equal(await f("direction").inputValue(),"axial-");
  await f("direction").selectOption("axial+");
  assert.equal(await f("limit-source").inputValue(),"");
  assert.equal(await f("limit-fx").inputValue(),"");
  await register.locator("[data-axis]").click();
  assert.equal(await f("axis").inputValue(),"180");
  await register.locator("button[type=submit]").click();
  await apply.click();
  await ready(p);
  assert.equal((await save(p)).network.plantEquipment[0].limits,undefined);
});

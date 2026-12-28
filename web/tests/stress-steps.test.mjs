import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

async function setup(t) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1440,height:920});
  const steps = p.locator("#stress-steps");
  assert.ok(await steps.isHidden());
  await p.click("#pipe-stress");
  const d = p.locator("#stress-guide");
  const link = name => d.getByRole("button",{name,exact:true});
  async function show() {
    await steps.click();
    await d.waitFor();
  }
  async function shot(name) {
    if (!process.env.STEPS_SHOTS) return;
    await p.mouse.move(0,0);
    await d.screenshot({path:process.env.STEPS_SHOTS+"/"+name+".png"});
  }
  return {p,d,show,link,shot};
}

test("Review steps navigate inputs, retain the design verdict and leave the active model untouched",async t=>{
  const {p,d,show,link,shot} = await setup(t);
  const before = await save(p);
  await show();
  assert.match(await d.locator("#steps-status").innerText(),/fail/i);
  await shot("steps");
  await link("New").click();
  await p.waitForSelector("#new-model-dialog[open]");
  await p.click("#nm-cancel");
  for (const [action,id] of [["Elements","line-table"],["Nodes","points-table"],["Restraints","supports-table"],
    ["Conditions","cases-table"],["Load cases","load-cases-table"],["Check","model-check-results"],["Issues","tab-issues"],["Import review","import-audit"]]) {
    await show();
    await link(action).click();
    await p.waitForSelector("#"+id+":visible");
    assert.equal(await p.getAttribute("#pipe-stress","aria-pressed"),"true");
    if (id === "import-audit") await p.keyboard.press("Escape");
  }
  const after = await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
  await p.click("[data-workspace=model]");
  assert.ok(await p.isHidden("#stress-steps"));
});

test("Review steps keep installed and held loads separate and withhold absent outputs", async t => {
  const {p,d,show,link,shot} = await setup(t);
  await show();
  const [chooser] = await Promise.all([p.waitForEvent("filechooser"),link("Open").click()]);
  await chooser.setFiles("../docs/examples/rack-restraints.json");
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.click("#pipe-stress");
  const original = await p.inputValue("#case-select");
  await show();
  const pick = key => d.locator("#steps-case").selectOption(key);
  await pick("ope:HOT");
  assert.ok(await link("Stresses").isDisabled());
  await pick("exp:HOT");
  assert.ok(await link("Reactions").isDisabled());
  assert.match(await d.locator("#steps-reasons").innerText(),/EXP/);
  await p.keyboard.press("Escape");
  assert.equal(await p.inputValue("#case-select"),original);
  for (const [key,force] of [["sus:HOT","0.80"],["susHeld:HOT","0.97"]]) {
    await show();
    await pick(key);
    if (key === "susHeld:HOT") {
      assert.ok(await link("Stresses").isDisabled());
      assert.match(await d.locator("#steps-reasons").innerText(),/L2/);
      await shot("held");
    }
    await link("Reactions").press("Enter");
    assert.equal(await p.inputValue("#case-select"),key);
    const report = p.locator("#report-body .report-block");
    assert.equal(await report.count(),1);
    assert.equal(await report.locator("th").nth(4).innerText(),"FZ (kN)");
    const support = report.locator("tbody tr").filter({hasText:"Corner hanger"});
    assert.equal(await support.locator("td").nth(4).innerText(),force);
  }
  await show();
  await pick("exp:HOT");
  await link("Displacements").click();
  assert.equal(await p.inputValue("#report-select"),"displacements");
  assert.equal(await p.inputValue("#case-select"),"exp:HOT");
  await show();
  await link("Stresses").click();
  assert.ok(await p.isVisible("#stress-table"));
  assert.equal(await p.getAttribute('[data-stress-scope=case]','aria-pressed'),'true');
});

test("No results offered for geometry only, even after replacing the original solved example", async t => {
  const {p,d,show,shot} = await setup(t);
  await p.setInputFiles("#file-upload","../docs/examples/tee-comparison.json");
  await p.waitForFunction(()=>document.querySelector("#solve-status-text").textContent.includes("Geometry only"));
  await p.click("#toggle-theme");
  await p.click("#pipe-stress");
  await p.setViewportSize({width:430,height:890});
  await show();
  assert.ok(await d.locator("#steps-empty").isVisible());
  assert.equal(await d.locator("option").count(),0);
  assert.match(await d.locator("#steps-status").innerText(),/Geometry only/);
  assert.ok(await d.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await shot("geometry");
  await p.keyboard.press("Escape");
});

test("Review steps open from the command palette, recalculate through Solve and label saved previews", async t => {
  const p = await open(t);
  await p.keyboard.press("Control+k");
  await p.fill("#command-query","review steps");
  await p.keyboard.press("Enter");
  const d = p.locator("#stress-guide");
  const solve = d.getByRole("button",{name:"Solve",exact:true});
  await d.waitFor();
  assert.equal(await p.getAttribute("#pipe-stress","aria-pressed"),"true");
  assert.ok(await solve.isEnabled());
  await solve.click();
  await d.waitFor({state:"detached"});
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await p.route("**/*.wasm",r => r.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]',{state:"attached"});
  await p.click("#pipe-stress");
  await p.click("#stress-steps");
  assert.match(await d.locator("#steps-status").innerText(),/Saved preview/);
  assert.ok(await solve.isDisabled());
  assert.ok(await d.getByRole("button",{name:"New",exact:true}).isDisabled());
});

test("An incomplete pressure edit cannot expose previous results through review steps",async t=>{
  const {p,d,link} = await setup(t);
  await p.click("#stress-conditions");
  await p.evaluate(()=>{
    const pressure=document.getElementById("op-press");
    pressure.value="-5";
    pressure.dispatchEvent(new Event("input",{bubbles:true}));
    document.getElementById("stress-steps").click();
  });
  await d.waitFor();
  assert.ok(await link("Solve").isDisabled());
  assert.equal(await d.locator("#steps-case option").count(),0);
  assert.equal(await link("Reactions").count(),0);
  assert.ok(await p.isHidden("#result-data"));
});

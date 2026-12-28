import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open, save, download } from "./workbench.mjs";
import { reportLine } from "./pressure-wall-models.mjs";

const file = name => fileURLToPath(new URL("../../docs/examples/" + name + ".json", import.meta.url));
const d = "#station-comparison";
const field = d + " input";
const picker = d + " select";
const toggle = "#btn-compare-station";
const csv = p => download(p, () => p.click(d + " .comparison-tools button"));
const active = () => document.activeElement?.dataset.locateCase;
async function setup(t, model = file("pressure-elbow")) {
  const p = await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({width:1440,height:900});
  const title = await p.innerText("#network-title");
  await p.setInputFiles("#file-upload", model);
  await p.waitForFunction(old => document.querySelector("#network-title").innerText !== old, title);
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  await p.click("#pipe-stress");
  await p.click('[data-invoke="btn-motion"]');
  return p;
}

const key="range:COLD_LOW:HOT_LOW";
const bend = point => d + ' .comparison-bend [data-point="'+point+'"]';
const target = k => d + ' [data-locate-case="'+k+'"]';

test("N2 alone requires a station, then each point links and exports its signed L14 motion",async t=>{
  const p=await setup(t);
  const before = await save(p);
  await p.selectOption("#report-case-select","__all");
  await p.selectOption("#quick-select","node:2");
  await p.click(toggle);
  assert.equal(await p.inputValue(picker),"");
  assert.ok(await p.isDisabled(d+" .comparison-tools button"));
  for(const [point,dx,dy] of [["near","1.99","0.77"],["mid","2.06","0.92"],["far","1.96","1.10"]]) {
    await p.click(bend(point));
    assert.equal(await p.inputValue(picker),"2:"+point);
    assert.equal(await p.getAttribute(bend(point),"aria-pressed"),"true");
    assert.equal(await p.locator(d+" tbody tr").count(),18);
    const [file,text]=await Promise.all([p.waitForEvent("download"),csv(p)]);
    assert.ok(file.suggestedFilename().endsWith("-N2-"+point+"-displacements.csv"));
    assert.ok(text.includes("N2 · bend "+point));
    assert.ok(text.includes("L14 EXP,L3−L1,"+dx+","+dy+",0.00"));
    await p.locator(target(key)).press("Enter");
    assert.equal(await p.inputValue("#case-select"),key);
    assert.equal(await p.inputValue("#report-case-select"),"__all");
    assert.equal(await p.getAttribute("#report-body [aria-current]", "data-locate-point"),point);
    assert.ok((await p.innerText(".viewer-selection-card")).includes(dx+", "+dy+", 0.00 mm"));
    await p.locator(".review-overlay").getByText("L14 · N2 · "+point).waitFor();
    await p.click(toggle);
    assert.equal(await p.inputValue(picker),"2:"+point);
  }
  await p.keyboard.press("Escape");
  assert.deepEqual((await save(p)).network,before.network);
});

test("Typed bend station, keyboard, units and a pinned report preserve physical identity",async t=>{
  const p=await setup(t);
  await p.selectOption("#report-case-select","ope:COLD_LOW");
  await p.selectOption("#case-select",key);
  await p.click("#btn-units");
  await p.click(toggle);
  await p.fill(field,"n2 mid");
  const text=await csv(p);
  assert.match(text,/Station XYZ \(ft\) 9\.62/);
  assert.match(text,/DX \(in\).*RZ \(deg\)/);
  assert.match(text,/L14 EXP,L3−L1,0\.081,0\.036,0\.000,0\.0000,0\.0000,0\.0450/);
  await p.press(field,"Enter");
  assert.equal(await p.evaluate(active),key);
  await p.keyboard.press("Enter");
  assert.equal(await p.inputValue("#report-case-select"),key);
  assert.equal(await p.getAttribute("#report-body [aria-current]", "data-locate-point"),"mid");
  await p.click(toggle);
  await p.fill(field,"N2 far");
  await p.click(bend("near"));
  assert.equal(await p.inputValue(picker),"2:near");
  await p.keyboard.press("Escape");
  assert.equal(await p.getAttribute("#report-body [aria-current]", "data-locate-point"),"mid");
});

test("A seat has one location. Signed held and installed readings and labels survive narrow screens",async t=>{
  const p=await setup(t,file("rack-restraints"));
  await p.click("#toggle-theme");
  await p.selectOption("#quick-select","node:3");
  await p.click(toggle);
  assert.equal(await p.inputValue(picker),"3");
  assert.ok(await p.isHidden(d+" .comparison-bend"));
  await p.fill(field,"hanger");
  assert.equal(await p.inputValue(picker),"3");
  const text=await csv(p);
  assert.match(text,/L2 SUS,.*,-1\.27,/);
  assert.match(text,/L3 SUS,.*,-3\.39,/);
  for (const width of [470,375]) {
    await p.setViewportSize({width,height:865});
    assert.ok(await p.locator(d+" .table-wrap").evaluate(w=>w.scrollWidth<=w.clientWidth));
    const cells=p.locator(d+" tbody tr").nth(2).locator("td.num");
    assert.deepEqual(await cells.evaluateAll(items=>items.map(c=>
      c.scrollHeight<=c.clientHeight && getComputedStyle(c,"::before").content !=="none" && c.dataset.component)),
      ["DX (mm)","DY (mm)","DZ (mm)","RX (deg)","RY (deg)","RZ (deg)"]);
  }
  await p.evaluate(()=>document.querySelector("#btn-units").click());
  assert.ok(await p.isHidden(d));
});

test("Find a distant node on a large model without changing the report filter",async t=>{
  const network=reportLine();
  const p=await setup(t,{name:"line.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.selectOption("#report-case-select","__all");
  await p.click(toggle);
  await p.fill(field,"N320");
  assert.equal(await p.inputValue(picker),"320");
  assert.equal(await p.locator(d+" tbody tr").count(),18);
  await p.click(target("ope:LOW"));
  assert.equal(await p.inputValue("#case-select"),"ope:LOW");
  assert.equal(await p.inputValue("#report-case-select"),"__all");
  assert.equal(await p.inputValue("#quick-select"),"node:320");
});

test("Linked previews retain station identity in downloads. Replacing with an unlinked file closes the comparison",async t=>{
  const p=await setup(t);
  const project=await save(p);
  await p.route("**/*.wasm", route=>route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  const load=async()=>{
    await p.setInputFiles("#file-upload",{name:"bend.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project))});
    await p.waitForFunction(title=>document.querySelector("#network-title").textContent===title, project.network.name);
    await p.click("#pipe-stress");
    await p.click('[data-invoke="btn-motion"]');
  };
  await load();
  await p.click(toggle);
  await p.fill(field,"N2 mid");
  const text=await csv(p);
  assert.match(text,/N2 · bend mid/);
  assert.match(text,/Saved preview/);
  delete project.calculationRecord;
  delete project.solvedBy;
  project.network.name="Unlinked elbow";
  await load();
  assert.ok(await p.isHidden(d));
  assert.ok(await p.isHidden(toggle));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open, save, download } from "./workbench.mjs";
import { reportLine } from "./pressure-wall-models.mjs";

const file = name => fileURLToPath(new URL("../../docs/examples/" + name + ".json", import.meta.url));
const d = "#element-comparison";
const field = d + " input";
const picker = d + " select";
const toggle = "#btn-compare-element";
const csv = p => download(p, () => p.click(d + " .comparison-tools button"));
const jump = d + " .comparison-summary button";
const active = () => document.activeElement?.dataset.locateCase;
async function setup(t, model = file("pressure-rests")) {
  const p = await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({width:1440,height:900});
  const title = await p.innerText("#network-title");
  await p.setInputFiles("#file-upload", model);
  await p.waitForFunction(old => document.querySelector("#network-title").innerText !== old, title);
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  await p.click("#pipe-stress");
  await p.click('[data-invoke="btn-case-stress"]');
  return p;
}

test("Stresses opens directly on the selection. Locate L10 without confusing it with the cycle-adjusted envelope",async t => {
  const p = await setup(t);
  const before = await save(p);
  await p.selectOption("#quick-select","edge:3");
  await p.selectOption("#case-select","sus:COLD_LOW");
  await p.click("#btn-compare-stress");
  assert.equal(await p.inputValue(picker),"3");
  assert.equal(await p.locator(d+" tbody tr").count(),26);
  assert.equal(await p.innerText(jump),"6.7% · L10 SUS");
  const text = await csv(p);
  assert.match(text,/E3 · N3 → N4 · Outlet/);
  assert.match(text,/Static envelope 6\.8% EXP.*34780 equivalent cycles/);
  assert.match(text,/Whole model Design INCOMPLETE/);
  assert.match(text,/L10 SUS,W\+P5,9\.2,138\.0,6\.7,.*held state governs/);
  assert.match(text,/L11 SUS,.*—,.*reported once, on L10/);
  await p.click(jump);
  assert.equal(await p.evaluate(active),"sus:HOT_LIFT");
  assert.equal(await p.inputValue("#case-select"),"sus:COLD_LOW");
  await p.keyboard.press("Enter");
  assert.ok(await p.isHidden(d));
  assert.equal(await p.inputValue("#report-select"),"elements");
  assert.equal(await p.inputValue("#case-select"),"sus:HOT_LIFT");
  assert.equal(await p.getAttribute("#report-body [aria-current]", "data-locate-id"), "3");
  assert.equal(await p.inputValue("#quick-select"),"edge:3");
  assert.deepEqual((await save(p)).network,before.network);
});

test("Directed lookup, ambiguity, tags, pinned reports and English units",async t => {
  const p = await setup(t,file("rotation-shoe"));
  await p.click("#toggle-theme");
  await p.selectOption("#quick-select","edge:1");
  await p.click('[data-result-grid="reports"]');
  await p.selectOption("#report-select","elements");
  await p.selectOption("#report-case-select","sus:OPE1");
  await p.click("#btn-units");
  await p.click(toggle);
  for (const query of ["N3","2>3","nonexistent"]) {
    await p.fill(field,query);
    assert.ok(await p.isDisabled(d+" .comparison-tools button"));
    assert.equal(await p.locator(d+" tbody").count(),0);
  }
  for (const query of ["tip","E2","2-3","3>2"]) {
    await p.fill(field,query);
    assert.equal(await p.inputValue(picker),"2");
  }
  assert.equal(await p.inputValue("#quick-select"),"edge:1");
  assert.equal(await p.innerText(jump),"362.9% · L3 EXP");
  assert.equal(await p.locator(d+" td.num.tone-fail").evaluate(c=>getComputedStyle(c).color),
    await p.locator(jump).evaluate(b=>getComputedStyle(b).color));
  const text = await csv(p);
  assert.match(text,/Code stress \(psi\),Allowable \(psi\)/);
  assert.match(text,/L3 EXP,.*362\.9,Over allowable/);
  await p.click(jump);
  await p.keyboard.press("Enter");
  assert.equal(await p.inputValue("#report-case-select"),"exp:OPE1");
  assert.equal(await p.inputValue("#case-select"),"exp:OPE1");
  assert.equal(await p.inputValue("#quick-select"),"edge:2");
  assert.equal(await p.locator("#report-body [aria-current]").count(),1);
});

test("Tied cases are reachable, small screens retain units, stale tables close",async t => {
  const p = await setup(t,file("pressure-elbow"));
  await p.selectOption("#quick-select","edge:1");
  await p.click("#btn-compare-stress");
  for(const id of ["COLD_LOW","COLD_HIGH","HOT_LOW","HOT_HIGH"]) {
    await p.click(jump);
    assert.equal(await p.evaluate(active),"sus:"+id);
  }
  for (const width of [470,375]) {
    await p.setViewportSize({width,height:865});
    assert.ok(await p.locator(d+" .table-wrap").evaluate(w=>w.scrollWidth<=w.clientWidth));
    const cells = p.locator(d+" tbody tr").nth(4).locator("td.num");
    assert.deepEqual(await cells.evaluateAll(items=>items.map(c=>
      c.scrollHeight<=c.clientHeight && getComputedStyle(c,"::before").content !=="none" && c.dataset.component)),
      ["Code stress (MPa)","Allowable (MPa)","Ratio %"]);
  }
  await p.evaluate(()=>document.querySelector("#btn-units").click());
  assert.ok(await p.isHidden(d));
  await p.setViewportSize({width:1440,height:900});
  await p.click("#btn-compare-stress");
  assert.match(await p.innerText(d),/psi/);
  await p.setInputFiles("#file-upload",file("rotation-shoe"));
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("hinge"));
  assert.ok(await p.isHidden(d));
});

test("Find an element at the far end of 320 runs and locate its case, preserving all 18 tables",async t => {
  const network=reportLine();
  const p=await setup(t,{name:"line.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
  await p.click('[data-result-grid="reports"]');
  await p.selectOption("#report-select","elements");
  await p.selectOption("#report-case-select","__all");
  const tables = await p.locator("#report-body tbody").elementHandles();
  assert.equal(tables.length,18);
  await p.click(toggle);
  await p.fill(field,"320>321");
  assert.equal(await p.inputValue(picker),"320");
  await p.click(d+' [data-locate-case="sus:HIGH"]');
  assert.equal(await p.inputValue("#case-select"),"sus:HIGH");
  assert.equal(await p.inputValue("#report-case-select"),"__all");
  assert.equal(await p.inputValue("#quick-select"),"edge:320");
  for (const b of tables) assert.ok(await b.evaluate(el => el.isConnected));
});

test("Saved comparison requires a linked model and identifies preview exports",async t => {
  const p = await setup(t,file("rotation-shoe"));
  const saved = await save(p);
  await p.route("**/*.wasm", route => route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  const load = async () => {
    await p.setInputFiles("#file-upload", {name:"shoe.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(saved))});
    await p.waitForFunction(title => document.querySelector("#network-title").textContent === title, saved.network.name);
    await p.click("#pipe-stress");
    await p.click('[data-invoke="btn-case-stress"]');
  };
  await load();
  await p.click("#btn-compare-stress");
  await p.fill(field,"E2");
  assert.match(await csv(p),/Saved preview/);
  await p.keyboard.press("Escape");
  delete saved.calculationRecord;
  delete saved.solvedBy;
  saved.network.name = "Unlinked shoe";
  await load();
  assert.ok(await p.isHidden("#btn-compare-stress"));
  await p.click('[data-result-grid="reports"]');
  await p.selectOption("#report-select","elements");
  assert.ok(await p.isHidden(toggle));
});

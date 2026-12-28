import test from "node:test";
import assert from "node:assert/strict";
import { open } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-report-window:enabled",{state:"attached"});
async function reports(p,table) {
  await p.click('[data-workspace="deliverables"]');
  if (table) await p.selectOption("#report-select",table);
}
async function detach(p) {
  const [w] = await Promise.all([p.waitForEvent("popup"), p.click("#btn-report-window")]);
  w.setDefaultTimeout(8000);
  await w.setViewportSize({width:1060,height:740});
  await w.waitForSelector("main table");
  assert.equal(await w.evaluate(()=>window.opener),null);
  return w;
}
const cells = grid => grid.locator("th,td,.report-caption,.report-title").allTextContents();
async function equal(p,w) {
  const current=await cells(p.locator("#report-body"));
  assert.ok(current.length);
  assert.deepEqual(await cells(w.locator("main")),current);
  assert.equal(await w.locator("main button").count(),0);
}
async function capture(w,name) {
  if (process.env.REPORT_SHOTS) await w.screenshot({path:process.env.REPORT_SHOTS+"/"+name+".png"});
}

test("read-only report follows case and units from outside the dock and stays separate from print",async t=>{
  const p=await open(t);
  await reports(p,"restraints");
  const w=await detach(p);
  await equal(p,w);
  assert.match(await w.innerText("#source"),/Live report/);
  assert.match(await w.innerText("#verdict"),/Design FAIL/);
  await p.click("#btn-report-window");
  assert.equal(p.context().pages().length,2);
  const change=await p.locator("#case-select").evaluate(el=>[...el.options].find(o=>!o.selected&&o.textContent.includes("OPE"))?.value ??
    [...el.options].find(o=>!o.selected&&o.textContent.includes("SUS")).value);
  await p.click('[data-workspace="results"]');
  await p.click('[data-result-grid="stress"]');
  await p.selectOption("#case-select",change);
  const selected=await p.locator("#case-select option:checked").textContent();
  await w.locator("#case").filter({hasText:selected}).waitFor();
  await capture(w,"support");
  await p.click("#btn-units");
  await w.locator("#units").filter({hasText:"English"}).waitFor();
  await reports(p);
  await equal(p,w);
  await p.selectOption("#report-case-select","__all");
  await equal(p,w);
  assert.equal(await w.innerText("#case"),"All cases");
  const content=await w.locator("main").innerText();
  await p.evaluate(()=>{ window.print=()=>{};document.querySelector("#btn-report-print").click(); });
  assert.ok(await p.locator("#print-root table").count()>0);
  await p.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
  assert.equal(await w.locator("main").innerText(),content);
  await p.selectOption("#report-select","supportLoads");
  await p.locator("#report-body table").first().waitFor();
  await equal(p,w);
  await p.selectOption("#report-select","summary");
  await equal(p,w);
  await capture(w,"summary");
  const statusVisible = () => w.locator("main th:last-child").evaluate(cell =>
    cell.getBoundingClientRect().right <= innerWidth);
  assert.ok(await statusVisible());
  await w.setViewportSize({width:380,height:700});
  assert.equal(await w.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  assert.ok(await statusVisible());
});

test("drafts and failed solves remove every old row, Escape and Undo restore the live result",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1550,height:990});
  await reports(p,"elements");
  const w=await detach(p);
  const original=await cells(w.locator("main"));
  await p.click("#tab-button-cases");
  await p.fill("#op-press","");
  await w.waitForSelector('body[data-state="hold"]');
  assert.equal(await w.locator("main tr").count(),0);
  assert.equal(await w.innerText("#verdict"),"");
  assert.ok(await p.isDisabled("#btn-report-window"));
  await capture(w,"draft");
  await p.press("#op-press","Escape");
  await ready(p);
  assert.deepEqual(await cells(w.locator("main")),original);
  await p.fill("#op-temp","132");
  await ready(p);
  assert.notDeepEqual(await cells(w.locator("main")),original);
  await p.locator("#op-corrosion").evaluate(input=>{input.value="1000";input.dispatchEvent(new Event("change"));});
  await p.waitForSelector('#btn-undo[title*="unsolved"]');
  await p.click("#btn-units");
  assert.equal(await w.locator("main tr").count(),0);
  assert.ok(await w.innerText("#status"));
  await p.click("#btn-undo");
  await ready(p);
  await w.waitForSelector("main tr");
  await reports(p);
  await equal(p,w);
});

test("blocked, closed and reloaded windows cannot reuse a previous document",async t=>{
  const p=await open(t);
  await reports(p,"nozzles");
  await p.evaluate(()=>{window.savedOpen=window.open;window.open=()=>null;});
  await p.click("#btn-report-window");
  await p.getByText("Window blocked",{exact:true}).waitFor();
  await p.evaluate(()=>window.open=window.savedOpen);
  const first=await detach(p);
  await first.getByRole("button",{name:"Close"}).click();
  const second=await detach(p);
  await second.reload();
  await p.selectOption("#report-select","summary");
  assert.equal(await second.locator("main tr").count(),0);
  await second.close();
  const third=await detach(p);
  await Promise.all([third.waitForEvent("close"),p.reload()]);
});

test("saved preview stays labelled on the secondary screen",async t=>{
  const p=await open(t);
  await p.route("**/*.wasm",r=>r.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  await reports(p,"summary");
  const w=await detach(p);
  assert.match(await w.innerText("#source"),/Static preview/);
  await equal(p,w);
});

test("model replacement and identical tabs keep each window bound to its own workbench",async t=>{
  const p=await open(t);
  await reports(p,"restraints");
  const w=await detach(p);
  const original=await w.innerText("h1");
  const [second]=await Promise.all([
    p.waitForEvent("popup"),p.evaluate(()=>{window.open("", "_blank");}),
  ]);
  second.setDefaultTimeout(10000);
  await second.route("http://workbench.test/**",async route=>{
    const path=new URL(route.request().url()).pathname;
    await route.fulfill({path:"dist"+(path==="/" ? "/index.html" : path)});
  });
  await second.goto(p.url());
  await ready(second);
  await reports(second,"elements");
  const other=await detach(second);
  const unchanged=await cells(other.locator("main"));
  await p.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await w.locator("h1").filter({hasText:"Cooling water · P-101"}).waitFor();
  await ready(p);
  assert.equal(await other.innerText("h1"),original);
  assert.deepEqual(await cells(other.locator("main")),unchanged);
  await Promise.all([other.waitForEvent("close"),second.close()]);
  assert.ok(!w.isClosed());
  await reports(p);
  await equal(p,w);
});

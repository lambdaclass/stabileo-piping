import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save, download } from "./workbench.mjs";

const key = "piping.pinned-commands.v1";
const order = p => p.locator("#pin-strip button").evaluateAll(rows => rows.map(row => row.dataset.pin));
const reload = async p => {
  await p.reload();
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
};
const pin = async (p, label) => {
  await p.fill("#command-query",label);
  await p.press("#command-query","Alt+Enter");
};
const capture = async (p, name) => {
  if (!process.env.PIN_SHOTS) return;
  await p.evaluate(async () => {
    for (let i=0; i<5; i++) await new Promise(requestAnimationFrame);
  });
  await p.screenshot({path:process.env.PIN_SHOTS + "/" + name + ".png"});
};

test("pin, reorder and unpin by keyboard and mouse without editing the project", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1470,height:960});
  const before = await save(p);
  assert.ok(await p.isHidden("#pinned-tools"));
  await p.keyboard.press("Control+k");
  await p.fill("#command-query","Solve model");
  await p.click("#pin-command");
  await pin(p,"B31.3");
  await pin(p,"Support reactions");
  await p.keyboard.press("Alt+ArrowUp");
  const expected = ["btn-solve","btn-reactions","mode:stress"];
  assert.deepEqual(await order(p),expected);
  await p.click("#pin-later");
  assert.deepEqual(await order(p),["btn-solve","mode:stress","btn-reactions"]);
  await p.click("#pin-earlier");
  await pin(p,"Measure distance");
  await p.keyboard.press("Escape");
  await p.click("#toggle-ribbon");
  await p.click("#edit-pins");
  await p.press("#command-query","ArrowDown");
  assert.equal(await p.getAttribute("#command-list [aria-selected=true]","data-command"),"btn-reactions");
  await capture(p,"pins");
  await p.keyboard.press("Escape");
  await p.click('[data-pin="btn-reactions"]');
  assert.equal(await p.inputValue("#report-select"),"restraints");
  const ope = await p.locator("#case-select").evaluate(el => [...el.options].find(o=>o.textContent.includes("OPE")).value);
  await p.selectOption("#case-select",ope);
  await p.waitForSelector("#report-body tr td:nth-child(6)");
  await p.waitForFunction(()=>document.querySelector("#viewport-stage canvas")?.width > 0);
  await capture(p,"bar");
  assert.deepEqual(JSON.parse(await download(p,()=>p.keyboard.press("Control+s"))).network,before.network);
  await reload(p);
  assert.deepEqual(await order(p),[...expected,"btn-measure"]);
  await p.click("#edit-pins");
  await p.fill("#command-query","Measure distance");
  await p.click("#pin-command");
  await p.fill("#command-query","xyz123");
  assert.ok(await p.isDisabled("#pin-command"));
  await p.keyboard.press("Escape");
  await reload(p);
  assert.deepEqual(await order(p),expected);
  await p.setViewportSize({width:720,height:820});
  assert.ok(await p.locator("#pin-strip").evaluate(el => el.clientWidth > 0 && el.scrollWidth >= el.clientWidth));
  await p.click('[data-pin="mode:stress"]');
  assert.equal(await p.getAttribute('[data-pin="mode:stress"]',"aria-pressed"),await p.getAttribute('[data-mode="stress"]',"aria-pressed"));
});

test("invalid design input blocks solve and results even before a button can repaint", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1510,height:940});
  await p.keyboard.press("Control+k");
  for (const name of ["Solve model","Support reactions","Displacements","Stress envelope","Pump loads","B31.3","Iso"])
    await pin(p,name);
  await p.keyboard.press("Escape");
  await p.click("#tab-button-cases");
  const ids = ["btn-solve","btn-reactions","btn-motion","btn-envelope","btn-pump-loads","mode:stress"];
  assert.deepEqual(await order(p),[...ids,"preset:iso"]);
  await p.evaluate(() => {
    window.invocations = 0;
    document.getElementById("btn-reactions").addEventListener("click",()=>window.invocations++);
    const input = document.getElementById("op-press");
    input.value = "-5";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector('[data-pin="btn-reactions"]').click();
  });
  for (const id of ids) assert.ok(await p.isDisabled('[data-pin="'+id+'"]'),id);
  assert.ok(await p.isEnabled('[data-pin="preset:iso"]'));
  assert.equal(await p.evaluate(()=>window.invocations),0);
  assert.equal(await p.innerText("#report-body"),"");
  await p.click("#edit-pins");
  await p.fill("#command-query","Support reactions");
  assert.ok(await p.isDisabled("#command-list button"));
  await p.press("#command-query","Enter");
  assert.ok(await p.isVisible("#commands"));
  await p.keyboard.press("Escape");
  await p.press("#op-press","Escape");
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  for (const id of ids) assert.ok(await p.isEnabled('[data-pin="'+id+'"]'),id);
  await p.click('[data-pin="btn-reactions"]');
  assert.equal(await p.evaluate(()=>window.invocations),1);
});

test("storage is restricted to known commands and optional for this tab", async t => {
  const p = await open(t);
  await p.evaluate(k=>localStorage.setItem(k,"{bad"),key);
  await reload(p);
  assert.deepEqual(await order(p),[]);
  await p.evaluate(k=>localStorage.setItem(k,JSON.stringify(["btn-save",null,"btn-measure","btn-measure","unknown","preset:iso"])),key);
  await reload(p);
  assert.deepEqual(await order(p),["btn-measure","preset:iso"]);
  await p.evaluate(k=>{
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name === k) throw new Error("Full");
      return write.call(this,name,value);
    };
  },key);
  await p.click("#edit-pins");
  await pin(p,"Measure distance");
  assert.deepEqual(await order(p),["preset:iso"]);
  assert.match(await p.innerText("#pin-status"),/This tab only/);
  await pin(p,"Iso");
  assert.deepEqual(await order(p),[]);
  await p.keyboard.press("Escape");
  assert.ok(await p.isHidden("#pinned-tools"));
});

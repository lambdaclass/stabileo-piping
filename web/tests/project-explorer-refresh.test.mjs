import assert from "node:assert/strict";
import { test } from "node:test";
import { open } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const file = value => ({name:"public.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(value))});
const settle = page => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
const tree = page => page.locator("#project-tree");

async function load(page, name, n = 240) {
  const network = line(n,8);
  network.name = name;
  for (const e of network.edges) e.name = (e.id % 2 ? "AA-" : "BB-") + e.id + "-" + name;
  await page.setInputFiles("#file-upload",file({network}));
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent === name &&
    document.querySelector("#btn-export-md:enabled") && !document.querySelector("#import-solve"),name);
  await settle(page);
}

const scroll = page => tree(page).evaluate(el=>el.scrollTop);

test("unfiltered replacements preserve scroll and clamp after a shorter import",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1600,height:960});
  await load(p,"First");
  assert.equal(await scroll(p),0);
  const old=await tree(p).evaluate(el=>{
    el.scrollTop=324;
    return el.scrollTop;
  });
  assert.ok(old>0);
  await load(p,"Second");
  assert.equal(await scroll(p),old);
  assert.equal(await tree(p).locator("[data-edge]").count(),240);
  assert.ok((await tree(p).locator('[data-edge="1"]').textContent()).includes("Second"));
  await tree(p).evaluate(el=>el.scrollTop=100000);
  await load(p,"Shorter",120);
  const clamped=await scroll(p);
  assert.equal(clamped,await tree(p).evaluate(el=>el.scrollHeight-el.clientHeight));
});

test("text search resets the offset, Enter selects exactly, Escape retains family and keyboard focus",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1600,height:960});
  await load(p,"Search");
  const filter=p.locator("#project-filter");
  await p.selectOption("#project-line","AA");
  await tree(p).evaluate(el=>el.scrollTop=250);
  await p.keyboard.press("Control+f");
  assert.ok(await filter.evaluate(el=>document.activeElement===el));
  await filter.fill("AA-");
  assert.equal(await tree(p).evaluate(el=>el.scrollTop),0);
  await filter.fill("E123");
  await filter.press("Enter");
  assert.equal(await tree(p).locator('[data-edge="123"]').getAttribute("aria-pressed"),"true");
  assert.equal(await p.inputValue("#quick-select"),"edge:123");
  await filter.press("Escape");
  assert.equal(await p.inputValue("#project-line"),"AA");
  assert.equal(await tree(p).locator("[data-edge]").count(),120);
  assert.ok(await filter.evaluate(el=>document.activeElement===el));
  assert.equal(await tree(p).locator('[data-edge="123"]').getAttribute("aria-pressed"),"true");
  await filter.fill("unknown-tag");
  assert.equal(await tree(p).textContent(),"No matching items");
  await load(p,"Reset");
  assert.equal(await filter.inputValue(),"");
  assert.equal(await p.inputValue("#project-line"),"");
  assert.equal(await tree(p).locator("[data-edge]").count(),240);
  assert.equal(await tree(p).locator('[data-edge][aria-pressed="true"]').count(),0);
});

test("unchanged cases preserve a focused edge and scroll; nested groups survive a catalog refresh",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1600,height:960});
  await load(p,"Catalog");
  const assign=async label=>{
    const lines=Array.from({length:240},(_,i)=>({edge:i+1,dn:150,system:"Cooling",line:i<120?"North":label}));
    await p.setInputFiles("#catalog-file",file({spec:label,source:"Public demo",revision:"1",lines}));
    await p.waitForFunction(label=>document.querySelector("#catalog-status").textContent.startsWith(label+" · "),label);
    await settle(p);
  };
  await assign("South");
  const system=tree(p).locator('[data-system="Cooling"]');
  const north=system.locator("details").first();
  await north.locator("summary").click();
  await settle(p);
  assert.ok(!await north.evaluate(el=>el.open));
  await assign("West");
  assert.ok(!await north.evaluate(el=>el.open));
  assert.ok(await system.evaluate(el=>el.open));
  assert.equal(await system.locator(":scope > summary small").textContent(),"240");
  await p.selectOption("#quick-select","edge:50");
  const selected=system.locator('[data-edge="50"]');
  assert.equal(await selected.getAttribute("aria-pressed"),"true");
  assert.ok(await north.evaluate(el=>el.open));
  await settle(p);
  const before=await selected.evaluate(el=>{
    el.focus();
    window.focusedEdge=el;
    const position=document.querySelector("#project-tree").scrollTop;
    document.querySelector("#btn-solve").click();
    return position;
  });
  await p.waitForFunction(()=>document.querySelector("#btn-export-md:enabled") && !document.querySelector("#edit-solve"));
  await settle(p);
  assert.ok(await selected.evaluate(el=>el===window.focusedEdge && el===document.activeElement));
  assert.equal(await selected.getAttribute("aria-pressed"),"true");
  assert.equal(await tree(p).evaluate(el=>el.scrollTop),before);
});

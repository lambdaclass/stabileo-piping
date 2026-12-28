import { test } from "node:test";
import assert from "node:assert/strict";
import { open, download } from "./workbench.mjs";

const control = (p,id) => p.locator(id).evaluate(b=>b.click());
const markdown = p => download(p,()=>control(p,"#btn-export-md"));
const preview = p => p.locator("#report-preview");
const toggle = (p,open) => preview(p).evaluate((el,open)=>{
  const d = el.closest("details");
  if (d.open === open) return;
  return new Promise(resolve=>{
    d.addEventListener("toggle",()=>resolve(),{once:true});
    d.open = open;
  });
},open);

test("closed Markdown preview defers its DOM and always reads the latest report", async t => {
  const p = await open(t);
  const title = async project => {
    await control(p,"#btn-title-block");
    await p.fill('[data-ri="project"]',project);
    await p.click('#ri-form [type="submit"]');
    await p.waitForFunction(name=>JSON.parse(localStorage.getItem("stabileo-piping.autosave.v1")).reportInfo?.project===name,project);
  };
  assert.equal(await preview(p).innerHTML(),"");
  await title("Fresh block");
  assert.ok((await markdown(p)).includes("Fresh block"));
  assert.equal(await preview(p).innerHTML(),"");
  await toggle(p,true);
  assert.ok((await preview(p).textContent()).includes("Fresh block"));
  await title("While open");
  assert.ok((await preview(p).textContent()).includes("While open"));
  await toggle(p,false);
  await title("While closed");
  assert.equal(await preview(p).innerHTML(),"");
  await toggle(p,true);
  assert.ok((await preview(p).textContent()).includes("While closed"));
  assert.ok(!(await preview(p).textContent()).includes("While open"));
  await toggle(p,false);
  await title("Latest");
  await p.click("#tab-button-cases");
  await p.fill("#op-temp","");
  assert.ok(await p.isDisabled("#btn-export-md"));
  await toggle(p,true);
  assert.ok(!(await preview(p).textContent()).includes("Latest"));
  await p.locator("#op-temp").press("Escape");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.ok((await preview(p).textContent()).includes("Latest"));
});

test("a saved preview can open and release the report without a live solve", async t => {
  const p=await open(t);
  await p.route("**/*.wasm",r=>r.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]',{state:"attached"});
  const source=await markdown(p);
  assert.ok(source.trim());
  assert.equal(await preview(p).innerHTML(),"");
  await toggle(p,true);
  const html=await preview(p).innerHTML();
  assert.match(html,/<h[1-6]>/);
  await toggle(p,false);
  assert.equal(await preview(p).innerHTML(),"");
  await toggle(p,true);
  assert.equal(await preview(p).innerHTML(),html);
  assert.equal(await markdown(p),source);
});

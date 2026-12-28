import {test} from "node:test";
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {open, download} from "./workbench.mjs";

test("DXF includes the selected line or spool in plant coordinates on every drawing page", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({width:1490,height:1000});
  await p.setInputFiles("#file-upload", "../docs/examples/cooling-water-review.json");
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const d=p.locator("#line-drawings"), panel=d.locator("#ld-dxf-panel");
  const toggle=d.locator("[data-dxf]"), save=d.locator("[data-save-dxf]");
  const line=d.getByLabel("Drawing line"), spool=d.getByLabel("Spool scope"), split=d.getByLabel("Spool break nodes");
  const out=process.env.LINE_DXF_EXPORTS;
  async function capture(name) {
    assert.ok(await panel.isHidden());
    await toggle.click();
    assert.ok(await panel.isVisible());
    assert.match(await panel.innerText(),/1:1 mm.*global XYZ/);
    const data=await download(p,()=>save.click());
    assert.match(data,/\$INSUNITS\r\n70\r\n4\r\n/);
    assert.match(data,/REVIEW ONLY/);
    const digest=await d.locator("footer code").textContent();
    assert.ok(data.includes("Network SHA-256 "+digest));
    if(out && name) {
      await writeFile(join(out,name+".dxf"),data,{flag:"wx"});
      await p.mouse.move(3,3);
      await d.screenshot({path:join(out,name+".png")});
    }
    return data;
  }
  const count=s=>s.split("\r\n0\r\nLINE\r\n").length-1;
  await line.selectOption({label:"CW-102"});
  const discharge=await capture("discharge");
  assert.equal(count(discharge),11);
  assert.match(discharge,/Line CW-102/);
  assert.doesNotMatch(discharge,/Line CW-101|UNSAVED DRAFT/);
  await d.locator("[data-flip]").click();
  assert.equal(await capture(),discharge);
  await split.fill("N999");
  assert.ok(await toggle.isDisabled());
  assert.ok(await panel.isHidden());
  assert.ok(await save.isDisabled());
  await split.fill("N13");
  await spool.selectOption("SP-01");
  const first=await capture("spool");
  assert.match(first,/UNSAVED DRAFT/);
  assert.match(first,/Line CW-102 \/ Spool SP-01/);
  await spool.selectOption("SP-02");
  const second=await capture("second");
  assert.equal(count(first)+count(second),11);
  assert.notEqual(second,first);
  await d.getByRole("button",{name:"Materials",exact:true}).click();
  assert.ok(await toggle.isHidden());
  assert.ok(await panel.isHidden());
  await d.getByRole("button",{name:"Drawing",exact:true}).click();
  await split.fill("");
  await line.selectOption({label:"All runs"});
  const all=await capture("all");
  assert.equal(count(all),19);
  await d.getByLabel("Next sheet").click();
  assert.equal(await capture(),all);
  // A project edit delivered while the dialog is open must invalidate the old closure.
  await p.locator("#op-temp").evaluate(el=>{el.value="95";el.dispatchEvent(new Event("input"));});
  const downloads=[];
  p.on("download",item=>downloads.push(item.suggestedFilename()));
  await save.click();
  assert.ok(await save.isDisabled());
  assert.ok(await toggle.isDisabled());
  assert.ok(await panel.isHidden());
  assert.match(await d.getByRole("status").innerText(),/Project changed/);
  assert.deepEqual(downloads,[]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

test("Select, fill and correct a filtered block before one model undo",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1560,height:1010});
  const original=(await save(page)).network;
  await page.click("#tab-button-line");
  await page.click("#btn-sheet");
  const d=page.locator("#pipe-sheet");
  const cell=name=>d.getByLabel(name,{exact:true});
  const button=name=>d.getByRole("button",{name,exact:true});
  const preview=d.locator(".sheet-preview");
  const shot=async name=>{
    if(!process.env.PIPE_BLOCK_SHOTS) return;
    await page.mouse.move(0,0);
    await d.screenshot({path:join(process.env.PIPE_BLOCK_SHOTS,name+".png")});
  };
  const paste=async(name,text)=>cell(name).evaluate((el,text)=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData("text/plain",text);
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,cancelable:true,bubbles:true}));
  },text);
  const apply=button("Apply & solve"), undo=button("Undo edit");
  await cell("Filter pipes").fill("SUCT");
  await paste("E1 Roughness · mm","0.064\t0.35\t25\t90\r\n");
  await cell("E1 Roughness · mm").click();
  await cell("E3 Density · kg/m³").click({modifiers:["Shift"]});
  assert.equal(await d.locator("input[data-selected]").count(),12);
  assert.ok(await button("Fill column down").isDisabled());
  await button("Fill range").click();
  assert.match(await preview.innerText(),/across 3 pipes.*No cell errors/);
  assert.ok(await apply.isEnabled());
  assert.equal(await cell("E3 Loss K").inputValue(),"0.35");
  const e5=original.edges.find(e=>e.id===5);
  assert.equal(await cell("E5 Loss K").inputValue(),String(e5.kind.minor_loss_k??0));
  await shot("preview");
  await undo.click();
  assert.equal(await cell("E1 Loss K").inputValue(),"0.35");
  assert.notEqual(await cell("E3 Loss K").inputValue(),"0.35");
  await cell("E1 Roughness · mm").click();
  for(const key of ["ArrowDown","ArrowDown","ArrowRight","ArrowRight","ArrowRight"])
    await page.keyboard.press("Shift+"+key);
  assert.equal(await d.locator("input[data-selected]").count(),12);
  await paste("E3 Density · kg/m³","0.023\t.5");
  assert.match(await d.locator("strong").innerText(),/matching the selection/);
  await button("Fill range").click();
  await cell("E2 Roughness · mm").click();
  const kept=await cell("E2 Roughness · mm").inputValue();
  await paste("E2 Roughness · mm","0,045\t-2\t25\t0\n0.064\t0.35\t25\t90");
  assert.match(await d.innerText(),/contains a comma.*Nothing pasted/);
  assert.equal(await cell("E2 Roughness · mm").inputValue(),kept);
  assert.equal(await d.locator('input[aria-invalid="true"]').count(),0);
  await paste("E2 Roughness · mm","0.045 in\t-2\t25\t0\n0.064\t0.35\t25\t90");
  assert.ok(await apply.isDisabled());
  assert.equal(await d.locator('input[aria-invalid="true"]').count(),4);
  assert.match(await preview.innerText(),/4 errors/);
  await shot("error");
  await cell("Filter pipes").fill("E1");
  assert.equal(await d.locator('input[aria-invalid="true"]').count(),0);
  assert.ok(await apply.isDisabled());
  await preview.locator("button[data-invalid=true]").first().click();
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"E2 Roughness · mm");
  await paste("E2 Roughness · mm","0.064\t0.35\t25\t90");
  assert.ok(await apply.isEnabled());
  await apply.click();
  await page.waitForSelector("#btn-undo:enabled");
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const after=(await save(page)).network;
  for(const [i,e] of original.edges.entries()){
    if(![1,2,3].includes(e.id)) assert.deepEqual(after.edges[i],e);
    else {
      assert.equal(after.edges[i].kind.roughness_m,0.000064);
      assert.equal(after.edges[i].kind.minor_loss_k,0.35);
      assert.equal(after.edges[i].kind.insulation_thickness_m,0.025);
      assert.equal(after.edges[i].kind.insulation_density_kg_m3,90);
    }
  }
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network,original);
});

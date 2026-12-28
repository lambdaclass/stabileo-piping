import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {open,save} from "./workbench.mjs";

test("paste, reject, fill a filtered column, undo draft then apply all pipes as one edit",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1560,height:970});
  const net=(await save(page)).network;
  await page.locator("#toast-stack .toast").filter({hasText:"Model saved"}).first().click();
  await page.click('#tab-button-line');
  await page.click("#btn-sheet");
  const d=page.locator("#pipe-sheet");
  const apply=d.getByRole("button",{name:"Apply & solve"});
  const paste=async text=>d.getByLabel("E1 Tag",{exact:true}).evaluate((el,text)=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData("text/plain",text);
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,cancelable:true,bubbles:true}));
  },text);
  await paste("Feed A\t150\t40\nFeed B\t100\tbad");
  assert.ok(await apply.isDisabled());
  assert.match(await d.locator("strong").innerText(),/E2/);
  await d.getByRole("button",{name:"Undo edit"}).click();
  await paste("Feed A\t150\t80\nFeed B\t150\t 80 \nFeed C\t150\t80");
  await d.getByLabel("Filter pipes").fill("SUCT");
  await d.getByLabel("E1 Loss K").fill("0.45");
  await d.getByText("Fill column down").click();
  await d.getByLabel("Filter pipes").fill("");
  assert.equal(await d.getByLabel("E2 Loss K").inputValue(),"0.45");
  assert.ok(await apply.isEnabled());
  if(process.env.STUDY_SHOTS) await d.screenshot({path:join(process.env.STUDY_SHOTS,"sheet.png")});
  await apply.click();
  await page.waitForSelector("#btn-undo:enabled");
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const after=(await save(page)).network;
  for(const [i,e] of after.edges.entries()){
    if(i<3) {
      assert.equal(e.kind.schedule,"80");
      assert.equal(e.kind.minor_loss_k,.45);
    }else if(e.id===5) {
      assert.deepEqual(e,{...net.edges[i],kind:{...net.edges[i].kind,minor_loss_k:.45}});
    }else assert.deepEqual(e,net.edges[i]);
  }
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network,net);
});

test("worksheet undo and redo follow typed cells and a paste after the inputs are replaced",async t=>{
  const p=await open(t);
  await p.click("#tab-button-line");
  await p.click("#btn-sheet");
  const d=p.locator("#pipe-sheet");
  const cell=name=>d.getByLabel(name,{exact:true});
  const tag=cell("E1 Tag"),loss=cell("E2 Loss K");
  const initial=await tag.inputValue();
  await tag.focus();
  await p.keyboard.type("New pipe");
  await loss.focus();
  await loss.evaluate(el=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData("text/plain","0.46\n0.28");
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,cancelable:true,bubbles:true}));
  });
  const menu=async inputType=>assert.equal(await loss.evaluate((el,inputType)=>
    el.dispatchEvent(new InputEvent("beforeinput",{inputType,bubbles:true,cancelable:true})),inputType),false);
  await p.keyboard.press("Control+z");
  assert.equal(await tag.inputValue(),"New pipe");
  assert.notEqual(await loss.inputValue(),"0.46");
  await menu("historyRedo");
  assert.equal(await loss.inputValue(),"0.46");
  assert.equal(await cell("E3 Loss K").inputValue(),"0.28");
  await menu("historyUndo");
  await p.keyboard.press("Meta+z");
  assert.equal(await tag.inputValue(),initial);
  await p.keyboard.press("Control+y");
  assert.equal(await tag.inputValue(),"New pipe");
  const filter=cell("Filter pipes");
  await filter.focus();
  await p.keyboard.type("SUCT");
  await p.keyboard.press("ControlOrMeta+z");
  assert.notEqual(await filter.inputValue(),"SUCT");
  await filter.fill("");
  assert.equal(await tag.inputValue(),"New pipe");
});

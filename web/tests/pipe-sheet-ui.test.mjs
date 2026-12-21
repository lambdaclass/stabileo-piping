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

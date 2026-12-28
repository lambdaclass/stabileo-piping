import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

for (const sheet of ["node","pipe"]) {
  test(sheet+" worksheet stops an isolated solve, retains the draft and retries against real WASM",async t=>{
    const p=await open(t);
    const node=sheet==="node";
    await p.setViewportSize({width:1480,height:900});
    const original=(await save(p)).network;
    await p.click(node?"#tab-button-supports":"#tab-button-line");
    await p.click(node?"#btn-node-sheet":"#btn-sheet");
    const modal=p.locator("#"+sheet+"-sheet");
    const cell=modal.getByLabel(node?"N1 Tag":"E1 Tag",{exact:true});
    await cell.fill("Trial revision");
    // Hold the first worker between startup and reply, independent of CPU speed.
    await p.route("**/worksheet-solve.worker-*.js",r=>r.fulfill({
      contentType:"application/javascript",
      body:'self.onmessage=()=>self.postMessage({stage:"solving"});'
    }),{times:1});
    const apply=modal.getByText("Apply & solve");
    await apply.click();
    const pending=p.locator("#worksheet-solve");
    await pending.getByText("Solving worksheet…").waitFor();
    await pending.getByText("1 s",{exact:true}).waitFor();
    if(node) await p.keyboard.press("Escape");
    else await pending.getByRole("button",{name:"Stop calculation"}).click();
    await pending.waitFor({state:"detached"});
    assert.equal(await cell.inputValue(),"Trial revision");
    assert.equal(await p.isDisabled("#btn-undo"),true);
    assert.ok(await apply.isEnabled());
    await apply.click();
    await modal.waitFor({state:"detached"});
    const expected=structuredClone(original);
    (node?expected.nodes:expected.edges)[0].name="Trial revision";
    assert.deepEqual((await save(p)).network,expected);
    await p.click("#btn-undo");
    await p.waitForSelector("#btn-redo:enabled");
    assert.deepEqual((await save(p)).network,original);
  });
}

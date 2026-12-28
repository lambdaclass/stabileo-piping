// Opt in after building web/dist. No timing threshold or external files required.
import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {open, save} from "./workbench.mjs";
import {line} from "./pressure-wall-models.mjs";

test("correct a cell in a large pasted support draft and undo the batch", {timeout:120000}, async t => {
  const page = await open(t);
  page.setDefaultTimeout(45000);
  await page.setViewportSize({width:1550,height:990});
  const count = 3200;
  const network = line(count, 8);
  const solved = page.waitForEvent("worker", w=>w.url().includes("worksheet-solve.worker-"))
    .then(worker=>worker.waitForEvent("close"));
  await page.setInputFiles("#file-upload", {
    name:"public-line.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network})),
  });
  await solved;
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await page.click("#tab-button-supports");
  await page.click("#btn-node-sheet");
  const dialog = page.locator("#node-sheet");
  const cell = name => dialog.getByLabel(name, {exact:true});
  const summary = dialog.locator("summary");
  const apply = dialog.getByRole("button",{name:"Apply & solve"});
  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    return (await session.send("Runtime.getHeapUsage")).usedSize;
  };
  const startBytes = await heap();
  const block = Array.from({length:count},(_,i)=>"Guide\t"+(1+i%7)+"\t0.2").join("\n");
  const pasteMs = await cell("N2 Support").evaluate((el,text)=>{
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    const start=performance.now();
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,cancelable:true,bubbles:true}));
    document.getElementById("node-sheet").getBoundingClientRect();
    return performance.now()-start;
  },block);
  assert.match(await summary.innerText(),/3200 nodes.*No cell errors/);
  assert.ok(await apply.isEnabled());
  const gap = cell("N3201 Gap · mm");
  assert.equal(await cell("N3201 Friction μ").evaluate(el=>el===document.activeElement), true);
  assert.match(await dialog.locator(".sheet-selection").innerText(), /N2 → N3201/);
  await gap.focus();
  await dialog.locator(".node-recovery").getByText("Draft saved",{exact:false}).waitFor();
  const retainedBytes = await heap()-startBytes;
  const samples = await gap.evaluate(async el => {
    const elapsed = [];
    for (let i=0;i<36;i++) {
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const start=performance.now();
      el.value = ["0","0.","0.1","0.12","0.125",""][i%6];
      el.dispatchEvent(new Event("input",{bubbles:true}));
      el.getBoundingClientRect();
      if (i>=6) elapsed.push(performance.now()-start);
    }
    return elapsed.sort((a,b)=>a-b);
  });
  assert.match(await summary.innerText(),/3200 nodes.*1 to correct/);
  assert.ok(await apply.isDisabled());
  assert.equal(await gap.getAttribute("aria-invalid"),"true");
  t.diagnostic(JSON.stringify({count,pasteMs,retainedBytes,samples:samples.length,
    medianMs:(samples[14]+samples[15])/2,p95Ms:samples[28],maxMs:samples[29],
    over50Ms:samples.filter(x=>x>=50).length}));
  if (process.env.NODE_SHEET_SHOTS)
    await page.screenshot({path:join(process.env.NODE_SHEET_SHOTS,"large-draft.png")});
  await gap.press("Control+z");
  assert.equal(await gap.inputValue(),String(1+(count-1)%7));
  assert.ok(await apply.isEnabled());
  await gap.press("Control+z");
  assert.ok(await summary.isHidden());
  assert.ok(await apply.isDisabled());
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.deepEqual((await save(page)).network.nodes.map(n=>n.support.kind),network.nodes.map(n=>n.support.kind));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const upload = (page, data, name="base.json") => page.getByLabel("Baseline file").setInputFiles({
  name, mimeType:"application/json", buffer:Buffer.from(JSON.stringify(data)),
});
async function start(t) {
  const page = await open(t);
  const project = await save(page);
  await page.click('[data-workspace="model"]');
  await page.click("#btn-compare-revisions");
  await page.getByLabel("Revision view").selectOption("results");
  return {page, project};
}

// Hold one actual Worker open so these checks do not depend on solver speed.
async function hold(page, run) {
  await page.route("**/revision-comparison.worker-*.js", route => route.fulfill({
    contentType:"application/javascript", body:"self.onmessage = () => {}",
  }), {times:1});
  const [worker] = await Promise.all([
    page.waitForEvent("worker", candidate => candidate.url().includes("revision-comparison.worker-")), run(),
  ]);
  const stop = page.getByRole("button",{name:"Stop comparison"});
  await stop.waitFor();
  assert.equal(await page.locator(".revision-results").count(),0);
  assert.equal(await page.getByRole("button",{name:"Report CSV"}).count(),0);
  return async action => {
    await Promise.all([worker.waitForEvent("close",{timeout:10000}),action(stop)]);
  };
}

test("stop, switch view, replace the baseline and close release a pending revision worker", async t => {
  const {page, project} = await start(t);
  const view = page.getByLabel("Revision view");
  const results = page.locator(".revision-results");
  let finish = await hold(page,()=>upload(page,project));
  await finish(stop => stop.click());
  await page.getByText(/Comparison stopped/).waitFor();
  await page.getByRole("button",{name:"Retry comparison"}).click();
  await results.locator("tbody tr").first().waitFor();
  finish = await hold(page,()=>upload(page,project,"switch.json"));
  await finish(()=>view.selectOption("quantities"));
  await page.getByRole("button",{name:"All quantities CSV"}).waitFor();
  finish = await hold(page,()=>view.selectOption("results"));
  const damaged = structuredClone(project);
  delete damaged.network.conditions[0].pressurePa;
  await finish(()=>upload(page,damaged,"damaged.json"));
  await page.getByText(/Condition 1.*gauge pressure in Pa/).waitFor();
  assert.equal(await results.count(),0);
  finish = await hold(page,()=>upload(page,project,"close.json"));
  await finish(()=>page.click("#command-tool [data-close-tool]"));
  await view.waitFor({state:"detached"});
  const saved = await save(page);
  assert.deepEqual(saved.network,project.network);
  assert.deepEqual(saved.evaluation,project.evaluation);
  assert.ok(await page.isDisabled("#btn-undo"));
});

test("a late revision solve cannot publish results during an unfinished design edit",async t => {
  const {page, project} = await start(t);
  // Capture a real reply before the application receives it.
  await page.evaluate(()=>{
    window.Worker = class extends Worker {
      constructor(url,options) {
        super(url,options);
        if (!String(url).includes("revision-comparison.worker-")) return;
        this.addEventListener("message",event=>{
          event.stopImmediatePropagation();
          window.releaseRevision = () => this.dispatchEvent(new MessageEvent("message",{data:event.data}));
        },{once:true});
      }
    };
  });
  await upload(page,project);
  await page.waitForFunction(()=>!!window.releaseRevision);
  await page.evaluate(()=>{
    const field=document.querySelector("#op-temp");
    field.value="";
    field.dispatchEvent(new Event("input"));
    window.releaseRevision();
  });
  await page.getByText(/Solve the current model with the live engine/).waitFor();
  assert.equal(await page.locator(".revision-results").count(),0);
  assert.equal(await page.getByRole("button",{name:"Report CSV"}).count(),0);
});

test("quantity and material downloads recheck the current design before exporting",async t => {
  const {page, project} = await start(t);
  const view = page.getByLabel("Revision view");
  await view.selectOption("quantities");
  await upload(page,project);
  for(const [value,name] of [["quantities","All quantities CSV"],["bom","BOM CSV"]]) {
    if (await view.inputValue()!==value) await view.selectOption(value);
    const button = page.getByRole("button",{name,exact:true});
    await button.waitFor();
    const status = await button.evaluate(btn=>{
      const field = document.querySelector("#op-temp");
      field.value="";
      field.dispatchEvent(new Event("input"));
      const visibleBeforeClick = btn.isConnected;
      const anchor = HTMLAnchorElement.prototype;
      const original = anchor.click;
      const attempted=[];
      anchor.click=function() { attempted.push(this.download); };
      try {
        btn.click();
        return {attempted,visibleBeforeClick,stillOffered:btn.isConnected};
      } finally {
        anchor.click=original;
        field.dispatchEvent(new Event("blur"));
      }
    });
    assert.deepEqual(status,{attempted:[],visibleBeforeClick:false,stillOffered:false});
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  }
});

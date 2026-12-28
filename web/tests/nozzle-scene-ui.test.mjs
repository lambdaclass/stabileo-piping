import test from "node:test";
import assert from "node:assert/strict";
import {open, save} from "./workbench.mjs";

test("a fresh project builds one scene and discards only the previous session nozzle", async t => {
  const page = await open(t);
  page.setDefaultTimeout(25000);
  const builds = () => page.locator("#viewport-stage").evaluate(el => Number(el.dataset.sceneBuilds));
  const base = await save(page);
  const replace = async name => {
    const start = await builds();
    const network = {...base.network, name};
    await page.setInputFiles("#file-upload", {
      name:"line.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
    });
    await page.waitForFunction(title => document.querySelector("#network-title").textContent === title &&
      document.querySelector("#btn-export-md:enabled") !== null, name);
    assert.equal(await builds() - start, 1);
    assert.deepEqual((await save(page)).network, network);
  };
  await replace("Public line A");
  const labels = page.locator("#viewport-stage .viewer-label.equipment");
  const initial = await labels.allTextContents();
  await page.click('[data-workspace="analysis"]');
  await page.click("#analyze-toggle");
  await page.click('[data-network-command="checkVesselNozzles"]');
  const start = await builds();
  const run = page.locator("#command-result form button[type=submit]");
  await run.click();
  await page.waitForSelector("#command-result form button[type=submit]:enabled", {state:"attached"});
  assert.equal(await builds() - start, 1);
  const drawn = await labels.allTextContents();
  assert.equal(drawn.length, initial.length + 1);
  // A recalculation of the same model keeps the overlay.
  await page.locator("#op-temp").evaluate(el=>{
    el.value = "94";
    el.dispatchEvent(new Event("input", {bubbles:true}));
  });
  await page.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  assert.deepEqual(await labels.allTextContents(), drawn);
  // Same ids, separate project. No shell from the old session may survive.
  await replace("Public line B");
  assert.deepEqual(await labels.allTextContents(), initial);
});

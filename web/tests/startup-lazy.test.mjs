// After npm run build. Uses only the default public example and local WASM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { open } from "./workbench.mjs";
import { readFile } from "node:fs/promises";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine } from "../src/engine.ts";

const rows = "#mcp-tools-list .mcp-tool-btn";
const click = (page, id) => page.locator(id).evaluate(button => button.click());

test("opening Automation discovers the live schema once, preserving the selected payload", async t => {
  const page = await open(t);
  assert.equal(await page.locator(rows).count(), 0);
  initSync({module:await readFile(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
  assert.equal((await engine.init()).mode, "wasm");
  const {tools} = await engine.describeTools();
  await click(page,"#btn-open-mcp");
  await page.waitForSelector(rows,{timeout:30000});
  const seen = await page.locator(rows).evaluateAll(list => list.map(button => ({
    name:button.dataset.tool, description:button.querySelector(".mcp-tool-desc").textContent
  })));
  assert.deepEqual(seen,tools.map(({name,description})=>({name,description})));
  const example = tools.find(tool=>tool.name==="loadExample");
  await click(page,rows+'[data-tool="loadExample"]');
  assert.deepEqual(JSON.parse(await page.textContent("#mcp-schema-output")), example.inputSchema);
  const payload = await page.inputValue("#mcp-input");
  if (process.env.STARTUP_SHOTS) {
    await page.screenshot({path:process.env.STARTUP_SHOTS + "/tools.png"});
  }
  assert.equal(JSON.parse(payload).command,"loadExample");
  await click(page,'[data-close-modal="mcp-modal"]');
  await click(page,"#btn-open-mcp");
  assert.equal(await page.locator(rows+".active").count(),1);
  assert.equal(await page.inputValue("#mcp-input"),payload);
});

test("Automation requested during startup gets the catalog on engine readiness", async t => {
  const page = await open(t);
  let resume;
  const paused = new Promise(resolve=>{resume=resolve;});
  await page.route("**/*.wasm",async route=>{
    await paused;
    await route.fallback();
  },{times:1});
  try {
    await page.reload({waitUntil:"domcontentloaded"});
    await click(page,"#btn-open-mcp");
    assert.equal(await page.locator(rows).count(),0);
    assert.match(await page.textContent("#mcp-tool-count"),/Discovering/);
  } finally { resume(); }
  await page.waitForSelector(rows+"[data-tool=loadExample]",{state:"attached",timeout:30000});
  assert.match(await page.textContent("#mcp-tool-count"),/tools/);
});

test("closing and reopening Automation during discovery keeps one request and the current command", async t => {
  const page = await open(t);
  let requests = 0;
  let resume;
  const paused = new Promise(resolve=>{resume=resolve;});
  await page.route("**/mcp-catalog.worker-*.js", async route=>{
    requests++;
    await paused;
    await route.fallback();
  });
  const command = '{"command":"describeTools"}';
  try {
    await click(page,"#btn-open-mcp");
    await page.fill("#mcp-input",command);
    await click(page,'[data-close-modal="mcp-modal"]');
    await click(page,"#btn-open-mcp");
    assert.equal(await page.locator(rows).count(),0);
  } finally { resume(); }
  await page.waitForSelector(rows,{timeout:30000});
  assert.equal(requests,1);
  assert.equal(await page.inputValue("#mcp-input"),command);
});

test("a failed catalog worker uses the live engine without replacing the active model", async t => {
  const page = await open(t);
  const before = () => page.evaluate(()=>localStorage.getItem('stabileo-piping.autosave.v1'));
  const saved = await before();
  let seen = false;
  await page.route("**/mcp-catalog.worker-*.js", route=>{
    seen = true;
    return route.fulfill({contentType:"text/javascript",body:"self.postMessage({tools:[null]})"});
  });
  await click(page,"#btn-open-mcp");
  await page.waitForSelector(rows+"[data-tool=loadExample]",{timeout:30000});
  assert.ok(seen);
  assert.equal(await before(),saved);
  assert.ok(await page.isEnabled("#btn-export-md"));
});

test("static preview does not discover a live catalog in a second engine", async t => {
  const page = await open(t);
  await page.route("**/*.wasm", route=>route.abort());
  let count = 0;
  page.on("worker",worker=>{ if (worker.url().includes("mcp-catalog.worker-")) count++; });
  await page.reload();
  await page.waitForSelector("#engine-status.static",{state:"attached",timeout:30000});
  await click(page,"#btn-open-mcp");
  assert.match(await page.textContent("#mcp-tool-count"),/WASM required/);
  assert.equal(count,0);
  assert.equal(await page.locator(rows).count(),0);
});

test("a stalled catalog request is terminated before retrying with the live engine", async t => {
  const page = await open(t);
  await page.clock.install();
  await page.evaluate(() => {
    const Original = Worker;
    window.Worker = class extends Original {
      constructor(url, options) {
        if (!String(url).includes("mcp-catalog.worker-")) return new Original(url, options);
        return {terminate() { window.catalogClosed = true; }};
      }
    };
  });
  await click(page, "#btn-open-mcp");
  await page.fill("#mcp-input", '{"command":"loadExample"}');
  await page.clock.fastForward(31000);
  await page.locator(rows).first().waitFor();
  assert.equal(await page.evaluate(() => window.catalogClosed), true);
  assert.equal(await page.inputValue("#mcp-input"), '{"command":"loadExample"}');
  assert.ok(await page.isEnabled("#btn-export-md"));
});

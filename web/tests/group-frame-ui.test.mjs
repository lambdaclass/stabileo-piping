import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { open, save } from "./workbench.mjs";
import { draws } from "./group-frame.mjs";
import { line } from "./pressure-wall-models.mjs";

const stage = "#viewport-stage > canvas:first-child";

// A blank drawing buffer is not a usable retained view. Read back the
// actual scene, independent of the SVG and CSS backdrop in front of it.
async function canvasState(page) {
  return page.locator(stage).evaluate(canvas => {
    const out = document.createElement("canvas");
    out.width = out.height = 80;
    const ctx = out.getContext("2d");
    ctx.drawImage(canvas, 0, 0, 80, 80);
    const pixels = ctx.getImageData(0,0,80,80).data;
    return { width:canvas.width, height:canvas.height,
      colors:new Set(new Uint32Array(pixels.buffer)).size, content:out.toDataURL() };
  });
}

async function restoreContext(p) {
  await p.locator(stage).evaluate(canvas => new Promise((resolve,reject) => {
    const ext = canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
    if (!ext) return reject(Error("Context loss unavailable"));
    canvas.addEventListener("webglcontextlost", () => setTimeout(() => ext.restoreContext(), 50), {once:true});
    canvas.addEventListener("webglcontextrestored", () => resolve(true), {once:true});
    ext.loseContext();
  }));
}

async function steady(page) {
  await page.waitForTimeout(300);
  await page.waitForFunction(async () => {
    for(let i=0; i<4; i++) await new Promise(requestAnimationFrame);
    return true;
  });
  assert.equal(await draws(page),0);
  const state = await canvasState(page);
  assert.ok(state.colors > 2);
  return state;
}

test("a settled group dialog reuses a live frame and resumes after resize, context restoration and Escape", async t => {
  const p = await open(t);
  const network = line(64,8);
  await p.setInputFiles("#file-upload", {name:"line.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForSelector('#project-tree button[data-edge="64"]', {state:"attached"});
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const before = (await save(p)).network;
  await p.locator('#project-tree button[data-edge="1"]').click({modifiers:["ControlOrMeta"]});
  await p.click("#run-extend");
  assert.ok(await draws(p)>0);
  await p.click("#run-transform");
  const start = await steady(p);
  await p.fill("#gt-Y","0.25");
  assert.ok(await p.isEnabled("#gt-apply"));
  assert.deepEqual(await steady(p),start);
  await p.setViewportSize({width:1500,height:960});
  const resized = await steady(p);
  assert.notEqual(start.width,resized.width);
  assert.notEqual(resized.content,start.content);
  await restoreContext(p);
  const restored = await steady(p);
  assert.equal(restored.width,resized.width);
  await p.keyboard.press("Escape");
  await p.waitForSelector("#group-transform",{state:"detached"});
  assert.ok(await draws(p)>0);
  assert.deepEqual((await save(p)).network,before);
});

// Delay only the handoff of the File. The dialog, worker, exports, WASM and
// eventual result are real. Never send a cancelled job to a later worker.
async function gateImports(p) {
  await p.evaluate(() => {
    window.Worker = class extends Worker {
      postMessage(job, ...rest) {
        if (job.kind !== "import") return super.postMessage(job, ...rest);
        window.releaseImport = () => super.postMessage(job, ...rest);
      }
    };
  });
  return async (source = "../docs/examples/frame-rotation.json") => {
    await p.setInputFiles("#file-upload", source);
    await p.waitForSelector("#import-solve:modal");
  };
}

async function heldFrame(p) {
  // The periodic refresh can coincide with the first sample.
  const deadline = Date.now() + 5000;
  while (await draws(p)) assert.ok(Date.now() < deadline, "Import kept redrawing the previous scene");
  const state = await canvasState(p);
  assert.ok(state.colors > 2, "Import must retain a live drawing");
  return state;
}

async function png(p) {
  const [file] = await Promise.all([
    p.waitForEvent("download"), p.locator("#btn-export-png").evaluate(b => b.click()),
  ]);
  return readFile(await file.path());
}

test("an import retains the settled scene, refreshes on change and resumes on Escape", async t => {
  const p = await open(t);
  const start = await gateImports(p);
  const before = await save(p);
  // Wait for the drawing HUD and its font metrics to settle before the
  // baseline export. The label layout reserves space for these controls.
  await p.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
  });
  await p.locator("#btn-import").focus();
  const image = await png(p);
  await start();
  const held = await heldFrame(p);
  assert.ok(await draws(p, 1200) > 0, "Long imports still refresh the scene");
  await p.waitForFunction(() => document.querySelector("#import-solve time").textContent !== "0 s");
  assert.deepEqual(await heldFrame(p), held);
  if (process.env.HOLD_SHOTS) await p.screenshot({path:process.env.HOLD_SHOTS+"/import.png"});
  assert.ok(image.equals(await png(p)), "PNG export must still draw the full scene");
  await p.setViewportSize({width:1500,height:960});
  const resized = await heldFrame(p);
  assert.notEqual(held.width, resized.width);
  await restoreContext(p);
  assert.equal((await heldFrame(p)).width, resized.width);
  await p.keyboard.press("Escape");
  await p.waitForSelector("#import-solve",{state:"detached"});
  assert.equal(await p.evaluate(() => document.activeElement?.id), "btn-import");
  assert.ok(await draws(p) > 0);
  assert.deepEqual(await save(p), before);
});

test("import preserves animation, reports errors and draws the replacement project", async t => {
  const p = await open(t);
  const start = await gateImports(p);
  const before = await save(p);
  await p.click("#btn-deformed");
  await p.click("#btn-deform-animate");
  await start();
  await p.waitForTimeout(350);
  assert.ok(await draws(p) > 0, "Deformation must continue during import");
  await p.click("#import-solve button");
  await p.waitForSelector("#import-solve",{state:"detached"});
  await p.click("#btn-deform-animate");
  await p.click("#btn-deformed");
  await start({name:"broken.json",mimeType:"application/json",buffer:Buffer.from("{")});
  await heldFrame(p);
  await p.evaluate(() => window.releaseImport());
  await p.locator("#toast-stack .toast").filter({hasText:"Import Error"}).waitFor();
  assert.ok(await draws(p) > 0);
  assert.deepEqual(await save(p), before);
  await start();
  const old = await heldFrame(p);
  await p.evaluate(() => window.releaseImport());
  await p.locator("#network-title").filter({hasText:"Frame rotation demo"}).waitFor();
  assert.ok(await draws(p) > 0);
  assert.notEqual((await canvasState(p)).content, old.content);
  assert.equal((await save(p)).network.name, "Frame rotation demo");
});

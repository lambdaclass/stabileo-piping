import assert from "node:assert/strict";
import test from "node:test";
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
  await p.locator(stage).evaluate(canvas => new Promise((resolve,reject) => {
    const ext = canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
    if (!ext) return reject(Error("Context loss unavailable"));
    canvas.addEventListener("webglcontextlost", () => setTimeout(() => ext.restoreContext(), 50), {once:true});
    canvas.addEventListener("webglcontextrestored", () => resolve(true), {once:true});
    ext.loseContext();
  }));
  const restored = await steady(p);
  assert.equal(restored.width,resized.width);
  await p.keyboard.press("Escape");
  await p.waitForSelector("#group-transform",{state:"detached"});
  assert.ok(await draws(p)>0);
  assert.deepEqual((await save(p)).network,before);
});

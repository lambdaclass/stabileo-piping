import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open } from "./workbench.mjs";

const ao = "[data-display=ambientOcclusion]";
const waitState = (p, state) => p.waitForSelector(`#viewport-stage[data-occlusion-state=${state}]`);
const exportImage = async (p, action) => {
  const [file] = await Promise.all([p.waitForEvent("download"), action()]);
  return readFile(await file.path());
};

test("Studio defers contact shading for zoom, preserves the PNG and restores the exact shaded view", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  const errors = [];
  p.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await p.click("[data-mode=model]");
  await p.click("#display-menu > summary");
  await p.check(ao);
  await p.click("#display-menu > summary");
  await waitState(p, "active");
  const builds = await p.getAttribute("#viewport-stage", "data-scene-builds");

  // Take the drawing buffer and trigger the real export on the first frame
  // after a wheel event. The export can itself take longer than the debounce.
  const during = await exportImage(p, () => p.evaluate(async () => {
    const stage = document.querySelector("#viewport-stage");
    const canvas = stage.querySelector("canvas");
    const r = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new WheelEvent("wheel", {
      clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: -180, cancelable: true,
    }));
    await new Promise(requestAnimationFrame);
    if (stage.dataset.occlusionState !== "paused") throw new Error("Zoom did not pause occlusion");
    window.zoomFrame = canvas.toDataURL();
    document.querySelector("#btn-export-png").click();
  }));
  assert.ok(await p.isChecked(ao));
  await waitState(p, "active");
  const after = await exportImage(p, () => p.locator("#btn-export-png").evaluate(b => b.click()));
  assert.ok(during.equals(after), "PNG captured while moving must still contain the full Studio shading");
  const check = await p.evaluate(async selector => {
    const canvas = document.querySelector("#viewport-stage canvas");
    const shaded = canvas.toDataURL();
    const toggle = document.querySelector(selector);
    toggle.click();
    await new Promise(requestAnimationFrame);
    const plain = canvas.toDataURL();
    toggle.click();
    await new Promise(requestAnimationFrame);
    return { paused: window.zoomFrame === plain, distinct: shaded !== plain, restored: canvas.toDataURL() === shaded };
  }, ao);
  assert.deepEqual(check, { paused: true, distinct: true, restored: true });
  assert.equal(await p.getAttribute("#viewport-stage", "data-scene-builds"), builds);
  assert.deepEqual(errors, []);
});

test("camera motion reuses the light's shadow map, while changing the rig or its casters invalidates it", async t => {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  await p.click("[data-mode=model]");
  await p.click("#display-menu > summary");
  await p.check("[data-display=shadows]");
  await p.check(ao);
  await p.click("#display-menu > summary");
  await waitState(p, "active");

  const passes = await p.evaluate(async () => {
    const stage = document.querySelector("#viewport-stage");
    const canvas = stage.querySelector("canvas");
    const gl = canvas.getContext("webgl2");
    const frame = () => new Promise(requestAnimationFrame);
    const clear = gl.clear;
    // Count actual offscreen depth passes, separately from the colour draw.
    const work = [];
    gl.clear = function(mask) {
      if ((mask & gl.DEPTH_BUFFER_BIT) && gl.getParameter(gl.FRAMEBUFFER_BINDING)) {
        const [, , width, height] = gl.getParameter(gl.VIEWPORT);
        work.push(width === canvas.width && height === canvas.height ? "occlusion" : "shadow");
      }
      clear.call(this, mask);
    };
    try {
      const box = canvas.getBoundingClientRect();
      for (let i = 0; i < 4; i++) {
        canvas.dispatchEvent(new WheelEvent("wheel", {
          clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, deltaY: -60, cancelable: true,
        }));
        await frame();
      }
      const motion = work.splice(0);
      const deadline = performance.now() + 10000;
      do { await frame(); } while (stage.dataset.occlusionState === "paused" && performance.now() < deadline);
      const settled = work.splice(0);
      await frame();
      await frame();
      const idle = work.splice(0);
      const light = document.querySelector("#light-azimuth");
      light.value = "45";
      light.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
      const turned = work.splice(0);
      document.querySelector("[data-display=supports]").click();
      await frame();
      const supports = work.splice(0).sort();
      return { motion, settled, idle, turned, supports };
    } finally {
      gl.clear = clear;
    }
  });
  assert.deepEqual(passes, {
    motion: [], settled: ["occlusion"], idle: [], turned: ["shadow"], supports: ["occlusion", "shadow"],
  });
});

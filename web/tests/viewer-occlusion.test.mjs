import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const ao = "[data-display=ambientOcclusion]";
const menu = "#display-menu > summary";

// Read only the drawing buffer so HTML tags and popovers cannot affect the comparison.
const frame = p => p.locator("[data-light-rig] canvas").first().evaluate(async canvas => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return canvas.toDataURL();
});

test("Studio occlusion shades the HX-201 pump, survives a saved view and leaves result and CAD colours alone", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  const errors = [];
  p.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await p.setViewportSize({ width: 1540, height: 990 });
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.waitForFunction(() => document.querySelector("[data-example=industrial-station]").ariaPressed === "true");
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const model = await save(p);
  await p.selectOption("#quick-select", "edge:4");
  await p.click("#btn-zoom-selection");
  await p.waitForTimeout(650);
  await p.click(menu);
  assert.equal(await p.isChecked(ao), false);
  // The contact shading is independent of the directional shadow map.
  await p.uncheck("[data-display=shadows]");
  const builds = () => p.getAttribute("[data-scene-builds]", "data-scene-builds");
  const initial = await builds();
  const before = await frame(p);
  await p.check(ao);
  const after = await frame(p);
  assert.equal(await builds(), initial);
  assert.equal(await p.inputValue("#quick-select"), "edge:4");
  const diff = await p.evaluate(async images => {
    const [a,b] = await Promise.all(images.map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height).data;
    }));
    let darker = 0, lighter = 0, unchanged = 0;
    for (let i = 0; i < a.length; i += 4) {
      const delta = a[i] + a[i+1] + a[i+2] - b[i] - b[i+1] - b[i+2];
      if (delta > 24) darker++;
      if (delta < -24) lighter++;
      if (delta === 0) unchanged++;
    }
    return { darker, lighter, unchanged: unchanged / (a.length / 4) };
  }, [before, after]);
  assert.ok(diff.darker > 1000 && diff.lighter < 10 && diff.unchanged > .5, JSON.stringify(diff));

  await p.click(menu);
  await p.click("#view-tools > summary");
  await p.fill("#view-name", "Pump detail");
  await p.click("#view-save");
  await p.click("#view-tools > summary");
  await p.click(menu);
  await p.uncheck(ao);
  assert.ok(await frame(p) === before, "turning off occlusion restores the drawing");
  await p.click("[data-finish=cad]");
  const cad = await frame(p);
  await p.click("[data-finish=studio]");
  await p.click(menu);
  await p.click("[data-mode=stress]");
  const stress = await frame(p);
  await p.click("[data-mode=model]");
  await p.click("#view-tools > summary");
  await p.click("#view-open");
  await p.click("#view-tools > summary");
  assert.ok(await p.isChecked(ao));
  await p.click("[data-mode=stress]");
  await p.click(menu);
  await p.waitForSelector(ao + ":disabled");
  assert.ok(await frame(p) === stress, "no occlusion on stress results");
  await p.click(menu);
  await p.click("[data-mode=model]");
  await p.click(menu);
  await p.click("[data-finish=cad]");
  assert.ok(await p.isDisabled(ao));
  assert.ok(await frame(p) === cad, "no occlusion on CAD colours");
  await p.click("[data-finish=studio]");
  await p.click(menu);
  await p.click("[data-render-style=xray]");
  assert.ok(await p.isDisabled(ao));
  await p.click("[data-render-style=edges]");
  assert.ok(await p.isEnabled(ao) && await p.isChecked(ao));
  assert.deepEqual(await save(p), model);
  assert.deepEqual(errors, []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

// UI theme and the Paper finish are independent settings. Exercise both
// the pale drawing background and the normal shaded plant in the light UI.
for (const [theme, paper, deviceScaleFactor] of [
  ["light", false, 1], ["dark", false, 1], ["light", true, 1],
  ["light", false, 1.25], ["dark", true, 2],
]) test(`${theme} UI · ${paper ? "Paper" : "Plant"} · ${deviceScaleFactor}× keeps pipes on the first frame after resize`, async t => {
  const p = await open(t, {deviceScaleFactor});
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1440,height:900});
  if (theme === "dark") await p.click("#toggle-theme");
  if (paper) {
    await p.click("#display-menu summary");
    await p.click("[data-finish=paper]");
    await p.click("#display-menu summary");
  }
  assert.equal(await p.getAttribute("html","data-theme"),theme);
  assert.equal(await p.getAttribute("[data-finish=paper]","aria-pressed"),String(paper));
  assert.equal(await p.evaluate(()=>window.devicePixelRatio),deviceScaleFactor);
  const before = await save(p);
  // A normal screenshot may miss a single blank frame. Observe after the
  // viewer has resized its WebGL canvas but before that resize is painted.
  await p.evaluate(async () => {
    const stage = document.getElementById("viewport-stage");
    const canvas = stage.querySelector("canvas");
    const probe = document.createElement("canvas");
    probe.width = 256;
    probe.height = 144;
    const ctx = probe.getContext("2d",{willReadFrequently:true});
    const samples = window.paintSamples = [];
    await new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const observer = new ResizeObserver(() => {
      if (stage.clientWidth < 100 || stage.clientHeight < 100) return;
      ctx.clearRect(0,0,probe.width,probe.height);
      ctx.drawImage(canvas,0,0,probe.width,probe.height);
      const pixels = ctx.getImageData(0,0,probe.width,probe.height).data;
      // Sample only the WebGL layer so HTML
      // tags, the axis gizmo and the pale CSS background cannot mask a gap.
      let bright = 0, dark = 0;
      for (let i=0;i<pixels.length;i+=4) {
        if (pixels[i+3] === 0) continue;
        if (pixels[i+2] > 120) bright++;
        if (pixels[i+2] < 100) dark++;
      }
      samples.push({width:canvas.width,height:canvas.height,bright,dark,
        fits:canvas.width===Math.floor(stage.clientWidth * devicePixelRatio) &&
          canvas.height===Math.floor(stage.clientHeight * devicePixelRatio)});
    });
    observer.observe(stage);
  });
  await p.waitForFunction(()=>window.paintSamples.length>0);
  for (const action of ["#pipe-stress","button[data-layout=drawing]","button[data-layout=split]",
      "#toggle-properties","#toggle-properties",null,"[data-workspace=model]"]) {
    const count = await p.evaluate(()=>window.paintSamples.length);
    if (action) await p.click(action);
    else await p.setViewportSize({width:1366,height:768});
    await p.waitForFunction(n=>window.paintSamples.length>n,count);
  }
  const samples = await p.evaluate(()=>window.paintSamples);
  assert.ok(samples.length >= 8);
  assert.ok(samples.every(s=>s.fits && s.bright>0 && s.dark>0),JSON.stringify(samples));
  assert.deepEqual((await save(p)).network,before.network);
});

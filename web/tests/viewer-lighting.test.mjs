import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import {
  DEFAULT_LIGHTING, formatLighting, isDefaultLighting, lightIntensities, sanitizeLighting, turnOffset,
} from "../src/viewer-lighting.ts";

test("default lighting reproduces the built-in rig and only Studio model colours are adjusted", () => {
  assert.deepEqual(lightIntensities(false, true, DEFAULT_LIGHTING), { key: 1.8, fill: 0.28 });
  assert.deepEqual(lightIntensities(true, true, DEFAULT_LIGHTING), { key: 2.15, fill: 0.86 });
  const strong = { keyLight: 200, fillLight: 0, lightAzimuth: 90 };
  assert.deepEqual(lightIntensities(false, true, strong), { key: 3.6, fill: 0 });
  assert.deepEqual(lightIntensities(false, false, strong), { key: 1.8, fill: 0.28 });
  assert.deepEqual(turnOffset(0.55, -0.42, 0), [0.55, -0.42]);
  const [x, y] = turnOffset(1, 0, 90);
  assert.ok(Math.abs(x) < 1e-12 && Math.abs(y - 1) < 1e-12);
});

test("old or damaged display records fall back to the defaults and stay in range", () => {
  assert.deepEqual(sanitizeLighting(undefined), DEFAULT_LIGHTING);
  assert.deepEqual(sanitizeLighting({ style: "solid" }), DEFAULT_LIGHTING);
  assert.deepEqual(sanitizeLighting({ keyLight: "150", fillLight: NaN, lightAzimuth: null }), DEFAULT_LIGHTING);
  assert.deepEqual(sanitizeLighting({ keyLight: 900, fillLight: -5, lightAzimuth: -720 }), { keyLight: 200, fillLight: 0, lightAzimuth: -180 });
  assert.ok(isDefaultLighting(sanitizeLighting({})));
  assert.equal(formatLighting("keyLight", 135), "135 %");
  assert.deepEqual([0, 45, -90].map(v => formatLighting("lightAzimuth", v)), ["0°", "+45°", "−90°"]);
});

const rig = p => p.evaluate(() => {
  const stage = document.querySelector("[data-light-rig]");
  return { rig: stage.dataset.lightRig.split(" ").map(Number), builds: stage.dataset.sceneBuilds };
});
const example = async (p, name) => {
  await p.click("#example-summary");
  await p.click(`[data-example="${name}"]`);
  await p.waitForFunction(n => document.querySelector(`[data-example="${n}"]`).ariaPressed === "true", name);
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
};
const state = p => p.evaluate(() => Object.fromEntries(["light-key", "light-fill", "light-azimuth"].map(id => {
  const input = document.getElementById(id);
  return [id, [input.value, input.getAttribute("aria-valuetext"), document.getElementById(id + "-value").textContent]];
})));

test("Studio light sliders change the rig by keyboard without rebuilding the scene or touching the model", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1540, height: 960 });
  await example(p, "industrial-station");
  const model = await save(p);
  await p.click("#display-menu > summary");
  assert.equal(await p.locator("#light-key").isEnabled(), true);
  assert.equal(await p.locator("#light-reset").isDisabled(), true);
  const base = await rig(p);
  assert.deepEqual(base.rig, [1.8, 0.28, 0]);
  const canvas = p.locator("[data-light-rig] canvas").first();
  const before = await canvas.screenshot();

  // Keyboard only: arrows step 5, Home and End reach the limits.
  await p.focus("#light-key");
  await p.keyboard.press("ArrowRight");
  assert.deepEqual((await state(p))["light-key"], ["105", "105 %", "105 %"]);
  await p.keyboard.press("Home");
  assert.deepEqual((await rig(p)).rig, [0, 0.28, 0]);
  await p.waitForTimeout(150);
  assert.notDeepEqual(await canvas.screenshot(), before);
  await p.keyboard.press("End");
  await p.keyboard.press("Tab");
  assert.equal(await p.evaluate(() => document.activeElement.id), "light-fill");
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("Tab");
  for (let i = 0; i < 9; i++) await p.keyboard.press("ArrowRight");
  assert.deepEqual(await state(p), {
    "light-key": ["200", "200 %", "200 %"],
    "light-fill": ["90", "90 %", "90 %"],
    "light-azimuth": ["45", "+45°", "+45°"],
  });
  const moved = await rig(p);
  assert.deepEqual(moved.rig, [3.6, 0.252, 45]);
  assert.equal(moved.builds, base.builds, "sliders must not rebuild the scene");

  // Inspection lighting keeps its own base levels under the same gains.
  await p.check('[data-display="inspection"]');
  assert.deepEqual((await rig(p)).rig, [4.3, 0.774, 45]);
  await p.uncheck('[data-display="inspection"]');

  // Other appearances and result colours keep the built-in rig; the values are kept, not applied.
  await p.click('[data-finish="cad"]');
  assert.equal(await p.locator("#light-key").isDisabled(), true);
  assert.deepEqual((await rig(p)).rig, [1.8, 0.28, 0]);
  await p.click('[data-finish="studio"]');
  assert.deepEqual((await rig(p)).rig, [3.6, 0.252, 45]);
  assert.equal(await p.locator("#light-key").isEnabled(), true);

  // A saved view carries the lighting.
  await p.click("#view-tools > summary");
  await p.fill("#view-name", "lit");
  await p.click("#view-save");
  const builds = (await rig(p)).builds;
  if (!await p.locator("#display-menu").evaluate(d => d.open)) await p.click("#display-menu > summary");
  await p.focus("#light-azimuth");
  await p.keyboard.press("Tab");
  assert.equal(await p.evaluate(() => document.activeElement.id), "light-reset");
  await p.keyboard.press("Enter");
  assert.deepEqual((await rig(p)).rig, [1.8, 0.28, 0]);
  assert.equal((await rig(p)).builds, builds);
  assert.equal(await p.locator("#light-reset").isDisabled(), true);
  assert.equal(await p.evaluate(() => document.activeElement.id), "light-key");
  assert.deepEqual((await state(p))["light-azimuth"], ["0", "0°", "0°"]);
  const openView = async name => {
    if (!await p.locator("#view-tools").evaluate(d => d.open)) await p.click("#view-tools > summary");
    await p.selectOption("#saved-views", name);
    await p.click("#view-open");
  };
  await openView("lit");
  assert.deepEqual((await rig(p)).rig, [3.6, 0.252, 45]);
  assert.deepEqual((await state(p))["light-fill"], ["90", "90 %", "90 %"]);
  assert.deepEqual(await save(p), model, "lighting is display only");

  // A view stored before adjustable lighting has no light values: it opens on the built-in rig.
  await p.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith("piping.views.v1."));
    const [[, view]] = JSON.parse(localStorage.getItem(key));
    const { keyLight, fillLight, lightAzimuth, ...display } = view.display;
    localStorage.setItem(key, JSON.stringify([["old", { ...view, display }]]));
  });
  await example(p, "loop-network");
  await example(p, "industrial-station");
  assert.deepEqual((await rig(p)).rig, [3.6, 0.252, 45]);
  await openView("old");
  assert.deepEqual((await rig(p)).rig, [1.8, 0.28, 0]);
  assert.deepEqual((await state(p))["light-key"], ["100", "100 %", "100 %"]);
});

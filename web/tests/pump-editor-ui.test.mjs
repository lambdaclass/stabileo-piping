import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { download, open, save } from "./workbench.mjs";

const edge = d => d.network.edges.find(e => e.id === 18);
const pump = d => d.evaluation.hydraulics.edges.find(e => e.edgeId === 18).pump;
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const dialog = "#process-hydraulics-dialog";
const submit = "#process-hydraulics-save";
const points = "#ph-pump-points";

async function fixture(t, precise = false) {
  const p = await open(t);
  await p.setViewportSize({ width: 1500, height: 970 });
  const d = JSON.parse(readFileSync("../docs/examples/cooling-water-p101.json", "utf8"));
  d.network.name = "Cooling water · pump input check";
  d.network.fluid.name = "CW-602";
  d.network.conditions[0].pressurePa = 400001;
  const curve = {
    speedRatio: 1, impellerDiameterRatio: 1, npshRequiredFactor: 1,
    points: [
      { flowM3S: 0, headM: 34, efficiency: 0, npshRequiredM: 2 },
      { flowM3S: precise ? .01012345678901234 : .01, headM: 32, efficiency: precise ? .78 : .72, npshRequiredM: 2.3 },
      { flowM3S: .02, headM: 28, efficiency: precise ? .78000000000001 : .78, npshRequiredM: precise ? 2.8 : 50 },
      { flowM3S: .04, headM: 10, efficiency: .55, npshRequiredM: precise ? 5 : 55 },
    ],
  };
  edge(d).hydraulicData = { temperatureC: 32, pressureAbsPa: 400001, pumpCurve: curve };
  await p.setInputFiles("#file-upload", { name: "pump.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(d)) });
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, d.network.name);
  await ready(p);
  await p.selectOption("#quick-select", "edge:18");
  const before = await save(p);
  assert.ok(await p.isDisabled("#ed-e-dhead"));
  await p.click("#btn-ed-hydraulics");
  await p.waitForSelector(points);
  return { p, before };
}

async function accept(p) {
  const closed = p.locator(dialog).evaluate(el => new Promise(resolve => el.addEventListener("close", () => resolve(true), { once: true })));
  await p.click(submit);
  await p.waitForSelector(dialog, { state: "hidden" });
  await closed;
  await ready(p);
  return save(p);
}

async function invalid(p, message) {
  await p.click(submit);
  await p.locator("#process-hydraulics-error").filter({ hasText: message }).waitFor();
  assert.ok(await p.isVisible(dialog));
}

test("a missing NPSHr cell cannot change a failing pump into a pass", async t => {
  const { p, before } = await fixture(t);
  assert.equal(before.evaluation.designVerdict, "fail");
  assert.ok(pump(before).npshMarginM < -9);
  const text = await p.inputValue(points);
  await p.fill(points, text.replace("72, 28, 78, 50", "72, 28, 78,"));
  await invalid(p, /Row 3, column 4/);
  if (process.env.PUMP_EDITOR_SHOTS) {
    await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
    await p.screenshot({ path: join(process.env.PUMP_EDITOR_SHOTS, "pump-empty.png") });
  }
  await p.click("#process-hydraulics-cancel");
  assert.deepEqual((await save(p)).network, before.network);
  await p.click("#btn-ed-hydraulics");
  await p.fill(points, text.replace("72, 28, 78, 50", "72, 28, 78, 0"));
  const after = await accept(p);
  assert.equal(pump(after).npshRequiredM, 0);
  assert.ok(pump(after).npshMarginM > 40);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, before.network);
});

test("editing temperature keeps the pump curve, pressure and best efficiency point", async t => {
  const { p, before } = await fixture(t, true);
  assert.equal(pump(before).bepPercent, 100);
  await p.fill("#ph-edge-t", "33");
  const after = await accept(p);
  const expected = structuredClone(before);
  edge(expected).hydraulicData.temperatureC = 33;
  assert.deepEqual(after.network, expected.network);
  assert.equal(pump(after).bepPercent, 100);
});

test("a change of speed requires review of a carried factor and switching to parabolic is explicit", async t => {
  const { p } = await fixture(t);
  await p.fill("#ph-pump-n", "0.99");
  await invalid(p, /factor/);
  await p.check("#ph-keep-factor");
  const changed = await accept(p);
  assert.equal(edge(changed).hydraulicData.pumpCurve.speedRatio, .99);
  await p.click("#btn-ed-hydraulics");
  await p.selectOption("#ph-pump-model", "parabolic");
  await invalid(p, /removal/);
  await p.check("#ph-discard-table");
  const after = await accept(p);
  assert.equal(edge(after).hydraulicData.pumpCurve, undefined);
  assert.ok(await p.isEnabled("#ed-e-dhead"));
});

test("a change of fluid temperature preserves the assigned name and pressure", async t => {
  const { p, before } = await fixture(t);
  await p.click("#process-hydraulics-cancel");
  await p.click("#tab-button-cases");
  await p.click("#btn-hydraulic-fluid");
  await p.fill("#ph-fluid-t", "33");
  const after = await accept(p);
  assert.equal(after.network.conditions[0].temperatureC, 33);
  assert.equal(after.network.fluid.name, "CW-602");
  assert.equal(after.network.conditions[0].pressurePa, before.network.conditions[0].pressurePa);
});

test("cancelling a preset replacement preserves drafts and a custom point clears the preset label", async t => {
  const { p } = await fixture(t);
  const original = await p.inputValue(points);
  const menu = "#ph-pump-model";
  p.once("dialog", d => d.dismiss());
  await p.selectOption(menu, { index: 2 });
  assert.equal(await p.inputValue(menu), "custom");
  assert.equal(await p.inputValue(points), original);
  p.once("dialog", d => d.accept());
  await p.selectOption(menu, { index: 2 });
  assert.match(await p.innerText("#ph-pump-description"), /example curve/);
  await p.fill(points, original);
  assert.equal(await p.inputValue(menu), "custom");
  await p.fill("#ph-edge-t", "1e-999");
  await invalid(p, /finite number/);
  await p.click("#process-hydraulics-cancel");
});

test("missing NPSHr blocks approval on screen, in the saved result and in the report", async t => {
  const { p } = await fixture(t);
  await p.fill("#ph-pump-n", "0.99");
  await p.fill("#ph-pump-npsh", "");
  const held = await accept(p);
  assert.equal(held.evaluation.requireNpshPositive, true);
  assert.equal(held.evaluation.designVerdict, "incomplete");
  assert.equal(held.evaluation.overallPass, false);
  assert.equal(held.evaluation.feasible, false);
  assert.equal(pump(held).npshMarginM, undefined);
  assert.equal(held.evaluation.hydraulics.pumps.find(e => e.edgeId === 18).cavitating, false);
  await p.click("#tab-button-issues");
  const issue = p.locator("#issues-list .issue-item").filter({ hasText: "the NPSH margin cannot be verified" });
  await issue.waitFor();
  assert.match(await issue.innerText(), /Review/i);
  if (process.env.PUMP_EDITOR_SHOTS) {
    await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await p.screenshot({ path: join(process.env.PUMP_EDITOR_SHOTS, "pump-held.png") });
  }
  const md = await download(p, () => p.locator("#btn-export-md").evaluate(btn => btn.click()));
  assert.match(md, /\*\*Design Check:\*\* INCOMPLETE \(required NPSH margin unavailable/);
  assert.match(md, /\*\*Overall Coupled Evaluation\*\* \| \*\*INCOMPLETE\*\*/);
  assert.match(md, /\| 18 \|[^\n]*\| INCOMPLETE \|/);
  await p.locator("#btn-show-hydraulics").evaluate(btn => btn.click());
  await p.click('[data-htab="pumps"]');
  const row = p.locator('#hydraulics-pumps-table [data-select-edge="18"]');
  await row.scrollIntoViewIfNeeded();
  assert.match(await row.innerText(), /Incomplete/);
  await p.click("#btn-undo");
  await ready(p);
  const original = await save(p);
  assert.equal(original.evaluation.designVerdict, "fail");
  assert.ok(pump(original).npshMarginM < 0);
});

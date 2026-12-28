import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open, save, download } from "./workbench.mjs";

const rack = fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url));
const dialog = "#support-comparison";
const toggle = "#btn-compare-support";
const picker = dialog + " select";
const csv = dialog + " .comparison-tools button";
const body = dialog + " tbody";
const row = (p, i) => p.locator(body + " tr").nth(i - 1);

async function setup(t) {
  const p = await open(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.setInputFiles("#file-upload", rack);
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await p.click("#pipe-stress");
  await p.selectOption("#quick-select", "node:3");
  await p.click('[data-invoke="btn-reactions"]');
  await p.selectOption("#case-select", "susHeld:HOT");
  return p;
}

test("One support has four rows even when the report is pinned. Locate the right row by case", async t => {
  const p = await setup(t);
  const before = await save(p);
  const origin = await p.inputValue("#add-from-node");
  await p.selectOption("#report-case-select", "exp:HOT");
  await p.click(toggle);
  assert.equal(await p.inputValue(picker), "3");
  assert.equal(await p.locator(body + " tr").count(), 4);
  assert.equal(await p.locator(body + " button").count(), 3);
  assert.equal(await p.textContent(body + " [aria-current]"), "L3 SUS");
  for (const [i, fz] of [[1, "0.76"], [2,"0.80"], [3,"0.97"], [4,"—"]]) {
    assert.equal(await row(p, i).locator("td").nth(4).textContent(), fz);
  }
  const out = await download(p, () => p.click(csv));
  assert.match(out, /N3 · Corner hanger/);
  assert.match(out, /Global axes, Z up/);
  assert.match(out, /L3 SUS,W\+P1 \(held\),0\.00,0\.00,0\.97/);
  assert.match(out, /L4 EXP,.*—,.*EXP range reactions/);
  await row(p, 2).locator("button").press("Enter");
  assert.ok(await p.isHidden(dialog));
  assert.equal(await p.inputValue("#report-case-select"), "sus:HOT");
  assert.equal(await p.inputValue("#case-select"), "sus:HOT");
  assert.equal(await p.getAttribute("#report-body [aria-current]", "data-locate-id"), "3");
  assert.equal(await p.inputValue("#add-from-node"), origin);
  assert.deepEqual((await save(p)).network, before.network);
});

test("Compare another support without moving the model until a case is chosen. Preserve all cases and display units", async t => {
  const p = await setup(t);
  await p.selectOption("#report-case-select", "__all");
  await p.click("#btn-units");
  await p.click(toggle);
  await p.selectOption(picker, "1");
  assert.equal(await p.inputValue("#quick-select"), "node:3");
  const original = p.locator('#report-body [data-locate-id="1"][data-locate-case="ope:HOT"]').locator("xpath=ancestor::tr");
  const numbers = r => r.locator("td.num").allTextContents();
  assert.deepEqual(await numbers(row(p, 1)), await numbers(original));
  const out = await download(p, () => p.click(csv));
  assert.match(out, /N1 · /);
  assert.match(out, /FZ \(lb\).*MZ \(ft·lb\)/);
  await p.keyboard.press("Escape");
  assert.equal(await p.inputValue("#quick-select"), "node:3");
  assert.equal(await p.inputValue("#case-select"), "susHeld:HOT");
  await p.click(toggle);
  await p.selectOption(picker, "1");
  await row(p, 1).locator("button").click();
  assert.equal(await p.inputValue("#case-select"), "ope:HOT");
  assert.equal(await p.inputValue("#report-case-select"), "__all");
  assert.equal(await p.inputValue("#quick-select"), "node:1");
  assert.ok(await original.locator("button").evaluate(el => el === document.activeElement));
});

test("Narrow layout keeps the six component labels and notes readable, and a unit change invalidates the comparison", async t => {
  const p = await setup(t);
  await p.selectOption("#report-case-select", "__selected");
  await p.click("#toggle-theme");
  await p.click(toggle);
  for (const width of [470, 390]) {
    await p.setViewportSize({ width, height: 920 });
    assert.ok(await p.locator(dialog + " .table-wrap").evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(await row(p, 3).locator("td.num").evaluateAll(cells => cells.map(c => {
      if (c.scrollHeight > c.clientHeight || getComputedStyle(c, "::before").content === "none") return null;
      return c.dataset.component;
    })), ["FX (kN)", "FY (kN)", "FZ (kN)", "MX (kN·m)", "MY (kN·m)", "MZ (kN·m)"]);
    assert.equal(await row(p, 4).locator("td:last-child").evaluate(c => c.scrollHeight <= c.clientHeight), true);
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await row(p, 2).locator("button").click();
  assert.equal(await p.inputValue("#report-case-select"), "__selected");
  assert.equal(await p.inputValue("#case-select"), "sus:HOT");
  await p.click(toggle);
  await p.evaluate(() => document.querySelector("#btn-units").click());
  assert.ok(await p.isHidden(dialog));
  await p.click(toggle);
  assert.match(await p.innerText(dialog), /FX \(lb\)/);
  await p.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/pressure-elbow.json", import.meta.url)));
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("elbow"));
  assert.ok(await p.isHidden(dialog));
});

test("Saved previews preserve the source label and withhold comparison without a linked calculation", async t => {
  const p = await setup(t);
  const saved = await save(p);
  await p.route("**/*.wasm", route => route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  const upload = async () => {
    await p.setInputFiles("#file-upload", { name: "rack.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
    await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, saved.network.name);
    await p.click("#pipe-stress");
    await p.click('[data-invoke="btn-reactions"]');
  };
  await upload();
  await p.click(toggle);
  await p.selectOption(picker, "3");
  assert.match(await download(p, () => p.click(csv)), /Saved preview/);
  await p.keyboard.press("Escape");
  delete saved.calculationRecord;
  delete saved.solvedBy;
  saved.network.name = "Unlinked rack";
  await upload();
  assert.ok(await p.isHidden(toggle));
});

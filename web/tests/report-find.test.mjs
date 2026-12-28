import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open, download } from "./workbench.mjs";
import { reportLine } from "./pressure-wall-models.mjs";

const field = "#report-query";
const marked = "#report-body button[data-locate-id][aria-current]";
const csv = p => download(p, () => p.click("#btn-report-csv"));
const sample = name => fileURLToPath(new URL("../../docs/examples/" + name + ".json", import.meta.url));

async function model(t, report, file = sample("rack-restraints")) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1440, height: 900 });
  const title = await p.textContent("#network-title");
  await p.setInputFiles("#file-upload", file);
  await p.waitForFunction(old => document.querySelector("#network-title").textContent !== old, title);
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await p.click("#pipe-stress");
  await p.click('[data-invoke="btn-reactions"]');
  await p.selectOption("#report-select", report);
  await p.selectOption("#report-case-select", "__all");
  await p.keyboard.press("Control+f");
  assert.equal(await p.evaluate(() => document.activeElement.id), "report-query");
  return p;
}

async function visit(p, key, target, point, press = "Enter") {
  await p.keyboard.press(press);
  assert.equal(await p.inputValue("#case-select"), key);
  assert.equal(await p.inputValue("#quick-select"), target);
  const row = p.locator(marked);
  assert.equal(await row.count(), 1);
  assert.equal(await row.getAttribute("data-locate-case"), key);
  assert.equal(await row.getAttribute("data-locate-point"), point ?? null);
  assert.ok(await p.locator(field).evaluate(el => el === document.activeElement));
  assert.ok(await row.evaluate(el => {
    const box = el.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return at === el && box.top >= document.getElementById("report-find").getBoundingClientRect().bottom;
  }), "Current result must be visible below both headers");
}

test("Reactions distinguish held and installed loads, wrap and leave the case list and CSV intact", async t => {
  const p = await model(t, "restraints");
  const before = await csv(p);
  const bodies = await p.locator("#report-body tbody").elementHandles();
  const captions = await p.locator("#report-body .report-caption").allTextContents();
  await p.fill(field, "N3");
  await visit(p, "ope:HOT", "node:3");
  await visit(p, "sus:HOT", "node:3");
  await visit(p, "susHeld:HOT", "node:3");
  assert.match(await p.textContent("#report-count"), /L3 · N3/);
  assert.match(await p.textContent(".viewer-selection-card"), /0\.97 kN/);
  await visit(p, "sus:HOT", "node:3", null, "Shift+Enter");
  assert.match(await p.textContent(".viewer-selection-card"), /0\.80 kN/);
  await p.fill(field, "L3 3");
  await visit(p, "susHeld:HOT", "node:3");
  await visit(p, "susHeld:HOT", "node:3");
  assert.equal(await p.inputValue("#report-case-select"), "__all");
  assert.deepEqual(await p.locator("#report-body .report-caption").allTextContents(), captions);
  for (const b of bodies) assert.ok(await b.evaluate(el => el.isConnected));
  await p.keyboard.press("Escape");
  assert.equal(await p.isVisible("#report-find"), false);
  assert.ok(await p.locator(marked).evaluate(el => el === document.activeElement));
  assert.equal(await csv(p), before);
  await p.click("#btn-report-find");
  await p.keyboard.press("Control+Shift+f");
  assert.equal(await p.evaluate(() => document.activeElement.id), "project-filter");
});

test("Element names, incident nodes and directed or reversible ends use the displayed scope", async t => {
  const p = await model(t, "elements");
  await p.selectOption("#report-case-select", "exp:HOT");
  const el = await p.locator("#report-body tbody").elementHandle();
  for (const q of ["2>1", "L2 E1", "E10", "N100"]) {
    await p.fill(field, q);
    assert.ok(await p.isDisabled("#report-next"), q);
    await p.keyboard.press("Enter");
    assert.equal(await p.locator(marked).count(), 0);
  }
  for (const q of ["N1 → N2", "2-1", "InLeT", "N1", "1", "L4 E1"]) {
    await p.fill(field, q);
    await visit(p, "exp:HOT", "edge:1");
    assert.equal(await p.inputValue("#report-case-select"), "exp:HOT");
    assert.ok(await el.evaluate(e => e.isConnected));
  }
  await p.click("#btn-units");
  assert.ok(await el.evaluate(e => !e.isConnected));
  assert.equal(await p.inputValue(field), "L4 E1");
  await p.click("#report-next");
  assert.equal(await p.getAttribute(marked, "data-locate-case"), "exp:HOT");
  await p.selectOption("#report-case-select", "__selected");
  assert.equal(await p.inputValue("#case-select"), "exp:HOT");
  await p.selectOption("#case-select", "sus:HOT");
  assert.equal(await p.inputValue(field), "L4 E1");
  assert.ok(await p.isDisabled("#report-next"));
  await p.fill(field, "L2 1>2");
  await visit(p, "sus:HOT", "edge:1");
  assert.equal(await p.inputValue("#report-case-select"), "__selected");
  await p.selectOption("#report-select", "summary");
  assert.equal(await p.isVisible("#btn-report-find"), false);
  assert.equal(await p.inputValue(field), "");
  await p.keyboard.press("Control+f");
  assert.equal(await p.evaluate(() => document.activeElement.id), "project-filter");
});

test("Displacement search calls out the physical station, including a reverse wrap", async t => {
  const p = await model(t, "displacements", sample("pressure-elbow"));
  const key = "range:COLD_LOW:HOT_LOW";
  const before = await csv(p);
  const table = await p.locator("#report-body tbody").first().elementHandle();
  await p.fill(field, "l14 N2");
  await visit(p, key, "node:2", "far", "Shift+Enter");
  await visit(p, key, "node:2", "near");
  await visit(p, key, "node:2", "mid");
  assert.equal(await p.innerText("#report-count"), "2 of 3 · L14 · N2 · mid");
  assert.ok(await p.locator(marked).evaluate(el => {
    const title = el.closest(".report-block").querySelector(".report-title");
    return title.getBoundingClientRect().top >= document.getElementById("report-find").getBoundingClientRect().bottom;
  }));
  await p.fill(field, "L14 N2 mid");
  await visit(p, key, "node:2", "mid");
  assert.match(await p.textContent(".viewer-selection-card"), /2\.06, 0\.92, 0\.00 mm/);
  assert.ok(await table.evaluate(el => el.isConnected));
  assert.equal(await csv(p), before);
  await p.selectOption("#report-case-select", "ope:COLD_LOW");
  assert.ok(await p.isDisabled("#report-next"));
  assert.ok(await p.isDisabled("#report-previous"));
  assert.equal(await p.locator(marked).count(), 0);
  await p.setInputFiles("#file-upload", sample("rack-restraints"));
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  assert.equal(await p.inputValue(field), "");
  assert.ok(await p.isHidden("#report-find"));
});

test("Stepping between 18 displacement tables keeps 5778 rows mounted and reaches a deeply scrolled station", async t => {
  const network = reportLine();
  const p = await model(t, "displacements", {
    name: "line.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  const bodies = await p.locator("#report-body tbody").elementHandles();
  assert.equal(bodies.length, 18);
  assert.equal(await p.locator("#report-body [data-locate-id]").count(), 5778);
  await p.fill(field, "161");
  await visit(p, "ope:LOW", "node:161");
  await visit(p, "ope:HIGH", "node:161");
  await visit(p, "ope:LOW", "node:161", null, "Shift+Enter");
  for (const b of bodies) assert.ok(await b.evaluate(el => el.isConnected));
  await p.fill(field, "L1 N2");
  await visit(p, "ope:LOW", "node:2");
});

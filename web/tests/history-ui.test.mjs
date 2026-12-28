import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelHistory, snapshotNetwork } from "../src/history.ts";
import { open, download, save } from "./workbench.mjs";

const key = "stabileo-piping.autosave.v1";
const stored = p => p.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
async function temperature(p, degrees) {
  await p.evaluate(value => {
    const field = document.querySelector("#op-temp");
    field.value = value;
    field.dispatchEvent(new Event("input"));
  }, String(degrees));
  await ready(p);
}

async function shot(p, file) {
  if (!process.env.HISTORY_SHOTS) return;
  for (const toast of await p.locator("#toast-stack .toast").all()) {
    await toast.click({ timeout: 450 }).catch(() => {});
  }
  const grip = p.locator("#inspector-resize");
  for (let i = 0; i < 12 && Number(await grip.getAttribute("aria-valuenow")) < 365; i++) await grip.press("ArrowUp");
  await grip.blur();
  await p.mouse.move(5, 5);
  await p.waitForTimeout(350);
  await p.screenshot({ path: join(process.env.HISTORY_SHOTS, file + ".png") });
}

test("accepted edits, undo, redo, comparison and branch history survive reload", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1550, height: 990 });
  const first = await stored(p);
  await temperature(p, 94);
  const edited = await save(p);
  await temperature(p, 107);
  await p.click("#btn-undo");
  await ready(p);
  const before = await stored(p);
  assert.equal(before.network.conditions[0].temperatureC, 94);
  assert.equal(before.history.modelId, first.history.modelId);
  await p.reload();
  await ready(p);
  await p.click("#btn-history");
  const panel = p.locator("#edit-history");
  await panel.waitFor();
  await shot(p, "history-reopened");
  assert.deepEqual((await stored(p)).history, before.history);
  assert.equal(await panel.locator("tbody tr").count(), 4);
  assert.match(await panel.innerText(), /R3 → R2/);
  assert.match(await panel.innerText(), /94 → 107 °C/);
  assert.equal((await save(p)).report, edited.report);
  const log = JSON.parse(await download(p, () => panel.getByText("Export log").click()));
  assert.equal(log.modelId, first.history.modelId);
  assert.equal(log.revision, 2);
  assert.doesNotMatch(JSON.stringify(log), /snapshot|evaluation/);
  await panel.getByText("Redo to R3").click();
  await ready(p);
  assert.equal((await stored(p)).network.conditions[0].temperatureC, 107);
  await p.click("#btn-compare-revisions");
  assert.match(await p.innerText(".revision-table tbody"), /temperatureC.*94.*107/);
  await p.click("#btn-undo");
  await ready(p);
  await temperature(p, 86);
  await p.reload();
  await ready(p);
  await p.click("#btn-history");
  await panel.waitFor();
  assert.match(await panel.innerText(), /R2 → R4/);
  assert.ok(await p.isDisabled("#btn-redo"));
  await shot(p, "history-branch");
  await p.setInputFiles("#file-upload", { name: "copy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(edited)) });
  await p.waitForFunction(k => JSON.parse(localStorage.getItem(k)).history.lastRevision === 1, key);
  assert.notEqual((await stored(p)).history.modelId, first.history.modelId);
  assert.ok(await p.isDisabled("#btn-undo"));
});

test("a failed edit stays outside the log and a damaged log cannot prevent input recovery", async t => {
  const p = await open(t);
  await temperature(p, 94);
  const before = await stored(p);
  await p.evaluate(() => {
    const field = document.querySelector("#op-corrosion");
    field.value = "1000";
    field.dispatchEvent(new Event("change"));
    // Open in the same task so the live solve cannot win a timer race.
    document.querySelector("#btn-history").click();
  });
  await p.waitForSelector('#solve-status[title="Open solve error"]');
  await p.waitForSelector('#btn-undo[title*="unsolved"]');
  assert.match(await p.innerText("#edit-history"), /Unsolved edit excluded/);
  assert.deepEqual(await stored(p), before);
  before.history.entries[0].snapshot = "damaged";
  await p.evaluate(([k, data]) => localStorage.setItem(k, JSON.stringify(data)), [key, before]);
  await p.reload();
  await ready(p);
  const restored = await stored(p);
  assert.equal(restored.network.conditions[0].temperatureC, 94);
  assert.equal(restored.history.events.length, 1);
  assert.ok(await p.isDisabled("#btn-undo"));
});

test("validated PCF geometry never offers solved results after undo across reload", async t => {
  const p = await open(t);
  await p.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/transfer-header.pcf", import.meta.url)));
  await p.waitForFunction(() => document.querySelector("#network-title").textContent === "CW-204");
  const original = await save(p);
  await p.selectOption("#quick-select", "node:10");
  await p.selectOption("#ed-n-sup", "anchor");
  await ready(p);
  await p.reload();
  await ready(p);
  await p.click("#btn-undo");
  await p.waitForFunction(() => document.querySelector("#solve-status-text").textContent.includes("Geometry only"));
  const restored = await save(p);
  assert.deepEqual(restored.network, original.network);
  assert.deepEqual(restored.importWarningRecords, original.importWarningRecords);
  assert.ok(!restored.evaluation && !restored.report);
  await p.click("#btn-history");
  assert.match(await p.innerText("#edit-history"), /Geometry only/);
  await p.click("#btn-redo");
  await ready(p);
});


test("an unreproducible old revision cannot move the cursor or replace the open model", async t => {
  const p = await open(t);
  const original = await stored(p);
  const invalid = structuredClone(original.network);
  invalid.stressData = { corrosionAllowanceM: -1 };
  // Simulate a past version that accepted inputs the current engine rejects.
  const history = new ModelHistory();
  history.reset(snapshotNetwork(invalid), {});
  history.record(snapshotNetwork(original.network), "Repair model", {});
  await p.evaluate(([k, data]) => localStorage.setItem(k, JSON.stringify(data)),
    [key, { ...original, ...history.serialize() }]);
  await p.reload();
  await ready(p);
  const before = await stored(p);
  assert.equal(before.history.index, 1);
  await p.click("#btn-undo");
  await p.getByText("Cannot restore revision").waitFor();
  assert.deepEqual(await stored(p), before);
  assert.equal((await save(p)).network.name, original.network.name);
  assert.ok(await p.isDisabled("#btn-redo"));
});

test("both revision tools fit the compact and expanded Model strips", async t => {
  const p = await open(t);
  await p.click("[data-workspace=model]");
  for (const height of [760,978]) {
    for (const width of [1024,1199,1200,1299,1300,1499,1500,1649,1650,1849,1850,1920]) {
      await p.setViewportSize({width,height});
      assert.equal(await p.locator("#ribbon").evaluate(el=>el.scrollWidth-el.clientWidth), 0, width+"×"+height);
      for (const name of ["History","Compare"]) {
        const tool = p.locator("#ribbon").getByRole("button",{name,exact:true});
        assert.ok(await tool.isVisible(),name+" at "+width+"×"+height);
      }
    }
  }
});

test("history opened before a live calculation reflects the accepted edit and respects navigation away", async t => {
  const p=await open(t);
  const change=async (value,leave)=> {
    await p.evaluate(({value,leave})=>{
      const input=document.querySelector("#op-temp");
      input.value=String(value);
      input.dispatchEvent(new Event("input"));
      document.querySelector("#btn-history").click();
      if (leave) document.querySelector("#tab-button-line").click();
    },{value,leave});
    await ready(p);
  };
  await change(94,false);
  assert.ok(await p.isVisible("#edit-history"));
  assert.doesNotMatch(await p.innerText("#edit-history"),/Unsolved edit excluded/);
  assert.match(await p.innerText("#edit-history"),/94 °C/);
  await change(107,true);
  assert.ok(await p.isVisible("#tab-line"));
  assert.equal(await p.locator("#edit-history").count(),0);
  assert.equal((await stored(p)).network.conditions[0].temperatureC,107);
});

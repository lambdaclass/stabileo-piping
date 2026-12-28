import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, download } from "./workbench.mjs";

const rack = fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url));

async function reactions(t) {
  const p = await open(t);
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.setInputFiles("#file-upload", rack);
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await p.selectOption("#quick-select", "node:1");
  await p.click("#pipe-stress");
  await p.selectOption("#case-select", "ope:HOT");
  await p.click('[data-invoke="btn-reactions"]');
  return p;
}

test("All reactions: Enter locates N3 in the held and installed cases and keeps keyboard focus", async t => {
  const p = await reactions(t);
  const origin = () => p.locator("#add-from-node,#add-dn,#add-schedule").evaluateAll(els => els.map(el => el.value));
  const before = await origin();
  assert.equal(before[0], "1");
  await p.selectOption("#report-case-select", "__all");
  const csv = () => download(p, () => p.click("#btn-report-csv"));
  const original = await csv();

  const body = p.locator("#report-body");
  const blocks = body.locator(".report-block");
  // Do not reset the node between activations. The same support must switch cases.
  for (const [key, fz] of [["susHeld:HOT", "0.97"], ["sus:HOT", "0.80"]]) {
    const selector = `button[data-locate-id="3"][data-locate-case="${key}"]`;
    const target = body.locator(selector);
    assert.equal(await target.count(), 1, key);
    await target.focus();
    const top = await p.locator("#inspector-body").evaluate(el => el.scrollTop);
    await p.keyboard.press("Enter");
    // Resolve the locator again after painting, without moving focus back to it.
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await p.inputValue("#case-select"), key);
    assert.equal(await p.inputValue("#quick-select"), "node:3");
    assert.equal(await p.inputValue("#report-select"), "restraints");
    assert.equal(await p.inputValue("#report-case-select"), "__all");
    assert.equal(await blocks.count(), 4);
    assert.ok(await target.isVisible(), key);
    assert.ok(await target.evaluate(el => document.activeElement === el), `Lost focus on N3 in ${key}`);
    const row = body.locator("tbody tr").filter({ has: p.locator(selector) });
    assert.equal(await row.locator("td").nth(4).innerText(), fz);
    assert.equal(await target.getAttribute("aria-current"), "true");
    assert.equal(await body.locator("[aria-current]").count(), 1);
    assert.deepEqual(await origin(), before);
    assert.equal(await p.locator("#inspector-body").evaluate(el => el.scrollTop), top);
    const name = key === "susHeld:HOT" ? "L3" : "L2";
    const card = p.locator(".viewer-selection-card .tt-row").filter({ hasText: name + " SUS |F|" });
    assert.equal(await card.locator("strong").textContent(), fz + " kN");
  }
  assert.equal(await csv(), original);
  await p.evaluate(() => { window.print = () => window.dispatchEvent(new Event("afterprint")); });
  await p.click("#btn-report-print");
  assert.equal(await p.locator("#print-root [data-locate-id]").count(), 0);
  const held = p.locator("#print-root .report-block").filter({ hasText: "Restraint loads — L3" });
  assert.match(await held.textContent(), /0\.97/);
  await p.selectOption("#case-select", "exp:HOT");
  assert.doesNotMatch(await p.locator(".viewer-selection-card").textContent(), /\|F\|/);
  assert.equal(await body.locator("[aria-current]").count(), 0);
});

test("Pinned restraint table reopens 3D at its own case and follows display units", async t => {
  const p = await reactions(t);
  await p.click("#toggle-theme");
  await p.selectOption("#report-case-select", "susHeld:HOT");
  await p.click('.dock-layout [data-layout="table"]');
  const button = p.locator('#report-body [data-locate-id="3"]');
  assert.equal(await p.inputValue("#case-select"), "ope:HOT");
  await button.click();
  assert.equal(await p.getAttribute("#workspace", "data-layout"), "split");
  assert.equal(await p.inputValue("#case-select"), "susHeld:HOT");
  assert.equal(await p.inputValue("#report-case-select"), "susHeld:HOT");
  assert.equal(await button.getAttribute("aria-current"), "true");
  await p.mouse.move(0, 0);
  const selected = button.locator("xpath=ancestor::tr").locator("td").nth(4);
  const color = cell => cell.evaluate(td => getComputedStyle(td).backgroundColor);
  assert.notEqual(await color(selected), await color(p.locator("#report-body tbody tr").first().locator("td").nth(4)));
  const dir = process.env.REACTION_SHOTS;
  if (dir) {
    await p.waitForSelector("#toast-stack:empty", { state: "attached" });
    await p.waitForTimeout(600);
    const block = await p.locator("#report-body .report-block").boundingBox();
    const fz = await selected.boundingBox();
    await p.screenshot({ path: dir + "/held.png", clip: { ...block, width: fz.x + fz.width - block.x } });
    await p.locator("#viewport-stage").screenshot({ path: dir + "/support.png" });
  }
  await p.click("#btn-units");
  const fz = await p.locator("#report-body tr").filter({ has: p.locator('[data-locate-id="3"]') }).locator("td").nth(4).innerText();
  assert.equal(fz, "218");
  assert.match(await p.locator(".viewer-selection-card").textContent(), /218 lb/);
  await p.selectOption("#report-case-select", "__selected");
  await p.selectOption("#case-select", "sus:HOT");
  await button.click();
  assert.equal(await button.getAttribute("data-locate-case"), "sus:HOT");
  assert.equal(await p.inputValue("#report-case-select"), "__selected");
});

test("A clipped hidden anchor becomes visible without revealing unrelated runs", async t => {
  const p = await reactions(t);
  await p.selectOption("#quick-select", "edge:3");
  await p.click("#view-tools summary");
  await p.click("[data-vis=only]");
  await p.click("#cut-selection");
  await p.click("#view-tools summary");
  assert.equal(await p.innerText("#visibility-flag"), "2 hidden");
  assert.ok(await p.isVisible("#cut-flag"));
  await p.click("#display-menu summary");
  await p.uncheck("[data-display=supports]");
  await p.click("#display-menu summary");
  await p.locator('#report-body [data-locate-id="1"]').click();
  assert.equal(await p.inputValue("#quick-select"), "node:1");
  assert.equal(await p.innerText("#visibility-flag"), "1 hidden");
  assert.equal(await p.isVisible("#cut-flag"), false);
  assert.ok(await p.isChecked("[data-display=supports]"));
});

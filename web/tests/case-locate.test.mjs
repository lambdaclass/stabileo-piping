import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, save, download } from "./workbench.mjs";

const range = "range:COLD_LOW:HOT_LOW";
const shots = process.env.LOCATION_SHOTS;

async function model(t, name) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1440, height: 900 });
  const title = await p.textContent("#network-title");
  await p.setInputFiles("#file-upload", fileURLToPath(new URL("../../docs/examples/" + name + ".json", import.meta.url)));
  await p.waitForFunction(old => document.querySelector("#network-title").textContent !== old, title);
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  await p.click("#pipe-stress");
  return p;
}

const csv = p => download(p, () => p.click("#btn-report-csv"));
const card = p => p.locator(".viewer-selection-card");
async function printTable(p, title) {
  await p.evaluate(() => { window.print = () => window.dispatchEvent(new Event("afterprint")); });
  await p.click("#btn-report-print");
  const table = p.locator("#print-root .report-block").filter({ hasText: title });
  await table.waitFor({ state: "attached" });
  assert.equal(await table.locator("[data-locate-id]").count(), 0);
  return table.innerText();
}

async function camera(p, name) {
  await p.click("#view-tools summary");
  await p.fill("#view-name", name);
  await p.click("#view-save");
  await p.click("#view-tools-close");
  return p.evaluate(name => {
    const key = Object.keys(localStorage).find(k => k.startsWith("piping.views.v1."));
    return new Map(JSON.parse(localStorage.getItem(key))).get(name).pose.target;
  }, name);
}

test("N2 near, mid and far navigate to distinct plant positions, preserving the signed L14 report", async t => {
  const p = await model(t, "pressure-elbow");
  const before = await save(p);
  await p.click('[data-invoke="btn-motion"]');
  await p.selectOption("#report-case-select", "__all");
  const raw = await csv(p);
  const overlay = p.locator(".review-overlay");
  const body = p.locator("#report-body");
  const radius = 0.2286;
  const offset = radius * (1 - Math.SQRT1_2);
  for (const [point, x, y, dx, dy] of [
    ["near", 3 - radius, 0, "1.99", "0.77"],
    ["mid", 3 - offset, offset, "2.06", "0.92"],
    ["far", 3, radius, "1.96", "1.10"],
  ]) {
    const button = body.locator(`[data-locate-case="${range}"][data-locate-id="2"][data-locate-point="${point}"]`);
    await button.press("Enter");
    assert.equal(await p.inputValue("#case-select"), range);
    assert.equal(await p.inputValue("#report-case-select"), "__all");
    assert.equal(await p.inputValue("#quick-select"), "node:2");
    assert.equal(await body.locator("[aria-current]").count(), 1);
    assert.equal(await button.getAttribute("aria-current"), "true");
    assert.ok(await button.evaluate(b => document.activeElement === b));
    assert.match(await card(p).textContent(), /Vertex X, Y, Z3\.000, 0\.000, 0\.000 m/);
    assert.ok((await card(p).textContent()).includes(`Bend ${point} · X, Y, Z${x.toFixed(3)}, ${y.toFixed(3)}, 0.000 m`));
    assert.ok((await card(p).textContent()).includes(`L14 DX, DY, DZ${dx}, ${dy}, 0.00 mm`));
    await overlay.getByText("L14 · N2 · " + point).waitFor();
    await p.mouse.move(0, 0);
    await p.waitForTimeout(650);
    // The marker and camera have independent paths. Test screen projection and
    // the saved world-space target against a quarter circle of known radius.
    const miss = await overlay.evaluate(svg => {
      const ring = svg.querySelector("g[data-node='2'] circle").getBoundingClientRect();
      const view = svg.getBoundingClientRect();
      return Math.hypot(ring.x + ring.width/2 - view.x - view.width/2, ring.y + ring.height/2 - view.y - view.height/2);
    });
    assert.ok(miss < 1, point + " marker off centre by " + miss + " px");
    assert.equal(await p.locator(".viewer-label.node").filter({hasText: /^2$/}).isVisible(), false);
    if (point === "mid") {
      const [image] = await Promise.all([p.waitForEvent("download"), p.locator("#btn-export-png").evaluate(b => b.click())]);
      assert.match(image.suggestedFilename(), /\.png$/);
      assert.equal(await p.locator(".viewer-label.node").filter({hasText: /^2$/}).isVisible(), false);
      assert.ok(await overlay.getByText("L14 · N2 · mid").isVisible());
    }
    if (shots) {
      await p.waitForSelector("#toast-stack:empty", { state: "attached" });
      await p.locator("#viewport-stage").screenshot({ path: shots + "/" + point + ".png" });
      if (point === "mid") await card(p).screenshot({ path: shots + "/card.png" });
    }
    const target = await camera(p, point);
    assert.ok(Math.hypot(target[0] - x, target[1] - y, target[2]) < 1e-9, point + " camera at " + target);
  }
  assert.equal(await csv(p), raw);
  const print = await printTable(p, "Displacements — L14");
  assert.match(print, /bend mid/);
  assert.match(print, /2\.06/);
  await p.click("#btn-units");
  assert.match(await card(p).textContent(), /L14 DX, DY, DZ.* in/);
  assert.match(await card(p).textContent(), /Bend far .* ft/);
  await p.selectOption("#case-select", "ope:COLD_LOW");
  assert.equal(await overlay.locator("g").count(), 0);
  assert.equal(await body.locator("[aria-current]").count(), 0);
  assert.doesNotMatch(await card(p).textContent(), /Bend far|L14/);
  assert.deepEqual((await save(p)).network, before.network);
});

test("Element report leaves the envelope and selects the case stress in the drawing and selection card", async t => {
  const p = await model(t, "rack-restraints");
  await p.selectOption("#case-select", "sus:HOT");
  await p.click('[data-invoke="btn-case-stress"]');
  await p.click('[data-stress-scope="envelope"]');
  await p.click('[data-mode="stress"]');
  await p.locator("[data-band]:not(.empty)").first().click();
  await p.click('[data-result-grid="reports"]');
  await p.selectOption("#report-select", "elements");
  await p.selectOption("#report-case-select", "__all");
  const raw = await csv(p);
  const body = p.locator("#report-body");
  for (const [key, ratio] of [["sus:HOT", "19.2"], ["exp:HOT", "23.7"]]) {
    const button = body.locator(`[data-locate-id="1"][data-locate-case="${key}"]`);
    await button.click();
    assert.equal(await p.inputValue("#case-select"), key);
    assert.equal(await p.inputValue("#quick-select"), "edge:1");
    assert.equal(await p.inputValue("#report-case-select"), "__all");
    assert.equal(await p.getAttribute('[data-stress-scope="case"]', "aria-pressed"), "true");
    assert.equal(await p.getAttribute('[data-mode="stress"]', "aria-pressed"), "true");
    assert.equal(await p.locator('[data-band][aria-pressed="true"]').count(), 0);
    assert.equal(await body.locator("[aria-current]").count(), 1);
    assert.equal(await button.getAttribute("aria-current"), "true");
    assert.equal(await button.locator("xpath=ancestor::tr").locator("td").nth(5).innerText(), ratio);
    assert.ok((await card(p).textContent()).includes("Ratio (case)" + ratio + " %"));
    if (shots && key === "sus:HOT") {
      await p.mouse.move(0, 0);
      await p.waitForSelector("#toast-stack:empty", { state: "attached" });
      await card(p).screenshot({ path: shots + "/element.png" });
    }
  }
  assert.equal(await csv(p), raw);
  assert.match(await printTable(p, "Element stresses — L2"), /19\.2/);
});

test("A saved report locates only linked results and drops the station when the model is replaced", async t => {
  const p = await model(t, "pressure-elbow");
  const saved = await save(p);
  assert.ok(saved.calculationRecord);
  await p.route("**/*.wasm", route => route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  const upload = async file => {
    await p.setInputFiles("#file-upload", { name: "elbow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await p.waitForFunction(title => document.querySelector("#network-title").textContent === title, file.network.name);
    await p.click("#pipe-stress");
    await p.click('[data-invoke="btn-motion"]');
    await p.selectOption("#report-case-select", range);
  };
  await upload(saved);
  const mid = p.locator('#report-body [data-locate-point="mid"]');
  await mid.click();
  await p.locator(".review-overlay").getByText("L14 · N2 · mid").waitFor();
  await p.selectOption("#report-select", "elements");
  assert.equal(await p.locator(".review-overlay g").count(), 0);
  assert.doesNotMatch(await card(p).textContent(), /Bend mid/);
  await p.selectOption("#report-select", "displacements");
  await mid.click();
  await p.locator(".review-overlay").getByText("L14 · N2 · mid").waitFor();
  delete saved.calculationRecord;
  delete saved.solvedBy;
  saved.network.name = "Elbow with unlinked results";
  await upload(saved);
  assert.equal(await p.locator(".review-overlay g").count(), 0);
  assert.match(await p.locator("#report-body").innerText(), /Saved results have no link/);
  assert.equal(await p.locator("#report-body [data-locate-id]").count(), 0);
  assert.ok(await p.isHidden("#btn-report-find"));
  await p.keyboard.press("Control+f");
  assert.equal(await p.evaluate(() => document.activeElement.id), "project-filter");
});

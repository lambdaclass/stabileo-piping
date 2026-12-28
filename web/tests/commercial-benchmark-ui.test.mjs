import test from "node:test";
import assert from "node:assert/strict";
import { open, download, save } from "./workbench.mjs";
const shot = async (d, name) => {
  if (process.env.BENCH_SHOTS) await d.screenshot({ path: "../thoughts/benchmark/" + name + ".png" });
};
async function start(p) {
  await p.setViewportSize({ width: 1500, height: 1130 });
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  return p.locator("#commercial-benchmark");
}
test("Synthetic benchmark locates nodes, shows signed components, separates tolerances and records skipped cases", async (t) => {
  const p = await open(t),
    before = await save(p),
    d = await start(p);
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await shot(d, "65-commercial");
  assert.match(await d.innerText(), /Synthetic example/);
  await d.locator("[data-node]").fill("N40");
  assert.match(await d.locator("h4").innerText(), /N40/);
  await d.locator("[data-node]").fill("");
  await d.locator("[data-limit]").fill("0.5");
  await d.locator("[data-only]").check();
  const v = await d.locator("svg").innerHTML();
  await d.getByText("Rotate 45°").click();
  assert.notEqual(await d.locator("svg").innerHTML(), v);
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("S_E");
  assert.equal(await d.locator("[data-limit]").inputValue(), "");
  await d.locator("[data-limit]").fill("10");
  await shot(d, "66-expansion");
  await d.locator("[data-case]").selectOption("3");
  assert.match(await d.locator(".cb-results").innerText(), /Skipped/);
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.deepEqual(report.limits, { Translation: 0.5, S_E: 10 });
  assert.equal(report.coverage.rows, 186);
  assert.equal(report.coverage.skipped, 1);
  assert.equal(report.verdict, null);
  assert.equal(report.synthetic, true);
  assert.equal(report.inputSha256.length, 64);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.ok(html.includes(report.inputSha256));
  assert.match(html, /WW\+HP/);
  const page = await p.context().browser().newPage();
  try {
    await page.setViewportSize({ width: 1210, height: 900 });
    await page.setContent(html);
    assert.equal(await page.locator("section").count(), 4);
    assert.equal(await page.locator("table").count(), 3);
    assert.equal(await page.locator("script").count(), 0);
    await shot(page, "67-report");
  } finally {
    await page.close();
  }
  await d.locator("[data-bilinear]").check();
  assert.equal(await d.locator("[data-json]").isVisible(), false);
  await d.getByLabel("Close benchmark").click();
  assert.deepEqual((await save(p)).network, before.network);
});
test("User XML pair needs confirmation, changing either file invalidates the comparison", async (t) => {
  const p = await open(t),
    d = await start(p),
    file = (x) => "../docs/examples/commercial-review/DEMO_" + x + ".XML";
  for (const name of ["input", "output"])
    await d.locator("[data-" + name + "]").setInputFiles(file(name.toUpperCase()));
  const run = d.locator("[data-run]");
  assert.ok(await run.isDisabled());
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-output]").setInputFiles(file("INPUT"));
  assert.ok(await run.isDisabled());
  assert.equal(await d.locator(".cb-current").count(), 0);
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator("[role=alert]").waitFor({ state: "visible" });
  assert.match(await d.locator("[role=alert]").innerText(), /output/i);
  assert.ok(await d.locator("[data-json]").isHidden());
});
test("A reported reducer keeps the base comparison and the source fingerprint in both exports", async (t) => {
  const p = await open(t),
    d = await start(p);
  await p.setViewportSize({ width: 1500, height: 1300 });
  const file = (x) => "../docs/examples/commercial-review/DEMO_" + x;
  await d.locator("[data-input]").setInputFiles(file("REDUCER_INPUT.XML"));
  await d.locator("[data-output]").setInputFiles(file("OUTPUT.XML"));
  await d.locator("[data-mode]").selectOption("report");
  const run = d.locator("[data-run]");
  await d.locator("[data-confirm] input").check();
  assert.ok(await run.isDisabled());
  await d.locator("[data-fittings]").setInputFiles(file("REDUCERS.txt"));
  assert.ok(await run.isDisabled());
  await d.locator("[data-confirm] input").check();
  await run.click();
  await d.locator(".cb-current").waitFor({ timeout: 7500 });
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("SIF");
  assert.match(await d.locator(".cb-trial").innerText(), /7 shared locations/);
  await shot(d, "68-trial");
  const report = JSON.parse(await download(p, () => d.locator("[data-json]").click()));
  assert.equal(report.trial.reportSha256.length, 64);
  assert.equal(report.verdict, null);
  assert.equal(report.synthetic, true);
  const metric = report.trial.cases[2].changes.find((x) => x.quantity === "SIF");
  assert.equal(metric.common, 7);
  assert.ok(metric.trial > metric.original);
  const html = await download(p, () => d.locator("[data-html]").click());
  assert.ok(html.includes(report.trial.reportSha256));
  assert.match(html, /peak error/);
  if (process.env.BENCH_SHOTS)
    (await import("node:fs")).writeFileSync("../thoughts/benchmark/69-reducer-report.html", html);
  await d.locator("[data-frictionless]").check();
  assert.ok(await d.locator("[data-json]").isHidden());
  assert.equal(await d.locator(".cb-trial").count(), 0);
});
test("The reference end and the opposite end give distinct signed vectors", async (t) => {
  const p = await open(t),
    d = await start(p);
  await p.setViewportSize({ width: 1500, height: 1310 });
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-case]").selectOption("2");
  await d.locator("[data-quantity]").selectOption("End moment");
  const selected = d.locator("h4");
  assert.match(await d.locator(".cb-end-note").innerText(), /L1 minus L2/);
  const from = await selected.innerText();
  await shot(d, "71-end-moment");
  await d.getByText(/Inspect opposite end/).click();
  const [a, b] = from.split(" · ")[0].split(" → ");
  assert.equal((await selected.innerText()).split(" · ")[0], b + " → " + a);
});

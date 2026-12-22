import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { normalizeBundle } from "../src/types.ts";
import { initSync, pipe_metal_area_m2 as area } from "../src/wasm/piping_wasm.js";
import { lineGroups, lineSchedule } from "../src/line-schedule.ts";
import { lineDrawing } from "../src/line-drawing.ts";
import { lineTakeoff } from "../src/line-takeoff.ts";
import { linePackage } from "../src/line-package.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const network = normalizeBundle(JSON.parse(read("../../docs/examples/cooling-water-review.json"))).network;
const schedule = lineGroups(lineSchedule(network, area)).find((g) => g.number === "CW-102").schedule;
const { materials, joints } = lineTakeoff(network, schedule);
const info = {
  project: network.name,
  title: "CW-102",
  revision: "A",
  networkSha256: "a".repeat(64),
  warningCount: 1,
  check: "11 deviations",
};
const pack = {
  project: info.project,
  line: info.title,
  revision: info.revision,
  sha: info.networkSha256,
  warningCount: 1,
  check: info.check,
  drawings: [
    { title: "Discharge", svg: lineDrawing(schedule, info) },
    { title: "Reverse view", svg: lineDrawing(schedule, info, 0, true) },
  ],
  tables: [
    { title: "Materials", rows: materials },
    { title: "Connections", rows: joints },
  ],
};

test("Line package includes every sheet and register and remains deterministic", () => {
  const original = structuredClone(pack);
  const html = linePackage(pack);
  assert.equal(html, linePackage(pack));
  assert.deepEqual(pack, original);
  assert.match(html, /Planning only.*Not for fabrication/);
  assert.ok(html.includes(info.networkSha256));
  assert.match(html, /11 deviations/);
  assert.match(html, /1 import warning /);
  assert.match(html, /21\.55/);
  assert.match(html, /P-101/);
  assert.match(html, /A3 landscape/);
  assert.equal(html.match(/<img /g).length, 2);
  assert.equal(html.match(/<table /g).length, 2);
  assert.doesNotMatch(html, /<script|<iframe|<object|<embed|<svg/i);
});
test("A missing register body is explicit and malformed or empty packages are rejected", () => {
  const empty = { ...pack, drawings: [], tables: [{ title: "Welds", rows: [["Node"]] }] };
  assert.match(linePackage(empty), /No entries in this scope/);
  assert.throws(() => linePackage({ ...empty, tables: [] }), /no line sheets/i);
  for (const rows of [[], [[]], [["Run"], ["A", "B"]]]) {
    assert.throws(() => linePackage({ ...empty, tables: [{ title: "Lengths", rows }] }), /row widths/);
  }
});

test("Standalone review isolates untrusted text and SVG and prints each drawing on A3", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const external = [];
  await page.route(/^https?:/, (r) => {
    external.push(r.request().url());
    return r.abort();
  });
  const value = '"></title><script>window.activated=1</script><img src="https://example.invalid/test">';
  const injected =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="parent.activated=2"><image href="https://example.invalid/test"/></svg>';
  const attack = {
    project: value,
    line: value,
    revision: value,
    check: value,
    sha: value,
    warningCount: 0,
    tables: [{ title: value, rows: [[value], [value]] }],
    drawings: [{ title: value, svg: injected }],
  };
  await page.setContent(linePackage(attack));
  assert.equal(await page.locator("h1").innerText(), value);
  assert.equal(await page.locator("tbody td").innerText(), value);
  assert.equal(await page.locator("img").count(), 1);
  assert.equal(await page.locator("script,iframe,svg").count(), 0);
  assert.equal(await page.evaluate(() => window.activated), undefined);
  assert.deepEqual(external, []);
  await page.setContent(linePackage(pack));
  assert.equal(
    await page.locator("img").evaluateAll((imgs) => imgs.every((img) => img.complete && img.naturalWidth === 1240)),
    true,
  );
  assert.equal(
    await page
      .locator("nav a")
      .evaluateAll((links) => links.every((a) => document.getElementById(a.hash.slice(1)))),
    true,
  );
  const pages = async () => {
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
    const boxes = [...pdf.matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
    for (const [, w, h] of boxes) {
      assert.ok(Math.abs(Number(w) - 1191) < 2 && Math.abs(Number(h) - 842) < 2);
    }
    return boxes.length;
  };
  assert.equal(await pages(), 3);
  const long = [["Run", "Length"], ...Array.from({ length: 300 }, (_, i) => ["E" + i, String(i)])];
  await page.setContent(linePackage({ ...pack, tables: [{ title: "Lengths", rows: long }] }));
  assert.equal(await page.locator("tbody tr").count(), 300);
  assert.ok((await pages()) > 3);
  assert.deepEqual(external, []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { open, download, save } from "./workbench.mjs";
import { sites, FlangeBook, key, peak } from "../src/flange-data.ts";
import { flangeReport, flangeCsv } from "../src/flange-report.ts";

const pipe = (id, from, to) => ({ id, from, to, kind: { kind: "pipe", dn: 150 } });
const net = { edges: [pipe(1, 1, 2), pipe(2, 3, 2), { id: 3, from: 2, to: 4, kind: { kind: "valve" } }] };
const spec = {
  location: { edgeId: 1, nodeId: 2 },
  gasketDiameterMm: 185,
  materialGroup: "group1_1",
  flangeClass: "class300",
};

test("distinct pipe cuts at a shared valve node, welded exclusions and register integrity", () => {
  const cuts = sites(net);
  assert.deepEqual(cuts.filter((c) => c.candidate).map(key), ["1:2", "2:2"]);
  assert.equal(
    sites(net, { valves: [{ edge: 3, connection: "weld" }] }).filter((c) => c.candidate).length,
    0,
  );
  const book = new FlangeBook();
  book.bind(cuts);
  book.specs.set("1:2", spec);
  const file = book.save();
  book.reset();
  book.bind(cuts);
  book.load(file);
  assert.deepEqual(book.specs.get("1:2"), spec);
  const bad = JSON.parse(file);
  bad.cuts.push(bad.cuts[0]);
  assert.throws(() => book.load(JSON.stringify(bad)), /Duplicate/);
  assert.throws(() => book.load(file.replace("185", "0")), /Invalid/);
  assert.deepEqual(JSON.parse(book.save()), JSON.parse(file));
  const changed = structuredClone(cuts);
  changed[0].dn = 200;
  assert.ok(book.bind(changed));
  assert.equal(book.specs.size, 0);
  assert.throws(() => book.load(file), /mismatch/);
});

test("report keeps incomplete cuts, neutralizes formulas and escapes model text", () => {
  const c = {
    conditionId: "=danger",
    loadState: "operating",
    pressureKpa: 210,
    externalKpa: 110,
    totalKpa: 320,
    ratingKpa: 400,
    ratio: 0.8,
    temperatureC: 44,
    axialKn: -5,
    bendingKnm: 4,
  };
  const row = { spec, cases: [c] };
  const review = { networkFingerprint: "abc", rows: [row], warnings: ["<script>alert()</script>"] };
  const csv = flangeCsv(sites(net), review);
  assert.match(csv, /'=danger/);
  assert.match(csv, /Unassigned/);
  assert.equal(
    new Set(
      csv
        .trim()
        .split("\r\n")
        .map((r) => r.replace(/"(?:[^"]|"")*"/g, "").split(",").length),
    ).size,
    1,
  );
  assert.ok(!flangeReport(sites(net), review, "<script>").includes("<script>"));
  assert.equal(peak({ ...row, issue: "ambiguous" }), undefined);
});

async function launch(p) {
  await p.click('[data-workspace="analysis"]');
  await p.click("#analyze-toggle");
  await p.click("#btn-flanges");
  await p.waitForSelector(".fj-end");
}
async function assign(p, flangeClass) {
  await p.selectOption('[aria-label="Flange class"]', flangeClass);
  await p.selectOption('[aria-label="Material group"]', "group1_1");
  await p.fill(".fj-params input", "186");
  await p.click(".fj-actions button:first-child");
  await p.click(".fj-run button");
  await p.waitForSelector(".fj-result strong");
}

test("real WASM batch, independent design cut, pinned revision, invalidation and export", async (t) => {
  const p = await open(t);
  await p.setViewportSize({ width: 1440, height: 925 });
  const before = await save(p);
  await launch(p);
  await p.selectOption(".fj-end", "7:5");
  assert.equal(await p.isDisabled(".fj-run button"), true);
  await assign(p, "class300");
  const first = await download(p, () => p.click(".fj-json")).then(JSON.parse);
  assert.equal(first.review.rows.length, 1);
  assert.equal(first.review.rows[0].spec.location.nodeId, 5);
  assert.ok(peak(first.review.rows[0]).ratio > 1);
  const file = await download(p, () => p.click(".fj-save"));
  await p.click(".fj-pin");
  await p.selectOption('[aria-label="Flange class"]', "class600");
  assert.equal(await p.isVisible(".fj-result strong"), false);
  assert.equal(await p.isVisible(".fj-json"), false);
  assert.equal(await p.isDisabled(".fj-run button"), true);
  await assign(p, "class600");
  assert.match(await p.innerText(".fj-delta"), /Peak Δ -/);
  assert.match(await download(p, () => p.click(".fj-csv")), /E7 \/ N5,150,Pump E4,600/);
  assert.match(await download(p, () => p.click(".fj-html")), /Pinned model/);
  await p.selectOption(".fj-end", "8:10");
  assert.match(await p.innerText(".fj-side-note"), /Multiple/);
  await p.selectOption(".fj-end", "7:5");
  await p.click(".fj-clear");
  await p.setInputFiles(".fj-file", {
    name: "cuts.json",
    mimeType: "application/json",
    buffer: Buffer.from(file),
  });
  await p.waitForFunction(() => document.querySelector(".fj-count").textContent.startsWith("1 assigned"));
  await p.click(".fj-run button");
  await p.waitForSelector(".fj-result strong");
  await p.click(".fj-design");
  assert.equal(await p.locator("#command-result select").first().inputValue(), "7:5");
  assert.equal(await p.locator('#command-result input[type="number"]').first().inputValue(), "");
  assert.equal(await p.isVisible("#review-side"), false);
  assert.deepEqual((await save(p)).network, before.network);
});

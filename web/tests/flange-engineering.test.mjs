import { jointModel, parts } from "../src/flange-model.ts";
import { jointProfile } from "../src/flange-profile.ts";
import { flangeDims } from "../src/viewer-parts.ts";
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
  assert.ok(csv.includes("≤ rating (screen only)"));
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

test("reference details and plant hardware match, with explicit fallback for unknown sizes and other joints", () => {
  const od = 0.1683;
  const ordinary = flangeDims(od);
  for (const [cls, diameter, bolts, pcd] of [
    [150, 280, 8, 241.3],
    [300, 320, 12, 269.9],
    [600, 355, 12, 292.1],
  ]) {
    const profile = jointProfile(150, "class" + cls);
    assert.equal(profile.reference, true);
    assert.deepEqual([profile.od, profile.count, profile.circle], [diameter, bolts, pcd]);
    const dims = flangeDims(od, profile);
    assert.equal(dims.bolts, bolts);
    assert.equal(dims.od, diameter / 1000);
    assert.equal(dims.boltCircleR, pcd / 2000);
    assert.ok(Math.abs(dims.hubLength + dims.thickness - ordinary.hubLength - ordinary.thickness) < 1e-12);
    for (const view of ["assembled", "exploded", "section"]) {
      const model = jointModel(profile, view, 186);
      const washers = model.group.children.filter((m) => m.userData.part === "washer");
      assert.equal(washers.length, view === "section" ? bolts : bolts * 2);
      assert.equal(model.showG, true);
      assert.deepEqual(
        new Set(model.group.children.map((m) => m.userData.part)),
        new Set(Object.keys(parts)),
      );
      for (const geo of new Set(model.group.children.map((m) => m.geometry))) {
        geo.computeBoundingSphere();
        assert.ok(Number.isFinite(geo.boundingSphere.radius));
      }
      model.dispose();
    }
  }
  assert.deepEqual(flangeDims(od, jointProfile(80, "class150")), ordinary);
  assert.equal(jointProfile(150, "class900").reference, false);
  assert.equal(jointProfile(65, "class150").reference, false);
  const slip = sites(net, { valves: [{ edge: 3, connection: "slipOn" }] }).find((s) => s.candidate);
  assert.equal(jointProfile(slip.dn, "class300", slip.schematic).reference, false);
});

test("joint inspection keeps the cut, exposes signed moments and clears stale arrows", async (t) => {
  const p = await open(t);
  await p.setViewportSize({ width: 1440, height: 950 });
  await launch(p);
  await p.selectOption(".fj-end", "7:5");
  await assign(p, "class300");
  const { review } = JSON.parse(await download(p, () => p.click(".fj-json")));
  const governing = peak(review.rows[0]);
  const [my, mz] = governing.localBendingKnm;
  assert.ok(Math.abs(Math.hypot(my, mz) - governing.bendingKnm) < 1e-10);
  assert.match(await p.innerText(".fj-profile"), /Ø320 mm · 12 holes/);
  await p.click(".fj-enlarge");
  await p.waitForSelector("dialog.fj-modal[open]");
  await p.click('[data-part="seal"]');
  assert.match(await p.innerText(".fj-readout"), /G 186 mm/);
  for (const mode of ["assembled", "section", "exploded"]) {
    const target = '[data-joint-view="' + mode + '"]';
    await p.click(target);
    if (mode === "section") {
      await p.waitForSelector(".fj-dimensions text");
      assert.deepEqual(await p.locator(".fj-dimensions text").allTextContents(), ["Ø320 mm", "35 mm"]);
    }
    assert.equal(await p.getAttribute(target, "aria-pressed"), "true");
  }
  await p.click(".fj-forces button");
  assert.ok((await p.innerText(".fj-forces div")).includes(my.toFixed(2)));
  assert.match(await p.innerText(".fj-forces div"), /Moments on −X face/);
  await p.click('[aria-label="Joint zoom in"]');
  await p.click('.fj-camera [title="Reset view"]');
  await p.keyboard.press("Escape");
  await p.waitForSelector(".flange-panel > .fj-drawing");
  assert.equal(await p.inputValue(".fj-end"), "7:5");
  await p.selectOption('[aria-label="Flange class"]', "class150");
  assert.match(await p.innerText(".fj-profile"), /Ø280 mm · 8 holes/);
  assert.equal(await p.isVisible(".fj-forces"), false);
  await p.selectOption('[aria-label="Flange class"]', "class900");
  assert.match(await p.innerText(".fj-profile"), /Schematic/);
  await p.click(".fj-all");
  await p.click(".fj-focus");
});

test("contact study runs signed WASM cases, shows unloading and invalidates exports", async (t) => {
  const p = await open(t);
  await p.setViewportSize({ width: 1340, height: 880 });
  await launch(p);
  await p.selectOption(".fj-end", "7:5");
  await assign(p, "class300");
  const before = await download(p, () => p.click(".fj-json"));
  await p.click(".fc-open");
  assert.equal(await p.inputValue('.fc input[name="preloadKn"]'), "");
  assert.equal(await p.isVisible(".fc-files"), false);
  await p.click(".fc-demo");
  assert.equal(await p.locator(".fc [data-sector]").count(), 720);
  assert.equal(await p.locator(".fc [data-bolt]").count(), 12);
  const read = async () => JSON.parse(await download(p, () => p.click(".fc-files button:last-child")));
  const run = await read();
  assert.equal(run.example, true);
  assert.equal(run.networkFingerprint, JSON.parse(before).review.networkFingerprint);
  assert.deepEqual(run.result.input.localBendingKnm, run.reading.localBendingKnm);
  assert.deepEqual(run.localAxesYz, run.reading.localAxesYz);
  assert.equal(run.localAxesYz.flat().length, 6);
  assert.match(await p.innerText(".fc-axes"), /Local axes in plant XYZ/);
  assert.match(await p.innerText(".fc-summary"), /sampled minimum/i);
  assert.equal(run.result.openAreaFraction, 0);
  assert.ok(run.result.refinement.maxStudDifferenceKn < 1e-8);
  assert.equal(run.result.refinement.bands, 12);
  await p.fill('.fc input[name="preloadKn"]', "1.8");
  assert.equal(await p.isVisible(".fc-files"), false);
  assert.equal(await p.locator(".fc svg").count(), 0);
  await p.click(".fc-solve");
  await p.click(".fc-mesh");
  assert.equal(await p.getAttribute(".fc-mesh", "aria-pressed"), "true");
  const unloaded = await read();
  const cells = unloaded.result.compressionMpa.flat();
  const unloadedCount = cells.filter((v) => v === 0).length;
  assert.ok(unloadedCount > 0 && unloadedCount < cells.length);
  assert.equal(unloaded.result.openAreaFraction, unloadedCount / cells.length);
  assert.ok(unloaded.result.studLoadsKn.includes(0));
  const csv = await download(p, () => p.click(".fc-files button:first-child"));
  const rows = csv.trim().split("\r\n");
  assert.equal(rows.length, 1 + 12 + 720);
  const firstAxis = rows[0].split(",").indexOf("ey_x");
  assert.ok(firstAxis > 0);
  assert.deepEqual(
    rows[1]
      .split(",")
      .slice(firstAxis, firstAxis + 6)
      .map(Number),
    unloaded.localAxesYz.flat(),
  );
  assert.equal(new Set(rows.map((r) => r.split(",").length)).size, 1);
  assert.equal(Number(rows[1].split(",").at(-2)), unloaded.result.studLoadsKn[0]);
  await p.selectOption(".fc-side select", "-1");
  const pre = await read();
  assert.equal(pre.reading, null);
  assert.deepEqual(pre.localAxesYz, run.localAxesYz);
  assert.equal(pre.result.pressureThrustKn, 0);
  assert.ok(pre.result.studLoadsKn.every((x) => Math.abs(x - 1.8) < 1e-9));
  await p.fill('.fc input[name="gasketOdMm"]', "100");
  await p.click(".fc-solve");
  assert.match(await p.innerText(".fc-chart"), /gasket ID/);
  assert.equal(await p.isVisible(".fc-files"), false);
  await p.keyboard.press("Escape");
  assert.equal(await download(p, () => p.click(".fj-json")), before);
  await p.click(".fj-enlarge");
  await p.click(".fc-open");
  assert.equal(await p.inputValue('.fc input[name="preloadKn"]'), "");
  await p.keyboard.press("Escape");
  assert.equal(await p.isVisible(".fj-modal"), true);
});

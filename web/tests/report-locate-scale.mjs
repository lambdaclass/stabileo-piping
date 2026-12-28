// Run from web with node tests/report-locate-scale.mjs [dist] > result.json
// Enter on an existing report row, also supported by the pre-search build.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium } from "playwright";
import { reportLine } from "./pressure-wall-models.mjs";

const dist = resolve(process.argv[2] ?? "dist");
const entry = (await readdir(resolve(dist, "assets"))).find(n => /^index-.*\.js$/.test(n));
const origin = "http://workbench.test/";
const network = reportLine();
const node = 161;
const browser = await chromium.launch({ args: ["--disable-background-networking", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const ctx = await browser.newContext({ offline: true, serviceWorkers: "block", viewport: { width: 1480, height: 950 } });
  const errors = [];
  await ctx.route("**/*", route => {
    const url = route.request().url();
    const file = resolve(dist, new URL(url).pathname.slice(1) || "index.html");
    if (!url.startsWith(origin) || !file.startsWith(dist + sep)) {
      errors.push("Unexpected request");
      return route.abort();
    }
    return route.fulfill({ path: file });
  });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.setDefaultTimeout(45000);
  const ready = () => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const frames = () => p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await p.goto(origin);
  await ready();
  const done = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-")).then(w => w.waitForEvent("close"));
  await p.setInputFiles("#file-upload", {
    name: "public-320x4.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await done;
  await ready();
  assert.ok((await p.textContent("#network-title")).includes(network.name));
  await p.click("#pipe-stress");
  await p.click('[data-invoke="btn-motion"]');
  await p.selectOption("#report-case-select", "__all");
  await frames();
  const cdp = await ctx.newCDPSession(p);
  async function heap(gc = false) {
    if (gc) await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize } = await cdp.send("Runtime.getHeapUsage");
    const { nodes } = await cdp.send("Memory.getDOMCounters");
    return { jsBytes: usedSize, domNodes: nodes };
  }
  const report = await p.evaluate(node => {
    const body = document.getElementById("report-body");
    const controls = () => Array.from(body.querySelectorAll(`[data-locate-id="${node}"]`));
    const tables = () => Array.from(body.querySelectorAll(".report-table tbody"));
    const stats = () => ({ tables: tables().length, rows: tables().reduce((n, t) => n + t.rows.length, 0) });
    // Avoid keeping discarded tables alive in the probe.
    let previous;
    window.prepareVisit = key => {
      const target = controls().find(b => b.dataset.locateCase === key);
      target.scrollIntoView({ block: "center", behavior: "instant" });
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) throw Error("Cannot focus " + key);
      previous = new WeakSet([...tables(), target]);
      window.visitTime = null;
      const match = e => e.target.matches("button[data-locate-id]");
      let start;
      window.addEventListener("click", e => {
        if (match(e)) start = performance.now();
      }, { capture: true, once: true });
      window.addEventListener("click", e => {
        if (!match(e)) return;
        const syncMs = performance.now() - start;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.visitTime = { syncMs, frame2Ms: performance.now() - start };
        }));
      }, { once: true });
    };
    window.readVisit = () => {
      const [active, ...extra] = body.querySelectorAll("[data-locate-id][aria-current]");
      return {
        ...stats(), ...window.visitTime,
        preservedBodies: tables().filter(t => previous.has(t)).length, preservedButton: previous.has(active),
        focus: !!active && active === document.activeElement,
        unique: !extra.length && active?.getAttribute("aria-current") === "true",
        selected: document.querySelector("#case-select").value, filter: document.querySelector("#report-case-select").value,
        quick: document.querySelector("#quick-select").value, markedKey: active?.dataset.locateCase, id: active?.dataset.locateId,
      };
    };
    return { ...stats(), keys: controls().map(b => b.dataset.locateCase) };
  }, node);
  assert.equal(report.tables, 18);
  assert.equal(report.rows, 5778);
  assert.equal(new Set(report.keys).size, report.tables);

  async function visit(key, phase, collect = false) {
    await p.evaluate(k => window.prepareVisit(k), key);
    await frames();
    const before = await heap(collect);
    await p.keyboard.press("Enter");
    await p.waitForFunction(() => window.visitTime !== null);
    const state = await p.evaluate(() => window.readVisit());
    const after = await heap();
    const retained = collect ? await heap(true) : undefined;
    assert.equal(state.selected, key);
    assert.equal(state.markedKey, key);
    assert.equal(state.id, String(node));
    assert.equal(state.quick, "node:" + node);
    assert.ok(state.focus && state.unique);
    assert.equal(state.filter, "__all");
    assert.equal(state.tables, report.tables);
    assert.equal(state.rows, report.rows);
    await p.waitForTimeout(600); // finish camera easing before the next navigation
    return { phase, key, ...state, before, after, retained };
  }
  const [a, b, c] = report.keys;
  const samples = [await visit(a, "initial")];
  for (const key of [b, c, a, b, c]) {
    samples.push(await visit(key, "change"), await visit(key, "same"));
  }
  samples.push(await visit(a, "memoryChange", true), await visit(a, "memorySame", true));
  assert.deepEqual(errors, []);
  const median = (phase, field) => samples.filter(r => r.phase === phase).map(r => r[field]).sort((a,b) => a-b)[2];
  const summary = Object.fromEntries(["change", "same"].map(phase =>
    [phase, { syncMs: median(phase, "syncMs"), frame2Ms: median(phase, "frame2Ms") }]));
  console.log(JSON.stringify({ entry, chromium: browser.version(), node, report, summary, samples }, null, 2));
} finally {
  await browser.close();
}

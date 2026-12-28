// From web/: node tests/worksheet-filter.mjs (Node >= 22.18, local Playwright Chromium).
// Both variants use current TS, CSS and WASM. No dist, server, network or old checkout.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright";
import { line } from "./pressure-wall-models.mjs";
import { normalizeBundle } from "../src/types.ts";
import { lineSchedule, scheduleCsv } from "../src/line-schedule.ts";
import { initSync, pipe_metal_area_m2 } from "../src/wasm/piping_wasm.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const median = data => data.toSorted((a,b) => a-b)[Math.floor(data.length/2)];
const origin = "http://workbench.test/";
const queries = ["C","CW","CW-","CW-0","CW-00","CW-001"];
const n = 640, net = normalizeBundle({ network: line(n, 8) }).network;
const tags = net.edges.map(e => "CW-" + String(e.id).padStart(3,"0"));
const modes = ["recompute","cached"];
const wasm = await readFile("src/wasm/piping_wasm_bg.wasm");
initSync({ module: wasm });
const source = { revision: "A", networkSha256: digest(JSON.stringify(net)), warningCount: 0 };
const expected = scheduleCsv(lineSchedule(net, pipe_metal_area_m2), source);

// Disable only the early return, keeping freshness checks, construction and storage identical.
const preview = await readFile("src/pipe-sheet-preview.ts","utf8");
const guard = /if\s*\(\s*last\s*&&\s*last\.draft\s*===\s*draft\s*&&\s*last\.lines\s*===\s*lines\s*\)\s*return\s+last\s*;/g;
assert.equal(preview.match(guard)?.length, 1, "Expected exactly one worksheet cache hit guard");
const variants = { recompute: preview.replace(guard, ""), cached: preview };
const css = await Promise.all(["styles","workbench","industrial-edit","line-schedule","desk","review-side"]
  .map(file => readFile("src/"+file+".css", "utf8")));
const browser = await chromium.launch({args:["--disable-background-networking","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: "block", viewport: {width:1440,height:900} });
  const errors = [], served = new Set();
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><meta charset=utf-8><style>' + css.join("\n") + '</style><body></body>' });
    const match = url.startsWith(origin) && /^(recompute|cached)\/([a-z0-9_\/-]+\.(?:js|ts|css|wasm))$/.exec(url.slice(origin.length));
    if (!match) {
      errors.push("blocked: " + url);
      return route.abort();
    }
    const [,mode,name] = match;
    if (name === "wasm/piping_wasm_bg.wasm") return route.fulfill({contentType:"application/wasm",body:wasm});
    let body = "";
    if (name === "pipe-sheet-preview.ts") {
      served.add(mode);
      body = variants[mode];
    } else if (!name.endsWith(".css")) {
      body = await readFile("src/"+name, "utf8");
    }
    // Stylesheets are in the HTML above, so CSS side-effect imports get an empty JS module.
    if (name.endsWith(".ts")) body = stripTypeScriptTypes(body);
    return route.fulfill({contentType:"application/javascript",body});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin);
  const supportsLongTasks = await page.evaluate(async ({net,modes,tags}) => {
    const builders = {};
    for (const mode of modes) {
      const wasm = await import("/"+mode+"/wasm/piping_wasm.js");
      await wasm.default();
      builders[mode] = (await import("/"+mode+"/pipe-sheet-view.ts")).pipeSheet;
    }
    let live;
    const get = s => document.querySelector("#pipe-sheet "+s);
    window.prepare = mode => {
      live = true;
      builders[mode](net, () => live, async () => false, { revision: "A" });
      const transfer = new DataTransfer();
      transfer.setData("text/plain", tags.join("\n"));
      get("tbody input").dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:transfer}));
      get("[data-view=schedule]").click();
    };
    window.filter = term => {
      const box = get("input[type=search]");
      box.value = term;
      box.dispatchEvent(new Event("input",{bubbles:true}));
    };
    window.snapshot = () => ({
      range: get("section span").textContent, body: get("tbody").innerHTML,
      summary: get(".ls-summary").textContent, disabled: get("[data-action=export]").disabled, status: get("strong").textContent,
    });
    window.invalidate = () => {
      live = false;
      window.filter("");
      return [get("tbody").childElementCount, get("[data-action=export]").disabled, get("strong").textContent];
    };
    // Each action gets a fresh task. Yield two frames outside the timer before snapshots.
    window.settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return PerformanceObserver.supportedEntryTypes.includes("longtask");
  },{net,modes,tags});
  assert.deepEqual(served, new Set(modes));

  async function sample(mode) {
    const {rows,prepareMs,filterMs,longTasks} = await page.evaluate(async ({mode,queries,supportsLongTasks}) => {
      const tasks = [];
      const observer = supportsLongTasks && new PerformanceObserver(list => tasks.push(...list.getEntries()));
      if (observer) observer.observe({type:"longtask"});
      const rows = [];
      async function measure(action) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const start = performance.now();
        action();
        const end = performance.now();
        await window.settle();
        rows.push(window.snapshot());
        return {start,end};
      }
      const prep = await measure(() => window.prepare(mode));
      const inputs = [];
      for (const q of queries) inputs.push(await measure(() => window.filter(q)));
      if (observer) {
        tasks.push(...observer.takeRecords());
        observer.disconnect();
      }
      const overlaps = spans => tasks.filter(t => spans.some(s => t.startTime < s.end && t.startTime + t.duration > s.start))
        .map(t => t.duration);
      const ms = ({start,end}) => +(end-start).toFixed(2);
      window.filter("");
      document.querySelector("#pipe-sheet [data-action=next]").click();
      rows.push(window.snapshot());
      document.querySelector("#pipe-sheet [data-action=undo]").click();
      rows.push(window.snapshot());
      window.filter("E1");
      rows.push(window.snapshot());
      return {rows,prepareMs:ms(prep),filterMs:inputs.map(ms),
        longTasks: observer ? {prepare:overlaps([prep]), filter:overlaps(inputs)} : null};
    },{mode,queries,supportsLongTasks});
    assert.deepEqual(rows.map(row => row.range), [
      "1–60 / 640","1–60 / 640","1–60 / 640","1–60 / 640","1–60 / 99","1–9 / 9","1–1 / 1","61–120 / 640","61–120 / 640","1–1 / 1"
    ]);
    assert.ok(rows.slice(0,-2).every(r => r.disabled), "no draft CSV");
    assert.match(rows[6].body, /CW-001/);
    assert.match(rows[7].body, /CW-061/);
    assert.doesNotMatch(rows[8].body, /CW-061/);
    assert.ok(!rows.at(-1).disabled, "CSV allowed after Undo");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#pipe-sheet [data-action=export]")]);
    const csv = await readFile(await download.path(), "utf8");
    assert.equal(digest(csv),digest(expected),"export full model despite E1 filter");
    assert.deepEqual(await page.evaluate(() => window.invalidate()), [0,true,"Model changed. Reopen the worksheet."]);
    await close();
    return {rows,csv,measurements:{prepareMs,filterMs,totalFilterMs:+filterMs.reduce((a,b)=>a+b,0).toFixed(2),longTasks}};
  }
  async function close() {
    await page.evaluate(() => document.querySelector("#pipe-sheet").close());
    await page.locator("#pipe-sheet").waitFor({state:"detached"});
    assert.deepEqual(errors,[]);
  }

  const samples = {recompute:[],cached:[]};
  let controls;
  for (let i=0;i<6;i++) {
    const pair = {};
    for (const mode of (i%2 ? modes.toReversed() : modes)) {
      pair[mode] = await sample(mode);
      if (i) samples[mode].push(pair[mode].measurements);
    }
    assert.deepEqual(pair.recompute.rows,pair.cached.rows);
    assert.equal(pair.recompute.csv,pair.cached.csv);
    const check = { rowStateSha256:digest(JSON.stringify(pair.cached.rows)), csvSha256:digest(pair.cached.csv), csvBytes:Buffer.byteLength(pair.cached.csv) };
    if (controls) assert.deepEqual(check,controls);
    controls = check;
  }

  // Separate pass: GC and heap inspection must not perturb timed samples. Compare
  // the same visible 60 rows before and after the six inputs plus filter reset.
  const cdp = await context.newCDPSession(page);
  async function heapBytes() {
    await cdp.send("HeapProfiler.collectGarbage");
    const {usedSize} = await cdp.send("Runtime.getHeapUsage");
    assert.ok(Number.isFinite(usedSize) && usedSize > 0);
    return usedSize;
  }
  const heap = {recompute:[],cached:[]};
  for (let i=0;i<3;i++) {
    for (const mode of (i%2 ? modes.toReversed() : modes)) {
      const closed = await heapBytes();
      await page.evaluate(async mode => { window.prepare(mode); await window.settle(); }, mode);
      const ready = await heapBytes();
      await page.evaluate(async queries => {
        for (const q of [...queries,""]) {
          window.filter(q);
          await window.settle();
        }
      }, queries);
      const restored = await heapBytes();
      assert.equal(await page.evaluate(() => window.snapshot().range), "1–60 / 640");
      heap[mode].push({closed, ready, restored});
      await close();
    }
  }
  await cdp.detach();
  const summary = {};
  for (const mode of modes) {
    const runs = samples[mode];
    summary[mode] = {
      medianPrepareMs: median(runs.map(r => r.prepareMs)),
      medianTotalFilterMs: median(runs.map(r => r.totalFilterMs)),
      prepareLongTasks: supportsLongTasks ? runs.flatMap(r => r.longTasks.prepare).length : null,
      filterLongTasks: supportsLongTasks ? runs.flatMap(r => r.longTasks.filter).length : null,
      medianOpenHeapBytes: median(heap[mode].map(r => r.ready-r.closed)),
      medianFilterResetHeapDeltaBytes: median(heap[mode].map(r => r.restored-r.ready)),
    };
  }
  console.log(JSON.stringify({
    browser: browser.version(), node: process.version, n, queries, wasmSha256: digest(wasm), previewSha256: digest(preview),
    method: [
      "Only the cache hit return is removed for recompute. One excluded warm-up pair, five alternating pairs.",
      "Prepare opens, pastes tags and switches views. Filter totals sum six distinct synchronous input tasks including DOM updates, excluding later paint, frame waits and snapshots.",
      "Long tasks are observer durations (ms) overlapping those spans. Null means unsupported.",
      "Separate three-pair CDP pass. V8 used heap bytes after forced GC: closed, ready, then filtered and reset. Not peak, process or WASM memory.",
    ],
    summary, controls, samples, heap,
  },null,2));
} finally {
  await browser.close();
}

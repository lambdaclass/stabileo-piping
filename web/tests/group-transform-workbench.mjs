// From web/ after a production build, with the local Playwright Chromium.
// node --test --test-isolation=none tests/group-transform-workbench.mjs
// Optional GROUP_ROUNDS=9 GROUP_RUNS=640. Use one invocation per build.
import { draws } from "./group-frame.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { open, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const runs = Number(process.env.GROUP_RUNS ?? 640);
const rounds = Number(process.env.GROUP_ROUNDS ?? 7);
assert.ok(Number.isSafeInteger(runs) && runs >= 200, "Choose at least 200 runs for the edit worker");
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds % 2, "Choose an odd sample count");
const sha = value => createHash("sha256").update(value).digest("hex");
const hash = object => sha(JSON.stringify(object, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
const ms = n => +n.toFixed(2);
const median = x => x.toSorted((a,b) => a-b)[Math.floor(x.length/2)];
const autosave = p => p.evaluate(() => localStorage.getItem("stabileo-piping.autosave.v1"));
const frames = p => p.evaluate(() => new Promise(done =>
  requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now())))));

async function buildId() {
  const files = await readdir("dist/assets");
  const names = files.filter(f => /^(index-[^/]+\.js|worksheet-solve\.worker-[^/]+\.js|piping_wasm_bg-[^/]+\.wasm)$/.test(f));
  const assets = {indexHtml:sha(await readFile("dist/index.html"))};
  for (const name of names.sort()) assets[name] = sha(await readFile("dist/assets/" + name));
  return assets;
}

async function solve(p, action) {
  const closed = p.waitForEvent("worker", worker => worker.url().includes("worksheet-solve.worker-"))
    .then(worker => worker.waitForEvent("close"));
  const start = performance.now();
  await Promise.all([action(), closed]);
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
  await frames(p);
  return ms(performance.now() - start);
}

// Page heap and DOM samples only. These neither force a collection nor
// estimate peak RSS, worker heaps, graphics allocations or GPU memory.
async function memory(cdp) {
  const heap = await cdp.send("Runtime.getHeapUsage");
  const dom = await cdp.send("Memory.getDOMCounters");
  return {heapUsedMiB:ms(heap.usedSize/2**20), heapTotalMiB:ms(heap.totalSize/2**20),
    backingStorageMiB:Number.isFinite(heap.backingStorageSize) ? ms(heap.backingStorageSize/2**20) : null,
    domNodes:dom.nodes, documents:dom.documents};
}

async function snapshot(p) {
  const {network,evaluation} = await save(p);
  assert.equal(network.edges.length,runs);
  assert.equal(network.nodes.length,runs+1);
  assert.equal(evaluation?.stress?.converged,true);
  assert.equal(evaluation?.hydraulics?.converged,true);
  return {network,digest:hash(network),verdict:evaluation.designVerdict};
}

function observe() {
  const events = [];
  const tasks = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
  observer.observe({type:"longtask"});
  window.addEventListener("input", e => {
    if (e.target.id === "gt-Y") events.push({y:e.target.valueAsNumber, start:performance.now()});
  }, true);
  window.addEventListener("input", e => {
    if (e.target.id !== "gt-Y") return;
    const item = events.at(-1);
    item.dom = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => { item.end = performance.now(); }));
  });
  window.groupProbe = {
    done: count => events.length >= count && !!events[count-1]?.end,
    results() {
      tasks.push(...observer.takeRecords());
      observer.disconnect();
      return events.map(({y,start,dom,end}) => {
        const overlaps = tasks.map(t => Math.min(end,t.startTime + t.duration) - Math.max(start,t.startTime))
          .filter(d => d>0);
        return {y,handler:dom-start,toFrame2:end-start,longTasks:overlaps.length,maxOverlap:Math.max(0,...overlaps)};
      });
    },
  };
}

test("large group · preview and commit one translation without changing any other field", {timeout:180000}, async t => {
  const assets = await buildId();
  const p = await open(t);
  p.setDefaultTimeout(60000);
  await p.setViewportSize({width:1440,height:900});
  const cdp = await p.context().newCDPSession(p);
  const model = line(runs,8);
  const input = Buffer.from(JSON.stringify({network:model}));
  const importMs = await solve(p, () => p.setInputFiles("#file-upload",
    {name:"synthetic-group.json",mimeType:"application/json",buffer:input}));
  const before = await snapshot(p);
  assert.deepEqual(before.network.nodes.map(n=>n.position),model.nodes.map(n=>n.position));
  const initial = await autosave(p);
  assert.ok(initial);
  const memoryMiB = {imported:await memory(cdp)};

  await p.locator('#project-tree button[data-edge="1"]').click({modifiers:["ControlOrMeta"]});
  await p.click("#run-extend");
  await p.click("#run-transform");
  await p.waitForSelector("#group-transform[open]");
  assert.equal(await p.textContent("#gt-count"),runs+" selected · "+(runs+1)+" nodes");
  assert.ok(await p.isDisabled("#gt-apply"));
  await frames(p);
  await p.evaluate(observe);

  // Two warmups followed by alternating offsets, always ending at +0.25 m.
  const offsets = [.125,-.125,...Array.from({length:rounds},(_,i)=>i%2 ? -.25 : .25)];
  const format = xyz => xyz.map(v=>+v.toPrecision(9)).join(", ");
  const pathHashes = new Map();
  for (const [i,y] of offsets.entries()) {
    await p.fill("#gt-Y",String(y));
    await p.waitForFunction(n => window.groupProbe.done(n),i+1);
    // Validate every displayed coordinate and the drawing outside both clocks.
    const draft = await p.evaluate(() => ({
      rows:[...document.querySelectorAll("#gt-changes tbody tr")].map(row=>[...row.cells].map(c=>c.textContent)),
      paths:[...document.querySelectorAll("#group-transform svg path")].map(path=>path.getAttribute("d")),
      apply:!document.querySelector("#gt-apply").disabled,
      consent:!document.querySelector("#gt-consent").hidden,
    }));
    assert.ok(draft.apply && !draft.consent);
    assert.equal(draft.rows.length,runs+1);
    for (const [j,n] of before.network.nodes.entries()) {
      const [x,oldY,z]=n.position;
      assert.deepEqual(draft.rows[j],["N"+n.id,format(n.position),format([x,oldY+y,z])]);
    }
    assert.equal(draft.paths.length,3);
    assert.equal(draft.paths[0].split("M").length-1,runs);
    assert.equal(draft.paths[2].split("M").length-1,runs);
    assert.notEqual(draft.paths[0],draft.paths[2]);
    const digest=hash(draft.paths);
    if(pathHashes.has(y)) assert.equal(digest,pathHashes.get(y));
    else pathHashes.set(y,digest);
  }
  const events = await p.evaluate(() => window.groupProbe.results());
  assert.deepEqual(events.map(e=>e.y),offsets);
  assert.equal(await autosave(p),initial);
  memoryMiB.preview = await memory(cdp);
  const samples = events.slice(2);
  if (process.env.GROUP_SHOTS) {
    await p.locator("#group-transform").screenshot({path: process.env.GROUP_SHOTS + "/group-" + runs + ".png"});
  }
  const gl = process.env.GROUP_GL ? {modal:await draws(p)} : undefined;
  const applyMs = await solve(p, () => p.click("#gt-apply"));
  await p.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  const after = await snapshot(p);
  const expected = structuredClone(before.network);
  for (const node of expected.nodes) node.position[1] += .25;
  assert.deepEqual(after.network,expected);
  const original = JSON.parse(initial).network;
  for (const node of original.nodes) node.position[1] += .25;
  assert.deepEqual(JSON.parse(await autosave(p)).network,original);
  memoryMiB.applied = await memory(cdp);
  if (gl) {
    gl.applied = await draws(p);
    assert.ok(gl.applied > 0);
    if (process.env.GROUP_GL === "held") assert.equal(gl.modal,0);
    if (process.env.GROUP_GL === "control") assert.ok(gl.modal > 0);
  }
  const undoMs = await solve(p, () => p.click("#btn-undo"));
  const restored = await snapshot(p);
  assert.deepEqual(restored.network,before.network);
  memoryMiB.undone = await memory(cdp);
  await cdp.detach();

  const result = {
    engine:p.context().browser().version(), runs, rounds,
    build:assets, inputSha256:sha(input),
    networks:[before.digest,after.digest,restored.digest], paths:Object.fromEntries(pathHashes),
    verdicts:[before.verdict,after.verdict,restored.verdict],
    wallMs:{importMs,applyMs,undoMs},
    medianMs:{handler:ms(median(samples.map(s=>s.handler))),toFrame2:ms(median(samples.map(s=>s.toFrame2)))},
    samples:samples.map(s=>({...s,handler:ms(s.handler),toFrame2:ms(s.toFrame2),maxOverlap:ms(s.maxOverlap)})),
    memoryMiB, drawsOverFourFrames:gl,
  };
  t.diagnostic(runs+" runs · median input handler "+result.medianMs.handler+" ms · input to second frame "+
    result.medianMs.toFrame2+" ms · import/apply/undo "+[importMs,applyMs,undoMs].join("/")+" ms");
  t.diagnostic(JSON.stringify(result));
});

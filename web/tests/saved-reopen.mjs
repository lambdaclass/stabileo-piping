// Run from web/ with the checked-in examples, local Playwright and existing WASM.
// node tests/saved-reopen.mjs --control /path/to/control/dist --optimized /path/to/optimized/dist [--smoke] [--memory] [--report] [--line] [--select]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium } from "playwright";
import { line } from "./pressure-wall-models.mjs";
import { engine, toProjectNetwork, liveImport } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";
import { calculatedFile, checkRecord } from "../src/calculation-record.ts";
import { parseReportInfo } from "../src/report-info.ts";
import { parseArgs } from "node:util";

const {values:args} = parseArgs({options: {
  control:{type:"string"}, optimized:{type:"string"}, rounds:{type:"string",default:"3"},
  smoke:{type:"boolean"}, memory:{type:"boolean"}, line:{type:"boolean"}, select:{type:"boolean"}, report:{type:"boolean"},
}});
assert.ok(args.control && args.optimized, "Pass --control DIR --optimized DIR [--rounds 3] [--smoke] [--memory] [--report] [--line] [--select]");
assert.ok(!args.select || args.line, "--select requires --line");
const rounds = args.smoke ? 1 : Number(args.rounds);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds%2 === 1, "Use a positive odd number of pairs");
const sourceWasm = await readFile(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url));
initSync({module:sourceWasm});
assert.equal((await engine.init()).mode,"wasm");
const hash = text => createHash("sha256").update(text).digest("hex");
const canonical = obj => hash(JSON.stringify(obj, (_key,value) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])) : value));
const median = numbers => numbers.toSorted((a,b)=>a-b)[Math.floor(numbers.length/2)];
const origin = "http://workbench.test/";
const modes = ["control","optimized"];
const workerName = /^worksheet-solve\.worker-[\w-]+\.js$/;

async function dist(directory) {
  const root = resolve(directory);
  const assets = await readdir(resolve(root,"assets"));
  async function asset(pattern) {
    const names = assets.filter(name=>pattern.test(name));
    assert.equal(names.length,1,"Expected a unique "+pattern+" in "+root);
    const path = "assets/"+names[0];
    return {path, sha256:hash(await readFile(resolve(root,path)))};
  }
  async function wasmFor(js) {
    const text = await readFile(resolve(root,js.path),"utf8");
    const refs = new Set(text.match(/assets\/piping_wasm_bg-[\w-]+\.wasm/g));
    assert.equal(refs.size,1,"Expected a single WASM resource in "+js.path);
    const [path] = refs;
    return {path,sha256:hash(await readFile(resolve(root,path)))};
  }
  const worker=await asset(workerName), entry=await asset(/^index-[\w-]+\.js$/);
  const workerWasm=await wasmFor(worker), mainWasm=await wasmFor(entry);
  const mixedWasm = workerWasm.sha256!==mainWasm.sha256;
  if (mixedWasm) throw Error("The UI and import worker use different WASM in "+root);
  assert.equal(workerWasm.sha256, hash(sourceWasm), "Build and fixture generator must use the same WASM");
  return {worker,entry,workerWasm,mainWasm,mixedWasm,index:hash(await readFile(resolve(root,"index.html"))),
    root};
}
const builds = {control:await dist(args.control), optimized:await dist(args.optimized)};

async function fixture(n,conditions) {
  const network = line(n,8);
  for(let i=network.conditions.length;i<conditions;i++) network.conditions.push({
    ...network.conditions[0], id:"S"+i, name:"Step "+i, temperatureC:21+10*i, pressurePa:100000+i*20000,
  });
  const {bundle} = await engine.importText(JSON.stringify({network}));
  const reportInfo = {revision:"DEMO-1", ...(args.report ? {project:"Public line",date:"2026-12-26"} : {})};
  const project = await calculatedFile({...bundle,network:toProjectNetwork(bundle.network),reportInfo});
  const file = JSON.parse(project);
  assert.equal(await checkRecord(file),true);
  assert.ok(file.evaluation.stress.converged && file.evaluation.hydraulics.converged);
  assert.equal(file.network.conditions.length,conditions);
  // Independent live solve from inputs alone. Never use the saved evaluation as the oracle.
  const {solveMs, ...clean} = await engine.importText(JSON.stringify({network:file.network}));
  const oracle = {...clean,reportInfo:parseReportInfo(reportInfo),xml:false};
  const currentWireBytes=Buffer.byteLength(liveImport(project).wire);
  assert.ok(currentWireBytes<Buffer.byteLength(project));
  return {n,conditions, name:network.name, project:Buffer.from(project),currentWireBytes,
    workerHash:canonical(oracle), evaluationHash:canonical(clean.bundle.evaluation),
    verdict:clean.bundle.evaluation.designVerdict};
}

// Optional instrumentation on a separate, untimed pass only. The bundled
// worker still handles the actual File and sends its original result.
function observeWasm() {
  // Compare exact text, including whitespace and non-ASCII characters. A
  // length check alone can count a different document or the solver reply.
  let project, fullFileParses = 0;
  const read = File.prototype.text;
  File.prototype.text = async function(...args) {
    const text = await read.apply(this,args);
    if (this.name==="saved.json") project = text;
    return text;
  };
  const parse = JSON.parse;
  JSON.parse = function(text,...args) {
    if (project!==undefined && text===project) fullFileParses++;
    return parse.call(this,text,...args);
  };
  let memory;
  for (const name of ["instantiate","instantiateStreaming"]) {
    const original = WebAssembly[name];
    if (!original) continue;
    WebAssembly[name] = async function(...args) {
      const loaded = await original.apply(this,args);
      const candidate = (loaded.instance ?? loaded).exports.memory;
      if (candidate instanceof WebAssembly.Memory) memory = candidate;
      return loaded;
    };
  }
  const send = self.postMessage;
  self.postMessage = function(message,...args) {
    if (memory && message?.stage==="reading") message.linearBytes = memory.buffer.byteLength;
    if (memory && message?.result) {
      message.workerProfile = {linearBytes:memory.buffer.byteLength, fullFileParses:project===undefined ? null : fullFileParses};
      project = undefined;
    }
    return send.call(this,message,...args);
  };
}

// Only observe the page. No payload serialization, GC, save or assertion inside the measured interval.
function observeImport({expectedTitle,workerPath}) {
  const state = window.reopen = {events:[],frames:[],tasks:[],longTaskSupport:PerformanceObserver.supportedEntryTypes.includes("longtask")};
  const sceneBuilds = () => Number(document.querySelector("[data-scene-builds]")?.dataset.sceneBuilds);
  const now = ()=>performance.now();
  const mark = name => {state.events.push(name);state[name]=now();};
  const push = entries => state.tasks.push(...entries.map(({startTime,duration})=>({startTime,duration})));
  const observer = state.longTaskSupport && new PerformanceObserver(list=>push(list.getEntries()));
  const title = document.querySelector("#network-title");
  const ready = new MutationObserver(()=>{
    if (!state.result || title.textContent!==expectedTitle || document.querySelector("#import-solve")
      || !document.querySelector("#btn-export-md:enabled")) return;
    ready.disconnect();
    mark("published");
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      mark("secondFrame");
      state.sceneBuilds = sceneBuilds() - state.initialBuilds;
      // Let the Long Tasks observer deliver entries for the preceding frames.
      setTimeout(()=>{
        if (observer) { push(observer.takeRecords()); observer.disconnect(); }
        state.finished = true;
      },0);
    }));
  });
  ready.observe(title,{childList:true,characterData:true,subtree:true});
  document.querySelector("#file-upload").addEventListener("change",()=>{
    state.initialBuilds = sceneBuilds();
    mark("change");
    if (observer) observer.observe({type:"longtask"});
    const tick = () => {
      state.frames.push(now());
      if (!state.secondFrame) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  },{capture:true,once:true});
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(url,options) {
      super(url,options);
      if (new URL(url,location.href).pathname !== "/"+workerPath) return;
      mark("created");
      this.addEventListener("message",({data})=>{
        if (data.stage==="reading") {mark("reading"); state.beforeBytes=data.linearBytes;}
        if (data.stage==="solving") mark("solving");
        if (data.error) state.error = data.error;
        if (data.result) {
          mark("received");
          state.result = data.result;
          state.workerProfile = data.workerProfile;
        }
      });
    }
    postMessage(data,...rest) {
      if (data?.kind==="import") {
        mark("posted");
        state.preview = data.preview;
        state.fileBytes = data.file.size;
      }
      return super.postMessage(data,...rest);
    }
  };
}

// Keep report rendering outside the reopen timings and heap samples. The
// control may be an older build that populated the disclosure unconditionally.
async function inspectReport(page,build) {
  const preview = page.locator("#report-preview");
  const dom = await preview.evaluate(el=>({
    total:document.querySelectorAll("*").length, preview:el.querySelectorAll("*").length,
    open:el.closest("details").open
  }));
  assert.equal(dom.open,false);
  if (build===builds.optimized) assert.equal(dom.preview,0);
  const [md] = await Promise.all([page.waitForEvent("download"),page.locator("#btn-export-md").evaluate(b=>b.click())]);
  const source = await readFile(await md.path(),"utf8");
  assert.match(source,/DEMO-1/);
  await preview.evaluate(el=>el.closest("details").open=true);
  await page.waitForFunction(()=>document.getElementById("report-preview").childElementCount>0);
  const html = await preview.innerHTML();
  assert.match(html,/DEMO-1/);
  await preview.evaluate(el=>el.closest("details").open=false);
  return {dom,markdown:hash(source),html:hash(html)};
}

// Separate the first Line opening from publication and the memory probe.
// Hash both editable tables after the first two frames in the open dock.
async function openLine(page, n) {
  const ms = await page.evaluate(async()=>{
    const dock = document.querySelector("#inspector-body");
    if (!dock.hidden) throw Error("Line benchmark requires the closed drawing layout");
    const start = performance.now();
    document.querySelector("#tab-button-line").click();
    const opened = performance.now();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const elapsed = performance.now()-start;
    if (dock.hidden || document.querySelector("#tab-line").hidden || !document.querySelector("#line-table").offsetWidth)
      throw Error("Line benchmark did not reveal the editable runs");
    return {lineOpen:+(opened-start).toFixed(2), lineSecondFrame:+elapsed.toFixed(2)};
  });
  const tables = await page.evaluate(()=>["line-table","points-table"].map(id=>{
    const body=document.getElementById(id).tBodies[0];
    return {count:body.rows.length,html:body.innerHTML,values:Array.from(body.querySelectorAll("input,select"),e=>e.value)};
  }));
  assert.deepEqual(tables.map(t=>t.count), [n,n+1]);
  return {ms,lineHash:canonical(tables)};
}

// Select the last run, the first interior point and then clear. Check all
// copies of the selected row, including hidden result tables. Time only the
// change handler and its two-frame response, outside the validation scan.
async function selectRows(page,n) {
  return page.evaluate(async n=>{
    const quick=document.querySelector("#quick-select");
    const ms={};
    for(const [label,target] of [["pickRun","edge:"+n],["pickPoint","node:2"],["clearPick",""]]) {
      quick.value=target;
      if (quick.value!==target) throw Error("Selection target missing");
      const event=new Event("change",{bubbles:true});
      const start=performance.now();
      quick.dispatchEvent(event);
      ms[label]=+(performance.now()-start).toFixed(2);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      ms[label+"SecondFrame"]=+(performance.now()-start).toFixed(2);
      let count=0;
      for(const row of document.querySelectorAll("tr.clickable")) {
        const hit=target==="edge:"+row.dataset.selectEdge || target==="node:"+row.dataset.selectNode;
        if(row.classList.contains("selected")!==hit ||
          row.querySelector(".row-select")?.getAttribute("aria-pressed")!==String(hit))
          throw Error("Row and button state diverged for "+label);
        if(hit) count++;
      }
      if (!!target!==!!count || quick.value!==target) throw Error("Selection lost for "+label);
    }
    return ms;
  },n);
}

async function trial(browser,build,model,memory=false) {
  const context = await browser.newContext({offline:true, serviceWorkers:"block", viewport:{width:1440,height:900}});
  const errors = [];
  try {
    await context.route("**/*",async route=>{
      const url = route.request().url();
      const path = new URL(url).pathname.slice(1) || "index.html";
      const local = resolve(build.root,path);
      if (!url.startsWith(origin) || !local.startsWith(build.root+sep)) {
        errors.push("Rejected URL outside the offline workbench");
        return route.abort();
      }
      if (memory && path===build.worker.path) {
        const body = "("+observeWasm.toString()+")();\n" + await readFile(local,"utf8");
        return route.fulfill({contentType:"application/javascript",body});
      }
      return route.fulfill({path:local});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror",e=>errors.push(e.message));
    const workers = [];
    page.on("worker",worker=>workers.push(new URL(worker.url()).pathname.slice(1)));
    await page.goto(origin);
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const cdp = memory && await context.newCDPSession(page);
    async function heap() {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    const beforeHeap = memory && await heap();
    await page.evaluate(observeImport,{expectedTitle:model.name,workerPath:build.worker.path});
    await page.setInputFiles("#file-upload",{name:"saved.json",mimeType:"application/json",buffer:model.project});
    await page.waitForFunction(()=>window.reopen.finished || window.reopen.error,null,{polling:75,timeout:30000});
    const {resultText,...s} = await page.evaluate(()=>{
      const {result,...state}=window.reopen;
      return {resultText:JSON.stringify(result),...state};
    });
    assert.deepEqual(errors,[]);
    assert.ok(!s.error,s.error);
    assert.equal(s.preview,false,"The page must open a live solve, not a preview");
    assert.equal(s.fileBytes,model.project.length);
    assert.deepEqual(s.events,["change","created","posted","reading","solving","received","published","secondFrame"]);
    assert.equal(workers.filter(name=>name===build.worker.path).length,1);
    const {solveMs,...result} = JSON.parse(resultText);
    assert.ok(Number.isFinite(solveMs) && solveMs>0);
    assert.equal(canonical(result),model.workerHash,"Complete worker result without solveMs vs input-only oracle");
    assert.ok(Number.isInteger(s.sceneBuilds) && s.sceneBuilds >= 1);
    const profile = {};
    if (memory) {
      assert.ok(s.beforeBytes>0 && s.workerProfile?.linearBytes>=s.beforeBytes, "Worker linear memory was not observed");
      const {linearBytes,fullFileParses} = s.workerProfile;
      assert.ok(Number.isSafeInteger(fullFileParses) && fullFileParses>=0, "Worker project text was not observed");
      await page.evaluate(()=>{delete window.reopen;});
      profile.wasmBytes = {before:s.beforeBytes,after:linearBytes};
      profile.workerFullFileParses = fullFileParses;
      // Page CDP measures the main isolate. Sampling a short-lived worker
      // around a synchronous solve misses allocations, and this exact-text
      // probe retains its source string until the reply.
      profile.workerHeapMaxBytes = null;
      profile.mainHeapBytes = {before:beforeHeap,after:await heap()};
    }
    const reportCheck = args.report ? await inspectReport(page,build) : undefined;
    const [download] = await Promise.all([page.waitForEvent("download"),page.click("#btn-save")]);
    const saved = JSON.parse(await readFile(await download.path(),"utf8"));
    assert.ok(await checkRecord(saved));
    assert.equal(saved.reportInfo.revision,"DEMO-1");
    assert.equal(saved.network.edges.length,model.n);
    assert.equal(saved.network.conditions.length,model.conditions);
    assert.equal(saved.solvedBy.kind,"import");
    assert.equal(canonical(saved.evaluation),model.evaluationHash);
    const lineCheck = args.line ? await openLine(page,model.n) : undefined;
    const selection = args.select ? await selectRows(page,model.n) : undefined;
    assert.deepEqual(errors,[]);
    const round = x=>+x.toFixed(2);
    const placements = [s.change,...s.frames.filter(t=>t<s.secondFrame),s.secondFrame];
    const blocking = s.tasks.filter(t=>t.startTime<s.secondFrame && t.startTime+t.duration>s.change);
    const durations = blocking.map(t=>t.duration);
    // The worker message task can start before the receipt timestamp and
    // continue through publication. Retain its interval instead of guessing
    // the cause or attributing its entire duration to one side of receipt.
    const offsets = blocking.map(t=>round(t.startTime-s.change));
    return {savedHash:canonical(saved),lineHash:lineCheck?.lineHash,reportCheck,profile,sceneBuilds:s.sceneBuilds,ms:{
      ...lineCheck?.ms,...selection,
      workerStartup:round(s.reading-s.posted), read:round(s.solving-s.reading), solveReported:round(solveMs),
      solvingToReceive:round(s.received-s.solving), changeToReceive:round(s.received-s.change),
      publishAfterReceive:round(s.published-s.received), changeToPublish:round(s.published-s.change),
      changeToSecondFrame:round(s.secondFrame-s.change),
      maxFrameGap:round(Math.max(...placements.slice(1).map((t,i)=>t-placements[i]))),
      mainLongTasks:s.longTaskSupport ? durations : null,
      longTaskStartOffsets:s.longTaskSupport ? offsets : null,
    }};
  } finally { await context.close(); }
}

const browser = await chromium.launch({args:["--disable-background-networking","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
try {
  const report = {browser:browser.version(),node:process.version,arch:process.arch,os:process.platform,
    generatorWasm:hash(sourceWasm), builds:Object.fromEntries(modes.map(mode=>{
      const {root,...metadata}=builds[mode];
      return [mode,metadata];
    })), rounds, warmupPairs:args.smoke?0:1, cases:[]};
  for (const [n,conditions] of [[args.report ? 640 : 240,2],[120,5]]) {
    const model = await fixture(n,conditions);
    const samples = {control:[],optimized:[]}, profiles = {};
    let savedHash, reportHashes, lineHash;
    const domCounts = {control:[],optimized:[]};
    function compareOutputs(mode,measured) {
      if (args.line) {
        lineHash ??= measured.lineHash;
        assert.ok(lineHash);
        assert.equal(measured.lineHash,lineHash,"Line or point controls changed");
      }
      if (!args.report) return;
      const {dom,...hashes} = measured.reportCheck;
      reportHashes ??= hashes;
      assert.deepEqual(hashes,reportHashes,"Markdown or preview changed between builds");
      domCounts[mode].push(dom);
    }
    const sceneBuilds = {control:[],optimized:[]};
    for(let i=-report.warmupPairs;i<rounds;i++) {
      for(const mode of (i%2 ? modes.toReversed() : modes)) {
        const measured = await trial(browser,builds[mode],model);
        compareOutputs(mode,measured);
        savedHash ??= measured.savedHash;
        assert.equal(measured.savedHash,savedHash,"The saved outputs diverged");
        if (i>=0) {
          samples[mode].push(measured.ms);
          sceneBuilds[mode].push(measured.sceneBuilds);
        }
      }
    }
    const summary = {};
    for(const mode of modes) {
      const rows = samples[mode], keys = Object.keys(rows[0]).filter(key=>typeof rows[0][key]==="number");
      const medianMs = Object.fromEntries(keys.map(key=>[key,median(rows.map(r=>r[key]))]));
      const tasks = rows.flatMap(r=>r.mainLongTasks ?? []);
      summary[mode] = {medianMs,mainLongTasks:rows[0].mainLongTasks===null ? null :
        {count:tasks.length,maximumMs:Math.max(0,...tasks)}};
      if(args.memory) {
        const measured = await trial(browser,builds[mode],model,true);
        assert.equal(measured.savedHash,savedHash,"Memory instrumentation must preserve the saved project");
        compareOutputs(mode,measured);
        profiles[mode]=measured.profile;
      }
    }
    report.cases.push({n,conditions,verdict:model.verdict,projectBytes:model.project.length,currentWireBytes:model.currentWireBytes,
      lineHash,projectHash:hash(model.project),workerHash:model.workerHash,evaluationHash:model.evaluationHash,savedHash,
      ...(args.report ? {reportHashes,domCounts} : {}),summary,profiles,sceneBuilds,samples});
  }
  console.log(JSON.stringify(report,null,2));
} finally { await browser.close(); }

// From web/ with two local builds. No HTTP server or external model.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { line } from './pressure-wall-models.mjs';
import { engine } from '../src/engine.ts';
import { initSync } from '../src/wasm/piping_wasm.js';

const [control, candidate, order='ABBA'] = process.argv.slice(2);
const profile = process.env.PROFILE_WORKER === '1';

// Optional instrumentation runs separately from timing. Observe linear memory,
// initialization and the send boundary without passing project data to the worker.
function instrumentWorker() {
  const metrics = {start:performance.timeOrigin+performance.now()};
  let memory;
  for (const key of ['instantiateStreaming','instantiate']) {
    const original = WebAssembly[key];
    WebAssembly[key] = async function(...args) {
      const ret = await original.apply(this,args);
      memory = (ret.instance??ret).exports.memory;
      metrics.initial = memory.buffer.byteLength;
      metrics.loaded = performance.timeOrigin+performance.now();
      return ret;
    };
  }
  const original = self.postMessage;
  self.postMessage = function(data) {
    metrics.linearBytes = memory.buffer.byteLength;
    metrics.sent = performance.timeOrigin+performance.now();
    original.call(this,{...data,metrics});
  };
}
assert.ok(control && candidate && /^[AB]+$/.test(order));
const hash = data => createHash('sha256').update(data).digest('hex');
initSync({module:await readFile(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
assert.equal((await engine.init()).mode,'wasm');
const {bundle:{network}} = await engine.importText(JSON.stringify({network:line(640,8)}));
const key = 'stabileo-piping.autosave.v1';
const file = JSON.stringify({network, savedAt:'2026-12-01T15:00:00.000Z'});
const origin = 'http://workbench.test';
let wasm, reference;

for (const variant of order) {
  const dir = resolve(variant === 'A' ? control : candidate);
  const assets = await readdir(resolve(dir,'assets'));
  const binary = assets.filter(x=>x.endsWith('.wasm'));
  assert.equal(binary.length,1);
  const digest = hash(await readFile(resolve(dir,'assets',binary[0])));
  wasm ??= digest;
  assert.equal(wasm,digest);
  const browser = await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const timer = setTimeout(() => { console.error("Timed out",variant); process.exitCode=124; void browser.close(); },90000);
  try {
    const page = await browser.newPage({viewport:{width:1350,height:948}, offline:true, serviceWorkers:'block'});
    page.setDefaultTimeout(45000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const url = new URL(route.request().url());
      if (url.origin !== origin || !/^\/(?:assets\/[\w.-]+)?$/.test(url.pathname)) return route.abort();
      const path = resolve(dir,url.pathname.slice(1)||'index.html');
      if (profile && url.pathname.includes('/mcp-catalog.worker-') && path.endsWith('.js')) {
        return readFile(path,'utf8').then(text=>route.fulfill({contentType:'text/javascript',body:'('+instrumentWorker.toString()+')();\n'+text}));
      }
      return route.fulfill({path});
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const {usedSize} = await cdp.send('Runtime.getHeapUsage');
      return usedSize;
    };
    await page.addInitScript(({key,file,name})=>{
      localStorage.setItem(key,file);
      const data = window.timing = {};
      for (const key of ['instantiateStreaming','instantiate']) {
        const original = WebAssembly[key];
        WebAssembly[key] = async function(...args) {
          const ret = await original.apply(this,args);
          const memory = (ret.instance??ret).exports.memory;
          if (memory) window.linear = () => memory.buffer.byteLength;
          return ret;
        };
      }
      const observe = () => {
        data.dom = performance.now();
        const live = document.querySelector('#engine-status');
        const ready = document.querySelector('#btn-export-md');
        const title = document.querySelector('#network-title');
        const monitor = new MutationObserver(update);
        function update() {
          if (live.classList.contains('live')) data.engine ??= performance.now();
          if (title.textContent !== name || ready.disabled || !data.engine) return;
          monitor.disconnect();
          data.restored = performance.now();
          requestAnimationFrame(()=>requestAnimationFrame(()=>{data.frames=performance.now();}));
        }
        monitor.observe(live,{attributes:true});
        monitor.observe(ready,{attributes:true});
        monitor.observe(title,{childList:true});
        update();
      };
      document.addEventListener('DOMContentLoaded',observe,{once:true});
    },{key,file,name:network.name});
    await page.goto(origin);
    await page.waitForFunction(()=>window.timing?.frames || document.querySelector('.toast.fail, #autosave-warning:not([hidden])'));
    assert.ok(await page.evaluate(()=>window.timing?.frames),JSON.stringify([errors,await page.evaluate(()=>[window.timing,document.querySelector('#network-title').textContent])]));
    const timings = await page.evaluate(()=>({...window.timing, wasmBytes:window.linear(),
      tools:document.querySelectorAll('.mcp-tool-btn').length,
      outputs:Number(document.querySelector('#line-count').textContent)}));
    assert.equal(timings.outputs,640);
    // Leave the first SwiftShader frames outside the Automation click.
    await page.evaluate(async()=>{for (let i=0;i<12;i++) await new Promise(requestAnimationFrame);});
    timings.heapBytes = await heap();
    const seen = await page.evaluate(async()=>{
      const btn = document.querySelector('#btn-open-mcp');
      const list = document.querySelector('#mcp-tools-list');
      const timing = {};
      let worker;
      const original = window.Worker;
      window.Worker = class extends original {
        constructor(...args) {
          const at = performance.now();
          super(...args);
          if (!String(args[0]).includes('mcp-catalog.worker-')) return;
          worker = this;
          timing.workerAt = at-start;
          const created = performance.now();
          this.addEventListener('message',e=>{
            const received = performance.now();
            const data = e.data;
            timing.unpack = performance.now()-received;
            timing.workerRoundTrip = received-created;
            if (data.metrics) {
              const m=data.metrics;
              timing.boot = m.start-performance.timeOrigin-created;
              timing.init = m.loaded-m.start;
              timing.discovery = m.sent-m.loaded;
              timing.sentToReceipt = performance.timeOrigin+received-m.sent;
              timing.initialBytes = m.initial;
              timing.linearBytes = m.linearBytes;
            }
          });
        }
      };
      const ready = new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if (!list.querySelector('button')) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(list,{childList:true});
        if (list.querySelector('button')) {observer.disconnect();resolve();}
      });
      let last = performance.now(), gap=0, ticks=0;
      const tick=()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;};
      const timer=setInterval(()=>{tick();ticks++;},5);
      const start=performance.now();
      const frames=new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()-start))));
      btn.click();
      timing.click = performance.now()-start;
      await ready;
      const elapsed = performance.now()-start;
      tick();clearInterval(timer);
      timing.maxGap = gap;
      timing.ticks = ticks;
      timing.frames = await frames;
      if (worker && !timing.workerRoundTrip) throw Error('Missing worker response');
      window.Worker = original;
      const tools = document.querySelectorAll('#mcp-tools-list [data-tool]');
      const first = document.querySelector('[data-tool=loadExample]');
      if (!first || !tools.length) throw Error('No tools');
      first.click();
      const inputs = document.querySelector('#mcp-input');
      const templ = inputs.value;
      const schema = document.querySelector('#mcp-schema-output').textContent;
      document.querySelector('[data-close-modal=mcp-modal]').click();
      btn.click();
      if (first !== document.querySelector('[data-tool=loadExample]')) throw Error('Rebuilt catalog');
      document.querySelector('[data-close-modal=mcp-modal]').click();
      return {elapsed, timing, count:tools.length, payload:[templ,schema,document.querySelector('#mcp-tools-list').innerHTML], bytes:window.linear()};
    });
    timings.afterHeap = await heap();
    const [download] = await Promise.all([page.waitForEvent('download'),page.locator('#btn-save').evaluate(btn=>btn.click())]);
    const project = await readFile(await download.path());
    const {network:net,evaluation} = JSON.parse(project);
    assert.equal(net.edges.length,640);
    assert.equal(evaluation.stress.converged,true);
    assert.equal(evaluation.hydraulics.converged,true);
    const parity = {project:hash(project),catalog:hash(JSON.stringify(seen.payload)),count:seen.count,design:evaluation.designVerdict};
    reference ??= parity;
    assert.deepEqual(parity,reference);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({variant,...timings,consoleMs:seen.elapsed,consoleWasmBytes:seen.bytes,metrics:seen.timing,...parity}));
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

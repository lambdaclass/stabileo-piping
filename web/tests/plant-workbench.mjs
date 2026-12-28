// Opt-in only. See docs/PLANT_WORKBENCH.md. Never load a supplied project or contact a server.
import { chromium } from 'playwright';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { line } from './pressure-wall-models.mjs';

const origin = 'http://workbench.test';
const run = promisify(execFile);
const hash = data => createHash('sha256').update(data).digest('hex');
const rounded = ms => Math.round(ms * 10) / 10;

function options() {
  const {values} = parseArgs({options:{
    out:{type:'string'}, dist:{type:'string',default:'dist'},
    runs:{type:'string',default:'24,160,640'}, repeat:{type:'string',default:'1'},
    'timeout-ms':{type:'string',default:'30000'},
  }});
  const runs = values.runs.split(',').map(Number);
  const repeat = Number(values.repeat), timeout = Number(values['timeout-ms']);
  if (runs.length > 6 || runs.some(n => !Number.isInteger(n) || n < 8 || n > 1280)
    || !Number.isInteger(repeat) || repeat < 1 || repeat > 5
    || !Number.isInteger(timeout) || timeout < 1 || timeout > 180000)
    throw Error('Expected 1–6 run counts (8–1280), repeat 1–5 and timeout 1–180000 ms.');
  return {runs,repeat,timeout,out:values.out,dist:resolve(values.dist)};
}

// Only process IDs reported by this dedicated Chromium instance. Never use a
// global browser name match. Discard incomplete or ambiguous samples.
export function sampledKiB(ids, text) {
  const unseen = new Set(ids);
  if (unseen.size !== ids.length) return null;
  let total = 0;
  for (const line of text.trim().split('\n')) {
    const pair = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (!pair || !unseen.delete(Number(pair[1]))) return null;
    total += Number(pair[2]);
  }
  return unseen.size || !Number.isSafeInteger(total) || !total ? null : total;
}

async function sampleMemory(session) {
  let baselineKiB = null, maxKiB = 0, samples = 0, missed = 0, stopped = false, timer;
  async function sample() {
    try {
      const {processInfo} = await session.send('SystemInfo.getProcessInfo');
      const ids = processInfo.map(p => p.id);
      if (!ids.length || !ids.every(pid => Number.isSafeInteger(pid) && pid > 0)) throw Error();
      const {stdout} = await run('ps', ['-o','pid=,rss=','-p',ids.join(',')], {timeout:1000});
      const kb = sampledKiB(ids, stdout);
      if (kb === null) throw Error();
      if (!samples) baselineKiB = kb;
      maxKiB = Math.max(maxKiB, kb);
      samples++;
    } catch { missed++; }
    if (!stopped) timer = setTimeout(sample, 100);
  }
  if (['darwin','linux'].includes(process.platform)) await sample();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (!samples) return null;
    return {baselineMiB:rounded(baselineKiB/1024),maxSampleMiB:rounded(maxKiB/1024),samples,missed};
  };
}

// Runs inside the real page. Observe worker messages before the workbench
// applies the result. No replacement worker script or synthetic response.
function instrument() {
  const now = () => performance.now();
  const byId = id => document.getElementById(id);
  const tasks = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
  observer.observe({type:'longtask'});
  let op;
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      if (!String(args[0]).includes('worksheet-solve.worker-')) return;
      const current = op;
      this.addEventListener('message', ({data}) => {
        if (!current || current !== op) return;
        if (data.stage === 'reading') current.reading = now();
        if (data.stage === 'solving') current.solving = now();
        if (data.error || data.result?.solveError) current.failure = 'worker rejected model';
        if (data.result) {
          current.received = now();
          current.engineMs = data.result.solveMs;
        }
      });
      this.addEventListener('error', () => { if (current) current.failure = 'worker error'; });
    }
  };
  // Observe the existing status write immediately before scene and grid updates.
  const status = byId('engine-status-text');
  const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(status, 'textContent', {
    get: descriptor.get,
    set(text) {
      if (op && text.startsWith('Engine ready')) {
        op.applying = now();
        op.engineMs ??= Number(text.match(/(\d+) ms/)?.[1]);
      }
      descriptor.set.call(this,text);
    },
  });
  new MutationObserver(() => {
    if (op?.applying && !op.dom) op.dom = now();
  }).observe(status,{childList:true});

  function start() {
    const t = now();
    const current = op = {start:t,lastFrame:t,lastTimer:t,frames:0,maxFrameGapMs:0,maxTimerDelayMs:0};
    function timerDelay(time) {
      current.maxTimerDelayMs = Math.max(current.maxTimerDelayMs,time-current.lastTimer-16);
      current.lastTimer = time;
    }
    const timer = setInterval(() => timerDelay(now()),16);
    function tick() {
      const time = now();
      current.maxFrameGapMs = Math.max(current.maxFrameGapMs,time-current.lastFrame);
      current.lastFrame = time;
      current.frames++;
      if (document.querySelector('.toast.fail') || byId('solve-status').title === 'Open solve error')
        current.failure = 'workbench error';
      if (current.failure || current.dom || current.dismissed) {
        if (current.firstFrame || current.failure) {
          current.end = time;
          timerDelay(time);
          clearInterval(timer);
          return;
        }
        current.firstFrame = time;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  byId('file-upload').addEventListener('change',start,true);
  byId('btn-solve').addEventListener('click',start,true);
  document.addEventListener('click',event => {
    if (!op || !event.target.closest('#import-solve button')) return;
    op.cancelled = now();
    const dialog = byId('import-solve');
    const watch = new MutationObserver(() => {
      if (dialog.isConnected) return;
      op.dismissed = now();
      watch.disconnect();
    });
    watch.observe(dialog.parentNode,{childList:true});
  },true);
  window.plantProbe = {
    state: () => ({done:!!op?.end,solving:!!op?.solving,received:!!op?.received,failure:op?.failure}),
    result() {
      const {start,reading,solving,received,engineMs,applying,dom,end,frames,maxFrameGapMs,maxTimerDelayMs,cancelled} = op;
      tasks.push(...observer.takeRecords());
      const durations = tasks.map(e => Math.min(end,e.startTime+e.duration)-Math.max(start,e.startTime)).filter(d => d>0);
      const stats = {elapsedMs:end-start,frames,maxFrameGapMs,maxTimerDelayMs,
        longTasks:durations.length,maxLongTaskMs:Math.max(0,...durations)};
      if (cancelled) return {...stats,stopToFramesMs:end-cancelled,stopToDismissMs:op.dismissed-cancelled};
      return {...stats,worker:!!received,engineMs,workerStartupMs:solving ? (reading ?? solving)-start : null,
        fileReadMs:reading ? solving-reading : null,workerRoundTripMs:received ? received-start : null,
        applyStartMs:applying-start,applyDomMs:dom-applying,domToFramesMs:end-dom};
    },
  };
}

async function snapshot(page) {
  const [download] = await Promise.all([page.waitForEvent('download'),page.click('#btn-save')]);
  const file = await readFile(await download.path());
  const {network,evaluation} = JSON.parse(file);
  if (evaluation?.stress?.converged !== true || evaluation?.hydraulics?.converged !== true)
    throw Error('missing results or unconverged solve');
  const state = await page.evaluate(() => [
    localStorage.getItem('stabileo-piping.autosave.v1'), document.querySelector('#btn-undo').disabled,
    document.querySelector('#btn-redo').disabled, document.querySelector('#network-title').textContent,
  ]);
  if (!state[0]) throw Error('missing autosave');
  return {file:hash(file),state:hash(JSON.stringify(state)),runs:network.edges.length,design:evaluation.designVerdict};
}

async function layoutMetrics(renderer) {
  const {metrics} = await renderer.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map(m => [m.name,m.value]));
}

async function measure(page, session, renderer, phase, file, network) {
  const stopMemory = await sampleMemory(session);
  let stopToWorkerCloseMs;
  try {
    const before = await layoutMetrics(renderer);
    if (phase === 'solve') {
      await page.click('#btn-solve');
    } else {
      const [worker] = await Promise.all([
        page.waitForEvent('worker',w => w.url().includes('worksheet-solve.worker-')),
        page.setInputFiles('#file-upload',file),
      ]);
      if (phase === 'cancel') {
        await page.waitForFunction(() => window.plantProbe.state().solving || window.plantProbe.state().done,null,{polling:10});
        if ((await page.evaluate(() => window.plantProbe.state())).received) throw Error('cancel missed the active solve');
        const stop = performance.now();
        const [closed] = await Promise.all([
          worker.waitForEvent('close').then(() => performance.now()),
          page.locator('#import-solve button').click({force:true,timeout:3000}),
        ]);
        stopToWorkerCloseMs = closed-stop;
      }
    }
    await page.waitForFunction(() => window.plantProbe.state().done);
    const rss = stopMemory();
    const after = await layoutMetrics(renderer);
    const state = await page.evaluate(() => window.plantProbe.state());
    if (state.failure) throw Error(state.failure);
    const stats = await page.evaluate(() => window.plantProbe.result());
    stats.layoutMs = (after.LayoutDuration-before.LayoutDuration)*1000;
    stats.styleMs = (after.RecalcStyleDuration-before.RecalcStyleDuration)*1000;
    stats.layouts = after.LayoutCount-before.LayoutCount;
    if (phase === 'cancel') {
      if (!state.solving || state.received || !Number.isFinite(stats.stopToFramesMs) || await page.locator('#import-solve').count())
        throw Error('cancel missed the active solve');
      return {...stats,stopCommandToWorkerCloseMs:stopToWorkerCloseMs,rss};
    }
    if (!Number.isFinite(stats.engineMs) || !Number.isFinite(stats.applyDomMs) || phase === 'import' && !stats.worker)
      throw Error('missing timing markers');
    if (!await page.isEnabled('#btn-export-md') || !await page.isEnabled('#btn-export-offline')
        || await page.textContent('#network-title') !== network.name
        || Number(await page.textContent('#line-count')) !== network.edges.length
        || !await page.isVisible('#viewport-stage canvas')) throw Error('rendered project mismatch');
    return {...stats,rss};
  } finally { stopMemory(); }
}

async function trial(opts, runs, repeat, cancel) {
  const network = line(runs,8);
  network.name = 'DN150 · ' + runs + ' runs';
  const file = {name:'line.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({network}))};
  const record = {runs,repeat,mode:cancel ? 'cancel' : 'complete',inputSha256:hash(file.buffer)};
  let phase = 'launch', browser, timer;
  const trialStart = performance.now();
  try {
    browser = await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    record.chromium = browser.version();
    const session = await browser.newBrowserCDPSession();
    const page = await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const renderer = await page.context().newCDPSession(page);
    await renderer.send('Performance.enable');
    page.setDefaultTimeout(opts.timeout);
    await page.route('**/*',route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !/^\/(?:assets\/[\w.-]+)?$/.test(url.pathname)) return route.abort();
      return route.fulfill({path:resolve(opts.dist,url.pathname.slice(1)||'index.html')});
    });
    async function step(name, fn) {
      phase = name;
      const deadline = new Promise((_,reject) => {
        timer = setTimeout(() => reject(Error('deadline exceeded')),opts.timeout);
      });
      try { return await Promise.race([fn(),deadline,failure]); }
      finally { clearTimeout(timer); }
    }
    const failure = new Promise((_,reject) => {
      page.once('pageerror',() => reject(Error('page error')));
      page.once('crash',() => reject(Error('renderer crash')));
    });
    await step('startup',async () => {
      await page.goto(origin);
      await page.waitForSelector('#engine-status.live');
      await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
      // A first cold SwiftShader frame may take over a second. Keep startup
      // outside the file-to-result measurement, including the first scene.
      record.warmupMs = await page.evaluate(async () => {
        const start = performance.now();
        for (let i=0;i<12;i++) await new Promise(resolve => requestAnimationFrame(resolve));
        return performance.now()-start;
      });
      await page.evaluate(instrument);
    });
    if (cancel) {
      const before = await step('baseline',() => snapshot(page));
      record.cancel = await step('cancel',() => measure(page,session,renderer,'cancel',file,network));
      const after = await step('preservation',() => snapshot(page));
      record.cancel.projectPreserved = before.file === after.file && before.state === after.state;
      if (!record.cancel.projectPreserved) throw Error('cancel changed project or history');
    } else {
      for (const action of ['import','solve']) {
        record[action] = await step(action,() => measure(page,session,renderer,action,file,network));
        const saved = await step(action+' verification',() => snapshot(page));
        if (saved.runs !== runs) throw Error('saved network mismatch');
        record[action].design = saved.design;
      }
      if (opts.out && repeat === 1) await step('capture',() => page.screenshot({
        path:resolve(opts.out,'line-'+runs+'.png'),style:'#toast-stack { visibility: hidden }',
      }));
    }
    record.status = 'ok';
  } catch (err) {
    record.phase = phase;
    record.status = /deadline|timeout/i.test(err.message) ? 'timeout' : 'failed';
    record.reason = err.message.split('\n')[0].slice(0,160);
  } finally {
    await browser?.close();
  }
  record.wallMs = performance.now()-trialStart;
  return record;
}

async function main() {
  const opts = options();
  if (opts.out) await mkdir(opts.out,{recursive:true});
  const build = hash(await readFile(resolve(opts.dist,'index.html')));
  const rounds = [];
  for (let repeat=1;repeat<=opts.repeat;repeat++) {
    for (const runs of [...opts.runs,null]) {
      const record = await trial(opts,runs ?? Math.max(640,...opts.runs),repeat,runs===null);
      const row = {indexSha256:build,platform:process.platform,arch:process.arch,timeoutMs:opts.timeout,...record};
      rounds.push(row);
      const format = (_,value) => typeof value === 'number' ? rounded(value) : value;
      console.log(JSON.stringify(row,format));
      if (opts.out) await writeFile(resolve(opts.out,'plant-workbench.json'),JSON.stringify(rounds,format,2)+'\n');
      if (record.status !== 'ok') process.exitCode = 1;
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

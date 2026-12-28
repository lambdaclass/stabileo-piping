// Private runs are opt-in. Keep source paths out of browser arguments and
// replace filesystem, WASM and Playwright errors before they reach the reporter.
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';

async function importNetwork() {
  const {initSync, execute_command_json} = await import('../src/wasm/piping_wasm.js');
  initSync({module:await readFile(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
  const content = await readFile(process.env.PLANT_SCALE_CII,'utf8');
  const start = performance.now();
  const result = JSON.parse(execute_command_json(JSON.stringify({command:'importCii',content})));
  const importMs = performance.now()-start;
  if (result.status !== 'ok' || !result.data.network.edges.length) throw Error();
  return {network:result.data.network,importMs};
}

// Sample the renderer isolate without adding an await to the frame loop.
// The command can be delayed by a busy renderer and can miss allocations.
async function sampleHeap(page, run) {
  const session = await page.context().newCDPSession(page);
  const measure = async () => (await session.send('Runtime.getHeapUsage')).usedSize;
  const baselineBytes = await measure();
  let samples = 1, maxSampleBytes = baselineBytes, done = false;
  const sampling = (async () => {
    do {
      await delay(100);
      maxSampleBytes = Math.max(maxSampleBytes,await measure());
      samples++;
    } while (!done);
  })();
  const [stats] = await Promise.all([run().finally(() => { done = true; }),sampling]);
  await session.detach();
  return {...stats,heap:{samples,baselineBytes,maxSampleBytes}};
}

async function navigation(page) {
  return page.evaluate(async () => {
    const viewer = window.benchViewer;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const {camera,controls} = viewer;
    for (let i=0;i<100 && viewer.cameraAnim;i++) await frame();
    if (viewer.cameraAnim) throw Error();
    const from = camera.position.clone().sub(controls.target);
    const up = camera.up.clone().normalize();
    const orbit = async () => {
      const timing = new Plant.NavigationWindow();
      const symbols = viewer.plantOverview(true);
      // Two warm-up intervals, then 24 measured between moving frames.
      for (let i=0;i<27;i++) {
        if (i===2) viewer.onFrameSample = (start,changed) => timing.push(start,changed && !document.hidden);
        camera.position.copy(from).applyAxisAngle(up,.015*(i+1)).add(controls.target);
        await frame();
      }
      viewer.onFrameSample = undefined;
      return {symbols,...timing.summary()};
    };
    const orbitMs = await orbit();
    if (!orbitMs.symbols) return {orbitMs};
    viewer.setDisplayOptions({overviewLines:false});
    return {orbitMs,solidOrbitMs:await orbit()};
  });
}

export async function privateTrial(prepareDrawing, measure) {
  let phase = 'import', browser;
  try {
    const {network,importMs} = await importNetwork();
    phase = 'browser setup';
    browser = await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    let failed = false;
    page.on('pageerror',() => { failed = true; });
    // prepareDrawing supplies the script-free HTML. Only the local stylesheet
    // can load. No workbench, image capture, tracing, or network fallback.
    await page.route('**/*',route => {
      const url = new URL(route.request().url());
      if (url.origin === 'http://workbench.test' && /^\/assets\/[\w.-]+\.css$/.test(url.pathname))
        return route.fulfill({path:'dist'+url.pathname});
      return route.abort();
    });
    await prepareDrawing(page);
    phase = 'drawing';
    const stats = await sampleHeap(page,async () => {
      const {runs,nodes,bends,buildMs,firstFramesMs,selectionFramesMs,cardVisible,symbols,samples,medianFrameMs} =
        await measure(page,network,false);
      phase = 'navigation';
      const motion = await navigation(page);
      return {runs,nodes,bends,importMs,buildMs,firstFramesMs,selectionFramesMs,cardVisible,symbols,samples,medianFrameMs,...motion};
    });
    await page.evaluate(() => window.benchViewer.dispose());
    if (failed) throw Error();
    return stats;
  } catch {
    throw Error('Private trial failed during '+phase+'.');
  } finally {
    await browser?.close();
  }
}

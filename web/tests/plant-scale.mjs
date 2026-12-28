// Opt in after building web/dist using node --test tests/plant-scale.mjs.
// PLANT_SCALE_CII adds a private, read-only CII test. Only synthetic data
// can reach the screenshot. No solver, source names or imported IDs in output.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {open,save} from './workbench.mjs';

const evidence=process.env.PLANT_SCALE_OUTPUT;
async function record(t,key,stats) {
  t.diagnostic(JSON.stringify(stats));
  if (evidence) {
    await mkdir(evidence,{recursive:true});
    await writeFile(join(evidence,key+'.json'),JSON.stringify(stats,null,2)+'\n');
  }
}

async function drawing(t) {
  const page=await open(t);
  page.setDefaultTimeout(60000);
  await page.setViewportSize({width:1440,height:900});
  const {network}=await save(page);
  await prepareDrawing(page);
  return {page,network};
}

async function prepareDrawing(page) {
  const {outputFiles}=await build({stdin:{
    contents:'export {PipingViewer3D} from "./viewer3d.ts"; export {relocate} from "./equipment-move.ts"; export {normalizeBundle} from "./types.ts"; export {NavigationWindow} from "./viewer-timing.ts";',
    resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),
  },format:'iife',globalName:'Plant',loader:{'.css':'empty'},bundle:true,write:false});
  // Keep the real CSS and drawing frame with no application or solver running.
  const html=(await readFile('dist/index.html','utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
  await page.route('http://workbench.test/plant',route=>route.fulfill({contentType:'text/html',body:html}));
  await page.goto('http://workbench.test/plant');
  await page.addStyleTag({content:'.model-frame { position:fixed!important; inset:0!important; z-index:100!important; }'});
  await page.addScriptTag({content:outputFiles[0].text});
}

function synthetic(base) {
  const nodes=[],edges=[];
  const template=kind=>base.edges.find(edge=>edge.kind.kind===kind);
  for (let row=0; row<40; row++) {
    for (let col=0; col<=80; col++) {
      const id=nodes.length+1;
      const z=1+(row%3)*0.35+(col>35&&col<53?1.5:0);
      nodes.push({id,position:[1.5*col,2*row,z],support:col%8===0 ? {kind:'rest'} : {kind:'free'},
        hydraulic:{kind:'junction',demandM3S:0}});
      if (!col) continue;
      const kind=col===11 && row%2===0?'pump':col===24 || col===60?'valve':'pipe';
      const edge=structuredClone(template(kind));
      delete edge.kind.bendRadiusM;
      delete edge.kind.bend_radius_m;
      if (kind==='pipe' && [35,36,52,53].includes(col)) edge.kind.bendRadiusM=0.25;
      edges.push({...edge,id:edges.length+1,name:kind==='pipe'?undefined:(kind==='pump'?'P-':'V-')+(100+row)+'-'+col,
        from:id-1,to:id});
    }
  }
  return {...base,name:'Test rack',nodes,edges,obstacles:[],stressData:undefined};
}

async function measure(page,network,move) {
  return page.evaluate(async ({network,move})=>{
    const {PipingViewer3D,normalizeBundle,relocate}=Plant;
    const el=id=>document.getElementById(id);
    const viewer=window.benchViewer=new PipingViewer3D(el('viewport-stage'),el('axis-gizmo'),el('hover-tooltip'),
      {onSelect:()=>{},onWindow:()=>{},onContext:()=>{}});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const now=()=>performance.now();
    // Pass the imported model as JSON to avoid a second tree of Playwright wrappers in the renderer.
    const bundle=normalizeBundle({network:move?network:JSON.parse(network)});
    const net=bundle.network;
    viewer.setColorMode('model');
    const start=now();
    viewer.setBundle(bundle,false,false);
    const buildMs=now()-start;
    await frame(); await frame();
    const firstFramesMs=now()-start;
    const samples=[];
    for (const view of ['iso','top','plant']) {
      viewer.setViewPreset(view);
      for(let i=0;i<6;i++) {
        const t=now();
        await frame();
        samples.push(now()-t);
      }
    }
    samples.sort((a,b)=>a-b);
    const edge=move?net.edges.find(e=>e.name==='P-120-11'):
      net.edges.find(e=>e.kind.kind!=='pipe')??net.edges[0];
    const selection=now();
    viewer.setSelection({kind:'edge',id:edge.id});
    await frame(); await frame();
    const selected=()=>document.querySelector('.sel-title')?.textContent ?? '';
    const selectionFramesMs=now()-selection;
    const stage=el('viewport-stage');
    const stats={runs:net.edges.length,nodes:net.nodes.length,bends:viewer.bendCount,
      width:stage.clientWidth,height:stage.clientHeight,buildMs,firstFramesMs,
      samples:samples.length,medianFrameMs:(samples[8]+samples[9])/2,selectionFramesMs,
      symbols:viewer.plantOverview(),cardVisible:move?selected().includes(edge.name):!!selected()};
    if (!move) return stats;
    const ports=net.nodes.filter(n=>n.id===edge.from || n.id===edge.to);
    const before=ports.map(n=>[...n.position]);
    const t=now();
    const change=relocate(net,edge.id,[0,0.75,0],0.20);
    const relocateMs=now()-t;
    const next=change.network;
    const redraw=now();
    viewer.setBundle({...bundle,network:next},true,false);
    const redrawMs=now()-redraw;
    await frame(); await frame();
    const redrawFramesMs=now()-redraw;
    const after=next.nodes.filter(n=>n.id===edge.from || n.id===edge.to);
    return {...stats,relocateMs,redrawMs,redrawFramesMs,runsAfter:next.edges.length,nodesAfter:next.nodes.length,
      bendsAfter:viewer.bendCount,routeSizes:change.routes.map(r=>r.ids.length),
      selectionRetained:selected().includes(edge.name),
      originalUntouched:JSON.stringify(before)===JSON.stringify(ports.map(n=>n.position)),
      portOffsets:after.map((n,i)=>n.position.map((v,j)=>v-before[i][j]))};
  },{network:move?network:JSON.stringify(network),move});
}

test('select and relocate a pump in a 3,200-run synthetic drawing',async t=>{
  const {page,network}=await drawing(t);
  const stats=await measure(page,synthetic(network),true);
  assert.equal(stats.runs,3200);
  assert.equal(stats.symbols,true);
  assert.match(await page.locator('#drawing-view').innerText(),/ZOOM FOR SOLIDS/);
  const checks=await page.evaluate(()=>{
    const v=window.benchViewer;
    const zoom=v.camera.zoom;
    v.camera.zoom=zoom*100;
    const close=v.plantOverview();
    v.camera.zoom=zoom;
    v.setDisplayOptions({overviewLines:false});
    const disabled=v.plantOverview(true);
    v.setDisplayOptions({overviewLines:true});
    return [close,disabled,v.plantOverview()];
  });
  assert.deepEqual(checks,[false,false,true]);
  assert.equal(stats.runsAfter,3204);
  assert.equal(stats.nodesAfter,stats.nodes+4);
  assert.equal(stats.bendsAfter,stats.bends+4);
  assert.ok(stats.cardVisible && stats.selectionRetained && stats.originalUntouched);
  assert.deepEqual(stats.portOffsets,[[0,.75,0],[0,.75,0]]);
  assert.deepEqual(stats.routeSizes,[3,3]);
  assert.ok(stats.redrawFramesMs>=stats.redrawMs && stats.medianFrameMs>0);
  await record(t,'plant-scale',stats);
  if (evidence) {
    await mkdir(join(evidence,'shots'),{recursive:true});
    await page.screenshot({path:join(evidence,'shots','plant-symbols.png')});
    const image=await page.evaluate(async ()=>{
      const blob=await window.benchViewer.captureImage('Synthetic rack · 3,204 runs after moving P-120-11 by 750 mm');
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    await mkdir(join(evidence,'shots'),{recursive:true});
    await writeFile(join(evidence,'shots','plant-scale.png'),Buffer.from(image));
  }
  await page.evaluate(()=>window.benchViewer.dispose());
});

if (process.env.PLANT_SCALE_CII) test('draw and select a private neutral input without exporting geometry',async t=>{
  const {privateTrial} = await import('./plant-trial.mjs');
  const stats = await privateTrial(prepareDrawing, measure);
  assert.ok(stats.cardVisible && stats.runs>0);
  assert.equal(stats.orbitMs.symbols,!!stats.solidOrbitMs);
  if (stats.solidOrbitMs) assert.equal(stats.solidOrbitMs.symbols,false);
  for (const orbit of [stats.orbitMs,stats.solidOrbitMs].filter(Boolean)) {
    assert.equal(orbit.count,24);
    assert.ok(orbit.median>0 && orbit.p95>=orbit.median);
  }
  assert.ok(stats.heap.samples>=2 && stats.heap.maxSampleBytes>=stats.heap.baselineBytes);
  await record(t,'plant-scale-cii',stats);
});

// Opt in with PLANT_MOTION=1. A/B uses the same full-detail scene, shadow
// cache and camera poses. The control requests the export-quality render path
// during motion. No solver, private network, binary baseline or timing gate.
if (process.env.PLANT_MOTION === '1') test('time full-detail motion on 3,200 runs and check the settled image', async t => {
  const {page,network} = await drawing(t);
  const data = await page.evaluate(async network => {
    const stage = document.getElementById('viewport-stage');
    const viewer = new Plant.PipingViewer3D(stage, document.getElementById('axis-gizmo'),
      document.getElementById('hover-tooltip'), {onSelect(){},onWindow(){},onContext(){}});
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const {camera,controls,renderer} = viewer;
    viewer.setColorMode('model');
    viewer.setDisplayOptions({finish:'studio',style:'solid',overviewLines:false,ambientOcclusion:true});
    viewer.setBundle(Plant.normalizeBundle({network}),false,false);
    const settle = async () => {
      for (let i=0;i<100;i++) {
        await frame();
        if (!viewer.cameraAnim && stage.dataset.occlusionState === 'active') return;
      }
      throw Error('Occlusion did not settle');
    };
    await settle();
    const from = camera.position.clone().sub(controls.target);
    const up = camera.up.clone().normalize();
    const renderFrame = viewer.renderFrame.bind(viewer);
    const result = {runs:network.edges.length, width:renderer.domElement.width, height:renderer.domElement.height,
      full:[], navigation:[], paused:0, changes:0, settledSame:true};
    // Repeat in reverse order to expose warm-up or scheduling effects.
    let first;
    for (const variant of ['full','navigation','navigation','full']) {
      viewer.renderFrame = variant === 'full' ? () => renderFrame(false) : renderFrame;
      const times = [];
      viewer.onFrameSample = (start,changed) => {
        times.push(start);
        if (changed) result.changes++;
        if (stage.dataset.occlusionState === 'paused') result.paused++;
      };
      // Two warm-up intervals and 12 measured ones, at identical camera angles.
      for (let i=0;i<15;i++) {
        camera.position.copy(from).applyAxisAngle(up, .015*(i+1)).add(controls.target);
        await frame();
      }
      viewer.onFrameSample = undefined;
      if (times.length !== 15) throw Error('Missing displayed frames');
      for (let i=3;i<times.length;i++) result[variant].push(times[i]-times[i-1]);
      viewer.renderFrame = renderFrame;
      await settle();
      const pixels = renderer.domElement.toDataURL();
      if (!first) first = pixels;
      else result.settledSame &&= first === pixels;
    }
    const start = performance.now();
    const image = await viewer.captureImage('Synthetic rack');
    result.exportMs = performance.now()-start;
    result.pngBytes = image.size;
    viewer.dispose();
    return result;
  },synthetic(network));
  assert.equal(data.runs,3200);
  assert.equal(data.changes,60);
  assert.equal(data.paused,30);
  assert.equal(data.settledSame,true);
  assert.ok(data.pngBytes>1000);
  for(const variant of ['full','navigation']){
    const v = [...data[variant]].sort((a,b)=>a-b);
    assert.equal(v.length,24);
    assert.ok(v.every(ms=>ms>0));
    data[variant+'Ms']={median:(v[11]+v[12])/2,p95:v[22]};
  }
  await record(t,'plant-motion',data);
});

test('only navigation uses symbols in a mid-size rack and exports retain solid detail', async t => {
  const { page, network } = await drawing(t);
  const rack = synthetic(network);
  rack.edges.length = 640;
  rack.nodes.length = 648;
  const result = await page.evaluate(async network => {
    const el = id => document.getElementById(id);
    const viewer = window.benchViewer = new Plant.PipingViewer3D(el('viewport-stage'),el('axis-gizmo'),
      el('hover-tooltip'),{onSelect(){},onWindow(){},onContext(){}});
    viewer.setColorMode('model');
    viewer.setBundle(Plant.normalizeBundle({network}),false,false);
    const frame = () => new Promise(resolve=>requestAnimationFrame(resolve));
    await frame();
    const renderer = viewer.renderer, render = renderer.render.bind(renderer);
    const frames = [];
    renderer.render = (scene,camera) => {
      if (scene === viewer.scene) frames.push(viewer.solidGroup.visible);
      render(scene,camera);
    };
    viewer.navigationUntil=performance.now()+10000;
    viewer.renderFrame(true);
    viewer.renderFrame(false);
    viewer.navigationUntil=0;
    viewer.renderFrame(true);
    const paths=frames.slice();
    renderer.render=render;
    viewer.setDisplayOptions({overviewLines:false});
    const disabled=viewer.plantOverview(true);
    viewer.setDisplayOptions({overviewLines:true,inspection:true});
    const inspection=viewer.plantOverview(true);
    viewer.setDisplayOptions({inspection:false});
    return {paths, disabled, inspection};
  }, rack);
  assert.deepEqual(result, {paths:[false,true,true],disabled:false,inspection:false});
  if (evidence) {
    await mkdir(join(evidence,'shots'),{recursive:true});
    for (const phase of ['moving','settled']) {
      await page.evaluate(async moving=>{
        const viewer = window.benchViewer;
        viewer.navigationUntil=moving ? performance.now()+10000 : 0;
        for (let i=0;i<3;i++) await new Promise(resolve=>requestAnimationFrame(resolve));
      },phase==='moving');
      await page.screenshot({path:join(evidence,'shots','rack-'+phase+'.png')});
    }
  }
  await page.evaluate(()=>window.benchViewer.dispose());
});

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
  const {outputFiles}=await build({stdin:{
    contents:'export {PipingViewer3D} from "./viewer3d.ts"; export {relocate} from "./equipment-move.ts"; export {normalizeBundle} from "./types.ts";',
    resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),
  },format:'iife',globalName:'Plant',loader:{'.css':'empty'},bundle:true,write:false});
  // Keep the real CSS and drawing frame with no application or solver running.
  const html=(await readFile('dist/index.html','utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
  await page.route('http://workbench.test/plant',route=>route.fulfill({contentType:'text/html',body:html}));
  await page.goto('http://workbench.test/plant');
  await page.addStyleTag({content:'.model-frame { position:fixed!important; inset:0!important; z-index:100!important; }'});
  await page.addScriptTag({content:outputFiles[0].text});
  return {page,network};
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
    const bundle=normalizeBundle({network});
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
  },{network,move});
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
  const {initSync,execute_command_json}=await import('../src/wasm/piping_wasm.js');
  initSync({module:await readFile(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
  const content=await readFile(process.env.PLANT_SCALE_CII,'utf8');
  const t0=performance.now();
  const result=JSON.parse(execute_command_json(JSON.stringify({command:'importCii',content})));
  const importMs=performance.now()-t0;
  assert.equal(result.status,'ok');
  const {page}=await drawing(t);
  const stats=await measure(page,result.data.network,false);
  assert.ok(stats.cardVisible && stats.runs>0);
  await record(t,'plant-scale-cii',{importMs,...stats});
  await page.evaluate(()=>window.benchViewer.dispose());
});

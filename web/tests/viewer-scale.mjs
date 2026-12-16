// Opt-in rendering benchmark, independent of the hydraulic and stress solvers.
// node --test tests/viewer-scale.mjs  (after npm run build)
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {open,save} from './workbench.mjs';

test('orbit and select equipment on a 640-edge drawing',async t=>{
  const p=await open(t);
  const {network}=await save(p);
  const {outputFiles}=await build({entryPoints:['src/viewer3d.ts'],format:'iife',globalName:'ViewerBench',bundle:true,write:false});
  // Use the normal workbench markup without starting its application or solver.
  const html=(await readFile('dist/index.html','utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
  await p.route('http://workbench.test/bench',route=>route.fulfill({contentType:'text/html',body:html}));
  await p.goto('http://workbench.test/bench');
  await p.addScriptTag({content:outputFiles[0].text});
  const result=await p.evaluate(async base=>{
    const el=id=>document.getElementById(id);
    const viewer=new ViewerBench.PipingViewer3D(el('viewport-stage'),el('axis-gizmo'),el('hover-tooltip'),
      {onSelect:()=>{},onWindow:()=>{},onContext:()=>{}});
    const nodes=[],edges=[];
    const template=kind=>base.edges.find(edge=>edge.kind.kind===kind);
    for (let row=0;row<16;row++) {
      for (let col=0;col<=40;col++) {
        const id=nodes.length+1;
        nodes.push({id,position:[1.5*col,2*row,1],support:{kind:'free'},hydraulic:{kind:'junction'}});
        if (!col) continue;
        const kind=col===10 && row%4===0?'pump':col===27 && row%2===0?'valve':'pipe';
        const edge=structuredClone(template(kind));
        delete edge.kind.bendRadiusM;
        edges.push({...edge,id:edges.length+1,name:kind+'-'+row+'-'+col,from:id-1,to:id});
      }
    }
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const start=performance.now();
    viewer.setColorMode('model');
    viewer.setBundle({evaluation:{hydraulics:{nodes:[],edges:[],pumps:[]},stress:{elements:[],reactions:[]},clearance:{collidingEdges:[]}},network:{...base,nodes,edges,obstacles:[],stressData:undefined}},false,false);
    const buildMs=performance.now()-start;
    await frame(); await frame();
    const samples=[];
    for(const view of ['iso','top','plant']) {
      viewer.setViewPreset(view);
      for(let i=0;i<6;i++) {
        const t=performance.now();
        await frame();
        samples.push(performance.now()-t);
      }
    }
    const selectionStart=performance.now();
    viewer.setSelection({kind:'edge',id:10});
    viewer.zoomToSelection();
    await frame(); await frame();
    const selectionMs=performance.now()-selectionStart;
    const labels=[...document.querySelectorAll('.viewer-label')].filter(x=>x.style.visibility==='visible').length;
    const title=document.querySelector('.sel-title')?.textContent;
    viewer.dispose();
    return {edges:edges.length,buildMs,medianFrameMs:samples.sort((a,b)=>a-b)[9],selectionMs,labels,title};
  },network);
  console.log(result);
  assert.equal(result.edges,640);
  assert.match(result.title,/pump-0-10/);
  assert.ok(result.labels>0 && result.labels<=160);
});

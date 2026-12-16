import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Vector3 as V} from 'three';
import {parseCatalog} from '../src/catalog.ts';
import {catalogValve,rimPath,valveFrame} from '../src/catalog-parts.ts';
import {StructuralLayer} from '../src/structure.ts';
import {scanRack} from '../src/rack-scan.ts';
import {open,save,download} from './workbench.mjs';

const handwheel={heightM:.48,odM:.4,rimM:.02,rollDeg:0};
const valve={edge:11,dn:150,family:'globe',pressureClass:'Demo',actuator:'manual',connection:'weldNeck',faceM:.48,handwheel};
const origin=new V(6,0,3.2);
const axis=new V(1,0,0);

test('manual round rims require a full set of consistent dimensions and remain optional',()=>{
  const net={edges:[{id:11,from:1,to:2,kind:{kind:'valve',dn:150}}],nodes:[{id:1,position:[5,0,3.2]},{id:2,position:[7,0,3.2]}]};
  const read=change=>parseCatalog(JSON.stringify({spec:'Demo',revision:'A',source:'Fixture',valves:[{...valve,...change}]}),net);
  assert.deepEqual(read({}).valves[0].handwheel,handwheel);
  assert.equal(read({handwheel:undefined}).valves[0].handwheel,undefined);
  for(const bad of [null,{},...[{heightM:.02},{odM:.04},{rimM:-1},{rollDeg:361},{rimM:'20'}].map(m=>({...handwheel,...m}))])
    assert.throws(()=>read({handwheel:bad}),/manual drive/);
  for(const actuator of ['none','electric','pneumatic']) assert.throws(()=>read({actuator}),/manual drive/);
});

test('the drawn rim follows the measured path even on a rolled or vertical valve',()=>{
  for(const dir of [axis,new V(0,0,1),new V(-1,1,.25).normalize()]) for(const rollDeg of [0,90,-45]){
    const wheel={...handwheel,rollDeg};
    const frame=valveFrame(origin,dir,wheel);
    const path=rimPath(frame,wheel);
    assert.ok(path.points.at(-1).equals(path.points[0]));
    let matched=false;
    catalogValve({add:(_,geo,m)=>{
      if(geo.type==='TorusGeometry' && geo.parameters.radius===.19){
        matched=true;
        const attr=geo.getAttribute('position');
        for(let i=0;i<attr.count;i++){
          const point=new V().fromBufferAttribute(attr,i).applyMatrix4(m);
          assert.ok(Math.abs(point.distanceTo(path.points[i%path.points.length])-path.radius)<1e-6);
        }
      }
      geo.dispose();
    }},frame,{...valve,handwheel:wheel},2,.1683,false);
    assert.ok(matched);
  }
});

test('rack placement, review margin and insulation keep rim and pipe clearances separate',async()=>{
  const rim=rimPath(valveFrame(origin,axis),handwheel);
  const pipe={points:[new V(5,0,3.2),new V(7,0,3.2)],radius:.08415,insulation:.02,length:2};
  for(const gap of [-.005,0,.01,.08]){
    // Rack coordinates rotated by 90 degrees with an additional translation.
    const y=8.25+gap;
    const rack=new StructuralLayer({members:[{id:5,start:[.4,y,3.68],end:[1.6,y,3.68],attrs:{sectionId:1}}],
      sections:{1:{shape:'rect',b:.1,h:.1}},materials:{},skipped:0});
    rack.place({rotationZDeg:90,translationM:[1,2,0]});
    for(const insulation of [false,true]){
      const {findings}=await scanRack(rack,[1,11],id=>id===1?pipe:rim,.05,insulation,()=>true);
      assert.deepEqual(findings.map(hit=>hit.edge),gap>.05?[]:[11]);
      if(findings.length) assert.ok(Math.abs(findings[0].gap-gap)<1e-6);
    }
    rack.dispose();
  }
});

test('a true tangency between sampled vertices survives a zero-margin rack scan',async()=>{
  const a=Math.PI/128;
  const rim=rimPath(valveFrame(origin,new V(Math.cos(a),Math.sin(a),0)),handwheel);
  const rack=new StructuralLayer({members:[{id:5,start:[6.25,-.6,3.68],end:[6.25,.6,3.68],attrs:{sectionId:1}}],
    sections:{1:{shape:'rect',b:.1,h:.1}},materials:{},skipped:0});
  rack.place();
  const {findings}=await scanRack(rack,[11],()=>rim,0,false,()=>true);
  assert.equal(findings.length,1);
  assert.ok(findings[0].gap>0 && Math.abs(findings[0].gap-rim.chordError)<1e-6);
  rack.dispose();
});

test('catalog editor, rim-only review, focus, export and roll changes preserve the analysis model',async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1356,height:691});
  const before=(await save(p)).network;
  const editor=p.locator('#catalog-editor');
  const field=name=>editor.locator('[name="'+name+'"]');
  const apply=async()=>{
    await editor.locator('[type=submit]').click();
    await editor.waitFor({state:'detached'});
  };
  await p.selectOption('#quick-select','edge:11');
  await p.click('#project-catalog');
  await field('family').selectOption('globe');
  await field('wheel').selectOption('dimensioned');
  for(const [key,value] of Object.entries({spec:'Demo',source:'Synthetic',revision:'A',pressureClass:'Demo',face:480,wheelOD:400,wheelHeight:480,wheelRim:20}))
    await field(key).fill(String(value));
  await apply();
  assert.match(await p.innerText('#selection-readout'),/Wheel Ø.*0.400 m.*0.480 m/s);
  await p.click('#structure-panel summary');
  await p.setInputFiles('#structure-file',{name:'beam.txt',mimeType:'text/plain',buffer:Buffer.from(`stabileo-model 1
mode 3d
node 1 6.245 -0.6 3.68
node 2 6.245 0.6 3.68
section 1 shape="rect" b=0.1 h=0.1
member 5 frame 1 2 sectionId=1`)});
  await p.locator('#structure-status').filter({hasText:'beam.txt'}).waitFor();
  await p.click('#rack-check');
  const hit=p.locator('#rack-pairs [data-part=rim]');
  await hit.waitFor();
  assert.match(await hit.innerText(),/Rim · E11 \/ M5\s+Overlap\s+-5.00 mm/);
  await p.selectOption('#rack-scope','pipes');
  assert.equal(await hit.count(),0);
  await p.click('#rack-run');
  assert.match(await p.innerText('#rack-count'),/0 pairs/);
  await p.selectOption('#rack-scope','rims');
  assert.ok(await p.isDisabled('#rack-insulated'));
  await p.click('#rack-run');
  await hit.click();
  assert.equal(await p.inputValue('#quick-select'),'edge:11');
  assert.equal(await p.inputValue('#rack-member'),'5');
  assert.match(await p.innerText('#path-note'),/Rim gap ≈ -5.00 mm/);
  await p.click("#rack-edit");
  assert.equal(await field("wheelOD").inputValue(),"400");
  await p.keyboard.press("Escape");
  await p.click('#structure-offsets summary');
  await p.fill('#ref-x','-0.005');
  assert.ok(await p.isHidden('#path-note'));
  await p.click('#rack-check');
  await hit.waitFor();
  assert.equal(await hit.getAttribute('data-state'),'Review');
  await p.click('#project-catalog');
  const json=await download(p,()=>editor.locator('[data-export]').click());
  assert.deepEqual(JSON.parse(json).valves[0].handwheel,handwheel);
  await field('wheelRoll').fill('90');
  await apply();
  assert.ok(await p.isHidden('#rack-review'));
  assert.ok(await p.isHidden('#path-note'));
  await p.click('#rack-check');
  assert.match(await p.innerText('#rack-count'),/0 pairs/);
  await p.click('#project-catalog');
  await field('actuator').selectOption('electric');
  assert.ok(await field('wheel').isHidden());
  await apply();
  await p.click('#rack-check');
  assert.match(await p.innerText('#rack-count'),/No dimensioned rims/);
  assert.deepEqual((await save(p)).network,before);
});

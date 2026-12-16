import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Vector3 as V,Matrix4,Matrix3} from 'three';
import {OBB} from 'three/addons/math/OBB.js';
import {betweenEnvelopes,envelope,pathToEnvelope} from '../src/envelopes.ts';
import {pipingItems,pipingReport,scanPiping} from '../src/piping-scan.ts';
import {rimPath} from '../src/catalog-parts.ts';
import {open,download,save} from './workbench.mjs';

const box=(id,offsetM=[0,0,0],extra={})=>envelope({anchor:'node',id,shape:'box',part:'body',
  sizeM:[.4,.4,.4],offsetM,rotationDeg:[0,0,0],...extra},new Matrix4());
const tube=(y,insulation=0)=>({points:[new V(-1,y,0),new V(1,y,0)],length:2,radius:.05,insulation});
const check=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b);
const edge=(id,from,to)=>({id,from,to,kind:{kind:'pipe'}});
const net={name:'synthetic',edges:[edge(1,1,2),edge(2,2,3),edge(3,4,5)]};
const settings={scope:'all',marginM:.05,insulation:true,includeJoints:false};
const scan=(items,opts={})=>scanPiping(net,items,{...settings,...opts},()=>true);

test('convex pairs distinguish coplanar contact, partial overlap, crossing and full containment',()=>{
  const a=box(1);
  for(const x of [0,.16,.39999,.4,.44]) {
    const b=box(2,[x,0,0]);
    for(const pair of [betweenEnvelopes(a,b),betweenEnvelopes(b,a)]) {
      assert.equal(pair.overlap,x<.4);
      check(pair.hit.distance,Math.max(0,x-.4));
    }
  }
  const beam={sizeM:[1,.02,.02]};
  assert.ok(betweenEnvelopes(box(1,[0,0,0],beam),box(2,[0,0,0],{...beam,rotationDeg:[0,0,56]})).overlap);
  assert.ok(betweenEnvelopes(a,box(2,[0,.1,0],{shape:'cylinderY',diameterM:.03,lengthM:.05})).overlap);
  const b=box(2,[.43,.44,0]);
  check(betweenEnvelopes(a,b).hit.distance,.05);
  const skew=box(2,[0,0,.32],{...beam,rotationDeg:[0,0,56]});
  check(betweenEnvelopes(skew,box(1,[0,0,0],beam)).hit.distance,.30);
});

test('rotated box intersections agree with the independent Three.js separating-axis test',()=>{
  let seed=395;
  const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32);
  const triple=(scale,offset)=>Array.from({length:3},()=>scale*random()+offset);
  function solid(id) {
    const sizeM=triple(.45,.03),rotationDeg=triple(180,-90),offsetM=triple(.64,-.32);
    const v=box(id,offsetM,{sizeM,rotationDeg});
    const obb=new OBB(new V(...offsetM),new V(...sizeM).multiplyScalar(.5),new Matrix3().setFromMatrix4(v.frame));
    return {v,obb};
  }
  let overlaps=0;
  for(let i=0;i<1000;i++){
    const a=solid(1),b=solid(2);
    const expected=a.obb.intersectsOBB(b.obb);
    assert.equal(betweenEnvelopes(a.v,b.v).overlap,expected,'case '+i);
    if(expected) overlaps++;
  }
  assert.equal(overlaps,307);
});

test('swept axes against flat ends, parallel edges, interiors and rotated faces',()=>{
  const v=box(1,[0,0,0],{shape:'cylinderY',diameterM:.4,lengthM:.4});
  check(pathToEnvelope(tube(.24).points,v).distance,.04);
  check(pathToEnvelope([new V(0,-1,0),new V(0,1,0)],v).distance,0);
  check(pathToEnvelope([new V(),new V(.01,0,0)],v).distance,0);
  check(pathToEnvelope(tube(.32).points,box(1,[0,0,0],{rotationDeg:[0,0,45]})).distance,.32-.2*Math.SQRT2);
});

test('joint exclusions are explicit, reversible and independent from insulation and missing runs',async()=>{
  const paths=[tube(0,.015),tube(0),tube(.12,.015)];
  const {items}=pipingItems(net,'all',id=>paths[id-1],new Map(),[]);
  const result=await scan(items);
  assert.equal(result.excluded.connectedPipes,1);
  assert.equal(result.findings.length,2);
  check(result.findings[0].gap,-.01);
  assert.equal(result.findings[0].state,'Overlap');
  assert.equal((await scan(items,{includeJoints:true})).findings.filter(f=>f.joint).length,1);
  assert.equal((await scan(items,{insulation:false,marginM:.01})).findings.length,0);
  assert.deepEqual(pipingItems(net,'pipes',id=>id===1?undefined:tube(0),new Map(),[]).omittedPipes,[1]);
  await assert.rejects(scan(items,{marginM:NaN}),/non-negative/);
  const parts=pipingItems(net,'volumes',()=>undefined,new Map(),[box(1),box(1,[0,0,0],{part:'stem'}),box(1,[0,0,0],{anchor:'edge'})]);
  const screened=await scan(parts.items);
  assert.equal(screened.excluded.sameAnchor,1);
  assert.equal(screened.findings.length,2);
  const report=pipingReport({...screened,omittedPipes:[]},net);
  assert.equal(report.pairs[0].gapM,null);
  assert.equal(report.items.length,3);
  assert.deepEqual(report.edgesWithoutGeometryInScope,[2,3]);
});

test('combined error keeps a tangent rim in review at zero margin',async()=>{
  const frame=new Matrix4().makeRotationZ(Math.PI/128);
  const rim=rimPath(frame,{odM:.4,rimM:.02,heightM:0});
  const {items}=pipingItems(net,'all',()=>undefined,new Map([[3,rim]]),[box(1,[.4,0,0])]);
  const {findings}=await scan(items,{marginM:0});
  assert.equal(findings.length,1);
  assert.equal(findings[0].state,'Review');
  check(findings[0].gap,rim.chordError);
  check(findings[0].hit.a.x,.2);
});

test('the box index preserves all unique neighbours across partitions',async()=>{
  const volumes=Array.from({length:40},(_,i)=>box(i,[(i*17%40)*.43,0,0]));
  const {items}=pipingItems(net,'volumes',()=>undefined,new Map(),volumes);
  const {findings}=await scan(items);
  assert.equal(findings.length,39);
  assert.equal(new Set(findings.map(f=>f.i+'/'+f.j)).size,39);
  for(const f of findings) { assert.ok(f.i<f.j); check(f.gap,.03); }
});

test('scan piping without a rack, filter, step, export and invalidate the result',async t=>{
  const p=await open(t);
  const before=(await save(p)).network;
  await p.setInputFiles('#catalog-file','../docs/examples/piping-check.json');
  await p.locator('#catalog-status').filter({hasText:'3 envelopes'}).waitFor({state:'attached'});
  await p.click('#view-tools summary');
  await p.click('#piping-check');
  const rows=p.locator('#rack-pairs button');
  await rows.first().waitFor();
  assert.equal(await rows.count(),2);
  assert.match(await rows.last().innerText(),/25.85 mm/);
  await rows.first().click();
  await p.click('#piping-edit-second');
  assert.equal(await p.inputValue('#catalog-editor [name=target]'),'node:11');
  assert.equal(await p.inputValue('#catalog-editor [name=part]'),'instrument');
  await p.keyboard.press('Escape');
  await p.check('#rack-issues');
  assert.equal(await rows.count(),1);
  const report=JSON.parse(await download(p,()=>p.click('#rack-report')));
  assert.equal(report.format,'stabileo-piping-review/1');
  assert.equal(report.pairs.length,2);
  assert.equal(report.pairs[0].gapM,null);
  check(report.pairs[1].bareM,.07585);
  check(report.pairs[1].insulatedM,.02585);
  assert.equal(report.items[report.pairs[1].j].target.id,12);
  await p.uncheck('#rack-issues');
  await p.click('#rack-compact');
  await p.click('#rack-next');
  assert.match(await p.innerText('#rack-current'),/Support N11.*Pipe E12/);
  await p.click('#rack-expand');
  await p.uncheck('#rack-insulated');
  assert.ok(await p.isDisabled('#rack-report'));
  assert.ok(await p.isHidden('#path-note'));
  await p.click('#rack-run');
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);
  await p.check('#include-joints');
  assert.ok(await p.isDisabled('#rack-report'));
  await p.click('#rack-run');
  await p.locator('#rack-pairs [data-part=pipe]').first().waitFor();
  await p.fill('#rack-margin','-1');
  await p.click('#rack-run');
  assert.ok(await p.isDisabled('#rack-report'));
  assert.match(await p.innerText('#rack-count'),/non-negative/);
  await p.click('#rack-close');
  await p.click('#structure-panel summary');
  await p.click('#structure-demo');
  await p.click('#rack-check');
  assert.ok(await p.isHidden('#joint-filter'));
  assert.equal(await p.innerText('#clearance-title'),'Rack clearances');
  assert.deepEqual((await save(p)).network,before);
});

test('coplanar faces survive rotations without changing overlap into contact',()=>{
  for(const deg of [10,30,44,90,134,217,297]) {
    const r=deg*Math.PI/180;
    const shape={rotationDeg:[0,0,deg]};
    const a=box(1,[1,2,3],shape);
    for(const x of [0,.2,.4,.41]) {
      const b=box(2,[1+x*Math.cos(r),2+x*Math.sin(r),3],shape);
      const pair=betweenEnvelopes(a,b);
      assert.equal(pair.overlap,x<.4);
      check(pair.hit.distance,Math.max(0,x-.4));
    }
    const round={...shape,shape:'cylinderZ',diameterM:.32,lengthM:.6};
    assert.ok(betweenEnvelopes(box(1,[1,2,3],round),box(2,[1,2,3],round)).overlap);
  }
});

const jsonFile=value=>({name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
async function loadCatalog(p,envelope,valves=[]) {
  await p.setInputFiles('#catalog-file',jsonFile({spec:'Demo',source:'Test',revision:'A',valves,
    envelopes:[{anchor:'node',part:'instrument',rotationDeg:[0,0,0],...envelope}]}));
  await p.locator('#catalog-status').filter({hasText:'1 envelopes'}).waitFor({state:'attached'});
  await p.click('#view-tools summary');
  await p.click('#piping-check');
}

test('a bare welded tee remains covered all the way to the joint at zero margin',async t=>{
  const p=await open(t), model=await save(p);
  model.network.name='Welded tee';
  model.network.stressData={...model.network.stressData,branches:{3:'weldingTee'}};
  await p.setInputFiles('#file-upload',jsonFile(model));
  await p.locator('#network-title').filter({hasText:'Welded tee'}).waitFor({state:'attached'});
  assert.equal((await save(p)).network.stressData.branches[3],'weldingTee');
  await loadCatalog(p,{id:2,shape:'cylinderZ',diameterM:.04,lengthM:1,offsetM:[3.5,0,0]});
  await p.fill('#rack-margin','0');
  await p.uncheck('#rack-insulated');
  await p.click('#rack-run');
  const r=JSON.parse(await download(p,()=>p.click('#rack-report')));
  assert.equal(r.pairs.length,3);
  for(const pair of r.pairs) {
    assert.equal(pair.state,'Overlap');
    check(pair.gapM,-.08415);
  }
});

test('the second editor on an instrument and rim pair opens the valve',async t=>{
  const p=await open(t);
  await loadCatalog(p,{id:11,shape:'box',sizeM:[.1,.1,.1],offsetM:[-.8,0,.5]},
    [{edge:11,dn:150,family:'gate',actuator:'manual',connection:'weldNeck',faceM:.48,
      pressureClass:'Demo',handwheel:{odM:.4,rimM:.03,heightM:.5}}]);
  await p.locator('#rack-pairs button').filter({hasText:'Rim E11'}).first().click();
  await p.click('#piping-edit-second');
  assert.equal(await p.inputValue('#catalog-editor [name=target]'),'11');
  assert.equal(await p.inputValue('#catalog-editor [name=wheelOD]'),'400');
});

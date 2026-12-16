import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Matrix4,Vector3 as V} from 'three';
import {parseCatalog} from '../src/catalog.ts';
import {envelope,envelopeMesh,envelopeGap} from '../src/envelopes.ts';
import {scanRack} from '../src/rack-scan.ts';
import {StructuralLayer} from '../src/structure.ts';
import {open,save,download} from './workbench.mjs';

const spec={anchor:'edge',id:11,edgeKind:'valve',dn:150,part:'body',shape:'box',sizeM:[.4,.3,.2],
  offsetM:[0,0,0],rotationDeg:[0,0,0]};
const box=(extra={},frame=new Matrix4())=>envelope({...spec,...extra},frame);
const cylinder=(extra={})=>box({shape:'cylinderX',lengthM:.4,diameterM:.3,...extra});
const close=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b);
function beam(x,z=0,section={shape:'rect',b:.1,h:.1},extent=1){
  const layer=new StructuralLayer({members:[{id:7,start:[x,-extent,z],end:[x,extent,z],attrs:{sectionId:1}}],
    sections:{1:section},materials:{},skipped:0});
  layer.place();
  return layer;
}
function measure(v,layer){
  const s=layer.surface(7);
  try { return envelopeGap(v,s.triangles,s.contains); }
  finally { layer.dispose(); }
}

test('component anchors validate identity, distinct parts, finite dimensions and frame',()=>{
  const net={nodes:[{id:11,position:[0,0,0]},{id:12,position:[1,0,0]}],
    edges:[{id:11,from:11,to:12,kind:{kind:'valve',dn:150}}]};
  const parse=rows=>parseCatalog(JSON.stringify({spec:'Demo',source:'test',revision:'A',envelopes:rows}),net);
  assert.equal(parse([spec,{...spec,anchor:'node'},{...spec,part:'actuator'}]).envelopes.length,3);
  assert.throws(()=>parse([spec,spec]),/duplicate/);
  for(const bad of [{part:'constructor'},{id:20},{anchor:'node',id:3},{edgeKind:'pump'},{dn:100},
    {offsetM:[0,0,null]},{rotationDeg:[0,361,0]},{sizeM:[.3,0,.2]},{shape:'cylinderZ',lengthM:0,diameterM:1},
    {shape:'box',sizeM:[.1,.2]},{shape:'sphere'}]) assert.throws(()=>parse([{...spec,...bad}]));
  net.nodes[1].position=[0,0,0];
  assert.throws(()=>parse([spec]),/zero-length/);
});

test('flat ends, face interiors, corner distances, containment and hollow profiles',()=>{
  for(const v of [box(),cylinder()]){
    close(measure(v,beam(.27)).hit.distance,.02);
    const contact=measure(v,beam(.25));
    assert.equal(contact.overlap,false);
    close(contact.hit.distance,0);
    assert.equal(measure(v,beam(.248)).overlap,true);
    assert.equal(measure(v,beam(0,0,{shape:'rect',b:1,h:1})).overlap,true);
    assert.equal(measure(v,beam(.1,0,{shape:'rect',b:.01,h:.01},.02)).overlap,true);
  }
  close(measure(box(),beam(.28,.19)).hit.distance,.05);
  const hollow=beam(0,0,{shape:'RHS',b:.6,h:.6,t:.04});
  close(measure(box(),hollow).hit.distance,.06);
});

test('rotated envelope mesh, rack coordinates and cylinder tangencies share a common frame',async()=>{
  const frame=new Matrix4().makeRotationZ(Math.PI/2).setPosition(3,5,0);
  const v=box({rotationDeg:[0,0,-90],offsetM:[1,0,0]},frame);
  const mesh=envelopeMesh(v);
  const bounds=new Box3().setFromBufferAttribute(mesh.getAttribute('position'));
  close(bounds.min.x,2.8);
  close(bounds.max.y,6.15);
  close(bounds.min.distanceTo(v.bounds.min),0);
  mesh.dispose();
  const rack=beam(0);
  rack.place({originM:[3.27,6,0],rotationZDeg:180});
  close(measure(v,rack).hit.distance,.02);
  const round=cylinder({shape:'cylinderZ',rotationDeg:[0,0,180/64]});
  const tangent=beam(.2);
  const {findings}=await scanRack(tangent,[],()=>undefined,0,true,()=>true,[round]);
  assert.equal(findings.length,1);
  close(findings[0].gap,round.error);
  tangent.dispose();
});

test('edit, export and remove one component without changing its siblings or analysis',async t=>{
  const p=await open(t);
  const before=(await save(p)).network;
  await p.setInputFiles('#catalog-file','../docs/examples/component-check.json');
  await p.locator('#catalog-status').filter({hasText:'5 envelopes'}).waitFor({state:'attached'});
  await p.click('#structure-panel summary');
  await p.setInputFiles('#structure-file','../docs/examples/component-rack.txt');
  await p.locator('#structure-status').filter({hasText:'component-rack.txt'}).waitFor();
  await p.click('#rack-check');
  await p.selectOption('#rack-scope','volumes');
  await p.click('#rack-run');
  const pair=part=>p.locator('#rack-pairs [data-part='+part+']');
  await pair('actuator').waitFor();
  assert.equal(await pair('actuator').getAttribute('data-state'),'Overlap');
  assert.match(await pair('inletFlange').innerText(),/12\.50 mm/);
  assert.match(await pair('body').innerText(),/35\.00 mm/);
  await p.check('#rack-issues');
  assert.equal(await p.locator('#rack-pairs button').count(),1);
  const report=JSON.parse(await download(p,()=>p.click('#rack-report')));
  assert.equal(report.pairs.length,3);
  assert.equal(report.pairs[0].state,'Overlap');
  assert.equal(report.pairs[0].gapM,null);
  close(report.pairs[1].gapM,.0125);
  assert.equal(report.settings.insulation,false);
  assert.equal(report.catalog.revision,'A');
  assert.equal(report.catalog.envelopes.length,5);
  assert.equal(report.reference.name,'component-rack.txt');
  await p.uncheck('#rack-issues');
  await pair('inletFlange').click();
  assert.equal(await p.inputValue('#quick-select'),'edge:11');
  await p.click('#rack-edit');
  const d=p.locator('#catalog-editor');
  const field=name=>d.locator('[name='+name+']');
  assert.equal(await field('part').inputValue(),'inletFlange');
  await field('diameter').fill('-10');
  await d.locator('[type=submit]').click();
  await d.locator('output').filter({hasText:'invalid envelope'}).waitFor();
  await field('diameter').fill('360');
  await d.locator('[type=submit]').click();
  await d.waitFor({state:'detached'});
  assert.ok(await p.isHidden('#rack-review'));
  assert.ok(await p.isDisabled('#rack-report'));
  assert.ok(await p.isHidden('#path-note'));
  await p.click('#rack-check');
  await pair('inletFlange').click();
  assert.equal(await pair('inletFlange').getAttribute('data-state'),'Overlap');
  await p.click('#rack-edit');
  const file=JSON.parse(await download(p,()=>d.locator('[data-export]').click()));
  assert.equal(file.envelopes.length,5);
  assert.equal(file.envelopes.find(e=>e.part==='inletFlange').diameterM,.36);
  assert.equal(file.envelopes.find(e=>e.part==='outletFlange').diameterM,.315);
  await d.locator('[data-remove]').click();
  await d.waitFor({state:'detached'});
  assert.match(await p.textContent('#catalog-status'),/4 envelopes/);
  assert.deepEqual((await save(p)).network,before);
});

test('create a rotated node box, step in compact mode and discard stale exports',async t=>{
  const p=await open(t);
  await p.selectOption('#quick-select','node:12');
  await p.click('#project-catalog');
  const d=p.locator('#catalog-editor');
  await d.locator('[data-section=envelopes]').click();
  const field=name=>d.locator('[name='+name+']');
  assert.equal(await field('target').inputValue(),'node:12');
  assert.equal(await field('part').inputValue(),'support');
  for(const [key,value] of Object.entries({spec:'Support',source:'Synthetic',revision:'B',sizeX:220,sizeY:220,sizeZ:340,offsetZ:-160,angleZ:15}))
    await field(key).fill(String(value));
  await d.locator('[type=submit]').click();
  await d.waitFor({state:'detached'});
  await p.click('#structure-panel summary');
  await p.setInputFiles('#structure-file','../docs/examples/accessory-rack.txt');
  await p.locator('#structure-status').filter({hasText:'accessory-rack.txt'}).waitFor();
  await p.click('#rack-check');
  await p.selectOption('#rack-scope','volumes');
  await p.click('#rack-run');
  await p.click('#rack-compact');
  await p.click('#rack-prev');
  assert.match(await p.innerText('#rack-current'),/Support N12.*M8.*Overlap/);
  await p.click('#rack-expand');
  const report=JSON.parse(await download(p,()=>p.click('#rack-report')));
  assert.deepEqual(report.pairs[0].target,{kind:'node',id:12});
  const [v]=report.catalog.envelopes;
  assert.deepEqual(v.sizeM,[.22,.22,.34]);
  assert.deepEqual(v.offsetM,[0,0,-.16]);
  assert.deepEqual(v.rotationDeg,[0,0,15]);
  await p.fill('#rack-margin','0');
  assert.ok(await p.isDisabled('#rack-report'));
  await p.click('#rack-run');
  await p.locator('#rack-report:enabled').waitFor();
  await p.click('#structure-offsets summary');
  await p.fill('#ref-x','');
  assert.ok(await p.isHidden('#rack-review'));
  assert.ok(await p.isDisabled('#rack-report'));
  assert.equal(await p.locator('#rack-pairs button').count(),0);
});

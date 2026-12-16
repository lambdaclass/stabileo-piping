import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {open,save} from './workbench.mjs';

async function loadCatalog(p, network) {
  const lines=network.edges.map(({id,kind})=>({edge:id,dn:kind.dn,system:'Cooling',line:'Distribution-'+id}));
  const data={spec:'Demo',revision:'1',source:'fixture',lines};
  await p.setInputFiles('#catalog-file',{name:'lines.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('17 line assignments'));
}

test('keyboard commands, persistent desk theme and component actions preserve the project',async t=>{
  const p=await open(t);
  const before=(await save(p)).network;
  await p.keyboard.press('Control+k');
  await p.fill('#command-query','dark');
  await p.keyboard.press('Enter');
  assert.equal(await p.getAttribute('html','data-theme'),'dark');
  await p.reload();
  await p.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  assert.equal(await p.getAttribute('html','data-theme'),'dark');
  await p.keyboard.press('Control+k');
  await p.fill('#command-query','zzzzz');
  await p.keyboard.press('Escape');
  assert.ok(await p.isHidden('#commands'));
  const menu=p.locator('#model-actions');
  await p.locator('#project-tree [data-edge="4"]').first().click({button:'right'});
  assert.match(await menu.innerText(),/API 610/);
  await menu.getByText('Isolate PUMP_A').click();
  assert.match(await p.innerText('#isolation-note'),/PUMP_A/);
  await p.click('#isolation-note');
  assert.ok(await p.isHidden('#isolation-note'));
  await p.locator('#project-tree [data-edge="11"]').first().click({button:'right'});
  assert.match(await menu.innerText(),/Edit valve catalog/);
  assert.doesNotMatch(await menu.innerText(),/API 610/);
  await p.keyboard.press('Escape');
  assert.deepEqual((await save(p)).network,before);
});

test('undo recovers an incompatible catalog only in the same history',async t=>{
  const p=await open(t);
  const before=(await save(p)).network;
  await loadCatalog(p,before);
  await p.selectOption('#quick-select','edge:2');
  await p.selectOption('#ed-e-dn','100');
  const status=p.locator('#catalog-status');
  await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('incompatible'));
  await p.click('#btn-undo');
  await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('17 line assignments'));
  assert.deepEqual((await save(p)).network,before);
  await p.click('#btn-redo');
  await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('incompatible'));
  await p.click('#btn-undo');
  await p.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('17 line assignments'));
  await p.click('#example-summary');
  await p.click('[data-example="loop-network"]');
  await p.waitForFunction(()=>document.querySelector('[data-example="loop-network"]').ariaPressed==='true');
  assert.doesNotMatch(await status.textContent(),/17 line assignments/);
});

test('line view restores isolation and PNG re-renders with multiple legend rows',async t=>{
  const p=await open(t);
  const before=(await save(p)).network;
  await loadCatalog(p,before);
  await p.click('[data-mode=property]');
  await p.selectOption('#color-property','line');
  await p.locator('[data-property-group]').first().click();
  await p.click('#view-tools summary');
  await p.fill('#view-name','By line');
  await p.click('#view-save');
  await p.click('#view-tools summary');
  await p.click('#isolation-note');
  await p.selectOption('#color-property','dn');
  await p.click('[data-mode=model]');
  await p.click('#view-tools summary');
  await p.click('#view-open');
  assert.equal(await p.inputValue('#color-property'),'line');
  assert.ok(await p.isVisible('#color-property'));
  assert.match(await p.innerText('#isolation-note'),/Distribution-1/);
  await p.click('#view-tools summary');
  const dims=()=>p.locator('#viewport-stage canvas').first().evaluate(c=>[c.width,c.height]);
  const [width,height]=await dims();
  const [download]=await Promise.all([p.waitForEvent('download'),p.locator('#btn-export-png').evaluate(b=>b.click())]);
  const bytes=await readFile(await download.path());
  assert.ok(bytes.readUInt32BE(16)>=width*2-2);
  assert.ok(bytes.readUInt32BE(20)>height*2+105);
  assert.deepEqual(await dims(),[width,height]);
  assert.deepEqual((await save(p)).network,before);
});

test('flow markers reverse with flow, disappear end-on and respect isolation',async ()=>{
  const {FlowMarkers}=await import('../src/flow-markers.ts');
  const {OrthographicCamera,Vector3,Matrix4}=await import('three');
  const camera=new OrthographicCamera(-5,5,5,-5,.1,100);
  camera.position.z=10;
  camera.updateMatrixWorld();
  const marker={point:new Vector3(),tangent:new Vector3(1,0,0),key:'edge:1',radius:.08,spacing:2};
  const arrows=new FlowMarkers([marker]);
  const direction=()=>{
    arrows.invalidate();
    arrows.orient(camera,500,null);
    const matrix=new Matrix4();
    arrows.getMatrixAt(0,matrix);
    return Math.sign(matrix.elements[0]);
  };
  assert.equal(direction(),1);
  marker.tangent.negate();
  assert.equal(direction(),-1);
  arrows.invalidate();
  arrows.orient(camera,500,new Set(['edge:2']));
  assert.equal(arrows.count,0);
  marker.tangent.set(0,0,1);
  direction();
  assert.equal(arrows.count,0);
  arrows.geometry.dispose(); arrows.material.dispose(); arrows.dispose();
});

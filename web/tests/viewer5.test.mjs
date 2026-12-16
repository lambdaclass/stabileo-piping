import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open,save} from './workbench.mjs';

const notebook = {width:1356,height:691};
const layout = async (p, name) => {
  await p.click('#layout-menu-button');
  await p.click('#layout-'+name);
};
const width = async (p, id) => Math.round((await p.locator('#'+id).boundingBox()).width);

test('panel sizes, pinned line data and split dock survive a layout round trip', async t=>{
  const p = await open(t);
  await p.setViewportSize(notebook);
  const initial = await width(p,'project');
  await p.click('#line-summary');
  await p.click('[data-layout=split]');
  const grip = await p.locator('#project-grip').boundingBox();
  await p.mouse.move(grip.x+3,grip.y+80);
  await p.mouse.down();
  await p.mouse.move(grip.x+53,grip.y+80,{steps:4});
  await p.mouse.up();
  assert.equal(await width(p,'project'),initial+50);
  const right = await width(p,'properties');
  await p.locator('#properties-grip').press('Shift+ArrowLeft');
  assert.equal(await width(p,'properties'),right+32);
  await p.locator('#inspector-resize').press('ArrowUp');
  const height = await p.getAttribute('#inspector-resize','aria-valuenow');
  await layout(p,'save');
  await p.keyboard.press('Escape');
  await layout(p,'wide');
  assert.ok(await p.isHidden('#properties'));
  assert.ok(await p.isVisible('#quick-select'));
  assert.ok(await width(p,'viewport-stage') > 1120);
  await p.selectOption('#quick-select','edge:4');
  assert.ok(await p.isHidden('#properties'));
  await p.reload();
  await p.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await layout(p,'restore');
  assert.equal(await width(p,'project'),initial+50);
  assert.equal(await width(p,'properties'),right+32);
  assert.equal(await p.getAttribute('#workspace','data-layout'),'split');
  assert.equal(await p.getAttribute('#inspector-resize','aria-valuenow'),height);
  await p.setViewportSize({width:1140,height:691});
  await p.waitForFunction(()=>document.querySelector('#viewport-stage').clientWidth >= 660,null,{timeout:2000});
  await p.setViewportSize({width:990,height:691});
  assert.ok(await p.isHidden('#project-grip'));
  await p.setViewportSize(notebook);
  await layout(p,'default');
  assert.equal(await width(p,'project'),initial);
  assert.ok(await p.isVisible('#line-summary'));
});

test('appearance is stored in the named view independently of projection and render style', async t=>{
  const p = await open(t);
  const before = (await save(p)).network;
  const choose = async name=>{
    await p.click('#display-menu summary');
    await p.click('[data-finish='+name+']');
    await p.click('#display-menu summary');
    assert.equal(await p.getAttribute('[data-finish='+name+']','aria-pressed'),'true');
    assert.equal(await p.locator('.model-frame.drafting').count(),name==='paper'?0:1);
  };
  await p.click('[data-render-style=edges]');
  await choose('paper');
  await p.click('#view-tools summary');
  await p.fill('#view-name','White sheet');
  await p.click('#view-save');
  await p.click('#view-tools summary');
  await choose('cad');
  await choose('studio');
  await p.click('#view-tools summary');
  await p.click('#view-open');
  assert.equal(await p.getAttribute('[data-finish=paper]','aria-pressed'),'true');
  assert.equal(await p.getAttribute('[data-render-style=edges]','aria-pressed'),'true');
  assert.deepEqual((await save(p)).network,before);
});

test('catalog legend refreshes on load, distinguishes systems and isolates their runs', async t=>{
  const p = await open(t);
  const before = (await save(p)).network;
  await p.click('[data-mode=property]');
  await p.selectOption('#color-property','system');
  const groups = p.locator('#color-legend [data-property-group]');
  assert.equal(await groups.count(),1);
  assert.match(await groups.first().innerText(),/Unassigned/);
  const lines = before.edges.slice(0,3).map(({id,kind},i)=>({
    edge:id, dn:kind.dn, system:i===2?'Return':'Feed', line:'A-01',
  }));
  const data = {spec:'Demo',revision:'1',source:'fixture',lines};
  await p.setInputFiles('#catalog-file',{name:'lines.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await groups.filter({hasText:'Feed'}).waitFor();
  assert.equal(await groups.count(),3);
  assert.equal(await groups.filter({hasText:'Feed'}).locator('.legend-count').innerText(),'2');
  await p.selectOption('#color-property','line');
  const feed = groups.filter({hasText:'Feed / A-01'});
  assert.equal(await groups.filter({hasText:'Return / A-01'}).count(),1);
  await feed.click();
  assert.equal(await p.getAttribute('#btn-isolate','aria-pressed'),'true');
  await p.click('#btn-isolate');
  assert.equal(await p.getAttribute('#btn-isolate','aria-pressed'),'false');
  assert.deepEqual((await save(p)).network,before);
});

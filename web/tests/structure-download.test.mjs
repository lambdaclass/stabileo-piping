import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, execute_command_json, load_example_bundle_json } from '../src/wasm/piping_wasm.js';
import { open, download } from './workbench.mjs';

initSync({module: await readFile(new URL('../src/wasm/piping_wasm_bg.wasm', import.meta.url))});
const { network } = JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const response = JSON.parse(execute_command_json(JSON.stringify({
  command: 'supportLoadSheet', network, conditionIndex: 0, sheetOptions: {occasional: []}
})));
assert.equal(response.status, 'ok', response.message);
// Match JSON.stringify in the browser, including the normalisation of signed zero.
const { stabileoFragment, ...plantSheet } = JSON.parse(JSON.stringify(response.data));
const rack = 'stabileo-model 1\nmode 3d\nnode 91 42 0 4\nnode 92 42 3.5 1\nmember 1 frame 91 92';
const button = '#btn-report-stabileo';

async function report(t) {
  const page = await open(t);
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption('#report-select', 'supportLoads');
  await page.waitForSelector(button + ':enabled');
  return page;
}

async function choose(page, name, text) {
  await page.setInputFiles('#stabileo-model-file', {name, mimeType: 'text/plain', buffer: Buffer.from(text)});
  await page.waitForFunction(name => document.querySelector('#stabileo-model-name').textContent === name &&
    !document.querySelector('#report-body').textContent.includes('Updating Stabileo export'), name);
}

async function place(page) {
  await page.fill('#stabileo-dx', '42');
  await page.fill('#stabileo-rot', '90');
  await page.waitForSelector(button + ':enabled');
}

test('a selected blank rack must block structural downloads until cleared or replaced', async t => {
  const page = await report(t);
  const enabled = [];
  for (const [name, text] of [['empty.txt', ''], ['blank.txt', ' \r\n\t']]) {
    await choose(page, name, text);
    if (await page.isEnabled(button)) enabled.push(name);
  }
  assert.deepEqual(enabled, []);
  await page.click('#btn-stabileo-model-clear');
  await page.waitForSelector(button + ':enabled');
  assert.equal(await download(page, () => page.click(button)), stabileoFragment);
});

test('support JSON preserves the entire plant sheet without carrying structural model code', async t => {
  const page = await report(t);
  const leaked = [];
  async function check(label) {
    const json = JSON.parse(await download(page, () => page.click('#btn-report-sheet-json')));
    if (Object.hasOwn(json, 'stabileoFragment')) leaked.push(label);
    delete json.stabileoFragment;
    assert.deepEqual(json, plantSheet, label);
  }
  await check('no placement');
  await place(page);
  await check('placed');
  await choose(page, 'rack.txt', rack);
  await check('attached');
  await choose(page, 'invalid.txt', 'stabileo-model 1\nnode bad');
  assert.ok(await page.isDisabled(button));
  await check('invalid destination');
  assert.deepEqual(leaked, []);
});

test('structural download recovers from an invalid destination and writes both placed files', async t => {
  const page = await report(t);
  assert.equal(await download(page, () => page.click(button)), stabileoFragment);
  await place(page);
  await choose(page, 'invalid.txt', 'stabileo-model 1\nnode bad');
  assert.ok(await page.isDisabled(button));
  await choose(page, 'rack.txt', rack);
  await page.waitForSelector(button + ':enabled');
  const file = async merged => {
    const item = await page.waitForEvent('download', f => f.suggestedFilename().endsWith('-merged.stabileo.txt') === merged);
    return readFile(await item.path(), 'utf8');
  };
  const [fragment, merged] = await Promise.all([file(false), file(true), page.click(button)]);
  assert.match(fragment, /^node 1 42 0 4 .*-> model node 91/m);
  assert.ok(merged.startsWith(rack));
  assert.match(merged, /^load nodal3d \d+ nodeId=91 /m);
  await page.click('#btn-stabileo-model-clear');
  await page.waitForSelector(button + ':enabled');
  const standalone = await download(page, () => page.click(button));
  assert.match(standalone, /^node 1 42 0 4 /m);
  assert.doesNotMatch(standalone, /-> model node 91/);
});

test('a truss at zero distance is ineligible even inside the tolerance',async t=>{
  const page=await report(t);
  await choose(page,'truss.txt','stabileo-model 1\nmode 3d\nnode 91 -1 0 4\nnode 92 1 0 4\nmember 1 truss 91 92');
  const summary=await page.innerText('#transfer-summary');
  assert.match(summary,/11 unmatched.*disconnected/);
  const text=await page.locator('#report-body .report-block').last().innerText();
  assert.match(text,/no eligible node or member within 5\.0 mm/);
  assert.match(text,/nearest geometry 0\.0/);
  assert.doesNotMatch(text,/> tol/);
});

test('different conditions with the same slug get distinct download names and unplaced JSON',async t=>{
  const page=await report(t);
  const base=structuredClone(network);
  base.name='Separate conditions';
  base.conditions=['Hot A','Hot-A'].map(id=>({...base.conditions[0],id,name:id}));
  await page.setInputFiles('#file-upload',{name:'line.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({network:base}))});
  await page.waitForFunction(name=>document.querySelector('#network-title').textContent===name,base.name);
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption('#report-select','supportLoads');
  await page.waitForSelector(button+':enabled');
  await choose(page,'rack.txt',rack);
  await page.waitForSelector(button+':enabled');
  const sheets=JSON.parse(await download(page,()=>page.click('#btn-report-sheet-json')));
  assert.deepEqual(sheets.map(s=>s.conditionId),['Hot A','Hot-A']);
  assert.ok(sheets.every(s=>!Object.hasOwn(s,'stabileoFragment')));
  const names=['01-hot-a','02-hot-a'].flatMap(key=>[key,key+'-merged']);
  const files=names.map(key=>page.waitForEvent('download',f=>f.suggestedFilename().endsWith(key+'.stabileo.txt')));
  await page.click(button);
  const contents=await Promise.all((await Promise.all(files)).map(async file=>readFile(await file.path(),'utf8')));
  contents.forEach((text,i)=>assert.ok(text.includes('condition "'+sheets[Math.floor(i/2)].conditionId+'"')));
});

test('ambiguous destinations hold only placed downloads and name both candidates', async t => {
  const page = await report(t);
  await page.setViewportSize({width:1490,height:990});
  const model = 'stabileo-model 1\nmode 3d\n';
  await choose(page,'twin-nodes.txt',model +
    'node 91 0.001 0 4\nnode 92 -0.001 0 4\nnode 93 0 0 0\nmember 21 frame 91 93\nmember 22 frame 92 93');
  assert.ok(await page.isDisabled(button));
  assert.match(await page.innerText('#transfer-summary'),/N1\b.*nodes.*91.*92.*5 mm/);
  assert.equal(await page.getAttribute('#transfer-summary','data-tone'),'warn');
  assert.deepEqual(JSON.parse(await download(page,()=>page.click('#btn-report-sheet-json'))),plantSheet);
  const beam = 'node 81 -1 0 4\nnode 82 1 0 4\nmember 20 frame 81 82\n';
  await choose(page,'crossing.txt',model + beam +
    'node 83 0 -1 4\nnode 84 0 1 4\nmember 21 frame 83 84');
  assert.ok(await page.isDisabled(button));
  assert.match(await page.innerText('#transfer-summary'),/N1\b.*members.*20.*21.*5 mm/);
  if (process.env.LINK_SHOTS) {
    await page.evaluate(async () => { for (let i=0;i<6;i++) await new Promise(requestAnimationFrame); });
    await page.screenshot({path:process.env.LINK_SHOTS+'/crossing.png'});
  }
  await choose(page,'beam.txt',model + beam);
  await page.waitForSelector(button + ':enabled');
  assert.match(await page.innerText('#transfer-summary'),/1 on members/);
  assert.doesNotMatch(await page.innerText('#report-body'),/ambiguous/i);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {open,download} from './workbench.mjs';

async function show(p) {
  await p.setViewportSize({width:1460,height:920});
  await p.click('[data-workspace="results"]');
  await p.click('#btn-code-trace');
  const panel=p.locator('.code-trace');
  await panel.locator('.ct-picked').waitFor();
  return panel;
}
test('code trace follows the selected run, opens evidence, exports all checks and clears after editing',async t=>{
  const p=await open(t);
  await p.locator('#project-tree button[data-edge="1"]').click();
  const panel=await show(p);
  assert.equal(await panel.getByLabel('Trace run').inputValue(),'1');
  await panel.getByRole('button',{name:'Peak stress'}).click();
  const json=JSON.parse(await download(p,()=>panel.getByText('Trace JSON').click()));
  assert.equal(json.format,'piping-code-trace/1');
  assert.equal(json.edges[0].edgeId,json.selectedEdge);
  assert.match(json.networkSha256,/^[a-f0-9]{64}$/);
  assert.match(await panel.innerText(),new RegExp(json.networkSha256.slice(0,12)));
  assert.equal(json.edges.length,17);
  assert.match(await panel.locator('.ct-evidence').innerText(),/Undeclared tee type/);
  const end=json.edges[0].result.seEnd;
  const card=panel.locator('.ct-end');
  assert.match(await card.innerText(),new RegExp("Governing member "+end.elementId+" · "+(end.start?"start":"end")+" · solver node "+end.solverNodeId));
  assert.equal(await card.locator('.ct-actions strong').count(),4);
  assert.equal(Number(await card.locator('.ct-actions strong').first().innerText()),+end.axialKn.toPrecision(6));
  assert.doesNotMatch(await card.innerText(),/thrust/);
  if (process.env.CODE_TRACE_SHOTS) {
    await p.setViewportSize({width:1550,height:1080});
    const grip=await p.locator('#inspector-resize').boundingBox();
    await p.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
    await p.mouse.down();
    await p.mouse.move(grip.x+grip.width/2,grip.y-175,{steps:6});
    await p.mouse.up();
    await panel.getByRole('button',{name:'Locate'}).click();
    await p.waitForTimeout(1200);
    await panel.screenshot({path:process.env.CODE_TRACE_SHOTS+'/code-trace.png'});
    await p.screenshot({path:process.env.CODE_TRACE_SHOTS+'/code-trace-full.png'});
  }
  await panel.getByRole('button',{name:/Sustained/}).click();
  assert.match(await panel.locator('.ct-evidence').innerText(),/§320.2/);
  assert.match(await card.innerText(),/Pressure thrust/);
  await panel.getByRole('button',{name:/Pressure/}).click();
  assert.match(await panel.locator('.ct-evidence').innerText(),/§304/);
  assert.ok(await card.isHidden());
  await p.evaluate(()=>{
    const field=document.querySelector('#op-temp');
    field.value='45'; field.dispatchEvent(new Event('input'));
  });
  await panel.waitFor({state:'detached'});
});

test('a pressure range without verification remains incomplete in the browser',async t=>{
  const p=await open(t);
  const {network}=JSON.parse(await readFile('../docs/examples/pressure-bend.json','utf8'));
  await p.setInputFiles('#file-upload',{name:'riser.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  const panel=await show(p);
  await panel.getByRole('button',{name:/Expansion/}).click();
  assert.match(await panel.locator('.ct-picked').innerText(),/Incomplete/);
  assert.match(await panel.locator('.ct-evidence').innerText(),/Verification incomplete/);
});

test('trace distinguishes installed peak, governing support state and credit at the expansion end',async t=>{
  const {propped}=await import('../../experimental/code-trace/reference.mjs');
  const p=await open(t);
  const network=propped(false,'LIFT');
  await p.setInputFiles('#file-upload',{name:'rest.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  const panel=await show(p);
  await panel.getByRole('button',{name:/Expansion/}).click();
  const json=JSON.parse(await download(p,()=>panel.getByText('Trace JSON').click()));
  const {result}=json.edges[0];
  const card=panel.locator('.ct-basis');
  const fields=await card.locator('dd').allTextContents();
  assert.equal(result.seSupportState,'operating');
  assert.ok(result.slMpa>result.slInstalledMpa);
  assert.deepEqual(fields,[+result.slInstalledMpa.toPrecision(6)+' MPa',
    +result.slMpa.toPrecision(6)+' MPa · Operating held','Operating held',
    +result.saSustained.slMpa.toPrecision(6)+' MPa · LIFT · Operating held']);
  if (process.env.CODE_TRACE_SHOTS) {
    await p.setViewportSize({width:1360,height:1100});
    const grip=await p.locator('#inspector-resize').boundingBox();
    await p.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
    await p.mouse.down();
    await p.mouse.move(grip.x+grip.width/2,grip.y-225,{steps:6});
    await p.mouse.up();
    await panel.screenshot({path:process.env.CODE_TRACE_SHOTS+'/trace-held.png'});
  }
  await panel.getByRole('button',{name:/Sustained/}).click();
  assert.equal(await card.locator('dd').count(),2);
  await panel.getByRole('button',{name:/Pressure/}).click();
  assert.ok(await card.isHidden());
});

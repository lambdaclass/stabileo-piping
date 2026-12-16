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

test('context actions keep the pipe group and scope visibility to the named object',async t=>{
  const p=await open(t);
  const action=async (id,name)=>{
    await p.locator('#project-tree [data-edge="'+id+'"]').first().click({button:'right'});
    await p.locator('#model-actions').getByText(name,{exact:true}).click();
  };
  await action(1,'Add to pipe group');
  await action(2,'Add to pipe group');
  assert.match(await p.innerText('.run-heading'),/2 pipes selected/);
  await action(4,'Fade');
  assert.equal(await p.textContent('#view-message'),'0 hidden · 1 faded');
  await action(4,'Hide');
  assert.equal(await p.textContent('#view-message'),'1 hidden · 0 faded');
  await action(3,'Show only');
  assert.equal(await p.textContent('#view-message'),'16 hidden · 0 faded');
  assert.match(await p.innerText('.run-heading'),/2 pipes selected/);
  await p.locator('[data-vis=only]').evaluate(b=>b.click());
  assert.equal(await p.textContent('#view-message'),'15 hidden · 0 faded');
  await action(1,'Remove from pipe group');
  assert.match(await p.innerText('.run-heading'),/1 pipe selected/);
});

test('dark and light desks produce the same print colors for report pages, headings and cells',async t=>{
  const p=await open(t);
  await p.evaluate(()=>{
    window.print=()=>{};
    document.querySelector('#btn-report-print').click();
  });
  await p.emulateMedia({media:'print'});
  const palette=()=>p.evaluate(()=>['html','body','#print-root','#print-root h2','#print-root th','#print-root td'].map(selector=>{
    const style=getComputedStyle(document.querySelector(selector));
    return [style.color,style.backgroundColor,style.colorScheme];
  }));
  const light=await palette();
  assert.ok(await p.isVisible('#print-root td'));
  await p.locator('#toggle-theme').evaluate(b=>b.click());
  assert.equal(await p.getAttribute('html','data-theme'),'dark');
  assert.deepEqual(await palette(),light);
  for(const printBackground of [false,true]) {
    // afterprint clears printing-report after every PDF.
    await p.locator('#btn-report-print').evaluate(b=>b.click());
    assert.ok(await p.isVisible('#print-root .data-table td'));
    const pdf=await p.pdf({printBackground,preferCSSPageSize:true});
    assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length>1);
  }
});

test('dialogs and menus intercept browser shortcuts without solving, closing or losing edits',async t=>{
  const p=await open(t);
  await loadCatalog(p,(await save(p)).network);
  await p.evaluate(()=>{
    window.commands=[];
    for(const id of ['btn-solve','btn-save','btn-import']) document.getElementById(id).addEventListener('click',()=>window.commands.push(id));
  });
  const check=async selector=>{
    assert.ok(await p.isVisible(selector));
    const result=await p.evaluate(()=>[
      {key:'F5'},{key:'s',ctrlKey:true},{key:'S',metaKey:true},{key:'o',ctrlKey:true}
    ].map(opts=>!document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{...opts,cancelable:true,bubbles:true}))));
    assert.deepEqual(result,[true,true,true,true]);
    assert.deepEqual(await p.evaluate(()=>window.commands),[]);
    assert.ok(await p.isVisible(selector));
  };
  await p.keyboard.press('Control+k');
  await p.fill('#command-query','Zoom to selection');
  await check('#commands');
  assert.ok(await p.isDisabled('#command-list button'));
  await p.keyboard.press('Enter');
  assert.ok(await p.isVisible('#commands'));
  await p.keyboard.press('Escape');
  await p.locator('#project-tree [data-edge="11"]').first().click({button:'right'});
  await check('#model-actions');
  await p.locator('#model-actions').getByText('Edit valve catalog').click();
  await p.fill('#catalog-editor [name=spec]','Unsaved draft');
  await check('#catalog-editor');
  assert.equal(await p.inputValue('#catalog-editor [name=spec]'),'Unsaved draft');
  assert.match(await p.textContent('#catalog-status'),/17 line assignments/);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open, save} from './workbench.mjs';

test('notebook commands fit, tag families isolate and inspector tabs retain selection',async t=>{
  const page = await open(t);
  await page.setViewportSize({width:1356,height:691});
  const before = await save(page);
  for (const task of ['results','model']) {
    await page.click('[data-workspace='+task+']');
    const overflow = await page.locator('#ribbon').evaluate(e=>e.scrollWidth-e.clientWidth);
    assert.equal(overflow, 0, task);
  }
  await page.selectOption('#project-line','RACK');
  const matches = page.locator('#project-tree [data-edge]');
  assert.ok(await matches.count()>0);
  await matches.first().click();
  const id = await page.inputValue('#quick-select');
  await page.click('#line-isolate');
  assert.equal(await page.getAttribute('#btn-isolate','aria-pressed'),'true');
  await page.click('#line-isolate');
  await page.click('[data-inspect=geometry]');
  assert.ok(await page.isVisible('#selection-readout [data-info=geometry]'));
  assert.ok(await page.isHidden('#editor-body'));
  await page.click('[data-inspect=edit]');
  assert.ok(await page.isVisible('#editor-body'));
  await page.click('[data-inspect=results]');
  assert.ok(await page.isVisible('#selection-readout [data-info=results]'));
  assert.equal(await page.inputValue('#quick-select'), id);
  assert.deepEqual((await save(page)).network,before.network);
});

test('section box clips tags and restores a named perspective across reload',async t=>{
  const page = await open(t);
  await page.selectOption('#quick-select','edge:4');
  await page.click('#btn-projection');
  await page.click('#view-tools summary');
  await page.click('#cut-selection');
  assert.ok(await page.isVisible('#cut-fields'));
  await page.fill('#cut-degreesZ','32');
  await page.click('#cut-apply');
  await page.fill('#view-name','Pump bay');
  await page.click('#view-save');
  await page.fill('#cut-centerX','900');
  await page.click('#cut-apply');
  await page.waitForFunction(()=>![...document.querySelectorAll('.viewer-label')].some(e=>getComputedStyle(e).visibility==='visible' && e.offsetWidth));
  await page.click('#cut-clear');
  assert.ok(await page.isHidden('#cut-flag'));
  await page.reload();
  await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  await page.click('#view-tools summary');
  await page.click('#view-open');
  assert.equal(await page.inputValue('#cut-degreesZ'),'32');
  assert.equal(await page.getAttribute('#btn-projection','aria-pressed'),'false');
  await page.click('#view-delete');
  assert.ok(await page.isDisabled('#view-open'));
});

test('section planes contain rotated corners and reject points beyond either end', async ()=>{
  const {SectionVolume}=await import('../src/section-box.ts');
  const {Vector3}=await import('three');
  const volume=new SectionVolume({center:[8,0,2],size:[6,2,3],degrees:[0,0,90]});
  for (const p of volume.corners) assert.ok(volume.contains(p));
  assert.ok(volume.contains(new Vector3(8,2.9,2)));
  assert.ok(!volume.contains(new Vector3(9.1,0,2)));
  assert.ok(!volume.contains(new Vector3(8,-3.1,2)));
});

test('visibility and orbit preserve inputs and a selection window groups pipes', async t=>{
  const page=await open(t);
  const before=await save(page);
  await page.selectOption('#quick-select','edge:4');
  await page.click('#view-tools summary');
  await page.click('#view-pivot');
  await page.click('[data-vis=fade]');
  assert.match(await page.innerText('#view-message'),/1 faded/);
  await page.click('[data-vis=only]');
  assert.match(await page.innerText('#view-message'),/16 hidden/);
  await page.click('[data-vis=all]');
  await page.click('#view-tools-close');
  await page.click('[data-preset=plant]');
  await page.waitForTimeout(500);
  const {x,y,width,height}=await page.locator('#viewport-stage').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(x+5,y+5);
  await page.mouse.down();
  await page.mouse.move(x+width-10,y+height-10,{steps:4});
  await page.mouse.up();
  await page.keyboard.up('Shift');
  assert.ok(await page.isVisible('#run-selection'));
  assert.deepEqual((await save(page)).network,before.network);
});

test('contact states and a second deformation stay tied to compatible cases',async t=>{
  const page=await open(t);
  await page.click('#btn-support-legend');
  await page.click('#support-legend [data-kind=guide]');
  await page.selectOption('#case-select','ope:OPE1');
  await page.waitForSelector('#support-legend .contact-state[data-state]');
  assert.match(await page.innerText('#support-legend'),/Gap · .*mm/);
  await page.selectOption('#case-select','exp:OPE1');
  assert.equal(await page.locator('.contact-state').count(),0);
  await page.click('#btn-deformed');
  await page.selectOption('#deform-compare','sus:OPE1');
  assert.equal(await page.inputValue('#deform-compare'),'sus:OPE1');
  assert.equal(await page.inputValue('#case-select'),'exp:OPE1');
});

test('stress band filters table and ranking, nozzle vectors show the governing condition',async t=>{
  const page=await open(t);
  await page.click('[data-workspace=results]');
  await page.click('[data-band="5"]');
  assert.equal(await page.locator('#stress-table tbody tr[data-select-edge]').count(),2);
  assert.match(await page.innerText('#review-focus'),/1\/2/);
  await page.click('[data-band="5"]');
  assert.ok(await page.locator('#stress-table tbody tr[data-select-edge]').count()>2);
  await page.click('[data-result-grid=pumps]');
  await page.selectOption('[aria-label="Pump arrows"]','force');
  assert.match(await page.innerText('.pump-vectors'),/-470.55/);
  await page.selectOption('[aria-label="Pump nozzle"]','Discharge');
  await page.selectOption('[aria-label="Pump arrows"]','moment');
  assert.match(await page.innerText('.pump-vectors'),/kN·m .*OPE1/);
});

test('orientation cube restores an earlier camera and hidden runs leave no measure snaps',async t=>{
 const p=await open(t);
 await p.click('[data-preset=top]');
 await p.waitForTimeout(500);
 const cube=p.locator('#axis-gizmo'), rect=await cube.boundingBox();
 await cube.click({position:{x:rect.width*.7,y:rect.height*.7}});
 await p.waitForTimeout(500);
 await p.selectOption('#quick-select','edge:4');
 await p.click('#view-tools summary');
 await p.click('#view-back');
 assert.match(await p.innerText('#view-message'),/Previous camera/);
 await p.click('[data-vis=only]');
 await p.click('#view-tools-close');
 assert.match(await p.innerText('#visibility-flag'),/16 hidden/);
 await p.click('#btn-measure');
 assert.deepEqual(await p.locator('#measure-panel select').first().locator('option').allTextContents(),['—','N4','N5']);
});

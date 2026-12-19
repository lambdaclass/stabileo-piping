import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, download, save } from './workbench.mjs';

async function comments(page) {
  await page.click('[data-workspace="results"]');
  await page.click('#btn-review-comments');
  const panel = page.locator('.review-comments[data-revision=match]');
  await panel.waitFor();
  return panel;
}

test('web review saves anchors across reload without editing the network and exchanges JSON', async t => {
  const page = await open(t);
  await page.setViewportSize({width:1550,height:950});
  const before = (await save(page)).network;
  const panel = await comments(page);
  await page.selectOption('#quick-select','node:12');
  await panel.getByLabel('Reviewer name').fill('Process');
  await panel.getByLabel('Review comment').fill('Confirm the lateral clearance at this guide.');
  await page.selectOption('#quick-select','edge:3');
  await panel.getByText('Add comment').click();
  assert.match(await panel.locator('li').innerText(),/N12.*RACK_MID/);
  await panel.getByLabel('Review comment').fill('Verify DN with the suction line drawing.');
  await panel.getByText('Add comment').click();
  assert.equal(await panel.locator('li').count(),2);
  await panel.getByText('Show in 3D').first().click();
  assert.equal(await page.inputValue('#quick-select'),'node:12');
  if (process.env.REVIEW_SHOT) {
    await page.setViewportSize({width:1550,height:1080});
    const grip = await page.locator('#inspector-resize').boundingBox();
    await page.mouse.move(grip.x + grip.width/2, grip.y + grip.height/2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width/2, grip.y - 155, {steps:6});
    await page.mouse.up();
    await page.waitForTimeout(3200);
    await page.screenshot({path:process.env.REVIEW_SHOT});
  }
  const text = await download(page,()=>panel.getByRole('button',{name:'Export JSON'}).click());
  const file=JSON.parse(text);
  assert.deepEqual(file.comments.map(c=>[c.anchor.kind,c.anchor.id,c.condition]),[['node',12,'OPE1'],['edge',3,'OPE1']]);
  assert.deepEqual((await save(page)).network,before);
  await page.reload();
  await page.waitForSelector('#btn-review-comments:enabled',{state:'attached'});
  await comments(page);
  assert.equal(await panel.locator('li').count(),2);
  page.once('dialog',dialog=>dialog.accept());
  await panel.getByText('Delete').first().click();
  assert.equal(await panel.locator('li').count(),1);
  await page.locator('#review-comments-file').setInputFiles({name:'notes.json',mimeType:'application/json',buffer:Buffer.from(text)});
  await panel.getByText('Save matching comments').click();
  await panel.getByText('This browser · 2').waitFor();
  assert.equal(await panel.locator('li').count(),2);
  file.comments[0].text = 'Conflicting observation';
  await page.locator('#review-comments-file').setInputFiles({
    name:'conflict.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file)),
  });
  await panel.getByText('Save matching comments').click();
  await panel.getByText(/Nothing was imported/).waitFor();
  await panel.getByText('My comments').click();
  await panel.getByText('This browser · 2').waitFor();
  assert.doesNotMatch(await panel.innerText(),/Conflicting observation/);
  await page.evaluate(()=>{const el=document.querySelector('#op-temp');el.value='85';el.dispatchEvent(new Event('input'))});
  await page.waitForSelector('#btn-undo:enabled');
  assert.equal(await panel.count(),0);
  const next = await comments(page);
  assert.equal(await next.locator('li').count(),0);
  assert.ok(await next.getByRole('button',{name:'Export JSON'}).isDisabled());
});

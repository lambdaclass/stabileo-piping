// Reproducible local views for manual review. Run after building the web app.
import {test} from 'node:test';
import {open} from './workbench.mjs';
import {mkdir} from 'node:fs/promises';
const dir='../thoughts/industrial-viewer-4';
test('drawing and equipment at notebook size',async t=>{
  const p=await open(t);
  await mkdir(dir,{recursive:true});
  await p.setViewportSize({width:1356,height:691});
  const shot=async name=>{
    await p.waitForTimeout(650);
    await p.screenshot({path:dir+'/'+(process.env.SCREEN_PREFIX||'')+name+'.png'});
  };
  await shot('workspace');
  await p.selectOption('#quick-select','edge:4');
  await p.click('#btn-zoom-selection');
  await shot('detail');
  await p.click('#structure-panel summary');
  await p.click('#structure-demo');
  await p.click('#structure-fit');
  await p.click('#rack-check');
  await p.locator('#rack-pairs button').first().click();
  await shot('clearances');
  await p.click('#rack-close');
  await p.click('#structure-fit');
  await p.click('#toggle-focus');
  await shot('rack');
  await p.click('#toggle-focus');
  await p.click('[data-workspace=results]');
  await p.click('[data-result-grid=pumps]');
  await p.selectOption('[aria-label="Pump nozzle"]','Discharge');
  await p.selectOption('[aria-label="Pump arrows"]','moment');
  await p.locator('.pump-views').getByRole('button',{name:'Pump',exact:true}).click();
  await shot('moment');
  await p.selectOption('[aria-label="Pump arrows"]','off');
  await p.locator('.pump-views').getByRole('button',{name:'Drive',exact:true}).click();
  await shot('drive');
});

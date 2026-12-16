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

test('catalog editor and line hierarchy',async t=>{
  const p=await open(t);
  await mkdir(dir,{recursive:true});
  await p.setViewportSize({width:1356,height:691});
  const d=p.locator('#catalog-editor');
  const input=name=>d.locator('[name="'+name+'"]');
  const shot=async name=>{
    await p.waitForTimeout(650);
    await p.screenshot({path:dir+'/'+(process.env.SCREEN_PREFIX||'')+name+'.png'});
  };
  await p.selectOption('#quick-select','edge:11');
  await p.click('#btn-zoom-selection');
  await p.click('#project-catalog');
  for(const [name,val] of Object.entries({spec:'Demo CW',source:'Visual study',revision:'A',pressureClass:'150',face:'350'}))
    await input(name).fill(val);
  await input('family').selectOption('control');
  await input('actuator').selectOption('pneumatic');
  const apply=async()=>{await d.locator('[type=submit]').click();await d.waitFor({state:'detached',timeout:3500});};
  await apply();
  await p.click('#project-catalog');
  await shot('catalog');
  for(const id of [10,11,12]){
    if(id!==10) await p.click('#project-catalog');
    await d.getByRole('button',{name:'Line',exact:true}).click();
    await input('target').selectOption(String(id));
    await input('system').fill('Cooling water');
    await input('line').fill('CW-101');
    await apply();
  }
  await p.selectOption('#project-line','Cooling water / CW-101');
  await p.click('#line-isolate');
  await shot('lines');
});

test('loads and focus at notebook size',async t=>{
  const p=await open(t);
  await mkdir(dir,{recursive:true});
  await p.setViewportSize({width:1356,height:691});
  const shot=async name=>{
    await p.waitForTimeout(650);
    console.log(name, await p.locator('#viewport-stage').boundingBox());
    await p.screenshot({path:dir+'/'+(process.env.SCREEN_PREFIX||'')+name+'.png'});
  };
  await shot('overview');
  await p.click('#toggle-focus');
  await shot('focus');
  await p.click('#toggle-focus');
  await p.selectOption('#quick-select','edge:4');
  await p.click('#btn-zoom-selection');
  await p.click('[data-inspect=loads]');
  await p.selectOption('#case-select','ope:OPE1');
  await shot('loads');
});

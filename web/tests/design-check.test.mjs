import {test} from 'node:test';
import assert from 'node:assert/strict';
import {designSummary,runList} from '../src/design-check.ts';
import {open,save,download} from './workbench.mjs';
import {line} from './pressure-wall-models.mjs';

test('limit comes from the coupled check and near-equal percentages stay distinguishable',()=>{
  const check={basis:'upperBound',limit:0.814};
  const e={designVerdict:'fail',stress:{converged:true,maxRatio:0.81399,
    certificate:{linearCertified:true,maxRatioUpperBound:0.814002}},
    issues:[{source:'stress',severity:'fail',stressLimitCheck:check}]};
  const text=()=>designSummary(e).text;
  assert.match(text(),/upper bound 81\.4002% exceeds the 81\.4000%/);
  e.stress.certificate.maxRatioUpperBound=0.82201;
  assert.match(text(),/82\.3% exceeds the 81\.4%/);
  e.stress.certificate.linearCertified=false;
  assert.doesNotMatch(text(),/%/);
  e.stress.certificate.linearCertified=true;
  delete e.issues[0].stressLimitCheck;
  assert.match(text(),/Design FAIL/);
  assert.doesNotMatch(text(),/%/);
});

test('only unambiguous lists of existing runs can drive the navigator',()=>{
  const issue={source:'supports',message:'Check: span: E8, E4.'}, ids=new Set([4,8]);
  assert.deepEqual(runList(issue,ids),{title:'Check: span',ids:[8,4]});
  for (const change of [{edgeId:4},{nodeId:4},{edgeIds:[4,8]},{edgeIds:[8]},
    {message:'Runs: E8, E4. Extra text'},{message:'Runs: E8, E8.'},{message:'Runs: E8, E3.'}])
    assert.equal(runList({...issue,...change},ids),undefined);
});

async function solve(t,network) {
  const p=await open(t);
  p.setDefaultTimeout(30000);
  network.name='Check '+network.edges.length;
  await p.setInputFiles('#file-upload',{name:'check.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({network}))});
  await p.waitForFunction(name=>document.querySelector('#network-title').textContent===name,network.name);
  await p.click('#btn-solve');
  await p.waitForSelector('#tab-results:not([hidden]) #result-data:not([hidden])');
  await p.waitForSelector('#btn-export-md:enabled',{state:'attached'});
  return p;
}

async function outputs(p,expected) {
  const csv=await download(p,()=>p.evaluate(()=>document.querySelector('#btn-report-csv-all').click()));
  const print=await p.evaluate(()=>{
    window.print=()=>{};
    document.querySelector('#btn-report-print').click();
    document.body.classList.remove('printing-report');
    return ['.print-meta','.report-caption'].map(s=>document.querySelector('#print-root '+s).textContent);
  });
  for(const out of [csv.split('\n')[1],...print]) assert.match(out,expected);
  return csv;
}

test('a compliant case cannot turn a failing multi-condition envelope into a printed PASS',async t=>{
  const network=line(8,1);
  network.nodes.at(-1).support={kind:'anchor'};
  network.conditions.forEach((c,i)=>{c.temperatureC=125+5*i;c.pressurePa=1e5;});
  const p=await solve(t,network);
  const {evaluation:e}=await save(p);
  assert.equal(e.stress.pass,true);
  assert.equal(e.designVerdict,'fail');
  assert.deepEqual(e.issues.find(i=>i.stressLimitCheck).stressLimitCheck,{basis:'estimate',limit:0.9});
  await p.selectOption('#case-select','exp:HIGH');
  assert.match(await p.innerText('#scope-peak'),/76\.8%/);
  assert.match(await p.innerText('#stress-verdict'),/Design FAIL.*90\.2% exceeds the 90\.0%/s);
  assert.ok(await p.isVisible('#project-overview .all-findings'));
  assert.equal(await p.locator('#cert-grid .cert-tile').nth(1).locator('.cert-dot.fail').count(),1);
  const csv=await outputs(p,/Design FAIL/);
  assert.match(csv,/90\.2% exceeds the 90\.0%/);
  assert.match(csv,/Case status/);
  assert.match(csv,/L6,.*PASS/);
  await p.click('#governing-case');
  assert.match(await p.innerText('#scope-peak'),/envelope.*90\.2%/);
});

test('range-only evidence stays incomplete and opens the review',async t=>{
  const p=await solve(t,line(24,8));
  assert.match(await p.innerText('#stress-verdict'),/Design INCOMPLETE.*operating range/s);
  await outputs(p,/Design INCOMPLETE/);
  await p.click('#stress-verdict button');
  assert.ok(await p.isVisible('#issues-list [data-severity=range] button'));
});

test('bound, span and pressure checks stay accessible on a 640-run line',async t=>{
  const p=await solve(t,line(640,8));
  const e=(await save(p)).evaluation;
  assert.deepEqual(e.issues.find(i=>i.stressLimitCheck).stressLimitCheck,{basis:'upperBound',limit:0.9});
  assert.equal(e.issues.find(i=>i.source==='supports').edgeIds.length,640);
  const text=await p.innerText('#stress-verdict');
  assert.match(text,/estimate 89\.5%.*upper bound 107\.9%.*90\.0%.*640 runs.*operating range/s);
  const csv=await outputs(p,/Design FAIL/);
  assert.match(csv,/upper bound 107\.9%/);
  await p.focus('#stress-verdict button');
  await p.keyboard.press('Enter');
  assert.ok(await p.isVisible('#tab-issues'));
  assert.ok(await p.locator('.issue-group.fail > summary').evaluate(el=>el===document.activeElement));
  const row=p.locator('.issue-group.fail .grouped-runs');
  assert.equal(await row.locator('p').textContent(),e.issues.find(i=>i.source==='supports').message);
  assert.ok(await row.locator('p').isHidden());
  await row.getByRole('button',{name:'Next affected run'}).click();
  assert.equal(await p.inputValue('#quick-select'),'edge:2');
  const field=row.locator('input');
  await field.fill('641');
  await field.press('Enter');
  assert.equal(await field.getAttribute('aria-invalid'),'true');
  assert.equal(await p.inputValue('#quick-select'),'edge:2');
  await field.press('Escape');
  assert.equal(await field.inputValue(),'E2');
  await field.fill('e640');
  await field.press('Enter');
  assert.equal(await p.inputValue('#quick-select'),'edge:640');
  assert.ok(await row.getByRole('button',{name:'Next affected run'}).isDisabled());
  await row.locator('summary').click();
  assert.ok(await row.locator('p').isVisible());
  await row.locator('summary').click();
  assert.ok(await p.isVisible('#issues-list [data-severity=range] button'));
});

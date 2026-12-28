import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {open,save} from './workbench.mjs';
import {missingHeadIssues} from '../src/issues.ts';

// Two potential reducers, one eccentric and one concentric, with a long approach.
const elements = [
  [10,20,480000,0,273.05,9.27], [20,30,178,-27,273.05,9.27], [30,40,1000,0,219.08,8.18],
  [40,50,152,0,219.08,8.18], [50,60,1000,0,168.275,7.11],
];
function xml(runs) {
  const body = runs.map(([a,b,x,y,od,wall]) =>
    `<PIPINGELEMENT FROM_NODE="${a}" TO_NODE="${b}" DELTA_X="${x}" DELTA_Y="${y}" DELTA_Z="0"
      DIAMETER="${od}" WALL_THICK="${wall}" TEMP_EXP_C1="150" PRESSURE1="1000" MODULUS="203395328"
      POISSONS="0.292" PIPE_DENSITY="0.007833" MATERIAL_NAME="A106 Grade B">
      ${a===10||a===100?'<RESTRAINT NUM="1" NODE="'+a+'" TYPE="'+(a===100?1:0)+'" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="-1.010100" CNODE="'+(a===100?20:-1.0101)+'"/>':''}
    </PIPINGELEMENT>`).join('');
  return `<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input"><PIPINGMODEL xmlns="" NUMELT="${runs.length}">
    ${body}<UNITS>
<LENGTH LABEL="mm." FACTOR="25.400000"/><FORCE LABEL="N." FACTOR="4.448222"/>
<MASS-DYNAMICS LABEL="Kg." FACTOR="0.453592"/><MOMENT-INPUT LABEL="N.m." FACTOR="0.112985"/>
<MOMENT-OUTPUT LABEL="N.m." FACTOR="0.112985"/><STRESS LABEL="KPa" FACTOR="6.894757"/>
<TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>
<EMOD LABEL="KPa" FACTOR="6.894757"/><PDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<IDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/><FDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<TRANS_STIFF LABEL="N. / cm." FACTOR="1.751269"/><ROTL_STIFF LABEL="N.m. / deg" FACTOR="0.112985"/>
<UNIF_LOAD LABEL="N. / cm." FACTOR="1.751269"/><G_LOAD LABEL="g's" FACTOR="1.000000"/>
<WIND_LOAD LABEL="KPa" FACTOR="6.894757"/><ELEVATION LABEL="m." FACTOR="0.025400"/>
<COMPOUND_LENGTH LABEL="mm." FACTOR="25.400000"/><DIAMETER LABEL="mm." FACTOR="25.400000"/>
<THICKNESS LABEL="mm." FACTOR="25.400000"/></UNITS></PIPINGMODEL></CAESARII>`;
}

async function load(p, name, text) {
  await p.setInputFiles('#file-upload', {name,mimeType:'text/plain',buffer:Buffer.from(text)});
}
const title = (p, name) => p.waitForFunction(name => document.querySelector('#network-title').textContent === name, name);

test('recorded XML dimensions stay visible and separate from catalogue edits', async t => {
  const p = await open(t);
  await load(p,'Section.xml',xml(elements.slice(0,1)));
  await title(p,'Section');
  const before = await save(p);
  await p.locator('#project-tree button[data-edge]').first().click();
  const box = p.locator('.ps-section');
  assert.match(await box.innerText(), /OD 273.05 mm · Wall 9.27 mm/);
  assert.ok(await p.isDisabled('#btn-ed-apply-line'));
  assert.match(await p.getAttribute('#btn-ed-apply-line','title'),/every pipe and valve in the model/);
  assert.equal(await p.locator('#btn-ed-sizes').count(), 0);
  if (process.env.STUDY_SHOTS) await p.locator('#properties').screenshot({path:process.env.STUDY_SHOTS+'/03-section.png'});
  assert.deepEqual((await save(p)).network,before.network);
});

test('a reducer review is reversible until import and applies only the chosen source pair',async t=>{
  const p = await open(t);
  const original = await save(p);
  await load(p,'Header.xml',xml(elements));
  const dialog = p.locator('#reducer-review');
  await dialog.waitFor();
  assert.equal(await dialog.locator('input:checked').count(),0);
  assert.equal(await dialog.locator('input').count(),2);
  await p.click('#reducer-all');
  assert.equal(await dialog.locator('input:checked').count(),2);
  await p.keyboard.press('Escape');
  assert.deepEqual((await save(p)).network,original.network);
  await load(p,'Header.xml',xml(elements));
  await dialog.getByRole('checkbox',{name:'Reducer 20 to 30'}).check();
  await dialog.getByText('Import selection').click();
  await title(p,'Header');
  const imported = await save(p);
  assert.equal(imported.network.stressData.ciiReducerMidpoints.length,1);
  assert.ok(imported.importWarnings.some(w=>/kept as plain pipe: 40-50/.test(w)));
  assert.ok(imported.importWarnings.some(w=>/Inferred.*20-30/.test(w)));
  await p.locator('#drawing-view').filter({hasText:'MIN 2.4 PX'}).waitFor();
  await p.click('#btn-measure');
  await p.waitForFunction(()=>!document.querySelector('#drawing-view').textContent.includes('MIN'));
  await p.click('#btn-measure');
  await p.locator('#drawing-view').filter({hasText:'MIN 2.4 PX'}).waitFor();
  await p.click('#display-menu summary');
  await p.uncheck('[data-display=overviewLines]');
  await p.waitForFunction(()=>!document.querySelector('#drawing-view').textContent.includes('MIN'));
  assert.deepEqual((await save(p)).network, imported.network);
});

test('valid disconnected CII geometry is inspectable, recoverable and has no previous results',async t=>{
  const p=await open(t);
  const runs = [[10,20,2000,0,168.275,7.11],[100,110,3000,0,168.275,7.11]];
  await load(p,'Two circuits.xml',xml(runs));
  await title(p,'Two circuits');
  const review = async () => {
    assert.match(await p.innerText('#solve-status'),/Geometry only/);
    assert.match(await p.textContent('#issues-list'),/No reservoir or tank in the circuit/);
    for (const selector of ['#btn-export-md','#btn-export-html','#btn-report-csv-all','[data-mode=stress]']) {
      assert.equal(await p.locator(selector).first().isDisabled(),true,selector);
    }
    assert.equal(await p.locator('#case-select option').count(),0);
    const draft = await save(p);
    assert.equal(draft.network.edges.length,2);
    assert.equal(draft.importFormat,'cii');
    assert.ok(!draft.evaluation && !draft.report);
    return draft;
  };
  const draft=await review();
  await p.reload();
  await title(p,'Two circuits');
  assert.deepEqual((await review()).network,draft.network);
  draft.network.name='Reopened';
  await load(p,'draft.json',JSON.stringify(draft));
  await title(p,'Reopened');
  await review();
  await load(p,'Connected.xml',xml(runs.slice(0,1)));
  await title(p,'Connected');
  assert.equal(await p.isEnabled('#btn-export-md'),true);
  assert.doesNotMatch(await p.innerText('#solve-status'),/Geometry only/);
});

test('structural links never supply missing hydraulic boundaries',()=>{
  const nodes=[1,2,3,4,5,6].map(id=>({id,hydraulic:{kind:id===2?'tank':'junction'}}));
  const edges=[{from:1,to:2},{from:4,to:3},{from:5,to:6}];
  assert.deepEqual(missingHeadIssues({nodes,edges,stressData:{nodeLinks:[{from:2,to:3}]}}).map(i=>i.nodeId),[3,5]);
});

test('an eccentric imported fitting shares one mid section and keeps both face centres', async () => {
  const {importedTaper,reducerShell} = await import('../src/fitting-geometry.ts');
  const {Vector3:V}=await import('three');
  const a=new V(3,4,5), axis=new V(0,-1,0);
  const b=a.clone().add(new V(0,-.178,-.05235));
  const mid=a.clone().lerp(b,.5);
  const fit=importedTaper(a,mid,b,.273,.1683,axis.clone().negate());
  assert.ok(fit.eccentric);
  assert.ok(fit.axis.equals(axis));
  const left=reducerShell(a,mid,fit.axis,.273/2,fit.midOd/2,24).getAttribute('position');
  const right=reducerShell(mid,b,fit.axis,fit.midOd/2,.1683/2,24).getAttribute('position');
  for(let i=0;i<48;i+=2) {
    assert.ok(new V().fromBufferAttribute(left,i+1).equals(new V().fromBufferAttribute(right,i)));
    assert.ok(Math.abs(new V().fromBufferAttribute(left,i).distanceTo(a)-.273/2)<1e-6);
    assert.ok(Math.abs(new V().fromBufferAttribute(right,i+1).distanceTo(b)-.1683/2)<1e-6);
  }
  assert.equal(importedTaper(a,a,b,.273,.1683,axis),undefined);
  assert.equal(importedTaper(a,mid,b,.273,.219,axis),undefined);
});

test('stress-only review is cancellable, selectable and cannot enable coupled reports', async t => {
  const p = await open(t);
  const runs = [[10,20,2000,0,168.275,7.11],[100,110,3000,0,168.275,7.11]];
  const stable = xml(runs)
    .replace('</PIPINGELEMENT><UNITS>', `<RESTRAINT NUM="2" NODE="110" TYPE="0"/>
      <RESTRAINT NUM="3" NODE="100" TYPE="31" GAP="1" FRIC_COEF="1000"/>
      </PIPINGELEMENT><UNITS>`);
  await load(p,'Swivel.xml',stable);
  await title(p,'Swivel');
  await p.click('#solve-status');
  const panel = p.locator('#structural-review');
  await panel.evaluate(el => {
    const action = el.querySelector('button');
    action.click();
    action.click();
  });
  assert.equal(await panel.locator('button').first().textContent(), 'Run stress only');
  await panel.locator('button').first().click();
  await p.waitForFunction(() => document.querySelector('#structural-review .review-controls button').textContent !== 'Cancel');
  assert.match(await panel.innerText(), /Peak stress ratio/);
  assert.match(await p.innerText('#solve-status'), /Stress only/);
  assert.match(await panel.innerText(), /0\/1 checks at or above Fy · 0 incomplete/);
  await panel.getByText(/Bilinear stops/).click();
  const stop = panel.locator('details button.issue-item').first();
  assert.match(await stop.innerText(), /RX .*Fy 1.000 kN·m/);
  await panel.getByLabel('Structural analysis mode').selectOption('backbone');
  assert.equal(await panel.locator('.issue-item').count(),0);
  await panel.getByLabel('Frictionless').check();
  await panel.getByRole('button',{name:'Run stress only'}).click();
  await panel.getByRole('button',{name:'Check geometry'}).click();
  assert.match(await panel.innerText(), /linearly projected chord lengths/);
  await panel.getByRole('button',{name:'Review stops'}).click();
  assert.match(await panel.innerText(), /K1 → K2 .*μ=0/);
  assert.match(await stop.innerText(), /K2 .*SUS → OPE/);
  await stop.click();
  assert.equal(await p.isEnabled('#btn-export-md'),false);
  const draft = await save(p);
  assert.equal(draft.evaluation,undefined);
  assert.equal(draft.network.stressData.bilinearStops[100][0].dof,3);
  await panel.getByLabel('Structural analysis mode').selectOption('history');
  await panel.getByLabel('Steps per leg').selectOption('2');
  await panel.getByRole('button',{name:'Run cycles'}).click();
  await panel.getByText('Residual',{exact:true}).waitFor();
  await panel.getByRole('button',{name:'Expand / split'}).click();
  assert.equal(await p.getAttribute('#workspace','data-layout'),'table');
  assert.match(await panel.innerText(), /Step 8\/8/);
  assert.equal(await panel.locator('svg[role=img] polyline').count(),4);
  assert.match(await panel.locator('svg[role=img]').getAttribute('aria-label'),/Moment on pipe \(kN·m\) vs Rotation \(°\)/);
  assert.match(await panel.getByLabel('Load step',{exact:true}).getAttribute('aria-valuetext'), /Cycle 2 · Unload · 0%/);
  await panel.getByRole('button',{name:'Initial SUS',exact:true}).click();
  assert.match(await panel.innerText(), /Step 0\/8/);
  await panel.getByRole('button',{name:'Return SUS · 1'}).click();
  assert.match(await panel.innerText(), /Step 4\/8/);
  await panel.getByLabel('Load step',{exact:true}).press('ArrowRight');
  assert.match(await panel.innerText(), /Step 5\/8/);
  await panel.getByLabel('Structural analysis mode').selectOption('rotation');
  assert.equal(await panel.locator('.path-review').count(),0);
  assert.equal(await panel.getByLabel('Frictionless').isHidden(),true);
  await panel.getByRole('button',{name:'Compare rotations'}).click();
  await panel.getByText(/3D rotation review excludes/).waitFor();
  assert.match(await panel.innerText(), /excludes node links/);
  assert.equal(await p.isEnabled('#btn-export-md'),false);
  assert.deepEqual((await save(p)).network,draft.network);
  await load(p,'Connected.xml',xml(runs.slice(0,1)));
  await title(p,'Connected');
  assert.equal(await panel.isHidden(),true);
  assert.equal(await panel.locator('.issue-item').count(),0);
});

test('review scenarios keep free axes and isolated loads without changing the project', async () => {
  const {hasMovement, stressScenario} = await import('../src/stress-scenario.ts');
  const model = {nodes:[{id:1, imposedDisplacementM:[0,0,2.2]}],conditions:[{id:'hot'},{id:'cold'}],
    stressData:{cases:{hot:{movements:{1:[0,null,2.2,null,-0.2,null]},loads:{1:[1,0,0,0,0,0]},frictionMultiplier:0.4}}}};
  const before = structuredClone(model);
  assert.ok(hasMovement(model));
  const scenario = stressScenario(model,{frictionless:true,holdMovements:true});
  assert.equal(hasMovement(scenario),false);
  assert.deepEqual(scenario.stressData.cases.hot.movements[1],[0,null,0,null,0,null]);
  assert.deepEqual(scenario.stressData.cases.hot.loads,model.stressData.cases.hot.loads);
  assert.equal(scenario.stressData.cases.cold.frictionMultiplier,0);
  assert.equal(scenario.stressData.cases.hot.frictionMultiplier,0);
  assert.deepEqual(model,before);
});

test('a solved cold mechanical frame can compare 3D motion without replacing the coupled evaluation', async t => {
  const p = await open(t);
  await p.setInputFiles('#file-upload','../docs/examples/frame-rotation.json');
  await title(p,'Frame rotation demo');
  await p.click('#tab-button-issues');
  await p.click('#toggle-structural-review');
  const panel = p.locator('#structural-review');
  await panel.getByLabel('Structural analysis mode').selectOption('rotation');
  assert.equal(await panel.getByLabel('Frictionless').isHidden(),true);
  await panel.getByLabel('Member divisions').selectOption('16');
  await panel.getByRole('button',{name:'Compare rotations'}).click();
  await panel.getByText(/Full mechanical load/).waitFor();
  assert.match(await panel.innerText(), /Δ from linear 326.841 mm/);
  assert.match(await panel.innerText(), /17 stations/);
  assert.match(await panel.innerText(), /Length minus axial projection/);
  const interior = panel.locator("button.issue-item").filter({hasText:"Mesh point at"});
  assert.equal(await interior.count(), 15);
  assert.match(await interior.first().locator(".issue-element").textContent(), /E1 · Test beam/);
  assert.equal(await panel.getByLabel("Member divisions").locator('option[value="1"]').count(),0);
  await panel.getByLabel('Member divisions').selectOption('32');
  await panel.getByRole('button',{name:'Compare rotations'}).click();
  await panel.getByText(/32 divisions per straight/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /NL-3|Sparse Cholesky solver/);
  assert.equal(await interior.count(),31);
  assert.equal(await p.isEnabled('#btn-export-md'),true);
  await p.click('#toggle-structural-review');
  assert.equal(await panel.locator('.issue-item').count(),0);
});

test('a fixed span reports the interior peak against its selectable pipe', async t => {
  const p = await open(t);
  const {network} = JSON.parse(await readFile('../docs/examples/frame-rotation.json','utf8'));
  network.name = 'Fixed span';
  network.nodes[1].position = [12,0,0];
  network.nodes[1].support = {kind:'anchor'};
  network.edges[0].kind.dn = 25;
  delete network.stressData;
  await load(p,'fixed.json',JSON.stringify({network}));
  await title(p,'Fixed span');
  await p.click('#tab-button-issues');
  await p.click('#toggle-structural-review');
  const panel = p.locator('#structural-review');
  await panel.getByLabel('Structural analysis mode').selectOption('rotation');
  await panel.getByLabel('Member divisions').selectOption('16');
  await panel.getByRole('button',{name:'Compare rotations'}).click();
  const peak = panel.locator('button.issue-item').filter({hasText:'Δ from linear'}).first();
  assert.match(await peak.innerText(), /Mesh point at \(6.0000, 0.0000, 0.0000\) m · Δ from linear 153.36/);
  assert.match(await peak.locator('.issue-element').textContent(), /E1 · Test beam/);
});

test('the reversal example draws a signed loop and clears it when the model is solved again', async t => {
  const p = await open(t);
  await p.setInputFiles('#file-upload','../docs/examples/stop-reversal.json');
  await title(p,'Stop reversal demo');
  await p.click('#tab-button-issues');
  await p.click('#toggle-structural-review');
  const panel = p.locator('#structural-review');
  await panel.getByLabel('Structural analysis mode').selectOption('history');
  await panel.getByRole('button',{name:'Run cycles'}).click();
  await panel.getByText(/Stop loss to date 0.0475 kJ/).waitFor();
  assert.match(await panel.innerText(),/Travel 0.544°/);
  const lines = await panel.locator('polyline').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('points').split(' ')));
  assert.equal(lines.length,4);
  assert.equal(lines[0].at(-1),lines[1][0]);
  assert.notEqual(lines[0][0],lines[1].at(-1));
  await panel.getByRole('button',{name:'OPE1 · 1'}).click();
  assert.match(await panel.innerText(),/On pipe -3 kN·m/);
  await p.keyboard.press('F5');
  await panel.locator('.path-review').waitFor({state:'detached'});
});

test('a prescribed 100 mm on a yielding spring axis cannot appear as zero travel', async t => {
  const p = await open(t);
  const {network} = JSON.parse(await readFile('../docs/examples/stop-reversal.json','utf8'));
  network.name = 'Prescribed stop travel';
  network.nodes[0].imposedDisplacementM = [0,0.1,0];
  network.nodes[0].support = {kind:'flexible',k_trans_kn_m:[0,1e5,0],k_rot_knm_rad:[0,0,0]};
  network.nodes[1].support = {kind:'anchor'};
  network.stressData.fixedDofs[1] = [true,false,true,true,true,true];
  network.stressData.bilinearStops[1] = [{dof:1,yieldLoad:5,secondStiffness:10}];
  // The ordinary solve now rejects the unrepresented movement during
  // import. It must leave the active, solved model intact.
  const before = await save(p);
  await load(p,'stop.json',JSON.stringify({network}));
  await p.locator('.toast.fail').filter({hasText:/OPE1 N1 Y: prescribed movements cannot be applied/}).waitFor();
  assert.deepEqual((await save(p)).network,before.network);

  // A stress-only draft retains the input for both diagnostic paths.
  await load(p,'stop-draft.json',JSON.stringify({importFormat:'stress',network}));
  await title(p,network.name);
  const draft = await save(p);
  assert.equal(draft.evaluation,undefined);
  assert.deepEqual(draft.network.nodes[0].imposedDisplacementM,[0,0.1,0]);
  assert.equal(await p.isEnabled('#btn-export-md'),false);
  const panel = p.locator('#structural-review');
  for (const [mode,label] of [['backbone','Run stress only'],['history','Run cycles']]) {
    await panel.getByLabel('Structural analysis mode').selectOption(mode);
    await panel.getByRole('button',{name:label}).click();
    await panel.getByText(/N1 Y: prescribed movements on a bilinear stop axis/).first().waitFor();
    assert.doesNotMatch(await panel.innerText(),/Below Fy|0\.000 mm → 0\.000 mm/);
  }
});

test('CAESAR XML review identifies friction omitted from a directional restraint', async t => {
  const page = await open(t);
  const source = xml([[10,20,2500,0,114.3,6.02],[20,30,2500,0,114.3,6.02]])
    .replace('</PIPINGELEMENT>', '<RESTRAINT NUM="2" NODE="20" TYPE="2" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="0.3"/></PIPINGELEMENT>');
  await load(page,'Steam-101.xml',source);
  await title(page,'Steam-101');
  await page.click('#tab-button-issues');
  await page.click('#btn-import-audit');
  assert.match(await page.locator('#ia-metrics').innerText(), /0 \/ 2\s+Recorded sections that differ/);
  const notes = page.locator('#ia-notes');
  await notes.getByRole('button',{name:/Supports/}).click();
  await notes.getByLabel('Find warning').fill('ciiFrictionLoss');
  const loss = await notes.locator('li').innerText();
  assert.match(loss,/20 Y \(0\.3\)/);
  assert.match(loss,/ciiFrictionLoss/);
  if (process.env.IMPORT_AUDIT_SHOTS) await page.locator('#import-audit').screenshot({path:process.env.IMPORT_AUDIT_SHOTS+'/xml-friction.png'});
});

test("Moving support and yielded hinge show full-load reactions and both geometries",async t=>{
 const p=await open(t);
 await p.setViewportSize({width:1490,height:1160});
 await p.setInputFiles("#file-upload","../docs/examples/moving-hinge.json");
 await title(p,"Moving hinge demo");
 await p.click("#tab-button-issues");
 await p.click("#toggle-structural-review");
 const panel=p.locator("#structural-review");
 await panel.getByLabel("Structural analysis mode").selectOption("rotation");
 await panel.getByLabel("Member divisions").selectOption("8");
 await panel.getByRole("button",{name:"Compare rotations"}).click();
 await panel.getByText(/Full mechanical load/).waitFor();
 assert.match(await panel.innerText(),/Y prescribed 500.000 mm/);
 assert.match(await panel.innerText(),/RZ .*Corotational \+K2/);
 assert.equal(await panel.locator("svg[role=img] polyline").count(),3);
 if(process.env.BENCH_SHOTS){
   await panel.getByRole("button",{name:"Expand / split"}).click();
   const chart=panel.locator("svg[role=img]");
   await chart.scrollIntoViewIfNeeded();
   const box=await chart.boundingBox();
   await p.screenshot({path:"../thoughts/benchmark/72-hinge.png", clip:{x:box.x,y:box.y,width:box.width,height:box.height}});
 }
});

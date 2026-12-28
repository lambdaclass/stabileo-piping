import {test} from "node:test";
import assert from "node:assert/strict";
import {open,save} from "./workbench.mjs";

async function start(t,command) {
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1570,height:1120});
  const before=(await save(page)).network;
  await page.locator('[data-network-command="'+command+'"]').evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  const root=page.locator("#command-result");
  const modes=root.getByLabel("Number of modes");
  const mass=root.locator(".modal-coverage");
  async function solve(){
    await root.locator("button[type=submit]").click();
    await mass.waitFor();
    return mass.innerText();
  }
  return {page,root,before,modes,mass,solve};
}

test("CIRSOC spectrum puts modal coverage ahead of the occasional check and clears stale rows",async t=>{
  const {page,root,before,modes,mass,solve}=await start(t,"solveCirsocResponseSpectrum");
  assert.equal(await modes.inputValue(),"12");
  await root.getByLabel(/Check B31.3 occasional/).check();
  const badge=root.locator(".audit-summary .verdict-badge");
  const rows=root.locator("table").first().locator("tbody tr td:last-child");
  const initial=await solve();
  assert.match(initial,/Warning · KnownIssue/);
  assert.match(initial,/12 modes.*X 71\.62%.*Target 90%.*Review required/);
  assert.equal(await root.locator("details[open]").count(),0);
  assert.equal(await badge.innerText(),"Review");
  assert.deepEqual(await rows.allTextContents(),Array(17).fill("Review"));
  const range=root.locator(".kv-item").filter({hasText:/Governing ratio/});
  assert.match(await range.innerText(),/96\.9/);
  if(process.env.MODAL_SHOTS) {
    const {x,y,width}=await root.boundingBox();
    const end=await root.locator("table").first().locator("tbody tr").nth(4).boundingBox();
    await page.screenshot({path:process.env.MODAL_SHOTS+"/spectrum.png",clip:{x,y,width,height:end.y+end.height-y}});
  }
  await modes.fill("1");
  assert.equal(await mass.count(),0);
  assert.equal(await badge.count(),0);
  assert.match(await solve(),/1 mode · X 3\.62%.*below target/);
  assert.match(await range.innerText(),/39\.5/);
  await modes.fill("12");
  await root.getByLabel("Occasional allowable factor k").fill("1");
  assert.equal(await solve(),initial);
  assert.equal(await badge.innerText(),"Fail");
  assert.ok((await rows.allTextContents()).includes("Fail"));
  assert.ok(!(await rows.allTextContents()).includes("Pass"));
  await root.getByLabel(/Check B31.3 occasional/).uncheck();
  assert.equal(await badge.count(),0);
  assert.equal(await solve(),initial);
  assert.equal(await badge.count(),0);
  assert.deepEqual((await save(page)).network,before);
});

test("ordinary response spectrum exposes the mass target with the summary closed",async t=>{
  const {modes,mass,solve,root}=await start(t,"solveResponseSpectrum");
  await modes.fill("1");
  assert.match(await solve(),/1 mode · X 3\.62%.*Review required/);
  assert.equal(await root.locator("details .modal-coverage").count(),0);
  await modes.fill("0");
  assert.equal(await mass.count(),0);
  assert.equal(await modes.evaluate(e=>e.validity.valid),false);
});

test("per-leg DLF and time history each carry their own coverage and fixed DLF clears the modal review",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({width:1560,height:1100});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","pump:4");
  await page.check("#surge-dlf-modal");
  for(const [key,v] of Object.entries({duration:.001,wr2:1,rpm:1480,reaches:4,probes:"5,7,13",points:100}))
    await page.fill("#surge-"+key,String(v));
  const result=page.locator(".surge-results");
  const mass=result.locator(".modal-coverage");
  const check=result.locator(".result-summary").filter({hasText:"B31.3 occasional"});
  const solve=()=>page.click(".surge-form button[type=submit]");
  await solve();
  assert.match(await mass.innerText(),/Warning · KnownIssue/);
  assert.match(await mass.innerText(),/DLF modal mass · 20 modes · X 75\.55%.*Modes at OPE1.*Stress at OPE1.*Review required/);
  assert.match(await check.innerText(),/Review.*Per-leg DLF/);
  if(process.env.MODAL_SHOTS) {
    await mass.evaluate(el=>el.scrollIntoView({block:"center"}));
    const {x,y,width}=await mass.boundingBox();
    const end=await check.boundingBox();
    await page.screenshot({path:process.env.MODAL_SHOTS+"/dlf.png",clip:{x,y,width,height:end.y+end.height-y}});
  }
  await page.check("#surge-history");
  await page.fill("#surge-modes","1");
  assert.equal(await mass.count(),0);
  await solve();
  assert.match(await mass.innerText(),/1 mode · X 3\.62%.*Review required/);
  assert.match(await result.locator(".surge-mass").first().innerText(),/X 3\.6%/);
  assert.match(await check.innerText(),/Review.*Per-leg DLF/);
  await page.uncheck("#surge-history");
  await page.uncheck("#surge-dlf-modal");
  assert.equal(await mass.count(),0);
  await solve();
  assert.match(await check.innerText(),/Static DLF/);
  assert.equal(await mass.count(),0);
});

test("the DLF summary identifies the junction hold separately from the modal mass warning",async t=>{
  const page=await open(t);
  page.setDefaultTimeout(25000);
  await page.setViewportSize({width:1560,height:1240});
  const {network}=await save(page);
  network.nodes.find(n=>n.id===3).position[0]+=.35;
  network.name="Pump trip with a lateral at N3";
  await page.setInputFiles("#file-upload",{name:"lateral.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.locator("#network-title").filter({hasText:network.name}).waitFor({state:"attached"});
  await page.locator("#btn-open-surge").evaluate(b=>b.click());
  await page.click('button[data-layout="table"]');
  await page.selectOption("#surge-event","pump:4");
  for(const [key,v] of Object.entries({duration:.2,wr2:1,rpm:1480,reaches:4,probes:"5,7,13",points:100}))
    await page.fill("#surge-"+key,String(v));
  const result=page.locator(".surge-results");
  const hold=result.locator(".occasional-sif");
  const status=result.locator(".result-summary").filter({hasText:"B31.3 occasional"});
  for(const computed of [false,true]){
    await page.setChecked("#surge-dlf-modal",computed);
    assert.equal(await hold.count(),0);
    await page.click(".surge-form button[type=submit]");
    assert.equal(await hold.innerText(),"Verify stress intensification factors at N3.");
    assert.equal(await status.locator(".verdict-badge").innerText(),"Unverified");
    assert.equal(await result.locator(".modal-coverage").count(),Number(computed));
  }
  if(process.env.MODAL_SHOTS) {
    await hold.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await page.screenshot({path:process.env.MODAL_SHOTS+"/occ.png"});
  }
});

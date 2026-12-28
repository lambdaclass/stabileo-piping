import test from "node:test";
import assert from "node:assert/strict";
import {open, save} from "./workbench.mjs";

const row = (page,id=3) => page.locator('#line-table tr[data-select-edge="'+id+'"]');
const end = (page,id,side) => row(page,id).locator('[data-end="'+side+'"]');
const focused = element => element.evaluate(el=>el===document.activeElement);
async function start(t, width=1460) {
  const p = await open(t);
  p.setDefaultTimeout(16000);
  await p.setViewportSize({width,height:940});
  await p.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(()=>document.querySelector('#network-title').textContent.startsWith("Cooling water"));
  await p.click("#pipe-stress");
  return p;
}

const shots = process.env.ENDPOINT_SHOTS;
async function capture(p,name,target,width,height) {
  if(!shots) return;
  await p.mouse.move(0,0);
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
  const {x,y}=await p.locator(target).boundingBox();
  await p.screenshot({path:shots+"/"+name+".png",clip:{x,y,width,height}});
  await p.screenshot({path:shots+"/"+name+"-full.png"});
}

test("Edit both ends of E3 as one batch and see the same restraint from E4", async t=>{
  const p = await start(t);
  const before = await save(p);
  await row(p).locator('.row-select').click();
  if (shots) {
    while (await p.locator("#toast-stack .toast").count())
      await p.locator("#toast-stack .toast").first().click({timeout:800});
    await p.click("#display-menu summary");
    await p.click("[data-finish=paper]");
    await p.click("#display-menu summary");
    await p.mouse.move(0,0);
    await p.waitForTimeout(500);
    await p.locator("#viewport-stage").screenshot({path:shots+"/line.png"});
    const {x,y}=await p.locator("#viewport-stage").boundingBox();
    await p.screenshot({path:shots+"/near.png",clip:{x:x+22,y:y+96,width:382,height:236}});
  }
  await capture(p,"runs","#line-table",394,181);
  await end(p,3,"to").click();
  const sheet = p.locator("#node-sheet");
  const bar = sheet.locator(".element-nodes");
  const support = sheet.getByLabel("N4 Support",{exact:true});
  assert.ok(await focused(support));
  assert.equal(await support.inputValue(),"Rest");
  assert.equal(await bar.locator("strong").innerText(),"E3");
  assert.equal(await bar.locator("[aria-pressed=true]").innerText(),"To N4");
  assert.match(await bar.locator("div").last().innerText(),/Shared with E4/);
  await capture(p,"link","#node-sheet",456,275);
  await support.fill("Guide");
  await sheet.getByLabel("N4 Gap · mm",{exact:true}).fill("6.5");
  await bar.getByRole("button",{name:"From N3"}).click();
  assert.ok(await focused(sheet.getByLabel("N3 Support",{exact:true})));
  assert.equal(await bar.locator("[aria-pressed=true]").innerText(),"From N3");
  await sheet.getByLabel("N3 Tag",{exact:true}).fill("Suction");
  await bar.getByRole("button",{name:"To N4"}).click();
  assert.equal(await support.inputValue(),"Guide");
  assert.equal(await sheet.getByLabel("N4 Gap · mm",{exact:true}).inputValue(),"6.5");
  assert.match(await sheet.locator("summary").innerText(),/2 nodes/);
  await capture(p,"preview","#node-sheet details",458,93);
  await sheet.locator("[data-action=apply]").click();
  await sheet.waitFor({state:"detached"});
  assert.ok(await focused(end(p,3,"to")));
  assert.equal(await p.inputValue("#quick-select"),"edge:3");
  const expected = structuredClone(before.network);
  expected.nodes.find(n=>n.id===3).name="Suction";
  expected.nodes.find(n=>n.id===4).support={kind:"guide",clearance_m:0.0065,friction:0.3};
  assert.deepEqual((await save(p)).network,expected);
  await end(p,4,"from").click();
  assert.equal(await support.inputValue(),"Guide");
  assert.match(await bar.locator("div").first().innerText(),/Shared with E3/);
  await p.keyboard.press("Escape");
  await sheet.waitFor({state:"detached"});
  assert.ok(await focused(end(p,4,"from")));
  await p.click('[data-workspace="model"]');
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(p)).network,before.network);
});

test("The worksheet offers a pending draft before filtering to the chosen end",async t=>{
  const p = await start(t,980);
  const before = await save(p);
  const sheet = p.locator("#node-sheet");
  await end(p,3,"from").click();
  await sheet.getByLabel("N3 Tag",{exact:true}).fill("Prior draft");
  await p.reload();
  await p.getByRole("button",{name:"Open worksheet",exact:true}).waitFor();
  await p.click("#pipe-stress");
  await end(p,4,"to").click();
  const recover = sheet.locator("[data-action=recover]");
  assert.ok(await focused(recover));
  assert.equal(await sheet.locator(".element-nodes").count(),0);
  assert.equal(await sheet.getByLabel("Filter nodes").inputValue(),"");
  await recover.click();
  assert.equal(await sheet.getByLabel("N3 Tag",{exact:true}).inputValue(),"Prior draft");
  await p.keyboard.press("Escape");
  await sheet.waitFor({state:"detached"});
  assert.ok(await focused(end(p,4,"to")));
  assert.deepEqual((await save(p)).network,before.network);
});

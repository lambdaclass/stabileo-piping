import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {open, save} from "./workbench.mjs";

async function corridor(page) {
  const data=JSON.parse(await readFile(new URL("../../docs/examples/blocked-corridor.json",import.meta.url),"utf8"));
  const net=data.network;
  net.name="Corridor 17 · Service offset";
  const points=[[2,0,3],[2,-2,3],[8,-2,3],[8,0,3]];
  net.nodes=[net.nodes[0],...points.map((position,i)=>({
    id:i+2,position,support:{kind:"free"},hydraulic:{kind:"junction",demand_m3_s:0}
  })),{...net.nodes[1],id:6}];
  net.edges=net.nodes.slice(1).map(({id})=>({...net.edges[0],id:id-1,from:id-1,to:id}));
  await page.setInputFiles("#file-upload",{
    name:"service-offset.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))
  });
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name,net.name);
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
}

test("Move previews a snapped drag of both ends, cancels, protects anchors and solves a typed offset with one Undo",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1480,height:930});
  await corridor(p);
  const before=(await save(p)).network;
  const whole=async id=>{
    await p.selectOption("#quick-select","edge:"+id);
    await p.click("#btn-move-node");
    await p.getByLabel("Whole run").check();
  };
  const submit=p.locator(".move-draft [type=submit]");
  const z=p.getByLabel("Offset Z (m)");
  await whole(1);
  assert.match(await p.innerText(".move-note"),/N1.*anchor/);
  assert.ok(await z.isDisabled());
  assert.ok(await submit.isDisabled());
  await p.keyboard.press("Escape");
  await whole(3);
  assert.ok(await submit.isDisabled());
  const handle=p.getByLabel("Drag Z");
  const box=await handle.boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await p.mouse.move(x,y);
  await p.mouse.down();
  await p.mouse.move(x,y-28,{steps:5});
  await p.mouse.up();
  const mm=Number(await z.inputValue())*1000;
  assert.ok(mm>0 && Math.abs(mm-Math.round(mm/10)*10)<1e-7);
  assert.ok(await submit.isEnabled());
  assert.match(await p.innerText(".move-note"),/connected ends of 2 adjacent runs/);
  assert.deepEqual((await save(p)).network,before);
  await p.keyboard.press("Escape");
  await whole(3);
  assert.equal(await z.inputValue(),"0");
  const dy=p.getByLabel("Offset Y (m)");
  await dy.fill("2");
  assert.match(await p.innerText(".move-note"),/coincide/);
  assert.ok(await submit.isDisabled());
  await dy.fill("-0.5");
  await z.fill("0.75");
  assert.ok(await submit.isEnabled());
  assert.deepEqual(await p.locator(".move-connections div").allTextContents(),[
    "E2 · 2.000 → 2.610 m","E4 · 2.000 → 2.610 m"
  ]);
  const overlay=p.locator(".move-overlay svg");
  assert.equal(await overlay.locator("[data-edge][stroke-dasharray]").count(),2);
  assert.ok(await overlay.locator('[data-edge="3"]').evaluate(l=>l.getTotalLength()>0));
  if (process.env.STUDY_SHOTS) {
    await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await p.screenshot({path:join(process.env.STUDY_SHOTS,"direct-move-run.png")});
  }
  await submit.click();
  await p.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const after=await save(p);
  assert.ok(after.evaluation);
  const expected=structuredClone(before);
  for (const n of expected.nodes) if ([3,4].includes(n.id)) {
    n.position[1]-=.5;
    n.position[2]+=.75;
  }
  assert.deepEqual(after.network,expected);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(p)).network,before);
});

test("Move group previews obstacle conflicts, invalidates consent and commits all connected runs once",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1500,height:970});
  await corridor(p);
  const before=(await save(p)).network;
  const pick=id=>p.locator('#project-tree button[data-edge="'+id+'"]').click({modifiers:["ControlOrMeta"]});
  for (const id of [2,3,4]) await pick(id);
  await p.click("#run-move");
  const panel=p.locator(".move-draft");
  assert.match(await panel.innerText(),/Move group · 3 pipes/);
  assert.ok(await panel.locator(".move-whole").isHidden());
  await pick(1);
  assert.ok(await panel.isHidden());
  await p.click("#btn-move-node");
  assert.match(await panel.innerText(),/N1.*anchor/);
  assert.ok(await p.getByLabel("Offset Y (m)").isDisabled());
  await pick(1);
  await p.click("#run-move");
  const dy=p.getByLabel("Offset Y (m)"),dz=p.getByLabel("Offset Z (m)");
  const consent=panel.locator(".move-consent input"),submit=panel.locator("[type=submit]");
  const draft=p.locator(".move-overlay svg");
  const shot=async name=>{
    if (!process.env.STUDY_SHOTS) return;
    await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await p.screenshot({path:join(process.env.STUDY_SHOTS,name+".png")});
  };
  await dy.fill("1");
  assert.match(await panel.locator(".move-clearance").innerText(),/E3 near obstacle Vessel bay/i);
  assert.equal(await draft.locator('[data-edge="3"]').getAttribute("stroke"),"#ff7468");
  assert.ok(await submit.isDisabled());
  await shot("move-group-clash");
  await consent.check();
  assert.ok(await submit.isEnabled());
  await dy.fill("-0.5");
  assert.ok(!await consent.isChecked());
  await dz.fill("0.75");
  assert.ok(await submit.isDisabled());
  assert.equal(await draft.locator("[data-edge]:not([stroke-dasharray])").count(),3);
  assert.match(await panel.locator(".move-clearance").innerText(),/No clash found/);
  assert.equal(await draft.locator('[data-edge="3"]').getAttribute("stroke"),"#69f1fd");
  assert.deepEqual(await panel.locator(".move-connections div").allTextContents(),[
    "E1 · 2.000 → 2.194 m","E5 · 2.000 → 2.194 m"
  ]);
  await consent.check();
  await shot("move-group");
  await submit.click();
  await p.waitForSelector('#btn-undo:enabled[title^="Undo:"]');
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const expected=structuredClone(before);
  for (const n of expected.nodes) if (n.id>=2 && n.id<=5) {
    n.position[1]-=.5;
    n.position[2]+=.75;
  }
  assert.deepEqual((await save(p)).network,expected);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(p)).network,before);
});

test("Move rechecks placed rack profiles and resets consent on file, placement and visibility changes", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1500,height:1020});
  await corridor(p);
  const before=(await save(p)).network;
  for (const id of [2,3,4]) await p.locator('#project-tree button[data-edge="'+id+'"]').click({modifiers:["ControlOrMeta"]});
  await p.click("#run-move");
  await p.getByLabel("Offset Z (m)").fill("-0.24");
  const clearance=p.locator(".move-clearance");
  const accept=p.locator(".move-consent input");
  const submit=p.locator(".move-draft [type=submit]");
  const checkReset=async()=>{
    assert.ok(!await accept.isChecked());
    assert.ok(await submit.isDisabled());
  };
  assert.match(await clearance.innerText(),/Rack excluded/);
  await accept.check();
  assert.ok(await submit.isEnabled());
  await p.click("#structure-panel > summary");
  await p.setInputFiles("#structure-file","../docs/examples/corridor-rack.txt");
  await clearance.filter({hasText:"corridor-rack.txt"}).waitFor();
  await checkReset();
  assert.match(await clearance.innerText(),/E3 near Rack M7/);
  assert.match(await clearance.innerText(),/E3 near Rack M8/);
  assert.equal(await p.locator('.move-overlay [data-edge="3"]').getAttribute("stroke"),"#ff7468");
  if(process.env.STUDY_SHOTS) {
    await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await p.screenshot({path:join(process.env.STUDY_SHOTS,"move-group-steel.png")});
  }
  await accept.check();
  const search=p.locator(".move-search");
  await search.getByRole("button",{name:"Find clear position"}).click();
  await search.getByText("First clear sample · +Z 150 mm").waitFor();
  assert.match(await clearance.innerText(),/No clash found/);
  assert.equal(await p.getByLabel("Offset Z (m)").inputValue(),"-0.09");
  await checkReset();
  if(process.env.STUDY_SHOTS) await p.screenshot({path:join(process.env.STUDY_SHOTS,"move-clear-steel.png")});
  await search.getByRole("button",{name:"Restore previous draft"}).click();
  assert.match(await clearance.innerText(),/near Rack M7/);
  await accept.check();
  await p.uncheck("#structure-visible");
  await checkReset();
  assert.match(await clearance.innerText(),/Rack excluded/);
  assert.doesNotMatch(await clearance.innerText(),/near Rack/);
  await accept.check();
  await p.check("#structure-visible");
  await checkReset();
  assert.match(await clearance.innerText(),/near Rack M7/);
  await accept.check();
  await p.click("#structure-offsets summary");
  await p.fill("#ref-z","2");
  await checkReset();
  assert.match(await clearance.innerText(),/No clash found/);
  assert.match(await clearance.innerText(),/8 rack profile boxes/);
  await p.fill("#ref-z","0");
  assert.match(await clearance.innerText(),/near Rack M8/);
  await accept.check();
  await p.click("#structure-clear");
  await checkReset();
  assert.match(await clearance.innerText(),/Rack excluded/);
  await p.keyboard.press("Escape");
  assert.deepEqual((await save(p)).network,before);
});

test("Clearance search previews the first free group position, cancels stale searches and restores the previous draft",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1500,height:970});
  await corridor(p);
  const before=(await save(p)).network;
  for (const id of [2,3,4]) await p.locator('#project-tree button[data-edge="'+id+'"]').click({modifiers:["ControlOrMeta"]});
  await p.click("#run-move");
  const panel=p.locator(".move-draft"),dy=p.getByLabel("Offset Y (m)");
  const search=panel.locator(".move-search"),find=search.getByRole("button",{name:"Find clear position"});
  const consent=panel.locator(".move-consent input"),submit=panel.locator("[type=submit]");
  await dy.fill("1");
  await consent.check();
  await search.getByLabel("Search direction").selectOption("-Y");
  const travel=search.getByLabel("Max (mm)");
  await travel.fill("340");
  await find.click();
  await search.getByText(/No clear sample among 6/).waitFor();
  assert.equal(await dy.inputValue(),"1");
  assert.ok(await submit.isDisabled());
  await travel.fill("2000");
  // Both events occur in the same frame, even on a fast machine.
  await find.evaluate(button=>{button.click();button.click();});
  assert.match(await search.innerText(),/Stopped/);
  await find.evaluate(button=>{
    button.click();
    const y=document.querySelector('[aria-label="Offset Y (m)"]');
    y.value="1.1";
    y.dispatchEvent(new Event("input",{bubbles:true}));
  });
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await dy.inputValue(),"1.1");
  assert.ok(await find.isVisible());
  await dy.fill("1");
  await consent.check();
  await find.click();
  await search.getByText("First clear sample · −Y 350 mm").waitFor();
  assert.equal(await dy.inputValue(),"0.65");
  assert.match(await panel.locator(".move-clearance").innerText(),/No clash found/);
  assert.ok(!await consent.isChecked());
  assert.ok(await submit.isDisabled());
  assert.equal(await p.locator('.move-overlay [data-edge="3"]').getAttribute("stroke"),"#69f1fd");
  if(process.env.STUDY_SHOTS) {
    await p.locator("#toast-stack .toast").first().waitFor({state:"hidden"});
    await p.screenshot({path:join(process.env.STUDY_SHOTS,"move-clear.png")});
  }
  await search.getByRole("button",{name:"Restore previous draft"}).click();
  assert.equal(await dy.inputValue(),"1");
  assert.match(await panel.locator(".move-clearance").innerText(),/Vessel bay/);
  await find.click();
  await search.getByText("First clear sample · −Y 350 mm").waitFor();
  await p.keyboard.press("Escape");
  assert.deepEqual((await save(p)).network,before);
});

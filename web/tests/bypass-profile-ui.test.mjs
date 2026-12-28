import {test} from "node:test";
import assert from "node:assert/strict";
import {open,save,download} from "./workbench.mjs";
import {readFileSync} from "node:fs";
import {join} from "node:path";

test("compare profile changes on fresh pipe layouts without applying the second frame", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(30000);
  await p.setViewportSize({width:1560,height:1200});
  const example=name=>"../docs/examples/"+name;
  await p.setInputFiles("#file-upload",example("blocked-corridor.json"));
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent==="Corridor 17");
  await p.setInputFiles("#structure-file",example("corridor-rack.txt"));
  await p.waitForFunction(()=>document.querySelector("#structure-count").textContent==="8");
  const original=(await save(p)).network;
  await p.locator('#project-tree [data-edge="1"]').click();
  await p.click("#btn-ed-bypass");
  const box=p.locator("#bypass"), panel=box.locator("#bp-profiles");
  const input=panel.locator("input"), output=panel.locator("[data-out]");
  const txt=example("corridor-rack-h180.txt"), json=example("corridor-study-h180.json");
  await box.locator('#bp-walls [value="10S"]').check();
  await box.locator('#bp-walls [value="80"]').check();
  await box.locator("#bp-file").setInputFiles(example("corridor-study.json"));
  await p.waitForFunction(()=>document.querySelector("#bp-load").textContent==="corridor-study.json");
  const baseline=async()=>{
    await box.locator("button[type=submit]").click();
    await p.waitForSelector("#bp-save:enabled");
    assert.ok(await panel.isVisible());
  };
  const read=async(files=[txt,json])=>{
    await input.setInputFiles(files);
    await p.waitForFunction(()=>!document.querySelector("#bp-profiles [data-out]").hidden ||
      /error|failed/i.test(document.querySelector("#bp-profiles [aria-live]").textContent));
    assert.ok(await output.isVisible(),await panel.innerText());
    assert.ok(await box.locator("#bp-apply").isHidden());
    assert.ok(await box.locator("#bp-save").isHidden());
    return JSON.parse(await download(p,()=>output.click()));
  };
  const shot=async name=>{
    if (process.env.PROFILE_SHOTS) {
      await p.mouse.move(1,1);
      await box.screenshot({path:join(process.env.PROFILE_SHOTS,name+".png")});
    }
  };
  await baseline();
  const report=await read();
  assert.equal(report.designVerdict,null);
  assert.notEqual(report.a.rackSha256,report.b.rackSha256);
  assert.deepEqual(report.changes.map(c=>[c.member,c.elements]),[[7,[7,9]],[8,[8,10]]]);
  const matched=report.pairs.filter(pair=>pair.a!==undefined && pair.b!==undefined);
  const two=matched.filter(pair=>{
    const r=report.a.rows[pair.a];
    return r.direction==="-Y" && r.rests===2;
  });
  assert.equal(two.length,3);
  const ratios=[];
  for (const {a,b} of two) {
    const x=report.a.rows[a], y=report.b.rows[b];
    assert.equal(x.result.networkSha256,y.result.networkSha256);
    assert.deepEqual(x.sites.map(s=>Math.round(s.gapM*1e5)),[14585,14585]);
    assert.deepEqual(y.sites.map(s=>Math.round(s.gapM*1e5)),[17585,17585]);
    assert.notEqual(x.rackCheck.reviews[0].studyFingerprint,y.rackCheck.reviews[0].studyFingerprint);
    ratios.push([x.rackCheck.critical.ratio,y.rackCheck.critical.ratio].map(v=>Math.round(v*1e5)));
  }
  assert.deepEqual(ratios.sort((a,b)=>a[0]-b[0]),[[62945,63023],[87309,87415],[112951,113086]]);
  assert.match(await panel.innerText(),/145\.85/);
  assert.match(await panel.innerText(),/175\.85/);
  const filter=panel.getByLabel("Layouts to show");
  await filter.selectOption({label:"Pipe pass"});
  assert.equal(await panel.locator("tbody tr:visible").count(),3);
  assert.equal(report.frameLoadsChanged,false);
  assert.equal(report.limitRecordsChanged,false);
  await shot("both");
  // File B can carry independent weight and different limits on the changed members.
  const changed=JSON.parse(readFileSync(json,"utf8"));
  changed.frame.loads.push({type:"nodal",data:{nodeId:9,fx:0,fy:0,fz:-2,mx:0,my:0,mz:0}});
  const [group]=changed.memberScreen.limits, ids=[7,8,9,10];
  changed.memberScreen.limits=[{...group,members:ids,shearZKn:1.7},{...group,members:group.members.filter(id=>!ids.includes(id))}];
  const alternate=await read([
    {name:"B.txt",mimeType:"text/plain",buffer:readFileSync(txt)},
    {name:"B.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(changed))}
  ]);
  assert.equal(alternate.frameLoadsChanged,true);
  assert.equal(alternate.limitRecordsChanged,true);
  assert.match(await panel.innerText(),/frame loads and member limit records/);
  const sch40=alternate.b.rows.find(r=>r.direction==="-Y" && r.rests===2 && !r.schedule);
  assert.equal(sch40.rackCheck.status,"above");
  assert.equal(Math.round(100000*sch40.rackCheck.critical.ratio),192528);
  await filter.selectOption({label:"Pipe pass"});
  await shot("loads");
  await input.setInputFiles([txt,example("corridor-study.json")]);
  await p.waitForFunction(()=>document.querySelector("#bp-profiles [aria-live]").textContent.includes("Error"));
  assert.ok(await output.isHidden());
  assert.equal(await panel.locator("table").count(),0);
  await panel.locator("[data-back]").click();
  assert.ok(await box.locator("#bp-save").isEnabled());
  await box.locator(".bp-rack input").fill("160");
  assert.ok(await panel.isHidden());
  await baseline();
  const tight=await read();
  assert.ok(tight.a.rows.some(row=>row.rests===2));
  assert.ok(!tight.b.rows.some(row=>row.rests===2));
  assert.ok(tight.pairs.some(({a,b})=>a!==undefined && b===undefined && tight.a.rows[a].rests===2));
  await filter.selectOption({label:"Only A or B"});
  const only=tight.pairs.filter(pair=>pair.a===undefined || pair.b===undefined);
  assert.equal(await panel.locator("tbody tr:visible").count(),only.length);
  await shot("gap");
  await input.setInputFiles([json,txt]);
  await panel.locator("[data-back]").click();
  assert.ok(await output.isHidden());
  assert.ok(await box.locator("#bp-save").isVisible());
  await box.locator("#bp-cancel").click();
  assert.deepEqual((await save(p)).network,original);
});

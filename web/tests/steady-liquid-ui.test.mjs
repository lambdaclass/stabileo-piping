import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { open, save, download } from "./workbench.mjs";

async function shot(p,name) {
  if (!process.env.STEADY_SHOTS) return;
  await p.locator("#toast-stack .toast-title").evaluateAll(items=>items.forEach(b=>b.click()));
  await p.mouse.move(2,2);
  await p.waitForTimeout(450);
  await p.screenshot({path:join(process.env.STEADY_SHOTS,name+".png")});
}
async function load(p,doc) {
  await p.setInputFiles("#file-upload",{name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(doc))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,doc.network.name);
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  await p.locator("#btn-show-hydraulics").evaluate(b=>b.click());
}
test("operating and local fluid states, isolation pressure and developed head reach the tables, project and download",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1540,height:990});
  const doc=JSON.parse(readFileSync("../docs/examples/cooling-water-straight.json","utf8"));
  const net=doc.network;
  net.name="Cooling water · P-101 · Liquid state test";
  net.conditions[0].temperatureC=120;
  const valve=net.edges.find(e=>e.id===2);
  valve.name="V-102";
  valve.kind={kind:"valve",dn:150,schedule:"40",minor_loss_k:50,open:true};
  valve.hydraulicData={temperatureC:70};
  net.edges.find(e=>e.id===7).hydraulicData={temperatureC:70};
  await load(p,doc);
  const row=p.locator('#hydraulics-edges-table [data-select-edge="2"]');
  const pump=p.locator('#hydraulics-pumps-table [data-select-edge="7"]');
  await p.click('[data-htab="edges"]');
  assert.match(await p.innerText("#hydraulic-basis"),/120\.00 °C.*943\.207 kg\/m³.*2 local/);
  assert.equal(await row.locator(".liquid-override").innerText(),"977.911");
  assert.match(await row.locator(".liquid-override").getAttribute("title"),/70\.00 °C/);
  assert.equal(await row.locator("td").last().innerText(),"28.1");
  await row.locator("td").last().scrollIntoViewIfNeeded();
  await row.click();
  await p.waitForFunction(()=>document.querySelector("#quick-select").value==="edge:2");
  await shot(p,"01-valve");
  await p.click('[data-htab="pumps"]');
  assert.equal(await pump.locator("td").nth(2).innerText(),"28.00");
  await pump.click();
  await p.waitForFunction(()=>document.querySelector("#quick-select").value==="edge:7");
  await shot(p,"02-pump");
  const md=await download(p,()=>p.locator("#btn-export-md").evaluate(b=>b.click()));
  assert.match(md,/\| Process Fluid \| .*120\.00 °C.*943\.207 kg\/m³/);
  assert.match(md,/\| 2 \| V-102 \| Isolation .*\| 28\.1 \|/);
  assert.match(md,/\| 7 \| P-101 \| 0.0200 \| 28\.00 \|/);
  const project=await save(p);
  const h=project.evaluation.hydraulics;
  assert.equal(h.referenceFluid.temperatureC,120);
  assert.ok(Math.abs(h.edges.find(e=>e.edgeId===2).isolationDpPa-28127.72574)<.01);
  assert.ok(Math.abs(h.edges.find(e=>e.edgeId===7).parabolicPump.headM-28)<1e-7);
  project.network.name+=" · Reopened";
  await load(p,project);
  await p.click('[data-htab="pumps"]');
  assert.equal(await pump.locator("td").nth(2).innerText(),"28.00");
  await p.click('[data-htab="edges"]');
  assert.equal(await row.locator("td").last().innerText(),"28.1");
  assert.deepEqual((await save(p)).evaluation.hydraulics,h);
});

test("the rising pipe distinguishes signed local loss from reference head and leaves missing preview readings blank", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1600,height:1040});
  const {network} = JSON.parse(readFileSync("../docs/examples/cooling-water-straight.json", "utf8"));
  network.name = "Cooling water · Pipe losses · Local liquid";
  const pipe = network.edges.find(e=>e.id===2);
  pipe.hydraulicData.temperatureC = 120;
  await load(p, {network});
  const row = p.locator('#hydraulics-edges-table [data-select-edge="2"]');
  const context = p.locator("#review-context");
  await p.click('[data-htab="edges"]');
  await row.click();
  assert.equal(await row.locator("[data-minor-loss]").innerText(), "0.014");
  assert.equal(await row.locator("[data-pipe-loss]").innerText(), "0.035");
  assert.equal(await row.locator("[data-reference-drop]").innerText(), "-0.150");
  assert.equal(await p.locator('#hydraulics-edges-table [data-select-edge="7"] [data-pipe-loss]').innerText(), "—");
  assert.match(await context.innerText(), /ΔH ref\s*-0.150 m[\s\S]*Pipe loss\s*0.035 m/);
  await shot(p, "06-pipe");
  const { evaluation } = await save(p);
  const link = evaluation.hydraulics.edges.find(e=>e.edgeId===2);
  delete link.headLossM;
  delete link.minorLossHeadM;
  network.name = "Legacy results · missing pipe readings";
  await p.route("**/*.wasm", r => r.abort());
  await p.reload();
  await p.getByText("Static preview", {exact:true}).first().waitFor({state:"attached"});
  await p.setInputFiles("#file-upload", {name:"legacy.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network, evaluation}))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await p.locator("#btn-show-hydraulics").evaluate(b=>b.click());
  await p.click('[data-htab="edges"]');
  await row.click();
  for (const key of ["minor-loss", "pipe-loss", "reference-drop"])
    assert.equal(await row.locator("[data-"+key+"]").innerText(), "—");
  assert.match(await context.innerText(), /ΔH ref\s*—[\s\S]*Pipe loss\s*—/);
});

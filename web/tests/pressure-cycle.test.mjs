import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";

test("pressure reversal keeps both legs and exports each contact without changing the design result", async t => {
  const p = await open(t);
  const path = "../docs/examples/pressure-contact.json";
  const req = JSON.parse(await readFile(path, "utf8"));
  await p.setInputFiles("#file-upload", path);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, req.network.name);
  const before = await save(p);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  const destination = panel.getByLabel("Pressure destination");
  assert.equal(await destination.inputValue(), "HIGH");
  const run = panel.getByRole("button", { name:"Run pressure cycle" });
  await run.click();
  const step = panel.getByLabel("Pressure cycle step");
  await step.waitFor();
  assert.equal(await step.inputValue(), "8");
  assert.equal(await panel.locator("polyline").count(), 2);
  assert.match(await panel.innerText(), /No design verdict/);
  const values = panel.locator(".pressure-values");
  const shear = async () => Number((await values.locator("div").nth(4).innerText()).split("\n").at(-1).split(" ")[0]);
  const atHigh = await shear();
  await panel.getByRole("button", { name:"Return", exact:true }).click();
  assert.equal(await step.inputValue(), "16");
  assert.ok(atHigh * await shear() < 0);
  await panel.getByRole("button", {name:"Next cycle"}).click();
  assert.equal(await step.inputValue(), "32");
  const csv = await download(p, () => panel.getByText("Export pressure CSV").click());
  assert.equal(csv.split("\r\n").length, 34);
  assert.match(csv, /friction_on_pipe_x_kN/);
  const json = JSON.parse(await download(p, () => panel.getByText("Export JSON", {exact:true}).click()));
  assert.equal(json.steps.length, 33);
  assert.equal(json.passed, undefined);
  assert.deepEqual(await save(p), before);
  await destination.selectOption("LIFT");
  assert.equal(await step.count(), 0);
  await run.click();
  await panel.getByText(/matching loads/).waitFor();
  assert.equal(await panel.locator("svg").count(), 0);
  await panel.getByLabel("Review condition").selectOption("HIGH");
  assert.equal(await destination.inputValue(), "LOW");
});

test("two interacting seats compare return motion per cycle and classify grid sensitivity separately", async t => {
  const p = await open(t);
  const path = "../docs/examples/pressure-rests.json";
  const req = JSON.parse(await readFile(path, "utf8"));
  await p.setInputFiles("#file-upload", path);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, req.network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByLabel("Review condition").selectOption("COLD_LOW");
  await panel.getByLabel("Pressure destination").selectOption("COLD_HIGH");
  await panel.getByLabel("Steps per leg").selectOption("16");
  const run = panel.getByRole("button", { name:"Run pressure cycle" });
  await run.click();
  const face = panel.getByLabel("Pressure contact");
  await face.waitFor();
  await face.selectOption({label:await face.locator("option").filter({hasText:"N4 "}).innerText()});
  await panel.getByLabel("Friction component").selectOption("0");
  const summary = panel.locator(".pressure-summary");
  const residuals = await summary.locator("tbody td:nth-child(2)").allTextContents();
  assert.deepEqual(residuals, ["-0.1334","-0.072745"]);
  assert.match(await summary.innerText(), /8 vs 16 steps.*33 shared samples/);
  assert.match(await summary.innerText(), /1 different contact state /);
  assert.match(await summary.innerText(), /0.011239 kN/);
  await summary.getByLabel("Go to return of cycle 2").click();
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"64");
  await face.selectOption("0");
  await summary.getByRole("button",{name:/First difference · N4 · Step 10 · stick → slide/}).click();
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"10");
  assert.match(await face.locator("option:checked").innerText(),/N4 /);
  assert.match(await panel.locator(".pressure-values").innerText(),/5.0375 MPa/);
  await panel.getByLabel("Steps per leg").selectOption("2");
  assert.equal(await summary.count(),0);
  await run.click();
  await summary.getByText(/Step comparison unavailable/).waitFor();
  assert.equal(await summary.locator(".pressure-deltas").count(),0);
});

async function riserReview(t) {
  const p = await open(t);
  const path = "../docs/examples/pressure-3d.json";
  const {network} = JSON.parse(await readFile(path,"utf8"));
  await p.setInputFiles("#file-upload",path);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name,network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByLabel("Review condition").selectOption("LOW");
  await panel.getByLabel("Pressure destination").selectOption("HIGH");
  await panel.getByLabel("Steps per leg").selectOption("16");
  await panel.getByRole("button",{name:"Run pressure cycle"}).click();
  const face = panel.getByLabel("Pressure contact");
  await face.selectOption({label:await face.locator("option").filter({hasText:"N5 "}).innerText()});
  await panel.getByLabel("Friction component").selectOption("1");
  return {p,panel};
}

test("the 3D riser loses all seat force when open and reverses shear on return", async t => {
  const {panel} = await riserReview(t);
  const read = async i => {
    await panel.getByLabel("Pressure cycle step").evaluate((el,i) => {
      el.value = String(i);
      el.dispatchEvent(new Event("input",{bubbles:true}));
    },i);
    return (await panel.locator(".pressure-values").innerText()).replace(/\s+/g," ");
  };
  assert.match(await read(8), /4.05 MPa Contact slide .*Friction Y -0.0024178 kN/);
  assert.match(await read(16), /8 MPa Contact open Normal 0 kN Opening 0.055797 mm Friction Y 0 kN/);
  assert.match(await read(24), /4.05 MPa Contact slide .*Friction Y 0.0067038 kN/);
  const summary = await panel.locator(".pressure-summary").innerText();
  assert.match(summary,/0 different contact states/);
  assert.match(summary,/0.025528 kN/);
});

test("a pipe range selects both governing frames and shares one pressure history with the 3D viewer", async t => {
  const {p,panel} = await riserReview(t);
  const pipe = panel.getByLabel("Pressure stress pipe");
  assert.equal(await pipe.inputValue(), "1");
  assert.match(await panel.locator(".cycle-pair strong").innerText(), /84\.557 MPa/);
  const initial=panel.locator(".cycle-initial");
  assert.equal(await initial.isVisible(),true);
  assert.match(await initial.innerText(),/Includes step 0/);
  await pipe.selectOption("3");
  assert.equal(await initial.isVisible(),false);
  const pair = panel.locator(".cycle-pair button");
  assert.deepEqual(await pair.allTextContents(), ["Step 16", "Step 64"]);
  assert.match(await panel.locator(".cycle-stress small").innerText(), /Element 3 · end · inner wall · 180° · Radial XYZ \[0, 1, 0\]/);
  const csv = async kind => (await download(p, () => panel.getByText("Export "+kind+" CSV").click())).split("\r\n");
  const ranges = await csv("ranges");
  assert.equal(ranges.length, 5);
  assert.match(ranges[0], /same_point_range_MPa,involves_initial_state,radial_x,radial_y,radial_z,from_condition,to_condition,scope/);
  const row = ranges.find(r=>r.startsWith("3,")).split(",");
  assert.deepEqual(row.slice(0,4),["3","3","end","inner"]);
  assert.ok(Math.abs(Number(row[4])-180)<1e-8);
  assert.deepEqual(row.slice(5,9),["16","64","8000000","100000"]);
  assert.ok(Math.abs(Number(row[9])-84.554736)<1e-6);
  assert.equal(ranges.find(r=>r.startsWith("1,")).split(",")[10],"true");
  assert.equal(row[10],"false");
  row.slice(11,14).forEach((v,i)=>assert.ok(Math.abs(Number(v)-[0,1,0][i])<1e-12));
  assert.deepEqual(row.slice(14,16),['"LOW"','"HIGH"']);
  assert.match(row[16], /Nominal diagnostic only/);
  const peaks=await csv("stresses");
  assert.equal(peaks.length,65*4+1);
  assert.match(peaks[0],/peak_von_mises_MPa,radial_x,radial_y,radial_z/);
  assert.ok(Math.abs(Math.hypot(...peaks[1].split(",").slice(8,11).map(Number))-1)<1e-12);
  assert.equal((await csv("motions")).length, 65*5+1);
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  const bar = p.getByRole("group",{name:"Pressure cycle playback"});
  const slider = bar.getByLabel("Playback pressure step");
  const step = panel.getByLabel("Pressure cycle step");
  assert.equal(await bar.locator(".cycle-track span").count(),65);
  await pair.last().click();
  assert.equal(await slider.inputValue(),"64");
  await bar.getByText("Play",{exact:true}).click();
  await p.waitForFunction(()=>Number(document.querySelector(".cycle-track input").value)>0);
  await pair.first().click();
  assert.equal(await bar.locator(".cycle-play").textContent(),"Play");
  assert.equal(await slider.inputValue(),"16");
  assert.equal(await step.inputValue(),"16");
  assert.match(await slider.getAttribute("aria-valuetext"), /8 MPa · 16\/64 · open/);
  assert.match(await p.locator(".cycle-max").innerText(), /E1 .*85\.69 MPa/);
  assert.match(await p.locator(".cycle-travel").innerText(), /N5 .*mm/);
  await bar.getByLabel("Pressure motion scale").selectOption("1");
  await p.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype, fill = proto.fillText;
    window.pressureLabels = [];
    proto.fillText = function(text,...args) {
      window.pressureLabels.push(text);
      return fill.call(this,text,...args);
    };
  });
  const [png] = await Promise.all([p.waitForEvent("download"),p.locator("#btn-export-png").evaluate(b=>b.click())]);
  assert.match(png.suggestedFilename(), /\.png$/);
  const labels = await p.evaluate(()=>window.pressureLabels.join(" "));
  assert.match(labels,/Nominal von Mises · Step 16 · 8 MPa · Motion ×1/);
  assert.match(labels,/Pressure cycle · Diagnostic only/);
  await bar.getByLabel("Pressure motion scale").selectOption("0");
  await p.evaluate(()=>window.pressureLabels=[]);
  await Promise.all([p.waitForEvent("download"),p.locator("#btn-export-png").evaluate(b=>b.click())]);
  assert.match(await p.evaluate(()=>window.pressureLabels.join(" ")), /Motion Off/);
  await bar.getByText("Next change").click();
  assert.equal(await step.inputValue(),await slider.inputValue());
  assert.match(await slider.getAttribute("aria-valuetext"),/slide|stick/);
  await panel.getByLabel("Steps per leg").selectOption("8");
  assert.equal(await p.locator(".cycle-labels,.cycle-key,.cycle-bar,.cycle-stress").count(),0);
});

test("a rigid-only line retains pressure playback without a stress scale or artificial zero stress", async t => {
  const p = await open(t);
  const request = JSON.parse(await readFile("../docs/examples/pressure-contact.json","utf8"));
  request.network.stressData.sections = {
    1:{odM:0.1683,wallM:0.00711,fluidDensityKgM3:998.2,rigidMassKg:100},
  };
  await p.setInputFiles("#file-upload", {name:"rigid.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(request))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,request.network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByRole("button",{name:"Run pressure cycle"}).click();
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  assert.match(await panel.locator(".cycle-stress").innerText(), /Nominal stresses unavailable/);
  assert.equal(await p.locator(".cycle-key section").isVisible(), false);
  assert.equal(await p.locator(".cycle-max").textContent(), "");
  assert.equal(await panel.getByText(/Export (ranges|stresses) CSV/).count(),0);
  assert.equal(await panel.getByText("Export motions CSV").count(),1);
  await p.getByLabel("Close pressure playback").click();
  assert.equal(await p.locator(".cycle-labels,.cycle-key,.cycle-bar").count(),0);
  assert.equal(await panel.getByRole("button",{name:"View cycle in 3D"}).getAttribute("aria-pressed"),"false");
});

test("a restrained line shows sub-micrometre bearing motion at true scale",async t=>{
  const p=await open(t);
  const request=JSON.parse(await readFile("../docs/examples/pressure-contact.json","utf8"));
  const net=request.network;
  net.nodes[1].position=[2.5,0,0];
  net.nodes.push({...net.nodes[0],id:3,name:"End",position:[5,0,0],hydraulic:{kind:"junction",demand_m3_s:0.001}});
  net.edges.push({...net.edges[0],id:2,from:2,to:3});
  net.stressData.corrosionAllowanceM=0.003;
  await p.setInputFiles("#file-upload",{name:"rigid-support.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(request))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,net.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel=p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByRole("button",{name:"Run pressure cycle"}).click();
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  assert.match(await panel.innerText(),/corrosion allowance/);
  assert.equal(await p.getByLabel("Pressure motion scale").inputValue(),"1");
  assert.match(await p.locator(".cycle-travel").innerText(),/0\.00025/);
});

test("a catalogue reducer omitted from the 3D trace remains available in the pressure panel", async t=>{
  const p=await open(t);
  const request=JSON.parse(await readFile("../docs/examples/pressure-contact.json","utf8"));
  const net=request.network;
  for (const [id,x] of [[3,2],[4,2.3]]) {
    net.nodes.push({id,name:"Face "+id,position:[x,0,0],support:{kind:"free"},hydraulic:{kind:"junction",demand_m3_s:0}});
  }
  const edge=net.edges[0];
  edge.to=3;
  net.edges.push({...edge,id:2,from:3,to:4},{...edge,id:3,from:4,to:2,kind:{...edge.kind,dn:100}});
  await p.setInputFiles("#file-upload",{name:"line.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(request))});
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,net.name);
  const catalog={spec:"DEMO",source:"Test fixture",revision:"A",reducers:[
    {edge:2,family:"concentric",inletOdM:0.1683,outletOdM:0.1143,axis:[1,0,0]},
  ]};
  await p.setInputFiles("#catalog-file",{name:"fixture.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(catalog))});
  await p.waitForFunction(()=>document.querySelector("#catalog-status").textContent.includes("1 reducers"),null,{timeout:5000});
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel=p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("pressure");
  await panel.getByRole("button",{name:"Run pressure cycle"}).click();
  await panel.getByRole("button",{name:"View cycle in 3D"}).click();
  assert.match(await p.locator(".cycle-omitted").innerText(),/No 3D trace for E2/);
  await panel.getByLabel("Pressure stress pipe").selectOption("2");
  assert.match(await panel.locator(".cycle-pair strong").innerText(),/MPa/);
});

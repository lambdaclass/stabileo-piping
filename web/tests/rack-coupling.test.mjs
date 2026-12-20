import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";

const example = "../docs/examples/rack-coupling.json";

test("rack review uses the active pipe, exports both cases and drops stale results", async t => {
  const p = await open(t);
  const request = JSON.parse(await readFile(example, "utf8"));
  await p.setInputFiles("#file-upload", example);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, request.network.name);
  const before = await save(p);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  const mode = panel.getByLabel("Structural analysis mode");
  await mode.selectOption("rack");
  assert.equal(await panel.getByLabel("Frictionless").isHidden(), true);
  const file = panel.getByLabel("Rack study JSON");
  const run = panel.getByRole("button", {name:"Solve rack"});
  const exportButton = panel.getByRole("button", {name:"Export rack results"});
  await run.click();
  assert.match(await panel.innerText(), /Choose a rack study/);
  // A second model inside the selected study must not replace the open network.
  const choose = input => file.setInputFiles({name:"frame.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(input))});
  await choose({...request, network:{}, conditionId:"OTHER"});
  await run.click();
  await p.waitForFunction(() => document.querySelector("#structural-review .review-controls button").textContent !== "Cancel");
  assert.match(await panel.innerText(), /Rack equilibrium · HOT/);
  assert.equal(await panel.locator("tbody tr").count(), 6);
  assert.match(await panel.locator('tr[data-contact="lifted"]').innerText(), /2\.408/);
  const report = JSON.parse(await download(p, () => exportButton.click()));
  assert.deepEqual(report.rackNodes, [3,4,5]);
  assert.equal(report.stiffness.length, 324);
  assert.equal(report.cases[0].connections[2].state, "seated");
  assert.equal(report.cases[1].connections[2].state, "lifted");
  assert.equal(report.passed, undefined);
  assert.ok(report.cases[1].maxForceResidualKn < 1e-6);
  await choose({...request.study, attachments:request.study.attachments.slice(0,2)});
  assert.equal(await exportButton.count(), 0);
  assert.equal(await panel.locator("tbody tr").count(), 0);
  await run.click();
  await panel.getByText(/Missing rack attachment/).waitFor();
  assert.equal(await exportButton.count(), 0);
  await file.setInputFiles(example);
  await run.click();
  await mode.selectOption("initial");
  assert.equal(await file.isHidden(), true);
  assert.equal(await exportButton.count(), 0);
  assert.deepEqual((await save(p)).network, before.network);
});

test("a stiffer braced rack reseats N2 while N4 stays lifted in the exported study", async t => {
  const p = await open(t);
  const path = "../docs/examples/rack-braced.json";
  const { network, study } = JSON.parse(await readFile(path, "utf8"));
  await p.setInputFiles("#file-upload", path);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  const output = panel.getByRole("button", {name:"Export rack results"});
  for (const stiff of [false, true]) {
    if (stiff) {
      for (const key of ["a","iy","iz","j"]) study.frame.sections["1"][key] *= 4;
    }
    await panel.getByLabel("Rack study JSON").setInputFiles({
      name:"braced.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(study)),
    });
    assert.equal(await output.count(), 0);
    await panel.getByRole("button", {name:"Solve rack"}).click();
    await output.waitFor();
    assert.equal(await panel.locator('tr[data-contact="lifted"]').count(), stiff ? 1 : 2);
    assert.match(await panel.innerText(), /second-order effects/);
    const report = JSON.parse(await download(p, () => output.click()));
    assert.ok(report.warnings.some(w => w.includes("second-order effects")));
    const at = id => report.cases.find(c => c.label === "OPE").connections.find(c => c.pipeNode === id);
    assert.equal(at(2).state, stiff ? "seated" : "lifted");
    assert.ok(Math.abs(at(2).onPipe[2] - (stiff ? 0.11033265 : 0)) < 1e-7);
    assert.equal(at(4).state, "lifted");
    assert.ok(Math.abs(at(4).clearanceM * 1000 - (stiff ? 7.62018 : 7.97693)) < 1e-5);
    assert.equal(report.passed, undefined);
  }
});

test("rack friction playback preserves both load directions, recontact and the exported path", async t => {
  const page = await open(t);
  const path = "../docs/examples/rack-friction.json";
  const {network} = JSON.parse(await readFile(path,"utf8"));
  await page.setInputFiles("#file-upload", path);
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.click("#tab-button-issues");
  await page.click("#toggle-structural-review");
  const panel = page.locator("#structural-review");
  const mode = panel.getByLabel("Structural analysis mode");
  await mode.selectOption("rack");
  await panel.getByLabel("Rack study JSON").setInputFiles(path);
  await panel.getByRole("button", {name:"Solve rack"}).click();
  const slider = panel.getByLabel("Rack friction step");
  await slider.waitFor();
  assert.equal(await slider.inputValue(), "8");
  assert.equal(await panel.locator('tr[data-friction="lifted"]').count(), 2);
  await panel.getByRole("button", {name:"Initial SUS"}).click();
  assert.equal(await panel.locator('tr[data-friction="stick"]').count(), 1);
  await panel.getByRole("button", {name:"Return SUS"}).click();
  assert.equal(await slider.inputValue(), "16");
  assert.equal(await panel.locator('tr[data-friction="lifted"]').count(), 0);
  await slider.press("ArrowLeft");
  assert.match(await slider.getAttribute("aria-valuetext"),/Unloading.*15\/16/);
  const result = JSON.parse(await download(page, () => panel.getByRole("button", {name:"Export rack results"}).click()));
  assert.deepEqual(result.cases.map(c=>c.label),["SUS","OPE","RETURN"]);
  const h = result.frictionHistory;
  assert.equal(h.steps.length, 17);
  assert.match(await panel.innerText(), /Max relative motion change 0.195 mm/);
  assert.ok(Math.abs(h.maxRefinementMotionM - 0.00019459592219) < 1e-10);
  assert.ok(Math.abs(h.maxRefinementChangeKn - 0.01621725) < 1e-7);
  const n3 = i => h.steps[i].rests.find(r => r.pipeNode === 3);
  assert.ok(n3(8).forceKn[0] < 0 && n3(9).forceKn[0] > 0);
  assert.equal(result.passed, undefined);
  await mode.selectOption("initial");
  assert.equal(await slider.count(), 0);
});

test("mixed rack distinguishes face contact from lift-off and exports signed travel on each axis", async t => {
  const page = await open(t);
  const path = "../docs/examples/rack-restraints.json";
  const {network} = JSON.parse(await readFile(path,"utf8"));
  await page.setInputFiles("#file-upload", path);
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.click("#tab-button-issues");
  await page.click("#toggle-structural-review");
  const panel = page.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  const file = panel.getByLabel("Rack study JSON");
  await file.setInputFiles(path);
  await panel.getByRole("button", {name:"Solve rack"}).click();
  const csv = panel.getByRole("button", {name:"Export restraints CSV"});
  await csv.waitFor();
  assert.equal(await panel.locator(".rack-restraints tbody tr").count(),6);
  assert.equal(await panel.locator(".rack-faces").count(),4);
  assert.match(await panel.locator('[data-restraint="negative"]').innerText(),/N4.*OPE.*Guide.*−X.*− face.*0\.516/);
  assert.match(await panel.locator('[data-restraint="positive"]').innerText(),/N2.*OPE.*Line stop.*\+X.*\+ face.*-46\.655/);
  const lifted = panel.locator('[data-contact="lifted"] td');
  assert.equal(await lifted.first().innerText(),"N4 → 7");
  assert.equal(await lifted.nth(6).innerText(),"7.303");
  assert.match(await panel.innerText(),/guide height/i);
  assert.match(await panel.innerText(),/1 of 4 rest checks/);
  const [header,...rows] = (await download(page, () => csv.click())).trim().split(/\r?\n/).map(s=>s.split(","));
  assert.equal(header.at(-1),"vertical_gap_m");
  assert.equal(rows.length,6);
  for (const line of rows) {
    assert.equal(line.length,header.length);
    if (line[3] === "spring") {
      assert.equal(line[14],"");
      assert.ok(Math.abs(+line[12] - (line[10]-line[9]*line[11])) < 1e-8);
    } else if (line[2] === "SUS") {
      assert.equal(line[7],"free");
      assert.ok(Math.abs(+line[11]) < +line[8]);
      assert.equal(+line[12],0);
    } else {
      assert.ok(Math.abs(Math.abs(+line[11])-line[8]) < 1e-10);
      assert.ok(line[11]*line[12] < 0);
      if (line[0] === "4") {
        assert.equal(line[13],"lifted");
        assert.ok(Math.abs(line[14]-0.0073031217)<1e-9);
      }
    }
  }
  await file.setInputFiles([]);
  assert.equal(await csv.count(),0);
  assert.equal(await panel.locator(".rack-restraints").count(),0);
});

test("rough guides and stops show two cycles, changed samples and per-surface CSV", async t => {
  const page = await open(t);
  const path = "../docs/examples/rack-cyclic.json";
  const {network} = JSON.parse(await readFile(path,"utf8"));
  await page.setInputFiles("#file-upload", path);
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await page.click("#tab-button-issues");
  await page.click("#toggle-structural-review");
  const panel = page.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  const file = panel.getByLabel("Rack study JSON");
  await file.setInputFiles(path);
  await panel.getByRole("button", {name:"Solve rack"}).click();
  const slider = panel.getByLabel("Rack friction step");
  await slider.waitFor();
  const rows = panel.locator(".rack-path tbody tr");
  assert.equal(await rows.count(),5);
  assert.match(await rows.filter({hasText:"N4 · Seat"}).innerText(), /Lifted.*open.*4\.640/s);
  assert.match(await rows.filter({hasText:"N4 · Guide"}).innerText(), /− face.*slide.*-0\.081/s);
  assert.match(await rows.filter({hasText:"N2 · Stop"}).innerText(), /\+ face.*stick/);
  const next = panel.getByRole("button",{name:"Next changed step (2)"});
  await next.click();
  assert.equal(await slider.inputValue(),"18");
  assert.match(await panel.innerText(),/N4 Guide at 16 steps per leg · negative \/ slide/);
  await next.click();
  assert.equal(await slider.inputValue(),"3");
  await panel.getByLabel("Rack cycle").selectOption("2");
  assert.equal(await slider.inputValue(),"19");
  await panel.getByRole("button",{name:"Return SUS",exact:true}).click();
  assert.equal(await slider.inputValue(),"32");
  assert.match(await panel.innerText(),/Total sliding work 2\.790 J/);
  const csv = panel.getByRole("button", {name:"Export contact history CSV"});
  const [header,...lines] = (await download(page, () => csv.click())).trim().split(/\r?\n/).map(s => s.split(","));
  assert.equal(lines.length,165);
  assert.ok(lines.every(line => line.length === header.length));
  assert.equal(lines.filter(line => line.at(-1)).length,2);
  assert.ok(lines.some(line => line[0]==="18" && line[5]==="guide" && line.at(-1)==="slide"));
  assert.ok(lines.some(line => line[1]==="2" && line[2]==="OPE" && line[5]==="guide" && +line[17]<-0.08));
  await file.setInputFiles(example);
  assert.equal(await csv.count(),0);
  assert.equal(await rows.count(),0);
});

test("member limits rank re-solved combinations and export every endpoint without a design verdict", async t => {
  const p = await open(t);
  const path = "../docs/examples/rack-members.json";
  const {network,study} = JSON.parse(await readFile(path,"utf8"));
  await p.setInputFiles("#file-upload",path);
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  study.memberScreen.combinations[1].name = "=negative";
  const choose = () => panel.getByLabel("Rack study JSON").setInputFiles({
    name:"members.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(study))});
  await choose();
  const run = panel.getByRole("button",{name:"Solve rack"});
  await run.click();
  const menu = panel.getByLabel("Rack member combination");
  await menu.waitFor();
  assert.equal(await menu.locator("option").count(),6);
  assert.match(await menu.locator("option:checked").innerText(),/Lateral positive · OPE · 107.64%/);
  assert.equal(await panel.locator(".rack-members tbody tr").count(),8);
  assert.match(await panel.locator(".rack-members tbody tr").first().innerText(),/M1 · 1 → 3.*107.64%/s);
  assert.match(await panel.locator(".rack-member-note").innerText(),/N4, N2/);
  await menu.selectOption({label:"=negative · OPE · 85.27%"});
  assert.equal(await panel.locator(".rack-members tr[data-above=true]").count(),0);
  assert.match(await panel.locator(".rack-member-note").innerText(),/N4\./);
  const csv = panel.getByRole("button",{name:"Export member CSV"});
  const lines = (await download(p,()=>csv.click())).trim().split("\r\n");
  assert.equal(lines.length,49);
  assert.match(lines[0],/compressionKn/);
  assert.match(lines.at(-1),/"'=negative"/);
  assert.match(lines[1],/No stability or code verdict/);
  const report = JSON.parse(await download(p,()=>panel.getByRole("button",{name:"Export rack results"}).click()));
  assert.equal(report.memberScreen.cases.length,6);
  assert.equal(report.memberScreen.passed,undefined);
  assert.equal(report.passed,undefined);
  study.memberScreen.limits[0].members.pop();
  await choose();
  assert.equal(await csv.count(),0);
  await run.click();
  await panel.getByText(/Supply limits for every rack member/).waitFor();
  assert.equal(await menu.count(),0);
});

test("an imported rack P-Δ request cannot silently fall back to a linear rack review",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  const path="../docs/examples/rack-braced.json";
  const request=JSON.parse(await readFile(path,"utf8"));
  await p.setInputFiles("#file-upload",path);
  await p.waitForFunction(name=>document.querySelector("#network-title").textContent===name,request.network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel=p.locator("#structural-review");
  await panel.getByLabel("Structural analysis mode").selectOption("rack");
  const run=panel.getByRole("button",{name:"Solve rack"});
  const choice=panel.getByLabel("Rack P-Δ");
  assert.ok(!await choice.isChecked());
  const saveResult=panel.getByRole("button",{name:"Export rack results"});
  await panel.getByLabel("Rack study JSON").setInputFiles({name:"second.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({...request,rackSecondOrder:true,network:{},conditionId:"NOT-A-CASE"}))});
  await run.click();
  await panel.getByText(/Enable Rack P-Δ/).waitFor();
  assert.equal(await saveResult.count(),0);
  await choice.check();
  await run.click();
  await saveResult.waitFor();
  assert.equal(await panel.locator(".rack-feedback").count(),2);
  const report=JSON.parse(await download(p,()=>saveResult.click()));
  assert.equal(report.conditionId,"HOT");
  assert.ok(report.cases.every(c=>c.secondOrder.b2Factor>1 && c.secondOrder.relativeResidual<=1e-6));
  assert.equal(report.passed,undefined);
  await choice.uncheck();
  assert.equal(await saveResult.count(),0);
  assert.equal(await panel.locator(".rack-feedback").count(),0);
});

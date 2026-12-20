import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";

async function setup(t, edit) {
  const p = await open(t);
  await p.setViewportSize({width: 1460, height: 1020});
  const path = "../docs/examples/pressure-bend.json";
  const {network} = JSON.parse(await readFile(path, "utf8"));
  edit?.(network);
  await p.setInputFiles("#file-upload", {
    name:"pressure-bend.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network})),
  });
  await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  await p.click("#tab-button-issues");
  await p.click("#toggle-structural-review");
  const panel = p.locator("#structural-review");
  const mode = panel.getByLabel("Structural analysis mode");
  await mode.selectOption("pressure");
  await panel.getByLabel("Steps per leg").selectOption("16");
  const enabled = panel.getByLabel("Bend rotation · Experimental");
  const run = panel.getByRole("button", {name:"Run pressure cycle"});
  const n3 = panel.getByLabel("N3 opening µrad/MPa");
  const n4 = panel.getByLabel("N4 opening µrad/MPa");
  const result = panel.locator(".cycle-bend-study");
  const json = async () => JSON.parse(await download(p, () => panel.getByText("Export JSON", {exact:true}).click()));
  return {p, panel, mode, enabled, run, n3, n4, result, json};
}

test("a corner carrying a support is not offered for a prescribed bend rotation", async t => {
  const {enabled, n3, n4} = await setup(t, network => {
    network.nodes.find(n => n.id === 3).support = {kind:"rest", friction:0};
  });
  await enabled.check();
  assert.equal(await n3.count(), 0);
  assert.ok(await n4.isVisible());
});

test("pressure review accepts only explicit, temporary bend rotations and drops stale comparisons", async t => {
  const {panel, mode, enabled, run, n3, n4, result, json} = await setup(t);
  assert.equal(await enabled.isChecked(), false);
  await enabled.check();
  assert.equal(await n3.inputValue(), "");
  assert.equal(await n4.inputValue(), "");
  await run.click();
  await panel.getByText(/Enter at least one bend rotation/).waitFor();
  await n3.fill("-1");
  await run.click();
  await panel.getByText(/N3 needs a positive finite bend rotation/).waitFor();
  assert.equal(await result.count(), 0);
  await n3.fill("1500");
  await run.click();
  await panel.getByText(/0.01 rad at peak pressure/).waitFor();
  assert.equal(await result.count(), 0);
  await n3.fill("40");
  await run.click();
  await result.waitFor();
  assert.deepEqual((await json()).bendOpeningStudy.bendOpenings, [{nodeId:3, microRadPerMpa:40}]);
  await n4.fill("42");
  assert.equal(await result.count(), 0);
  assert.equal(await panel.locator(".pressure-review").count(), 0);
  await enabled.uncheck();
  await run.click();
  await panel.locator(".pressure-review").waitFor();
  assert.equal((await json()).bendOpeningStudy, undefined);
  await mode.selectOption("initial");
  assert.equal(await enabled.isVisible(), false);
  await mode.selectOption("pressure");
  await enabled.check();
  assert.equal(await n3.inputValue(), "");
  assert.equal(await n4.inputValue(), "");
});

test("prescribed free rotations compare two seat histories on one cursor and preserve the base", async t => {
  const {p, panel, enabled, run, n3, n4, result, json} = await setup(t);
  const before = await save(p);
  await run.click();
  await panel.locator(".pressure-review").waitFor();
  const base = await json();
  await enabled.check();
  // Isolated elbow experiment for this geometry and section only.
  await n3.fill("46.677356");
  await n4.fill("46.677356");
  await run.click();
  await result.waitFor();
  const data = await json();
  for (const key of ["steps", "cycleSummaries", "stressRanges", "bendSensitivity", "stepSensitivity"])
    assert.deepEqual(data[key], base[key]);
  const study = data.bendOpeningStudy;
  assert.equal(study.steps.length, 65);
  // Lock the two distinct findings in CORE_10_PRESSURE against the frozen solid history.
  const solid = JSON.parse(await readFile("../crates/piping-stress/tests/data/ccx_cycle.json", "utf8"))
    .find(run => run.elements === 4608);
  for (const [path, expectedOpening] of [[data.steps, 0.128700], [study.steps, 0.004379]]) {
    assert.equal(path.length, solid.steps.length);
    let peakNormal = 0, peakOpening = 0;
    path.forEach(({pressurePa, contacts}, i) => {
      const reference = solid.steps[i];
      assert.equal(pressurePa, reference.pressure_kpa * 1000);
      assert.deepEqual(contacts.map(c => c.nodeId), [2, 5]);
      peakNormal = Math.max(peakNormal, Math.abs(contacts[0].normalKn - reference.contacts[0].normal));
      const opening = Math.max(0, reference.contacts[1].motion[2]);
      peakOpening = Math.max(peakOpening, Math.abs(contacts[1].openingM - opening) * 1000);
    });
    assert.ok(Math.abs(peakNormal - 0.224977) < 1e-6);
    assert.ok(Math.abs(peakOpening - expectedOpening) < 1e-6);
  }
  assert.equal(study.stepSensitivity.comparedSteps, 33);
  assert.notDeepEqual(study.stepSensitivity, data.stepSensitivity);
  assert.match(await result.locator(".bend-grid-check").textContent(), /Rotation .*8 vs 16 steps.*33 shared samples/);
  assert.equal(study.steps[16].contacts[1].nodeId, 5);
  assert.equal(await panel.getByLabel("Pressure contact").inputValue(), "1");
  assert.equal(await result.locator("polyline").count(), 2);
  const slider = panel.getByLabel("Pressure cycle step");
  const intervals = result.getByLabel("Contact transition intervals");
  const choices = await intervals.locator("option").allTextContents();
  assert.equal(choices.length, 8);
  assert.match(choices[0], /Cycle 1 · Rotation opening · 3.0625 → 3.55625 · Step 7/);
  assert.match(choices[7], /Cycle 2 · Rotation closure · 3.55625 → 3.0625 · Step 58/);
  await intervals.selectOption("58");
  await result.getByText("Go to step", {exact:true}).click();
  assert.equal(await slider.inputValue(), "58");
  await result.getByRole("button", {name:"Base first opening at step 13"}).click();
  assert.equal(await slider.inputValue(), "13");
  const first = study.steps.findIndex(s => s.contacts[1].state === "open");
  assert.equal(first, 7);
  assert.ok(Math.abs(study.steps[16].contacts[1].openingM * 1000 - 0.151925308) < 1e-7);
  await result.getByRole("button", {name:"Rotation first closure at step 26"}).click();
  assert.equal(await slider.inputValue(), "26");
  await result.getByRole("button", {name:"Rotation first opening at step " + first, exact:true}).click();
  assert.equal(await slider.inputValue(), String(first));
  await result.getByLabel("Bend study signal").selectOption({index:1});
  assert.match(await result.locator(".bend-readings strong").textContent(), new RegExp("Step " + first + " .* kN"));
  await panel.getByRole("button", {name:"Outbound end"}).click();
  await result.getByLabel("Bend study signal").selectOption({index:0});
  assert.match(await result.locator(".bend-readings strong").textContent(), /Step 16 .* mm/);
  await result.getByLabel("Bend study contact").selectOption("0");
  assert.equal(await panel.getByLabel("Pressure contact").inputValue(), "0");
  assert.ok(await intervals.isDisabled());
  await panel.getByLabel("Pressure contact").selectOption("1");
  assert.equal(await result.getByLabel("Bend study contact").inputValue(), "1");
  await result.locator("svg").click();
  assert.equal(await slider.inputValue(), "32");
  const csv = await download(p, () => result.getByText("Bend comparison CSV").click());
  const rows = csv.split("\r\n");
  assert.equal(rows.length, 131);
  assert.match(rows[0], /base_opening_m,rotated_opening_m,delta_opening_m/);
  const high = rows[34].split(",");
  assert.equal(high.length, rows[0].split(",").length);
  assert.equal(Number(high[8]), base.steps[16].contacts[1].openingM);
  assert.equal(Number(high[9]), study.steps[16].contacts[1].openingM);
  assert.equal(Number(high[10]), Number(high[9])-Number(high[8]));
  assert.deepEqual(rows[2].split(",").slice(-5), ["0","initial","","",""]);
  assert.deepEqual(rows[16].split(",").slice(-5), ["1","outbound","3062500","","opening"]);
  assert.deepEqual(rows[118].split(",").slice(-5), ["2","return","3556250","","closure"]);
  assert.match(high[14], /N3 46.677356 · N4 46.677356/);
  assert.deepEqual(await save(p), before);
  await enabled.uncheck();
  assert.equal(await result.count(), 0);
  assert.equal(await panel.locator(".pressure-review").count(), 0);
});

test("paired contact readings share the cycle cursor, reject stale files and clear on editing", async t => {
  const {p, panel, enabled, run, n3, n4, result}=await setup(t);
  await enabled.check();
  await n3.fill("46.677356");
  await n4.fill("46.677356");
  await run.click();
  await result.waitFor();
  const box=panel.locator(".pressure-ref");
  await box.getByText("Load riser benchmark").click();
  assert.equal(await panel.getByLabel("Pressure contact").inputValue(),"0");
  assert.equal(await box.locator("tr.ref-2 td").nth(3).textContent(),"0.0016032");
  await box.getByLabel("Reference contact").selectOption("1");
  await box.getByLabel("Reference quantity").selectOption("opening");
  const opening=Number(await box.locator("tr.ref-2 td").nth(3).textContent());
  assert.ok(Math.abs(opening-0.000033895)<1e-8);
  await box.getByLabel("Reference quantity").selectOption("normal");
  await box.getByText("Clear readings").click();
  const text=await download(p,()=>panel.getByText("Export JSON",{exact:true}).click());
  const csv=await download(p,()=>box.getByText("CSV template").click());
  const {createHash}=await import("node:crypto");
  const digest=createHash("sha256").update(text).digest("hex");
  const lines=csv.trimEnd().split(/\r?\n/);
  assert.equal(lines.length,131);
  assert.ok(lines[1].startsWith(digest+","));
  const ccx=JSON.parse(await readFile("../crates/piping-stress/tests/data/ccx_cycle.json","utf8"))
    .find(row=>row.elements===4608);
  const inputs=lines.map((line,i)=>{
    if (!i) return line;
    const cells=line.split(",");
    const step=ccx.steps[Number(cells[1])];
    const seat=step.contacts[Number(cells[5])-1];
    return [...cells.slice(0,7),step.pressure_kpa*1000,seat.normal,1000*Math.max(0,seat.motion[2])].join(",");
  });
  async function upload(type,rows) {
    const pick=p.waitForEvent("filechooser");
    await box.getByText("Open "+type+" CSV…").click();
    await (await pick).setFiles({name:type+".csv",mimeType:"text/csv",buffer:Buffer.from(rows.join("\n"))});
  }
  await upload("reference",inputs);
  await box.getByText("65 / 65 shared samples").waitFor();
  assert.equal(await box.locator("caption").count(),0);
  await box.getByLabel("Reference contact").selectOption("0");
  assert.equal(await panel.getByLabel("Pressure contact").inputValue(),"0");
  assert.equal(await box.locator("tr.ref-0 td").nth(3).textContent(),"0.22498");
  await box.getByLabel("Reference contact").selectOption("1");
  await box.getByLabel("Reference quantity").selectOption("opening");
  assert.equal(await box.locator("tr.ref-1 td").nth(3).textContent(),"0.0043793");
  await upload("trial",[inputs[0],inputs[32]]);
  await box.getByText("1 / 65 shared samples").waitFor();
  assert.match(await box.locator("caption").textContent(),/Maxima use only 1 of 65 steps/);
  await box.getByRole("button",{name:"Trial maximum difference at step 15"}).click();
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"15");
  await box.getByText("Plot trial only").click();
  assert.equal(await box.locator("svg g").count(),1);
  assert.equal(await box.locator("tr.ref-2 td").nth(3).textContent(),"0");
  await upload("reference",[inputs[0],inputs[1].replace(digest,"other")]);
  await box.getByText(/another pressure export/).waitFor();
  assert.equal(await box.locator("table:visible").count(),0);
  await upload("reference",inputs);
  await box.getByText("Clear readings").click();
  assert.equal(await box.locator("table").count(),0);
  await n3.fill("2");
  assert.equal(await box.count(),0);
});


test("the reference panel explains why a modified riser cannot load the benchmark", async t => {
  const {panel,run}=await setup(t, network => {network.name="Edited riser";});
  await run.click();
  const box=panel.locator(".pressure-ref");
  await box.locator(".ref-help").waitFor();
  assert.match(await box.locator(".ref-help").textContent(),/requires the original two-elbow model/);
  assert.equal(await box.getByText("Load riser benchmark").count(),0);
});

test("wall and beam remain distinct across cursor, graph, CSV, JSON and edits", async t => {
  const {p, panel, run, json} = await setup(t);
  const enabled = panel.getByLabel("3D wall contact");
  const study = panel.locator(".wall-contact");
  assert.equal(await enabled.isChecked(), false);
  await enabled.check();
  await run.click();
  await study.waitFor({timeout:30000});
  await study.getByLabel("Wall support").selectOption({label:"N5"});
  await study.getByText("Largest difference").click();
  const result = await json();
  const wall = result.wallContactStudy;
  assert.equal(wall.stateDifferences,27);
  assert.equal(wall.steps.length,65);
  const step = Number(await study.getByLabel("Wall step").inputValue());
  assert.equal(step,58);
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),String(step));
  const n5 = wall.steps[step].contacts.find(c=>c.nodeId===5);
  assert.ok(Math.abs(n5.normalKn*1000-3.52)<0.2);
  assert.ok(result.steps[step].contacts.find(c=>c.nodeId===5).normalKn>0.14);
  assert.match(await study.innerText(),/27\/65 states differ/);
  assert.equal(Number(await study.locator("tbody tr:first-child td").nth(2).textContent()),Number((1000*n5.normalKn).toPrecision(5)));
  if (process.env.WALL_SHOT) {
    await p.click('[data-layout="table"]');
    await study.scrollIntoViewIfNeeded();
    await study.screenshot({path:process.env.WALL_SHOT});
  }
  const csv = await download(p,()=>study.getByText("Export wall CSV").click());
  const [header,...rows] = csv.trim().split(/\r?\n/).map(line=>line.split(","));
  assert.equal(rows.length,130);
  for (const row of rows) {
    assert.equal(row.length, header.length);
    const field = key => row[header.indexOf(key)];
    const c = wall.steps[Number(field("step"))].contacts.find(c=>c.nodeId===Number(field("node")));
    assert.equal(Number(field("normal_kN")),c.normalKn);
    assert.equal(Number(field("opening_m")),c.openingM);
    assert.equal(field("state"),c.state);
    assert.match(field("scope"), /wall contacts only/);
  }
  await study.getByLabel("Wall quantity").selectOption({index:1});
  await study.getByText("Largest difference").click();
  assert.match(await study.locator(".wall-readout").innerText(), /µm at step/);
  await enabled.uncheck();
  assert.equal(await study.count(),0);
  assert.equal(await panel.locator(".pressure-review").count(),0);
});

test("adaptive wall comparison keeps the cursor and exports the displayed history", async t => {
  const {p, panel, run, json} = await setup(t);
  await panel.getByLabel("3D wall contact").check();
  await run.click();
  const study = panel.locator(".wall-contact");
  await study.waitFor({timeout:30000});
  await study.getByLabel("Wall support").selectOption({label:"N2"});
  await study.getByLabel("Wall comparison").selectOption({label:"Adaptive vs uniform"});
  await study.getByText("Largest difference").click();
  const wall = (await json()).wallContactStudy;
  const at = async () => Number(await study.getByLabel("Wall step").inputValue());
  assert.equal(await at(),1);
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"1");
  assert.match(await study.innerText(), /23\.78 N at step 1/);
  assert.match(await study.innerText(), /Local tolerance 0\.01 N/);
  assert.equal(await study.locator("tfoot td").nth(2).textContent(),"+23.78");
  if (process.env.ADAPTIVE_SHOT) {
    await p.click('[data-layout="table"]');
    await study.screenshot({path:process.env.ADAPTIVE_SHOT});
  }
  const csv = await download(p,()=>study.getByText("Export adaptive CSV").click());
  const [header,...rows] = csv.trim().split(/\r?\n/).map(line=>line.split(","));
  assert.equal(rows.length,130);
  for (const row of rows) {
    const field = key => row[header.indexOf(key)];
    const c = wall.adaptive.steps[Number(field("step"))].contacts.find(c=>c.nodeId===Number(field("node")));
    assert.equal(Number(field("normal_kN")),c.normalKn);
    assert.match(field("scope"), /adaptive/);
  }
  await study.locator(".wall-bars i").nth(32).click();
  assert.equal(await at(),32);
  await study.getByLabel("Wall comparison").selectOption({label:"Adaptive vs beam"});
  assert.equal(await at(),32);
  assert.match(await study.locator("tbody").innerText(), /Beam/);
});

test("three rest state bands jump to lift and reseating with matching support IDs", async t => {
  const {network}=JSON.parse(await readFile("../docs/examples/pressure-three-rests.json","utf8"));
  const {p, panel, run} = await setup(t, net=>Object.assign(net,network));
  await panel.getByLabel("3D wall contact").check();
  await run.click();
  const study = panel.locator(".wall-contact");
  await study.waitFor({timeout:30000});
  await study.getByLabel("Wall comparison").selectOption({label:"Adaptive vs beam"});
  await study.getByRole("button",{name:"N2 · open · steps 27–34"}).click();
  assert.equal(await study.getByLabel("Wall step").inputValue(),"27");
  assert.match(await study.locator("tbody tr").first().innerText(), /open/);
  await study.getByRole("button",{name:"N5 · slide · steps 29–35"}).click();
  assert.equal(await study.getByLabel("Wall support").inputValue(),"N5");
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"29");
  if (process.env.THREE_SHOT) {
    await p.click('[data-layout="table"]');
    await study.screenshot({path:process.env.THREE_SHOT});
  }
  await study.getByRole("button",{name:"N6 · stick · steps 33–36"}).click();
  assert.match(await study.locator(".wall-readout").innerText(),/N6 · Step 33/);
  assert.match(await study.locator("tbody tr").first().innerText(),/stick/);
});

test("rigid tee keeps both reactions in sync through branch lift and reseating", async t => {
  const {network}=JSON.parse(await readFile("../docs/examples/pressure-tee-lift.json","utf8"));
  const {p,panel,run,json}=await setup(t,net=>Object.assign(net,network));
  await panel.getByLabel("3D wall contact").check();
  await panel.getByLabel("Wall tee model").selectOption("rigid");
  await run.click();
  const study=panel.locator(".wall-contact");
  await study.waitFor({timeout:30000});
  const result=await json();
  assert.deepEqual(result.wallContactStudy.rigidTeeNodes,[2]);
  assert.match(result.warnings.join(" "),/three end rings/);
  await p.click('[data-layout="table"]');
  await study.getByLabel("Wall comparison").selectOption({label:"Adaptive vs beam"});
  await study.getByLabel("Wall quantity").selectOption({index:1});
  await study.getByRole("button",{name:"N4 · open · steps 15–17"}).click();
  const n4=study.getByLabel("Inspect wall reaction at N4");
  assert.match(await n4.innerText(),/open/i);
  assert.equal(await study.getByLabel("Wall step").inputValue(),"15");
  await study.getByLabel("Wall step").evaluate(el=>{
    el.value="16";
    el.dispatchEvent(new Event("input",{bubbles:true}));
  });
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"16");
  assert.equal(await n4.locator("strong").textContent(),"0 N");
  assert.equal(await n4.locator("svg g").count(),0);
  const capture = async path => {
    await p.setViewportSize({width:1280,height:1800});
    await study.evaluate(el=>el.scrollIntoView({block:"center"}));
    await study.screenshot({path});
  };
  if (process.env.TEE_SHOT) await capture(process.env.TEE_SHOT);
  await study.getByRole("button",{name:"N4 · slide · steps 18–32"}).click();
  await study.getByLabel("Wall quantity").selectOption({index:0});
  assert.equal(await n4.locator("svg g").count(),1);
  assert.equal(await panel.getByLabel("Pressure cycle step").inputValue(),"18");
  if (process.env.RETURN_SHOT) await capture(process.env.RETURN_SHOT);
  await study.getByLabel("Inspect wall reaction at N3").click();
  assert.equal(await study.getByLabel("Wall support").inputValue(),"N3");
  assert.equal(await n4.getAttribute("aria-pressed"),"false");
  const csv=await download(p,()=>study.getByText("Export adaptive CSV").click());
  assert.match(csv,/rigid tees N2/);
  await panel.getByLabel("Wall tee model").selectOption("flexible");
  assert.equal(await study.count(),0);
  await panel.getByLabel("3D wall contact").uncheck();
  assert.ok(await panel.getByLabel("Wall tee model").isHidden());
});

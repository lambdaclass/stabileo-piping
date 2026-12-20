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

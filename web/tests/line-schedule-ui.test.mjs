import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";

const shots = process.env.LINE_SHOTS;
const legs = [["X", 0.6], ["Y", 1.5], ["X", 0.5], ["X", 0.5], ["Y", -1.5], ["X", 1.4], ["X", 3.6], ["X", 0.9], ["Z", 3.5],
  ["Y", 0.6], ["Y", 3.4], ["X", 1.2], ["X", 3.6], ["X", 1.2], ["Z", -2.5], ["X", 1.5], ["X", 1.5]];
const rests = [3, 6, 7, 10, 12, 13, 16];

async function shot(page, name) {
  if (!shots) return;
  for (const toast of await page.locator("#toast-stack .toast").all()) await toast.click({ timeout: 500 }).catch(() => {});
  await page.mouse.move(4, 4);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, name + ".png") });
}
const ready = (page) => page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
async function worksheet(page) {
  await page.click("#tab-button-line");
  await page.click("#btn-sheet");
  const d = page.locator("#pipe-sheet");
  return { d, view: (name) => d.getByRole("button", { name, exact: true }).click(), csv: d.getByRole("button", { name: "Export CSV" }),
    apply: d.getByRole("button", { name: "Apply & solve" }), status: d.locator("strong") };
}
const totals = async (d) => (await d.locator(".ls-summary div").allInnerTexts()).map((t) => t.replace("\n", " "));

test("Sketch a line, install its pump and export its schedule", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1536, height: 960 });
  await page.click("#btn-new");
  const form = page.locator("#nm-form");
  for (const [id, value] of Object.entries({ name: "CW-150-101 cooling water", flow: 72, press: 3, temp: 32, z0: 1.1, ins: 0, corrosion: 1 }))
    await form.locator("#nm-" + id).fill(String(value));
  await form.locator("#nm-dn").selectOption("150");
  await form.locator("#nm-sketch").click();
  const sketch = page.locator("#draw-pipe");
  for (const [axis, length] of legs) {
    await sketch.locator('[data-axis="' + axis + '"]').click();
    await sketch.locator("[name=distance]").fill(String(length));
    await sketch.locator("[name=distance]").press("Enter");
  }
  await sketch.locator("[name=stations]").uncheck();
  await shot(page, "01-sketch-layout");
  await sketch.locator(".dp-apply").click();
  await form.locator("#nm-losses").check();
  for (const i of rests) await form.getByLabel("Rest after leg " + i, { exact: true }).check();
  await form.locator("button[type=submit]").click();
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("CW-150-101"));
  await ready(page);
  await page.click("#tab-button-line");
  await page.selectOption("#quick-select", "edge:7");
  await page.locator("#ed-e-at").fill("1.5");
  await page.click("#btn-ed-pump");
  const pump = page.locator("#pump-install");
  for (const [k, v] of Object.entries({ tag: "P-101", span: 900, head: 28, shutoff: 34, required: 2.8 }))
    await pump.locator("[name=" + k + "]").fill(String(v));
  await pump.locator("[name=restraint]").selectOption("anchor");
  await pump.locator("[name=shaft]").selectOption("left");
  await pump.getByText("Check pump", { exact: true }).click();
  await pump.getByText("Insert & solve").click();
  await ready(page);
  const { network } = await save(page);
  assert.equal(network.edges.length, legs.length + 2);

  const { d, view, csv, apply } = await worksheet(page);
  assert.ok(await csv.isHidden());
  await view("Line schedule");
  const rows = d.locator("tbody tr[data-run]");
  assert.equal(await rows.count(), 19);
  assert.ok(await apply.isDisabled());
  // The pump takes 0.9 m of the sketched length.
  const drawn = legs.reduce((sum, [, length]) => sum + Math.abs(length), 0);
  assert.deepEqual((await totals(d)).slice(0, 5), ["CW-150-101 cooling water Line", (drawn - 0.9).toFixed(3) + " m 18 pipe runs", "1 valve or pump", "11 supported nodes", "1.100 to 4.600 m elevation"]);
  const pumpRow = rows.filter({ hasText: "P-101" }).filter({ hasText: "Pump" }).first();
  assert.match(await pumpRow.innerText(), /0\.900/);
  assert.equal(await pumpRow.locator("button").count(), 0);
  assert.match(await rows.first().innerText(), /168\.3 × 7\.11/);
  assert.match(await rows.first().innerText(), /90° bend R 229 mm at N2/);
  await shot(page, "02-line-schedule");
  await d.locator(".sheet-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await shot(page, "03-line-schedule-discharge");

  // A filter narrows the preview only.
  await d.getByLabel("Filter pipes").fill("N9");
  assert.equal(await rows.count(), 2);
  const file = await download(page, () => csv.click());
  const lines = file.trimEnd().split("\r\n");
  assert.equal(lines.length, 20);
  assert.ok(lines.every((line) => line.split(",").length >= lines[0].split(",").length));
  const cell = (line, name) => lines[line].split(",")[lines[0].split(",").indexOf(name)];
  const lengths = lines.slice(1).map((_, i) => Number(cell(i + 1, "Length node to node (m)")));
  assert.ok(Math.abs(lengths.reduce((a, b) => a + b) - drawn) < 1e-6);
  if (shots) {
    await writeFile(join(shots, "cw-150-101.csv"), file);
    await writeFile(join(shots, "cw-150-101.json"), JSON.stringify({ network }, null, 2) + "\n");
  }
});

test("A size draft shows in the schedule, blocks export and applies as one undo", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1536, height: 960 });
  const { network } = await save(page);
  let { d, view, csv, apply, status } = await worksheet(page);
  await view("Line schedule");
  const rows = d.locator("tbody tr[data-run]");

  // A run number returns to its cells. A draft appears here but cannot leave as a deliverable.
  await rows.first().getByRole("button", { name: "E1" }).click();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "E1 Tag");
  await d.getByLabel("E1 DN").fill("200");
  await view("Line schedule");
  assert.equal(await d.locator("tr[data-draft=true]").count(), 1);
  assert.match(await rows.first().innerText(), /219\.1 × 8\.18/);
  assert.match(await rows.first().innerText(), /has no reducer entry/);
  assert.ok(await csv.isDisabled());
  assert.match(await status.innerText(), /1 unapplied edit\. Apply or undo to export/);
  assert.match(await d.locator(".ls-revision").innerText(), /Draft based on [a-f0-9]{12}/);
  await shot(page, "04-unapplied-size-change");
  await view("Edit pipes");
  await d.getByLabel("E1 Schedule").fill("bad");
  await view("Line schedule");
  assert.equal(await rows.count(), 0);
  assert.ok(await csv.isDisabled());
  assert.ok(await apply.isDisabled());
  assert.match(await status.innerText(), /E1 · Unknown DN/);
  await d.getByRole("button", { name: "Undo edit" }).click();
  await d.getByRole("button", { name: "Undo edit" }).click();
  assert.equal(await d.locator("tr[data-draft=true]").count(), 0);
  assert.ok(await csv.isEnabled());

  // Applying keeps the existing single workbench undo.
  await view("Edit pipes");
  await d.getByLabel("E1 Tag").fill("=2+3");
  await view("Line schedule");
  await apply.click();
  await page.waitForSelector("#btn-undo:enabled");
  await ready(page);
  ({ d, view, csv } = await worksheet(page));
  await view("Line schedule");
  assert.match(await download(page, () => csv.click()), /,E1,'=2\+3,Pipe,/);
  await d.getByLabel("Close worksheet").click();
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
  await ready(page);
  assert.deepEqual((await save(page)).network, network);
});

test("The worksheet lists branched routes on narrow and dark screens and blocks a stale model", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1100, height: 800 });
  const net = (await save(page)).network;
  const { d, view, csv, status } = await worksheet(page);
  await view("Line schedule");
  assert.equal(await d.locator("tbody tr[data-run]").count(), net.edges.length);
  assert.ok(await d.locator(".ls-route").count() > 1);
  await shot(page, "05-branched-station");
  // Every column that names missing data stays in view at this width.
  const [content, visible] = await d.locator(".sheet-scroll").evaluate((el) => [el.scrollWidth, el.clientWidth]);
  assert.ok(content <= visible, content + " > " + visible);
  await d.getByTitle("Show only runs with data gaps").click();
  const flagged = await d.locator("tbody tr[data-run]").count();
  assert.ok(flagged > 0 && flagged < net.edges.length);
  assert.equal(await d.locator("tbody tr[data-run]").filter({ has: page.locator(".ls-gap") }).count(), flagged);
  await d.getByTitle("Show all runs").click();
  assert.ok(await d.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await shot(page, "06-dark");
  await page.evaluate(() => { document.documentElement.dataset.theme = ""; });
  // A background edit marks the solution as pending while the dialog is open.
  await page.evaluate(() => {
    const cell = document.querySelector('#line-table [data-edit="x"]');
    cell.value = String(Number(cell.value) + 0.1);
    cell.dispatchEvent(new Event("change", { bubbles: true }));
  });
  let saved = false;
  page.on("download", () => { saved = true; });
  await csv.click();
  assert.match(await status.innerText(), /Model changed\. Reopen the worksheet/);
  await page.waitForTimeout(300);
  assert.equal(saved, false);
});

test("A line made only of recorded sections opens on its schedule", async (t) => {
  const page = await open(t);
  await page.setViewportSize({ width: 1300, height: 860 });
  const { network } = await save(page);
  network.name = "Recorded sections";
  network.stressData = { ...network.stressData, sections: Object.fromEntries(network.edges.filter((e) => e.kind.kind === "pipe")
    .map((e) => [e.id, { odM: 0.1683, wallM: 0.00711, fluidDensityKgM3: 998 }])) };
  await page.setInputFiles("#file-upload", { name: "recorded.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network, reportInfo: {revision:"A-07"} })) });
  await page.waitForFunction(() => document.querySelector("#network-title").textContent === "Recorded sections");
  await ready(page);
  const { d, csv, apply } = await worksheet(page);
  assert.ok(await d.getByRole("button", { name: "Edit pipes" }).isDisabled());
  const rows = d.locator("tbody tr[data-run]");
  assert.equal(await rows.count(), network.edges.length);
  assert.match(await rows.first().innerText(), /168\.3 × 7\.11 mm, recorded/);
  assert.equal(await rows.locator("button").count(), 0);
  assert.ok(await apply.isDisabled());
  const file = await download(page, () => csv.click());
  assert.match(file, /,168\.3,7\.11,recorded,/);
  const hash = file.match(/,A-07,([a-f0-9]{64}),\d+\r\n/)[1];
  const revision = d.locator(".ls-revision");
  assert.match(await revision.innerText(), /Report revision A-07/);
  assert.equal(await revision.locator("code").getAttribute("title"), hash);
  assert.ok(file.includes("History label"));
});

test("Separate pump suction and discharge, export the line list and retain it across undo and project reopen", async t=>{
  const page=await open(t);
  page.setDefaultTimeout(16000);
  await page.setViewportSize({width:1440,height:960});
  await page.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(page);
  const before=await save(page);
  const {d,view,apply,csv}=await worksheet(page);
  await view("Line schedule");
  const picker=d.getByLabel("Show line");
  const list=d.getByRole("button",{name:"Export line list"});
  const label=async(number,service)=>{
    await d.getByLabel("Line number").fill(number);
    await d.getByLabel("Service",{exact:true}).fill(service);
    await d.getByLabel("Piping class").fill("CS-150");
  };
  await view("Select runs");
  for(const id of [1,2,3,4,5,6,7])await d.getByLabel("Select E"+id,{exact:true}).check();
  await label("CW-101","Cooling water suction");
  if(shots)await d.screenshot({path:join(shots,"07-assign-suction.png")});
  await view("Assign 7");
  assert.ok(await csv.isDisabled() && await list.isDisabled());
  await picker.selectOption(":");
  await view("Select runs");
  await d.getByLabel("All 12 matching").check();
  await d.getByLabel("Select E18",{exact:true}).uncheck();
  await label("CW-102","Cooling water discharge");
  await view("Assign 11");
  assert.equal(await d.locator("tr[data-draft=true]").count(),18);
  await view("Undo edit");
  assert.equal(await d.locator("tr[data-draft=true]").count(),7);
  await picker.selectOption(":");
  await view("Select runs");
  await d.getByLabel("All 12 matching").check();
  await d.getByLabel("Select E18",{exact:true}).uncheck();
  await label("CW-102","Cooling water discharge");
  await view("Assign 11");
  await apply.click();
  await ready(page);
  const saved=await save(page);
  assert.equal(saved.network.edges.filter(e=>e.lineSpec?.number==="CW-102").length,11);
  assert.equal(saved.network.edges.find(e=>e.id===18).lineSpec,undefined);
  const restored=structuredClone(saved.network);
  for(const e of restored.edges)delete e.lineSpec;
  assert.deepEqual(restored,before.network);
  assert.equal(saved.evaluation.stress.maxSeRatio,before.evaluation.stress.maxSeRatio);
  assert.deepEqual(saved.evaluation.hydraulics.edges,before.evaluation.hydraulics.edges);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled",{state:"attached"});
  await ready(page);
  assert.deepEqual((await save(page)).network,before.network);
  await page.click("#btn-redo");
  await ready(page);
  assert.deepEqual((await save(page)).network,saved.network);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(page);
  assert.deepEqual((await save(page)).network,saved.network);
  saved.network.name="P-101 · Cooling water station";
  await page.setInputFiles("#file-upload",{name:"lines.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(saved))});
  await page.waitForFunction(()=>document.querySelector("#network-title").textContent.includes("Cooling water station"));
  await ready(page);
  const again=await worksheet(page);
  await again.view("Line schedule");
  await picker.selectOption(":CW-102");
  assert.equal(await d.locator("tr[data-run]").count(),11);
  assert.match(await d.innerText(),/Cooling water discharge/);
  if(shots)await d.screenshot({path:join(shots,"08-discharge.png")});
  const rows=await download(page,()=>csv.click());
  const summary=await download(page,()=>list.click());
  assert.equal(rows.trimEnd().split("\r\n").length,20);
  assert.equal(summary.trimEnd().split("\r\n").length,4);
  assert.match(summary,/CW-101,Cooling water suction,CS-150,7,7,/);
  assert.match(summary,/CW-102,Cooling water discharge,CS-150,11,11,/);
  if(shots){
    await writeFile(join(shots,"cooling-water-line-list.csv"),summary);
    await writeFile(join(shots,"cooling-water-schedule.csv"),rows);
    await writeFile(join(shots,"cooling-water-lines.json"),JSON.stringify({network:saved.network},null,2)+"\n");
  }
  await d.getByLabel("Filter pipes").fill("E19");
  const discharge=await download(page,()=>again.view("Export line CSV"));
  assert.equal(discharge.trimEnd().split("\r\n").length,12);
  assert.doesNotMatch(discharge,/CW-101/);
  assert.match(discharge,/CW-102,Cooling water discharge,CS-150/);
  await again.view("Isolate line in 3D");
  assert.match(await page.innerText("#isolation-note"),/Line CW-102/);
  await shot(page,"09-isolate-discharge");
  await page.click("#isolation-note");
  assert.ok(await page.isHidden("#isolation-note"));
  await page.click('[data-workspace="deliverables"]');
  await page.click('#deliverables-toggle');
  await page.click('[data-network-command="exportPcf"]');
  await page.waitForSelector('#command-download:visible');
  assert.match(await page.innerText('#command-result'),/Line numbers, services and piping classes/);
});

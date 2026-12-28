import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";
import { checkRecord } from "../src/calculation-record.ts";

const shots = process.env.HYDRAULIC_SHOTS;
const ready = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
const pump = r => r.evaluation.hydraulics.pumps.find(e => e.edgeId === 18);
const modelId = () => JSON.parse(localStorage.getItem("stabileo-piping.autosave.v1")).history.modelId;
async function upload(p, content) {
  const previous = await p.evaluate(modelId);
  await p.setInputFiles("#file-upload", {name:"project.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(content))});
  await p.waitForFunction(id => JSON.parse(localStorage.getItem("stabileo-piping.autosave.v1")).history.modelId !== id, previous);
  await ready(p);
}
async function temperature(p, degrees) {
  await p.evaluate(value => {
    const field = document.querySelector("#op-temp");
    field.value = String(value);
    field.dispatchEvent(new Event("input"));
  }, degrees);
  await ready(p);
}
async function readPump(p, step) {
  await p.locator("#btn-show-hydraulics").evaluate(button => button.click());
  await p.click('[data-htab="pumps"]');
  const row = p.locator('#hydraulics-pumps-table [data-select-edge="18"]');
  await row.scrollIntoViewIfNeeded();
  const text = await row.innerText();
  const project = await save(p);
  assert.ok(await checkRecord(project));
  if (shots) {
    await p.locator("#toast-stack .toast-title").evaluateAll(titles => titles.forEach(title => title.click()));
    await p.mouse.move(2, 2);
    await p.waitForTimeout(250);
    await p.screenshot({path:join(shots,step+".png")});
  }
  return {project,text};
}
test("Placing zero supports preserves the operating fluid and a failed NPSH check through save, import and undo", async t => {
  const p=await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({width:1500,height:940});
  await upload(p,JSON.parse(readFileSync(new URL("../../docs/examples/cooling-water-p101.json",import.meta.url),"utf8")));
  await temperature(p,140);
  const before = await readPump(p,"01-temperature-140");
  assert.equal(before.project.evaluation.designVerdict,"fail");
  assert.ok(pump(before.project).marginM < 0);
  await p.click('[data-workspace="model"]');
  await p.click("#btn-place-supports");
  await p.locator("#toast-stack .toast").filter({hasText:"Supports Placed"}).waitFor();
  await ready(p);
  const placed=await readPump(p,"02-placed");
  assert.deepEqual(placed.project.network,before.project.network);
  await upload(p,placed.project);
  const reopened=await readPump(p,"03-reopened");
  await temperature(p,139);
  const lower=(await readPump(p,"05-lower")).project;
  assert.ok(pump(lower).marginM > 0);
  assert.equal(lower.evaluation.designVerdict,"pass");
  await p.click("#btn-undo");
  await ready(p);
  const undo=await readPump(p,"04-undo");
  for (const {project,text} of [reopened,undo,placed]) {
    assert.deepEqual(project.network,before.project.network);
    assert.equal(project.evaluation.designVerdict,"fail");
    assert.equal(project.evaluation.overallPass,false);
    assert.equal(pump(project).marginM,pump(before.project).marginM);
    assert.equal(text,before.text);
    assert.ok(project.evaluation.hydraulics.edges.every(e=>e.fluidState?.temperatureC===140));
    assert.deepEqual(project.solvedBy.constraints?.hydraulicOptions,before.project.solvedBy.constraints.hydraulicOptions);
  }
});

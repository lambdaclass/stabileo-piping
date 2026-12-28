import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, save } from "./workbench.mjs";

const example = fileURLToPath(new URL("../../docs/examples/cooling-water-review.json", import.meta.url));
const ready = page => page.waitForSelector("#btn-export-md:enabled", { state: "attached" });

test("Move offsets both ends of a pipe in a translated oblique work plane and undoes the move once", async t => {
  const page = await open(t);
  page.setDefaultTimeout(20000);
  await page.setViewportSize({ width: 1580, height: 1050 });
  await page.setInputFiles("#file-upload", example);
  await page.waitForFunction(() => document.querySelector("#toast-stack").textContent.includes("cooling-water-review.json"));
  await ready(page);
  const before = (await save(page)).network;
  const run = before.edges.find(e => e.id === 15);
  assert.deepEqual([run.from, run.to], [15, 16]);
  await page.selectOption("#quick-select", "edge:15");
  await page.click("#btn-move-node");
  const panel = page.locator(".move-draft");
  await panel.getByLabel("Whole run").check();
  const submit = panel.locator("[type=submit]");
  // N9 = (7.5, 0, 1.1). N12 and N8 give +U = (0, 8, 7) / sqrt(113), +V = (-1, 0, 0).
  const plane = panel.locator("details.move-plane");
  if (!(await plane.evaluate(el => el.open))) await plane.locator("summary").click();
  await usePlane(plane,9,12,8);
  for (const axis of ["U", "V", "N"]) {
    const field = panel.getByLabel("Offset " + axis + " (m)", { exact: true });
    assert.equal(Number(await field.inputValue()), 0);
    assert.equal(await page.getByLabel("Drag " + axis, { exact: true }).count(), 1);
  }
  assert.ok(await submit.isDisabled());
  await panel.getByLabel("Offset U (m)").fill("0.2");
  await panel.getByLabel("Offset V (m)").fill("0.125");
  const delta = [-0.125, 1.6 / Math.sqrt(113), 1.4 / Math.sqrt(113)];
  const consent = panel.locator(".move-consent input");
  if (await consent.isVisible()) await consent.check();
  assert.ok(await submit.isEnabled(), await panel.locator(".move-note").innerText());
  if(process.env.PLANE_SHOTS) await page.waitForSelector("#toast-stack .toast",{state:"detached"});
  if(process.env.PLANE_SHOTS) await page.screenshot({path:process.env.PLANE_SHOTS+'/oblique.png'});
  assert.deepEqual((await save(page)).network, before);
  await submit.click();
  await page.waitForSelector("#btn-undo:enabled");
  await ready(page);
  const { network, evaluation } = await save(page);
  assert.equal(evaluation.hydraulics.converged, true);
  for (const id of [15, 16]) {
    const original = before.nodes.find(n => n.id === id);
    const moved = network.nodes.find(n => n.id === id);
    for (let i = 0; i < 3; i++) {
      const error = moved.position[i] - original.position[i] - delta[i];
      assert.ok(Math.abs(error) < 1e-9, `N${id} ${"XYZ"[i]} differs by ${error} m`);
    }
    // Exclude the verified coordinates from the exact comparison of everything else.
    moved.position = original.position;
  }
  assert.deepEqual(network, before);
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  await ready(page);
  assert.deepEqual((await save(page)).network, before);
});

async function usePlane(plane,origin,u,v) {
  for (const [key,id] of Object.entries({origin,u,v}))
    await plane.locator('[name="plane-'+key+'"]').selectOption(String(id));
  await plane.locator("[data-plane-use]").click();
}

test("changing the datum does not create a point edit, an invalid frame blocks apply and N follows U cross V", async t=>{
  const p=await open(t);
  p.setDefaultTimeout(17000);
  await p.setViewportSize({width:1560,height:980});
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.locator("#network-title").filter({hasText:"HX-201"}).waitFor();
  await ready(p);
  const before=(await save(p)).network;
  await p.selectOption("#quick-select","node:62");
  await p.click("#btn-move-node");
  const panel=p.locator(".move-draft"), plane=panel.locator("details.move-plane");
  const submit=panel.locator("[type=submit]");
  const coords=()=>panel.locator(".move-coords input").evaluateAll(list=>list.map(el=>el.valueAsNumber));
  await plane.locator("summary").click();
  await usePlane(plane,60,59,1);
  assert.deepEqual(await coords(),[8,0,-8]);
  await panel.getByLabel("Move U (m)").fill("8");
  assert.ok(await submit.isDisabled());
  await panel.getByLabel("Move N (m)").fill("-8.25");
  assert.ok(await submit.isEnabled());
  await usePlane(plane,61,62,63);
  assert.ok(await submit.isDisabled());
  assert.ok(await plane.getByRole("alert").innerText());
  await plane.locator("[data-plane-clear]").click();
  assert.deepEqual(await coords(),[8.25,8,5.5]);
  await usePlane(plane,60,1,59);
  assert.equal((await coords())[2],8.25);
  await usePlane(plane,60,59,1);
  if(process.env.PLANE_SHOTS) await p.waitForSelector("#toast-stack .toast",{state:"detached"});
  if(process.env.PLANE_SHOTS) await p.screenshot({path:process.env.PLANE_SHOTS+"/station.png"});
  await panel.getByLabel("Move N (m)").press("Enter");
  await p.waitForSelector("#btn-undo:enabled");
  await ready(p);
  const expected=structuredClone(before);
  expected.nodes.find(n=>n.id===62).position=[8.25,8,5.5];
  assert.deepEqual((await save(p)).network,expected);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network,before);
});

test("oblique drag is along U, a partial plant snap keeps YZ and Escape discards the draft", async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1580,height:1050});
  await p.setInputFiles("#file-upload",example);
  await p.locator("#network-title").filter({hasText:"HX-201"}).waitFor();
  await ready(p);
  const before=(await save(p)).network;
  const start=before.nodes.find(n=>n.id===15).position;
  await p.selectOption("#quick-select","node:15");
  await p.click("#btn-move-node");
  const panel=p.locator(".move-draft"), plane=panel.locator("details.move-plane");
  await plane.locator("summary").click();
  await usePlane(plane,9,12,8);
  const arm=p.locator(".move-overlay svg > line").nth(-4);
  const delta=await arm.evaluate(l=>[l.x2.baseVal.value-l.x1.baseVal.value,l.y2.baseVal.value-l.y1.baseVal.value]);
  const handle=await p.getByLabel("Drag U",{exact:true}).boundingBox();
  const x=handle.x+handle.width/2, y=handle.y+handle.height/2;
  await p.mouse.move(x,y);
  await p.mouse.down();
  await p.mouse.move(x+delta[0]*.25,y+delta[1]*.25,{steps:4});
  await p.mouse.up();
  const coords=()=>panel.locator(".move-coords input").evaluateAll(list=>list.map(el=>el.valueAsNumber));
  await plane.locator("[data-plane-clear]").click();
  const moved=await coords();
  const along=Math.hypot(moved[1]-start[1],moved[2]-start[2]);
  assert.ok(along>0);
  assert.ok(Math.abs(along*100-Math.round(along*100))<1e-8);
  assert.equal(moved[0],start[0]);
  assert.ok(Math.abs((moved[1]-start[1])*7-(moved[2]-start[2])*8)<1e-9);
  await plane.locator("[data-plane-use]").click();
  await panel.getByText("Snap to geometry").click();
  await panel.getByLabel("Snap axes").selectOption("X");
  const ref=panel.getByLabel("Snap target");
  await ref.fill("N9");
  await ref.press("Enter");
  await plane.locator("[data-plane-clear]").click();
  assert.deepEqual(await coords(),[7.5,moved[1],moved[2]]);
  await p.keyboard.press("Escape");
  assert.ok(await panel.isHidden());
  assert.deepEqual((await save(p)).network,before);
});

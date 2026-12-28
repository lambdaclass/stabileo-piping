import test from "node:test";
import assert from "node:assert/strict";
import { download, open, save } from "./workbench.mjs";

async function riser(t) {
  const p = await open(t);
  await p.setViewportSize({width:1400,height:900});
  await p.setInputFiles("#file-upload","../docs/examples/pressure-3d.json");
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent==="Offset riser with two frictional rests");
  const baseline = await save(p);
  await p.locator('[data-network-command="evaluateExpansionJoints"]').evaluate(b=>b.click());
  const panel = p.locator("#command-result");
  await panel.getByLabel("Pipe segment").selectOption("1");
  return {p,baseline,panel};
}

async function shot(p, name) {
  if (process.env.JOINT_SHOTS)
    await p.screenshot({path:process.env.JOINT_SHOTS+"/"+name+".png"});
}

test("a thrust screen sends nominal pressure, invalidates old rows, and never evaluates absent movements",async t=>{
  const {p,panel} = await riser(t);
  const run = panel.getByText("Calculate thrust",{exact:true});
  const area = panel.getByLabel(/Effective bellows area/);
  const screen = panel.locator(".surge-results");
  await run.click();
  assert.equal(await screen.locator("tbody tr").count(),0);
  await area.fill("200");
  await run.click();
  const thrust = screen.locator("tbody tr").first().locator("td").nth(3);
  assert.equal(Number(await thrust.innerText()),2);
  assert.match(await screen.innerText(),/LOW/);
  await panel.getByLabel(/Nominal pressure/).selectOption("1");
  assert.equal(await screen.innerText(),"");
  await panel.getByLabel("Joint type").selectOption("gimbal");
  assert.ok(await panel.getByText("View joint in 3D…").isDisabled());
  await run.click();
  assert.equal(Number(await thrust.innerText()),160);
  assert.match(await screen.innerText(),/HIGH/);
  assert.match(await screen.innerText(),/Movement and tie-rod loads were not evaluated/);
  assert.doesNotMatch(await screen.innerText(),/\bpass\b/i);
  await area.fill("0");
  assert.equal(await screen.innerText(),"");
});

test("review both neutral assemblies, isolate motion guides and reopen a drawing without changing the solved model",async t=>{
  const {p,panel,baseline} = await riser(t);
  const inspect = panel.getByText("View joint in 3D…");
  await inspect.click();
  const dialog = p.getByRole("dialog",{name:"Single bellows"});
  const draw = p.locator(".joint-view");
  const input = k=>draw.locator('[name="'+k+'"]');
  const saveButton = draw.getByText("Save drawing");
  const exportFile = async()=>JSON.parse(await download(p,()=>saveButton.click()));
  const reload = async data=>draw.locator('[type="file"]').setInputFiles({
    name:"joint.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(data))});
  await dialog.waitFor();
  assert.equal(await draw.locator('[data-layer="axial"] b').innerText(),"—");
  await input("lengthMm").fill("400");
  await input("bellowsOdMm").fill("225");
  await input("axialMm").fill("25");
  await input("angularMrad").fill("130");
  await input("lateralMm").fill("46");
  const canvas = draw.locator("canvas");
  const neutral = await canvas.screenshot();
  await shot(p,"07-bellows");
  await draw.getByRole("button",{name:"Right face",exact:true}).click();
  assert.notDeepEqual(await canvas.screenshot(),neutral);
  await canvas.press("ArrowLeft");
  assert.notDeepEqual(await canvas.screenshot(),neutral);
  await canvas.press("Home");
  await draw.locator('[data-layer="axial"]').click();
  assert.match(await draw.innerText(),/Two planes/);
  await input("lateralMm").fill("");
  const saved = await exportFile();
  assert.equal(saved.drawing.lengthMm,400);
  assert.equal(saved.drawing.axialMm,25);
  assert.equal(saved.drawing.angularMrad,130);
  assert.ok(!("lateralMm" in saved.drawing));
  await input("lengthMm").fill("10");
  assert.ok(await saveButton.isDisabled());
  assert.ok(await canvas.isHidden());
  await p.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  await inspect.click();
  await dialog.waitFor();
  await reload(saved);
  await p.waitForFunction(()=>document.querySelector('[name="angularMrad"]').value==="130");
  assert.deepEqual(await exportFile(),saved);
  await draw.getByText("Close",{exact:true}).click();
  await panel.getByLabel("Joint type").selectOption("tiedUniversal");
  await inspect.click();
  await p.getByRole("dialog",{name:"Tied universal"}).waitFor();
  await reload(saved);
  await draw.getByRole("alert").waitFor();
  assert.match(await draw.innerText(),/orientation, OD/);
  assert.equal(await input("axialMm").inputValue(),"");
  await input("lateralMm").fill("60");
  await draw.getByRole("button",{name:"Side",exact:true}).click();
  await draw.getByRole("button",{name:"Isometric",exact:true}).click();
  await shot(p,"08-tied");
  await p.setViewportSize({width:390,height:820});
  assert.ok(await draw.evaluate(d=>d.scrollWidth<=d.clientWidth));
  await draw.getByText("Close",{exact:true}).click();
  await p.setViewportSize({width:1400,height:900});
  const after = await save(p);
  assert.deepEqual(after.network,baseline.network);
  assert.ok(after.evaluation);
  assert.deepEqual(after.evaluation,baseline.evaluation);
});

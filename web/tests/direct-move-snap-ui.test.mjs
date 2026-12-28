import {test} from "node:test";
import assert from "node:assert/strict";
import {open,save} from "./workbench.mjs";

test("Pick in view keeps Move active, previews one axis from a run, applies and undoes once",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1560,height:970});
  await p.selectOption("#quick-select","node:14");
  const before=(await save(p)).network;
  const panel=p.locator(".move-draft");
  const start=async()=>{
    await p.click("#btn-move-node");
    await panel.getByText("Snap to geometry").click();
  };
  const pick=panel.getByRole("button",{name:"Pick in view"});
  const mark=p.locator(".move-snap-mark");
  const info=panel.locator(".plant-snap output");
  const ref=panel.getByLabel("Snap target");
  const box=panel.getByLabel("Box centre or face");
  const axes=panel.getByLabel("Snap axes");
  const apply=panel.locator("[type=submit]");
  const xyz=()=>panel.locator(".move-coords input").evaluateAll(items=>items.map(i=>i.valueAsNumber));
  await start();
  await pick.click();
  await p.locator(".viewer-label.obstacle:visible").first().click();
  assert.equal(await box.inputValue(),"B1");
  assert.equal(await ref.inputValue(),"B1");
  assert.match(await info.innerText(),/Centre B1/);
  await pick.click();
  // Label picks use the same viewer callback as the model itself.
  await p.locator('.viewer-label.node[title^="12 ·"]').click();
  assert.equal(await ref.inputValue(),"N12");
  assert.equal(await box.locator("option:checked").innerText(),"Box centre or face…");
  assert.equal(await p.inputValue("#quick-select"),"node:14");
  assert.match(await panel.locator(".move-note").innerText(),/merge/);
  assert.ok(await apply.isDisabled());
  await ref.fill("E999");
  await ref.press("Enter");
  assert.match(await info.innerText(),/Unknown run E999/);
  assert.ok(await mark.isHidden());
  await pick.click();
  await p.keyboard.press("Escape");
  assert.ok(await panel.isHidden());
  await start();
  assert.deepEqual(await xyz(),[16,2.5,3.2]);

  // Locate the centre of E13 in the initial plant view by projecting the
  // original run via the manual Z snap. Its Z already equals N14's Z.
  await axes.selectOption("Z");
  await ref.fill("E13");
  await ref.press("Enter");
  const target=await mark.evaluate(el=>{
    const m=new DOMMatrix(getComputedStyle(el).transform);
    const rect=el.parentElement.getBoundingClientRect();
    return {x:rect.x+m.e,y:rect.y+m.f};
  });
  await axes.selectOption("X");
  await pick.click();
  const stage=await p.locator(".move-overlay").boundingBox();
  await p.mouse.click(stage.x+stage.width/2,stage.y+40);
  assert.match(await info.innerText(),/No target/);
  await p.mouse.move(target.x,target.y);
  assert.match(await info.innerText(),/Midpoint E13.*X\s+13.75, 0, 3.2 m/);
  assert.deepEqual(await xyz(),[16,2.5,3.2]);
  assert.ok(await apply.isDisabled());
  await p.mouse.click(target.x,target.y);
  assert.equal(await ref.inputValue(),"E13");
  assert.equal(await box.locator("option:checked").innerText(),"Box centre or face…");
  assert.deepEqual(await xyz(),[13.75,2.5,3.2]);
  assert.ok(await apply.isEnabled());
  assert.deepEqual((await save(p)).network,before);
  await apply.click();
  await p.waitForSelector("#btn-undo:enabled");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const expected=structuredClone(before);
  expected.nodes.find(n=>n.id===14).position[0]=13.75;
  assert.deepEqual((await save(p)).network,expected);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(p)).network,before);
});

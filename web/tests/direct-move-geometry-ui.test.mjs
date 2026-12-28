import {test} from "node:test";
import assert from "node:assert/strict";
import {open,save} from "./workbench.mjs";

test("Box faces and two-run picks preview, cancel and commit one undoable move",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({width:1560,height:970});
  await p.selectOption("#quick-select","node:14");
  const before=(await save(p)).network;
  const panel=p.locator(".move-draft");
  const ref=panel.getByLabel("Snap target");
  const mark=p.locator(".move-snap-mark");
  // A projected vertical SVG line has zero width even when drawn.
  const outlines=()=>p.locator(".move-snap-outline").evaluateAll(lines=>
    lines.filter(el=>getComputedStyle(el).display!=="none" && el.getTotalLength()>0).length);
  const output=panel.locator(".plant-snap output");
  const pick=panel.getByRole("button",{name:"Pick in view"});
  const apply=panel.locator("[type=submit]");
  const xyz=()=>panel.locator(".move-coords input").evaluateAll(inputs=>inputs.map(el=>el.valueAsNumber));
  const start=async()=>{
    await p.click("#btn-move-node");
    await panel.getByText("Snap to geometry").click();
  };
  // Project the public example's geometry through the current camera. Discard
  // this temporary draft before exercising the mouse-only workflow.
  await start();
  const project=async key=>{
    await ref.fill(key);
    await ref.press("Enter");
    return mark.evaluate(el=>{
      const m=new DOMMatrix(getComputedStyle(el).transform);
      const rect=el.parentElement.getBoundingClientRect();
      return [rect.x+m.e,rect.y+m.f];
    });
  };
  const side=await project("B1+X"), top=await project("B1+Z");
  const run=await project("E16"), other=await project("E12"), crossing=await project("E17");
  await panel.getByText("Cancel").click();
  await start();
  const initial=[16,2.5,3.2];
  await panel.getByLabel("Snap axes").selectOption("X");
  await panel.getByLabel("Pick mode").selectOption("face");
  await pick.click();
  await p.mouse.move(...top);
  assert.equal(await mark.innerText(),"Face B1+Z");
  await p.mouse.move(...side);
  assert.equal(await mark.innerText(),"Face B1+X");
  assert.equal(await outlines(),4);
  assert.deepEqual(await xyz(),initial);
  await p.mouse.click(...side);
  assert.equal(await ref.inputValue(),"B1+X");
  assert.equal(await panel.getByLabel("Box centre or face").inputValue(),"B1+X");
  assert.deepEqual(await xyz(),[13,2.5,3.2]);
  assert.ok(await apply.isEnabled());
  await panel.getByText("Cancel").click();

  await start();
  assert.deepEqual(await xyz(),initial);
  await panel.getByLabel("Pick mode").selectOption("crossing");
  await pick.click();
  await p.mouse.click(...other);
  await panel.getByRole("button",{name:"Stop picking"}).click();
  assert.ok(await mark.isHidden());
  await pick.click();
  await p.mouse.click(...run);
  assert.match(await output.innerText(),/First run E16/);
  await p.mouse.click(...run);
  assert.match(await output.innerText(),/different run/);
  await p.mouse.click(...other);
  assert.match(await output.innerText(),/do not intersect in 3D/);
  assert.equal(await ref.inputValue(),"");
  assert.ok(await apply.isDisabled());
  await panel.getByLabel("Snap axes").selectOption("Z");
  await p.mouse.move(...crossing);
  assert.match(await output.innerText(),/Crossing E16\/E17.*Z\s+16, 5, 7 m/);
  assert.equal(await outlines(),2);
  assert.deepEqual(await xyz(),initial);
  await p.mouse.click(...crossing);
  assert.equal(await ref.inputValue(),"E16/E17");
  assert.equal(await p.inputValue("#quick-select"),"node:14");
  assert.deepEqual(await xyz(),[16,2.5,7]);
  assert.deepEqual((await save(p)).network,before);
  await apply.click();
  await p.waitForSelector("#btn-undo:enabled");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const expected=structuredClone(before);
  expected.nodes.find(n=>n.id===14).position[2]=7;
  assert.deepEqual((await save(p)).network,expected);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(p)).network,before);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

async function start(t, input, edge, side, drawingPoint) {
  const p = await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1480,height:950});
  const imported = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-"))
    .then(w => w.waitForEvent("close"));
  await p.setInputFiles("#file-upload",input);
  await imported;
  const before = await save(p);
  // A distinct start point catches accidental selection of the endpoint for drawing.
  await p.selectOption("#quick-select","node:"+drawingPoint);
  await p.click("#pipe-stress");
  const row = p.locator('#line-table tr[data-select-edge="'+edge+'"]');
  const pick = row.locator(".row-select");
  const end = row.locator('button[data-end="'+side+'"]');
  const sheet = p.locator("#node-sheet");
  const selected = async () => {
    assert.equal(await p.inputValue("#quick-select"),"edge:"+edge);
    assert.equal(await p.inputValue("#add-from-node"),String(drawingPoint));
    assert.equal(await pick.getAttribute("aria-pressed"),"true");
  };
  const target = async id => {
    const field = sheet.getByLabel("N"+id+" Support",{exact:true});
    await field.waitFor({state:"visible"});
    assert.equal(await sheet.getByLabel("Filter nodes").inputValue(),"N"+id);
    assert.equal(await sheet.locator("tbody tr").count(),1);
    assert.ok(await field.evaluate(e=>e===document.activeElement));
    await selected();
    return field;
  };
  const returned = async () => {
    await sheet.waitFor({state:"detached"});
    await end.and(p.locator(":focus")).waitFor({state:"visible"});
    assert.equal(await p.getAttribute("#pipe-stress","aria-pressed"),"true");
    await selected();
  };
  return {p,before,pick,end,sheet,target,returned};
}

test("To keeps a free node with a linked restraint locked", async t => {
  const {p,before,pick,target,returned} = await start(t,"../docs/examples/rotation-seated-arm.json",1,"to",6);
  await pick.click();
  await pick.press("ArrowRight");
  const support = await target(2);
  assert.equal(await support.inputValue(),"Free");
  assert.ok(!await support.isEditable());
  assert.match(await support.getAttribute("title"),/Linked restraint/);
  await p.keyboard.press("Escape");
  await returned();
  const inline = p.locator('#line-table [data-edge="1"][data-edit="sup"]');
  await inline.focus();
  await inline.selectOption("rest");
  await p.locator(".toast").filter({hasText:/Linked restraint/}).waitFor();
  assert.equal(await inline.inputValue(),"free");
  assert.ok(await inline.evaluate(el=>el===document.activeElement));
  assert.equal(await pick.getAttribute("aria-pressed"),"true");
  assert.deepEqual((await save(p)).network,before.network);
});

test("From opens the protected XML restraint on geometry alone and leaves results withheld", async t => {
  const xml = await readFile("../docs/examples/commercial-review/DEMO_INPUT.XML","utf8");
  const input = {name:"DEMO_INPUT.XML",mimeType:"text/xml",buffer:Buffer.from(xml.replaceAll('TYPE="0"','TYPE="2"'))};
  const {p,before,pick,sheet,target,returned} = await start(t,input,1,"from",30);
  assert.equal(before.evaluation,undefined);
  await pick.click();
  await pick.press("ArrowLeft");
  const support = await target(10);
  assert.ok(!await support.isEditable());
  assert.match(await support.getAttribute("title"),/Directional stiffness/);
  assert.match(await sheet.locator(".worksheet-geometry").innerText(),/Geometry only/);
  await sheet.locator('[data-action="cancel"]').click();
  await returned();
  assert.ok(await p.isDisabled("#btn-export-md"));
  assert.equal(await p.locator("#case-select option").count(),0);
  const after = await save(p);
  assert.equal(after.evaluation,undefined);
  assert.deepEqual(after.network,before.network);
});

test("applying a tag on a 240-run line returns to the same From button after the solve", async t => {
  const input = {name:"window.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network:line(240,8)}))};
  const {p,before,pick,end,sheet,target,returned} = await start(t,input,120,"from",2);
  assert.equal(await p.locator('#line-table [data-edge="120"][data-edit="x"]').count(),0);
  await pick.evaluate(el=>el.scrollIntoView({block:"center"}));
  await end.click();
  const support = await target(120);
  assert.equal(await support.inputValue(),"Free");
  assert.ok(await support.isEditable());
  await sheet.getByLabel("N120 Tag",{exact:true}).fill("Reviewed inlet");
  await sheet.locator('[data-action="apply"]').click();
  await returned();
  assert.ok(await p.isEnabled("#btn-export-md"));
  const expected = structuredClone(before.network);
  expected.nodes.find(n=>n.id===120).name="Reviewed inlet";
  const after = await save(p);
  assert.ok(after.evaluation);
  assert.deepEqual(after.network,expected);
});

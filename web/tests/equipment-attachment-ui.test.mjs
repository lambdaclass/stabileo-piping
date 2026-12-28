import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { download, open, save } from "./workbench.mjs";
import { hx201Glb } from "./hx201-glb.mjs";

const render = (p, owner) => p.waitForFunction(id => document.querySelector("#viewport-stage").dataset.equipmentGlb === id, owner);
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state:"attached" });
const openEditor = async p => {
  await p.click("#project-catalog");
  await p.click("#catalog-editor [data-equipment-glb]");
  return p.locator("#equipment-glb");
};
const shots = process.env.GLB_SHOTS;
async function attach(p) {
  const d = await openEditor(p);
  await d.locator("select").selectOption((await d.locator("option").filter({hasText:"HX-201"}).first().getAttribute("value")));
  await d.locator('[name=glb]').setInputFiles({name:"HX-201.glb", mimeType:"model/gltf-binary", buffer:hx201Glb()});
  await d.locator('[name=source]').fill("Synthetic HX-201");
  await d.locator('[name=revision]').fill("A");
  await d.locator("[data-metrics]").filter({hasText:"4216 triangles"}).waitFor();
  if(shots) await d.screenshot({path:shots+"/preview.png"});
  await d.locator("[type=submit]").click();
  await d.waitFor({state:"detached"});
}

test("a GLB shell previews, attaches and round-trips independently of the project and solve", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1540,height:960});
  const project = fileURLToPath(new URL("../../docs/examples/cooling-water-review.json",import.meta.url));
  await p.setInputFiles("#file-upload",project);
  await p.locator("#network-title").filter({hasText:"HX-201"}).waitFor();
  await ready(p);
  const before=await save(p);
  const external=[];
  p.on("request", r=>{ if(/^https?:/.test(r.url()) && !r.url().startsWith("http://workbench.test/")) external.push(r.url()); });
  await attach(p);
  await render(p,"18");
  await p.click("#btn-zoom-selection");
  await p.selectOption("#quick-select","");
  await p.waitForSelector("#toast-stack .toast", {state:"detached"});
  if(shots) await p.screenshot({path:shots+"/mounted.png"});
  // The zoom target is the middle of the imported body, far from the nozzle.
  const rect=await p.locator("#viewport-stage canvas").first().boundingBox();
  await p.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
  await p.waitForFunction(()=>document.querySelector("#quick-select").value==="node:18");
  assert.match(await p.innerText("#selection-readout"), /Synthetic HX-201/);
  const after=await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
  assert.equal(JSON.stringify(after).includes("trianglesMm"),false);
  const editor=p.locator("#catalog-editor");
  await p.click("#project-catalog");
  const text=await download(p,()=>editor.locator("[data-export]").click());
  const data=JSON.parse(text);
  assert.equal(data.equipmentMeshes[0].trianglesMm.length,4216*9);
  assert.equal(data.equipmentMeshes[0].source,"Synthetic HX-201");
  await editor.locator("[data-equipment-glb]").click();
  const d=p.locator("#equipment-glb");
  assert.equal(await d.locator("select").inputValue(),"18");
  await d.locator("[type=file]").setInputFiles({name:"HX-201.glb",mimeType:"model/gltf-binary",buffer:Buffer.from("bad")});
  await d.getByRole("alert").filter({hasText:"GLB"}).waitFor();
  assert.ok(await d.locator("[type=submit]").isDisabled());
  await d.locator("[data-cancel]").click();
  assert.equal(await download(p,()=>editor.locator("[data-export]").click()),text);
  await editor.locator("[data-equipment-glb]").click();
  await d.locator("[data-remove]").click();
  await render(p,"");
  await p.setInputFiles("#catalog-file",{name:"HX.json",mimeType:"application/json",buffer:Buffer.from(text)});
  await render(p,"18");
  await p.setInputFiles("#file-upload",project);
  await render(p,"");
  assert.deepEqual(external,[]);
});

test("a shared exchanger has one shell, an incompatible edit removes it, undo recovers the catalog", async t => {
  const p=await open(t);
  await p.setViewportSize({width:1480,height:950});
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.locator("#network-title").filter({hasText:"HX-201"}).waitFor();
  await ready(p);
  await attach(p);
  await render(p,"17");
  await p.click("#btn-plant-equipment");
  const register=p.locator("#plant-equipment"), d=p.locator("#equipment-sheet");
  await register.locator("[data-batch]").click();
  for(const node of [17,46]) {
    await d.getByLabel("N"+node+" Length",{exact:true}).fill("3100");
    await d.getByLabel("N"+node+" Projection",{exact:true}).fill("450");
  }
  await d.locator("[data-stage]").click();
  await register.locator("[data-apply]").click();
  await ready(p);
  await render(p,"");
  await p.click("#btn-undo");
  await ready(p);
  await render(p,"17");
  await p.click("#btn-redo");
  await ready(p);
  await render(p,"");
});

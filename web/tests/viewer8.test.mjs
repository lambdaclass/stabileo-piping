import {test} from "node:test";
import assert from "node:assert/strict";
import {Vector3} from "three";
import {open,save} from "./workbench.mjs";
import {buildSupport} from "../src/viewer-components.ts";

test("guide and stop faces move by the specified clearance on either side",()=>{
  function distances(kind,vertical,gap) {
    const coords=[];
    const along = kind==="guide" ? "y" : vertical ? "z" : "x";
    buildSupport({add(finish,geometry,frame){
      geometry.applyMatrix4(frame);
      geometry.computeBoundingBox();
      const {min,max}=geometry.boundingBox;
      // On a four-sided riser guide the bolts on the X plates also have
      // nonzero Y coordinates. Probe the Y faces on the centre plane.
      const onPlane = kind!=="guide" || (min.x<=0 && max.x>=0);
      if(onPlane && finish==="support" && (max[along]<0 || min[along]>0)) coords.push(min[along]>0?min[along]:max[along]);
      geometry.dispose();
    }},kind,new Vector3(),vertical ? new Vector3(0,0,1):new Vector3(1,0,0),.1,-2,4,0,"node:4",false,gap);
    return [-1,1].map(s=>Math.min(...coords.map(x=>s*x).filter(x=>x>0)));
  }
  for(const kind of ["guide","lineStop"]) for(const vertical of [false,true]) {
    const a=distances(kind,vertical,0), b=distances(kind,vertical,.007);
    for(const i of [0,1]) {
      assert.ok(Math.abs(a[i]-(kind==="guide"?.1:.04))<1e-7);
      assert.ok(Math.abs(b[i]-a[i]-.007)<1e-7,kind+" "+vertical+" "+a+" "+b);
    }
  }
});

test("Move previews and cancels a drag, rejects a collapsed pipe, solves and undoes",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1440,height:820});
  const before=(await save(p)).network;
  const node=before.nodes.find(n=>n.id===14);
  await p.selectOption("#quick-select","node:14");
  await p.click("#btn-move-node");
  const z=p.getByLabel("Move Z (m)");
  const box=await p.getByLabel("Drag Z").boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await p.mouse.move(x,y);
  await p.mouse.down();
  await p.mouse.move(x,y-30,{steps:5});
  await p.mouse.up();
  assert.ok(Number(await z.inputValue())>node.position[2]);
  await p.keyboard.press("Escape");
  assert.equal(await z.count(),0);
  assert.deepEqual((await save(p)).network,before);
  await p.click("#btn-move-node");
  const edge=before.edges.find(e=>e.from===14 || e.to===14);
  const other=before.nodes.find(n=>n.id===(edge.from===14?edge.to:edge.from));
  for (const [i,axis] of ["X","Y","Z"].entries())
    await p.getByLabel("Move "+axis+" (m)").fill(String(other.position[i]));
  assert.ok(await p.locator(".move-draft [type=submit]").isDisabled());
  await p.click(".move-draft [type=button]");
  await p.click("#btn-move-node");
  await z.fill(String(node.position[2]+.02));
  await p.click(".move-draft [type=submit]");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const moved=(await save(p)).network;
  assert.equal(moved.nodes.find(n=>n.id===14).position[2],node.position[2]+.02);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(p)).network,before);
  await p.selectOption("#quick-select","edge:"+edge.id);
  await p.click("#btn-move-node");
  const length=p.getByLabel("Run length (m)");
  const old=Number(await length.inputValue());
  await length.fill(String(old+.2));
  assert.equal(await p.locator(".move-draft [type=submit]").isDisabled(),false);
  await p.click(".move-draft [type=button]");
  assert.deepEqual((await save(p)).network,before);
});

test("Move saves guide millimetres as metres and preserves the fixed endpoint when sizing",async t=>{
  const p=await open(t);
  const solved=()=>p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const before=(await save(p)).network;
  const at=(net,id)=>net.nodes.find(n=>n.id===id);
  await p.selectOption("#quick-select","node:12");
  await p.click("#btn-move-node");
  const gap=p.locator(".move-draft").getByLabel("Gap (mm)",{exact:true});
  await gap.fill("-1");
  assert.ok(await p.isDisabled(".move-draft [type=submit]"));
  await gap.fill("7.5");
  await p.click(".move-draft [type=submit]");
  await solved();
  const edited=(await save(p)).network;
  const support=at(edited,12).support;
  assert.equal(support.clearance_m??support.clearanceM,.0075);
  assert.deepEqual(at(edited,12).position,at(before,12).position);
  const edge=edited.edges.find(e=>e.from===14 || e.to===14);
  await p.selectOption("#quick-select","edge:"+edge.id);
  await p.click("#btn-move-node");
  await p.getByLabel("Moving node").selectOption("14");
  const length=p.getByLabel("Run length (m)");
  const target=Number(await length.inputValue())+.05;
  await length.fill(String(target));
  await p.click(".move-draft [type=submit]");
  await solved();
  const resized=(await save(p)).network;
  const other=edge.from===14?edge.to:edge.from;
  assert.deepEqual(at(resized,other),at(edited,other));
  const delta=at(resized,14).position.map((v,i)=>v-at(resized,other).position[i]);
  assert.ok(Math.abs(Math.hypot(...delta)-target)<1e-9);
  await p.click("#btn-undo");
  await solved();
  assert.deepEqual((await save(p)).network,edited);
});

test("Compare both deformed shapes, change projection and leave the split without editing",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1500,height:820});
  const before=(await save(p)).network;
  await p.selectOption("#case-select","ope:OPE1");
  await p.click("#btn-deformed");
  assert.ok(await p.isDisabled("#btn-compare-split"));
  await p.selectOption("#deform-compare","sus:OPE1");
  await p.click("#btn-compare-split");
  const legend=p.locator(".split-legend");
  assert.equal((await legend.innerText()).match(/Max \|u\| [\d.]+ mm/g)?.length,2);
  assert.match(await legend.innerText(),/OPE.*\n.*SUS/s);
  assert.equal(await p.isVisible(".viewer3d-labels-overlay"),false);
  await p.click("#btn-projection");
  await p.click("#btn-deform-animate");
  await p.click("#btn-deform-animate");
  await p.setViewportSize({width:1356,height:691});
  const [file]=await Promise.all([p.waitForEvent("download"),p.locator("#btn-export-png").evaluate(b=>b.click())]);
  assert.match(file.suggestedFilename(),/\.png$/);
  await p.selectOption("#deform-compare","");
  assert.equal(await legend.isVisible(),false);
  assert.equal(await p.getAttribute("#btn-compare-split","aria-pressed"),"false");
  await p.click("#btn-deformed");
  assert.deepEqual((await save(p)).network,before);
});

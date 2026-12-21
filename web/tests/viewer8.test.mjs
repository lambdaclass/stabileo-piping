import {test} from "node:test";
import assert from "node:assert/strict";
import {OrthographicCamera,PerspectiveCamera,Vector3,Vector4} from "three";
import {clipDraftLink} from "../src/direct-move.ts";
import {ViewportControls} from "../src/viewport-controls.ts";
import {open,save} from "./workbench.mjs";
import {buildSupport} from "../src/viewer-components.ts";

test("zoom stays under the cursor and panning tracks the mouse in either pane",()=>{
  for (const perspective of [false,true]) for (const pane of [null,0,1]) {
    const width=pane===null?960:480, height=600, left=122, top=28;
    const camera=perspective ? new PerspectiveCamera(45,width/height,.1,100)
      : new OrthographicCamera(-width/2,width/2,height/2,-height/2,.1,100);
    camera.position.z=10;
    const controls=new ViewportControls(camera);
    controls.domElement={clientWidth:960,clientHeight:height,getBoundingClientRect:()=>({left,top,width:960,height})};
    controls.zoomToCursor=true;
    controls.split=pane!==null;
    camera.updateMatrixWorld();
    const cursor=new Vector3(.36,-.25,new Vector3().project(camera).z);
    const point=cursor.clone().unproject(camera);
    controls._handleMouseWheel({clientX:left+(pane??0)*width+(1+cursor.x)*width/2,
      clientY:top+(1-cursor.y)*height/2,deltaY:-250});
    camera.updateMatrixWorld();
    const after=point.clone().project(camera);
    assert.ok(Math.hypot(after.x-cursor.x,after.y-cursor.y)<1e-8);
    // Perspective pans are defined at the new target depth after dollying.
    const target=controls.target.clone();
    controls.pan(35,20);
    controls.update();
    camera.updateMatrixWorld();
    const moved=target.project(camera);
    assert.ok(Math.abs(moved.x*width/2-35)<1e-7);
    assert.ok(Math.abs(-moved.y*height/2-20)<1e-7);
  }
});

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

test("Move clips links at the near plane before projecting a neighbour behind the eye",()=>{
  const camera=new PerspectiveCamera(45,1,.1,100);
  const clip=z=>new Vector4(.01,0,z,1).applyMatrix4(camera.projectionMatrix);
  const [,end]=clipDraftLink(clip(-1),clip(1));
  assert.ok(end.w>0 && Math.abs(end.z/end.w+1)<1e-10);
  assert.ok(end.x/end.w>0 && end.x/end.w<1);
  assert.equal(clipDraftLink(clip(1),clip(2)),undefined);
});

test("Move hides end-on axes, clips points behind the eye and preserves unrelated views",async t=>{
  const p=await open(t);
  await p.setViewportSize({width:1440,height:820});
  await p.selectOption("#quick-select","node:4");
  await p.selectOption("#case-select","ope:OPE1");
  await p.click("#btn-deformed");
  await p.click("#btn-move-node");
  assert.equal(await p.getAttribute("#btn-deformed","aria-pressed"),"true");
  await p.selectOption("#quick-select","node:14");
  await p.click("#btn-move-node");
  await p.click('[data-preset="top"]');
  await p.waitForFunction(()=>document.querySelector('[aria-label="Drag Z"]').hidden);
  // At the end of the top-view animation an axis-aligned SVG line has
  // zero bounding-box width or height, even with a visible stroke.
  const arms = await p.locator(".move-overlay line:not([stroke-dasharray])").evaluateAll(lines =>
    lines.map(line => line.checkVisibility() && line.getTotalLength() > 0 &&
      getComputedStyle(line).visibility === "visible"));
  assert.deepEqual(arms, [true, true, false]);
  assert.equal(await p.getByLabel("Drag X").isVisible(),true);
  await p.click('[data-preset="front"]');
  await p.waitForFunction(()=>document.querySelector('[aria-label="Drag Y"]').hidden);
  await p.click("#btn-projection");
  const y=p.getByLabel("Move Y (m)");
  const initial=await y.inputValue();
  await y.fill("-500");
  assert.equal(await p.locator(".move-handle:visible").count(),0);
  assert.equal(await p.locator(".move-overlay svg").isVisible(),false);
  await y.fill(initial);
  assert.ok(await p.getByLabel("Drag Z").isVisible());
});

test("Move protects the selected station from deletion and allows immediate undo",async t=>{
  const p=await open(t);
  await p.selectOption("#quick-select","edge:14");
  await p.locator("#btn-ed-split").evaluate(b=>b.click());
  await p.waitForSelector('#btn-ed-merge:enabled',{state:"attached"});
  const before=(await save(p)).network;
  await p.click("#btn-move-node");
  const box=await p.getByLabel("Drag Z").boundingBox();
  await p.mouse.move(box.x+13,box.y+13);
  await p.mouse.down();
  await p.mouse.move(box.x+13,box.y-12);
  await p.mouse.up();
  for(const key of ["Delete","Backspace"]) {
    await p.keyboard.press(key);
    assert.ok(await p.locator(".move-draft").isVisible());
  }
  assert.deepEqual((await save(p)).network,before);
  const result=await p.evaluate(()=>{
    const undo=document.querySelector("#btn-undo");
    document.querySelector(".move-draft").requestSubmit();
    const title=undo.title;
    undo.click();
    return title;
  });
  assert.match(result,/unsolved edit/);
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  assert.deepEqual((await save(p)).network,before);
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
  await p.locator(".move-draft").getByRole("button",{name:"Cancel",exact:true}).click();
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
  await p.locator(".move-draft").getByRole("button",{name:"Cancel",exact:true}).click();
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
  const metric=await legend.locator("span").allTextContents();
  await p.click("#btn-units");
  const english=await legend.locator("span").allTextContents();
  assert.equal(english.length,2);
  for (const [i,label] of english.entries()) {
    const mm=Number(metric[i].match(/Max \|u\| ([\d.]+) mm/)[1]);
    const inches=Number(label.match(/Max \|u\| ([\d.]+) in/)[1]);
    assert.ok(Math.abs(mm/25.4-inches)<.00052);
  }
  // Capture the text actually drawn on the output canvas, before PNG encoding.
  await p.evaluate(()=>{
    const proto=CanvasRenderingContext2D.prototype;
    const original=proto.fillText;
    window.pngLabels=[];
    proto.fillText=function(text,...args){
      if (text.includes("Max |u|")) window.pngLabels.push(text);
      return original.call(this,text,...args);
    };
  });
  const [file]=await Promise.all([p.waitForEvent("download"),p.locator("#btn-export-png").evaluate(b=>b.click())]);
  assert.match(file.suggestedFilename(),/\.png$/);
  assert.deepEqual(await p.evaluate(()=>window.pngLabels),english);
  await p.click("#btn-units");
  assert.equal((await legend.innerText()).match(/Max \|u\| [\d.]+ mm/g)?.length,2);
  await p.selectOption("#deform-compare","");
  assert.equal(await legend.isVisible(),false);
  assert.equal(await p.getAttribute("#btn-compare-split","aria-pressed"),"false");
  await p.selectOption("#deform-compare","sus:OPE1");
  await p.click("#btn-compare-split");
  await p.click("#btn-vectors");
  await p.locator(".review-overlay .mark-a").first().waitFor({state:"attached"});
  assert.equal(await legend.isVisible(),false);
  assert.equal(await p.getAttribute("#btn-compare-split","aria-pressed"),"false");
  await p.click("#btn-vectors");
  assert.deepEqual((await save(p)).network,before);
});

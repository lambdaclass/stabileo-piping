import test from "node:test";
import assert from "node:assert/strict";
import {open,save} from "./workbench.mjs";

const dialog=".plant-walk";
const tools=async p=>{ if(!await p.isVisible("#view-walk")) await p.click("#view-tools summary"); };
async function walk(p){
  await tools(p);
  await p.click("#view-walk");
  await p.locator("#drawing-view").filter({hasText:"WALK"}).waitFor({state:"attached"});
}
async function place(p,fields){
  await p.click(".walk-position");
  for (const [key,v] of Object.entries(fields)) await p.fill(dialog+" input[name="+key+"]",String(v));
  await p.click(dialog+" button[type=submit]");
  await p.waitForSelector(dialog+" form",{state:"hidden"});
}
async function shot(p,name){
  if (!process.env.WALK_SHOTS) return;
  await p.waitForSelector("#toast-stack .toast",{state:"detached"});
  await p.waitForTimeout(500);
  await p.screenshot({path:process.env.WALK_SHOTS+"/"+name+".png"});
}
async function camera(p,name){
  await tools(p);
  await p.fill("#view-name",name);
  await p.click("#view-save");
  return p.evaluate(n=>Object.keys(localStorage).filter(k=>k.startsWith("piping.views.v1."))
    .flatMap(k=>JSON.parse(localStorage[k])).find(([key])=>key===n)[1],name);
}

// OrbitControls recomputes the eye from spherical coordinates on each idle
// frame. Compare its position separately from the exact saved view settings.
function sameView(after,before){
  const eye=after.pose.eye;
  assert.ok(Math.hypot(...eye.map((v,i)=>v-before.pose.eye[i]))<1e-10);
  assert.deepEqual({...after,pose:{...after.pose,eye:before.pose.eye}},before);
}

test("walk at eye level, pause on blur and return to the station unchanged",async t=>{
  const p=await open(t);
  p.setDefaultTimeout(15000);
  await p.setViewportSize({width:1580,height:1020});
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.locator("#network-title").filter({hasText:"HX-201"}).waitFor();
  await p.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const before=await save(p);
  await p.selectOption("#quick-select","node:5");
  await p.waitForTimeout(750);
  const original=await camera(p,"Orbit");
  const builds=()=>p.getAttribute("#viewport-stage","data-scene-builds");
  const count=await builds();
  await walk(p);
  const read=()=>p.locator(".walk-readout").innerText();
  const start=await read();
  assert.match(start,/Z 1.65/);
  await place(p,{x:-1.8,y:-5.5,floor:0,height:1.65,yaw:39,pitch:0});
  await shot(p,"pump");
  await place(p,{x:1.25,y:-6.5,floor:0,height:1.65,yaw:81,pitch:-5});
  await shot(p,"pump2");
  await place(p,{x:10,y:-3.3,floor:0,height:1.65,yaw:46,pitch:14});
  await shot(p,"aisle");
  await place(p,{x:3,y:-.5,floor:0,height:1.7,yaw:0,pitch:8});
  await p.waitForFunction(()=>document.querySelector(".walk-readout").textContent.includes("Z 1.70"));
  await shot(p,"rack");
  const first=await read();
  await p.keyboard.down("w");
  await p.waitForFunction(v=>document.querySelector(".walk-readout").innerText!==v,first);
  await p.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await p.waitForTimeout(200);
  const paused=await read();
  await p.waitForTimeout(450);
  await p.keyboard.up("w");
  assert.equal(await read(),paused);
  assert.match(paused,/Y -0.50\s+Z 1.70/);
  await p.keyboard.down("ArrowRight");
  await p.waitForFunction(v=>document.querySelector(".walk-readout").innerText!==v,paused);
  await p.keyboard.up("ArrowRight");
  for(const key of ["a","s","d","m","1","Delete"]) await p.keyboard.press(key);
  assert.equal(await p.getAttribute("#btn-deformed","aria-pressed"),"false");
  const look=await p.locator(".walk-look").boundingBox();
  const x=look.x+look.width/2, y=look.y+look.height/2;
  const prior=await read();
  await p.mouse.move(x,y);
  await p.mouse.down();
  await p.mouse.move(x+100,y-75,{steps:4});
  await p.mouse.up();
  await p.waitForFunction(v=>document.querySelector(".walk-readout").innerText!==v,prior);
  await p.click(".walk-reset");
  await p.waitForFunction(v=>document.querySelector(".walk-readout").innerText===v,start);
  await p.click(".walk-position");
  await p.fill(dialog+" input[name=height]","-1");
  await p.click(dialog+" button[type=submit]");
  assert.ok(await p.isVisible(dialog+" form"));
  await p.keyboard.press("Escape");
  await p.waitForSelector(dialog+" form",{state:"hidden"});
  assert.equal(await read(),start);
  await p.keyboard.press("Escape");
  await p.waitForSelector(dialog,{state:"detached"});
  assert.equal(await builds(),count);
  sameView(await camera(p,"Return"),original);
  await p.click("#view-tools-close");
  const after=await save(p);
  assert.deepEqual(after.network,before.network);
  assert.deepEqual(after.evaluation,before.evaluation);
});

test("the walk restores a perspective after resizing and refuses a clipped model",async t=>{
  const p=await open(t);
  await p.selectOption("#quick-select","edge:4");
  await p.click("#btn-projection");
  await p.waitForTimeout(650);
  const prior=await camera(p,"Perspective");
  await walk(p);
  await p.setViewportSize({width:1430,height:840});
  await p.click(".walk-exit");
  const after=await camera(p,"Restored");
  sameView(after,prior);
  await p.click("#cut-selection");
  await p.click("#view-walk");
  assert.equal(await p.locator(dialog).count(),0);
  assert.match(await p.innerText("#view-message"),/Clear the section/);
});

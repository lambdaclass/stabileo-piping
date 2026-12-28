import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state:"attached" });
const next = p => p.evaluate(() => {
  const el = document.activeElement;
  return [el.id, el.value, el.selectionStart, el.selectionEnd];
});
const offsets = p => Promise.all(["x","y","z"].map(k => p.inputValue("#add-d"+k)));
const undo = async p => {
  await p.keyboard.press("Control+z");
  await p.waitForSelector("#btn-redo:enabled", { state:"attached" });
  await ready(p);
};

async function start(t, count=3) {
  const p = await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1480,height:950});
  await p.setInputFiles("#file-upload", count===3 ? "../docs/examples/pressure-tee.json" : {
    name:"line.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network:line(count,8)})),
  });
  await p.waitForFunction(title => document.querySelector("#network-title").textContent.startsWith(title),
    count===3 ? "Pressure tee" : "Straight DN150");
  await ready(p);
  const before = (await save(p)).network;
  await p.click("#pipe-stress");
  await p.click("[data-invoke=btn-add-pipe]");
  assert.equal(await p.evaluate(()=>document.activeElement.id),"add-from-node");
  await p.selectOption("#add-from-node",String(count+1));
  await p.fill("#add-dx","0");
  await p.fill("#add-dy","2");
  return {p,before};
}

for (const count of [3,240]) test(count+" elements · held Enter adds once, deliberate repeat reuses the last offsets", async t => {
  const {p} = await start(t,count);
  await p.keyboard.down("Enter");
  await ready(p);
  assert.deepEqual(await next(p),["add-dx","0",0,1]);
  await p.keyboard.down("Enter");
  await p.keyboard.up("Enter");
  await p.keyboard.press("Enter");
  await ready(p);
  assert.equal(await p.inputValue("#add-from-node"),String(count+2));
  assert.deepEqual(await offsets(p),["0","0","0"]);
  assert.equal((await save(p)).network.edges.length,count+1);
  if (process.env.APPEND_SHOTS && count===3) {
    await p.mouse.move(0,0);
    await p.locator("#add-pipe-tool").screenshot({path:process.env.APPEND_SHOTS+"/next.png"});
  }
  await p.click("#append-reuse");
  assert.deepEqual(await offsets(p),["0","2","0.0"]);
  assert.equal(await p.inputValue("#add-from-node"),String(count+2));
  await p.keyboard.press("Enter");
  await ready(p);
  const net = (await save(p)).network;
  assert.equal(net.edges.length,count+2);
  assert.deepEqual(net.nodes.slice(-2).map(n=>n.position[1]),count===3 ? [3,5] : [2,4]);
});

test("Undo and retry from ΔX recover the name and signed offsets. Editing ΔX restores native undo.", async t => {
  const {p} = await start(t);
  await p.fill("#add-node-name","Point 50");
  await p.fill("#add-dy","1,25");
  await p.keyboard.press("Enter");
  await ready(p);
  assert.deepEqual(await next(p),["add-dx","0",0,1]);
  await undo(p);
  assert.equal(await p.inputValue("#add-from-node"),"4");
  assert.equal(await p.inputValue("#add-node-name"),"Point 50");
  assert.deepEqual(await offsets(p),["0","1,25","0.0"]);
  await p.keyboard.press("Enter");
  await ready(p);
  await p.keyboard.type("7");
  assert.equal(await p.inputValue("#add-dx"),"7");
  await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await p.inputValue("#add-dx"),"0");
  const {network} = await save(p);
  assert.equal(network.edges.length,4);
  assert.deepEqual(network.nodes.at(-1).position,[1,2.25,0]);
  assert.equal(network.nodes.at(-1).name,"Point 50");
});

test("A worker preserves the next prefix and keeps the two revisions independent", async t => {
  const {p,before} = await start(t,240);
  // Hold the real worker script until the next input is in the form.
  const gate = Promise.withResolvers();
  t.after(()=>gate.resolve());
  await p.route("**/worksheet-solve.worker-*.js", async route => {
    await gate.promise;
    await route.fallback();
  },{times:1});
  await p.keyboard.press("Enter");
  await p.waitForSelector("#edit-solve[open]");
  assert.ok(await p.isDisabled("#append-submit"));
  assert.ok(await p.locator("#btn-save").evaluate(el=>!!el.closest("[inert]")));
  await p.keyboard.type("7,");
  await p.keyboard.press("Enter");
  assert.deepEqual(await next(p),["add-dx","7,",2,2]);
  if (process.env.APPEND_SHOTS) {
    await p.mouse.move(0,0);
    await p.locator("#add-pipe-tool").screenshot({path:process.env.APPEND_SHOTS+"/worker.png"});
  }
  gate.resolve();
  await ready(p);
  assert.deepEqual(await next(p),["add-dx","7,",2,2]);
  await p.keyboard.type("5");
  await p.keyboard.press("Enter");
  await ready(p);
  const {network} = await save(p);
  const [base, a, b] = network.nodes.slice(-3);
  assert.deepEqual([base.id,a.id,b.id],[241,242,243]);
  assert.deepEqual(a.position,[base.position[0],2,0]);
  assert.deepEqual(b.position,[a.position[0]+7.5,2,0]);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled",{state:"attached"});
  await ready(p);
  assert.equal(await p.inputValue("#add-from-node"),"242");
  assert.deepEqual((await save(p)).network.nodes.at(-1),{...a,hydraulic:before.nodes.at(-1).hydraulic});
  await p.click("#btn-undo");
  await p.waitForSelector("#revision-solve",{state:"detached"});
  await ready(p);
  assert.deepEqual((await save(p)).network,before);
  assert.equal(await p.inputValue("#add-from-node"),"241");
});

test("Stopping calculation keeps the proposed offset separate until the previous leg is solved", async t => {
  const {p} = await start(t,240);
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType:"application/javascript", body:'self.onmessage=()=>self.postMessage({stage:"solving"});',
  }),{times:1});
  await p.keyboard.press("Enter");
  await p.waitForSelector("#edit-solve[open]");
  await p.keyboard.type("0,25");
  await p.keyboard.press("Escape");
  await p.waitForSelector("#edit-solve",{state:"detached"});
  assert.ok(await p.isDisabled("#btn-export-md"));
  await p.keyboard.press("Enter");
  assert.match(await p.innerText("#toast-stack"),/Solve the previous element/);
  const draft = await save(p);
  assert.equal(draft.evaluation,undefined);
  assert.equal(draft.network.edges.length,241);
  await p.click("#btn-solve");
  await ready(p);
  assert.equal(await p.inputValue("#add-dx"),"0,25");
  assert.equal(await p.inputValue("#add-from-node"),"242");
  await p.click("[data-invoke=btn-add-pipe]");
  await p.keyboard.press("Enter");
  await ready(p);
  const {network} = await save(p);
  assert.equal(network.edges.length,242);
  assert.equal(network.nodes.at(-1).position[0],network.nodes.at(-2).position[0]+0.25);
});

test("A new project clears the previous offsets, support, name and repeat action", async t => {
  const {p} = await start(t);
  await p.keyboard.press("Enter");
  await ready(p);
  assert.ok(await p.isVisible("#append-reuse"));
  await p.fill("#add-node-name","Discard on model change");
  await p.fill("#add-dz","-1.5");
  await p.selectOption("#add-support","anchor");
  await p.uncheck("#add-elbow");
  await p.setInputFiles("#file-upload","../docs/examples/cooling-water-p101.json");
  await p.waitForFunction(()=>document.querySelector("#network-title").textContent.startsWith("Cooling water"));
  assert.equal(await p.inputValue("#add-from-node"),"");
  assert.equal(await p.inputValue("#add-node-name"),"");
  assert.equal(await p.inputValue("#add-support"),"free");
  assert.deepEqual(await offsets(p),["3.0","0.0","0.0"]);
  assert.ok(await p.isChecked("#add-elbow"));
  assert.ok(await p.isHidden("#append-reuse"));
  await p.selectOption("#quick-select","edge:3");
  await p.click("[data-invoke=btn-add-pipe]");
  assert.equal(await p.inputValue("#add-from-node"),"4");
  assert.deepEqual(await next(p),["add-dx","3.0",0,3]);
});

test("Redo preserves a manually edited proposal at its chosen node", async t => {
  const {p} = await start(t);
  await p.keyboard.press("Enter");
  await ready(p);
  await undo(p);
  await p.fill("#add-dy","-0,75");
  await p.click("#btn-redo");
  await p.waitForSelector("#btn-redo:disabled", {state:"attached"});
  await ready(p);
  assert.equal(await p.inputValue("#add-from-node"),"4");
  assert.equal(await p.inputValue("#add-dy"),"-0,75");
  assert.match(await p.innerText("#append-preview"), /N4 → N6.*\(1, 0\.25, 0\)/);
});

test("Stop then Undo keeps typed offsets but cannot assign them to a different origin", async t => {
  const {p,before} = await start(t,240);
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType:"application/javascript", body:'self.onmessage=()=>self.postMessage({stage:"solving"});',
  }),{times:1});
  await p.keyboard.press("Enter");
  await p.waitForSelector("#edit-solve[open]");
  await p.keyboard.type("7,");
  await p.keyboard.press("Escape");
  await p.waitForSelector("#edit-solve",{state:"detached"});
  await p.click("#btn-undo");
  await ready(p);
  assert.equal(await p.inputValue("#add-dx"),"7,");
  assert.equal(await p.inputValue("#add-from-node"),"");
  assert.match(await p.innerText("#append-preview"),/Choose the starting node/);
  await p.press("#add-dx","Enter");
  assert.deepEqual((await save(p)).network,before);
});

test("Undo walks back two different leg sizes and end supports", async t => {
  const {p} = await start(t);
  await p.selectOption("#add-support","rest");
  await p.selectOption("#add-dn","100");
  await p.selectOption("#add-schedule","80");
  await p.press("#add-dy","Enter");
  await ready(p);
  await p.selectOption("#add-support","guide");
  await p.selectOption("#add-dn","150");
  await p.selectOption("#add-schedule","40");
  await p.fill("#add-dx","1");
  await p.keyboard.press("Enter");
  await ready(p);
  const controls = () => Promise.all(["from-node","dn","schedule","support"].map(key=>p.inputValue("#add-"+key)));
  await undo(p);
  assert.deepEqual(await controls(),["5","150","40","guide"]);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-undo:disabled",{state:"attached"});
  assert.deepEqual(await controls(),["4","100","80","rest"]);
  assert.deepEqual(await offsets(p),["0","2","0.0"]);
});

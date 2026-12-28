import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const submit = "#add-pipe-form [type=submit]";

async function start(t) {
  const p = await open(t);
  await p.setViewportSize({ width: 1480, height: 950 });
  await p.setInputFiles("#file-upload", "../docs/examples/pressure-tee.json");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Pressure tee"));
  await ready(p);
  const before = (await save(p)).network;
  await p.click("#pipe-stress");
  await p.click("[data-invoke=btn-add-pipe]");
  await p.selectOption("#add-from-node", "4");
  return { p, before };
}

test("Add pipe rejects a blank offset even with valid travel on another axis", async t => {
  const { p, before } = await start(t);
  await p.fill("#add-dx", "");
  await p.fill("#add-dy", "2");
  assert.ok(await p.isEnabled(submit));
  await p.click(submit);
  await ready(p);
  const { network } = await save(p);
  assert.deepEqual({
    from: await p.inputValue("#add-from-node"), dx: await p.inputValue("#add-dx"),
    nodes: network.nodes.length, edges: network.edges.length, undo: await p.isEnabled("#btn-undo"),
  }, { from: "4", dx: "", nodes: 4, edges: 3, undo: false });
  assert.deepEqual(network, before);
  assert.ok(await p.isVisible("#append-preview"));

  // Explicit zero is valid. The unchanged Y offset still extends the outlet.
  await p.fill("#add-dx", "0");
  await p.click(submit);
  await ready(p);
  const added = (await save(p)).network;
  assert.equal(added.edges.find(e => e.id === 4).from, 4);
  assert.deepEqual(added.nodes.find(n => n.id === 5).position, [1, 3, 0]);
});

test("Add pipe +Z preserves a 0.123456 m offset in both the form and the saved leg", async t => {
  const { p } = await start(t);
  await p.fill("#add-dx", "0.123456");
  await p.click('#add-pipe-form [data-dir="0,0,1"]');
  const offsets = await Promise.all(["x", "y", "z"].map(axis =>
    p.locator("#add-d" + axis).evaluate(input => Number(input.value))));
  await p.click(submit);
  await ready(p);
  const { network } = await save(p);
  const leg = network.edges.find(e => e.id === 4);
  assert.deepEqual([leg.from, leg.to], [4, 5]);
  const position = network.nodes.find(n => n.id === leg.to).position;
  assert.deepEqual({ offsets, position }, { offsets: [0, 0, 0.123456], position: [1, 1, 0.123456] });
});

async function shot(p, id, name) {
  if (!process.env.APPEND_SHOTS) return;
  await p.mouse.move(0,0);
  await p.locator(id).screenshot({ path: process.env.APPEND_SHOTS + "/" + name + ".png" });
}

test("A signed decimal comma, copied properties and the new outlet agree with the saved network and Undo", async t => {
  const {p,before} = await start(t);
  await p.fill("#add-dx","-0,75");
  await p.fill("#add-dy","1");
  await p.selectOption("#add-support","guide");
  const preview = () => p.innerText("#append-preview");
  assert.match(await preview(), /E4 · N4 → N5.*Length 1.25 m.*To XYZ \(0.25, 2, 0\) m/);
  assert.match(await preview(), /From E3 · Reference steel · Roughness 0.045 mm · Uninsulated/);
  assert.match(await preview(), /Demand 3.6 m³\/h moves to N5/);
  const first = await preview();
  await p.selectOption("#add-from-node","2");
  assert.doesNotMatch(await preview(),/Demand/);
  await p.selectOption("#add-from-node","4");
  assert.deepEqual((await save(p)).network,before);
  await shot(p,"#append-preview","offset");
  await shot(p,"#add-pipe-tool","add");
  await p.click(submit);
  await ready(p);
  const {network} = await save(p);
  const e = network.edges.at(-1), n = network.nodes.at(-1);
  assert.deepEqual([e.id,e.from,e.to,e.material,e.kind.roughness_m], [4,4,5,"steel",0.000045]);
  assert.deepEqual([n.position,n.hydraulic.demand_m3_s,n.support.kind], [[0.25,2,0],0.001,"guide"]);
  assert.equal(network.nodes[3].hydraulic.demand_m3_s,0);
  assert.match(await preview(),/Next from N5/);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled", {state:"attached"});
  await ready(p);
  assert.equal(await preview(),first);
  assert.deepEqual((await save(p)).network,before);
});

test("Neither the direction pad nor Enter substitutes a length on bad input", async t => {
  const {p,before} = await start(t);
  for (const value of ["-", "0,2,5", "1e500", "1e-500", "0.049", "0"]) {
    await p.fill("#add-dx",value);
    assert.match(await p.innerText("#append-preview"), /ΔX|0\.05 m/);
    await p.click('#add-pipe-form [data-dir="0,0,1"]');
    assert.equal(await p.inputValue("#add-dx"),value);
    assert.equal(await p.inputValue("#add-dz"),"0.0");
    await p.press("#add-dx","Enter");
    assert.equal(await p.inputValue("#add-from-node"),"4");
    assert.ok(await p.isDisabled("#btn-undo"));
  }
  await shot(p,"#append-preview","min");
  assert.deepEqual((await save(p)).network,before);
  await p.fill("#add-dx","0,05");
  assert.match(await p.innerText("#append-preview"), /Length 0\.05 m/);
});

test("A proposed elbow never changes a pipe until submission, and a short tangent is explained", async t => {
  const {p} = await start(t);
  await p.click(submit);
  await ready(p);
  const straight = (await save(p)).network;
  await p.fill("#add-dx","0");
  await p.fill("#add-dy","0,12");
  assert.match(await p.innerText("#append-note"), /No room.*N5.*0\.229 m.*sharp/);
  await shot(p,"#append-preview","short");
  await p.fill("#add-dy","1,2");
  assert.match(await p.innerText("#append-note"), /R 229 mm at N5 on E4/);
  await p.uncheck("#add-elbow");
  assert.doesNotMatch(await p.innerText("#append-note"), /R 229/);
  await p.check("#add-elbow");
  assert.deepEqual((await save(p)).network,straight);
  await shot(p,"#append-preview","bend");
  await p.click(submit);
  await ready(p);
  const {network} = await save(p);
  assert.equal(network.edges.find(e => e.id === 4).kind.bend_radius_m,0.229);
  assert.deepEqual(network.nodes.at(-1).position,[4,2.2,0]);
  assert.equal(network.nodes.at(-1).hydraulic.demand_m3_s,0.001);
});


test("Add pipe keeps the preview, submit button and drawing together at normal split sizes", async t => {
  const {p} = await start(t);
  if (process.env.APPEND_SHOTS) await p.waitForSelector("#toast-stack:empty", { state:"attached" });
  for (const [width,height] of [[1440,900],[1366,768],[1280,720],[1024,720],[920,720],[768,800],[430,880],[390,844],[360,800]]) {
    await p.setViewportSize({width,height});
    const state = await p.evaluate(async () => {
      for (let i=0; i<3; i++) await new Promise(requestAnimationFrame);
      const dock = document.getElementById("inspector-body");
      const r = dock.getBoundingClientRect();
      const inside = id => {
        const box = document.querySelector(id).getBoundingClientRect();
        return box.top >= r.top && box.bottom <= r.bottom && box.left >= r.left && box.right <= r.right;
      };
      return [dock.scrollWidth <= dock.clientWidth, inside("#append-preview"), inside("#add-pipe-form [type=submit]"),
        document.querySelector(".viewport-pane").getBoundingClientRect().height > 150];
    });
    assert.deepEqual(state,[true,true,true,true],String(width));
    if ([1280,430].includes(width) && process.env.APPEND_SHOTS) {
      await p.mouse.move(0,0);
      await p.screenshot({path: process.env.APPEND_SHOTS + "/split" + width + ".png"});
    }
  }
  const grip = p.locator("#inspector-resize");
  await grip.press("ArrowDown");
  const height = await grip.getAttribute("aria-valuenow");
  await p.click("#stress-elements");
  await p.click("[data-invoke=btn-add-pipe]");
  assert.equal(await p.locator("#inspector").evaluate(el => el.offsetHeight), Number(height));
});

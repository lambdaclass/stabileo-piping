import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";

const loop = {command:"loadExample", name:"loop-network"};
const close = '[data-close-modal="mcp-modal"]';
const check = "#btn-mcp-check";
const apply = "#btn-mcp-apply";
const stored = p => p.evaluate(() => localStorage.getItem("stabileo-piping.autosave.v1"));
async function submit(p, command = loop) {
  await p.fill("#mcp-input", JSON.stringify(command, null, 2));
  await p.click("#btn-mcp-run");
  await p.waitForSelector(check);
  assert.ok(await p.isHidden(apply));
}
async function capture(p,name) {
  if (process.env.CONSOLE_SHOTS) await p.screenshot({path: process.env.CONSOLE_SHOTS+"/"+name+".png"});
}
async function ready(p, name) {
  await p.locator("#network-title").filter({hasText:name}).waitFor();
  await p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
}

test("a checked network is a preview until applied and makes one undoable revision", async t => {
  const p = await open(t);
  await p.setViewportSize({width:1450,height:930});
  const before = await save(p);
  const session = await stored(p);
  await p.click("#btn-open-mcp");
  await submit(p);
  await p.click(check);
  await p.waitForSelector(apply);
  const name = "Two-Loop Water Distribution Network";
  assert.match(await p.innerText("#mcp-review"), /Two-Loop.*7 nodes · 8 runs · Design INCOMPLETE/);
  assert.equal(await stored(p),session);
  assert.ok((await p.innerText("#network-title")).includes(before.network.name));
  await capture(p,"checked");
  await p.keyboard.press("Enter");
  await ready(p,name);
  const after = await save(p);
  assert.equal(after.network.name,name);
  assert.equal(after.evaluation.designVerdict,"incomplete");
  await p.click("#btn-undo");
  await ready(p,before.network.name);
  const restored = await save(p);
  assert.deepEqual(restored.network,before.network);
  assert.deepEqual(restored.evaluation,before.evaluation);
  assert.ok(await p.isDisabled("#btn-undo"));
  await p.click("#btn-redo");
  await ready(p,name);
  assert.deepEqual((await save(p)).network, after.network);
});

test("a PCF that imports but fails evaluation preserves the model, raw output and results",async t => {
  const p = await open(t);
  await p.setViewportSize({width:1450,height:930});
  const before = await save(p);
  const session = await stored(p);
  await p.click("#btn-open-mcp");
  await submit(p,{command:"importPcf",content:readFileSync("../docs/examples/overhanging-guides.pcf","utf8")});
  const output = await p.innerText("#mcp-output");
  assert.equal(JSON.parse(output).data.network.nodes.length,6);
  await p.click(check);
  await p.locator("#mcp-review").filter({hasText:/mechanism/i}).waitFor();
  assert.match(await p.innerText("#mcp-review"),/Cannot apply/);
  assert.ok(await p.isHidden(apply));
  assert.equal(await p.innerText("#mcp-output"), output);
  await capture(p,"rejected");
  await p.click(close);
  assert.equal(await stored(p),session);
  assert.deepEqual(await save(p),before);
  assert.ok(await p.isDisabled("#btn-undo"));
});

test("stopping a check terminates the worker, then retry works",async t => {
  const p = await open(t);
  const session = await stored(p);
  await p.click("#btn-open-mcp");
  await submit(p);
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType:"application/javascript", body:'self.onmessage=()=>self.postMessage({stage:"solving"});'
  }), {times:1});
  const [worker] = await Promise.all([p.waitForEvent("worker", w=>w.url().includes("worksheet-solve.worker-")),p.click(check)]);
  await p.getByText("Checking returned network…",{exact:true}).waitFor();
  await Promise.all([worker.waitForEvent("close"),p.getByRole("button",{name:"Stop check"}).click()]);
  await p.getByText("Check stopped",{exact:true}).waitFor();
  assert.ok(await p.isHidden(apply));
  assert.equal(await stored(p),session);
  await p.click(check);
  await p.waitForSelector(apply);
});

test("edits, injection, templates and reopening discard a prior checked response",async t => {
  const p = await open(t);
  await p.click("#btn-open-mcp");
  for (const invalidate of [
    () => p.fill("#mcp-input","{}"),
    () => p.click("#btn-mcp-inject"),
    () => p.click('.mcp-tool-btn[data-tool="loadExample"]'),
    async () => { await p.click(close); await p.click("#btn-open-mcp"); },
  ]) {
    await submit(p);
    await p.click(check);
    await p.waitForSelector(apply);
    await invalidate();
    assert.ok(await p.isHidden(apply));
    assert.ok(await p.isHidden(check));
    assert.ok(await p.isHidden("#mcp-review"));
    assert.equal(await p.innerText("#mcp-output"),"");
  }
});

test("injecting the active network into an example cannot transfer drawing data or structural offsets",async t => {
  const p = await open(t);
  const { network } = await save(p);
  network.name = "Existing drawing";
  network.edges[0].lineSpec={number:"CW-001",service:"Water",pipingClass:""};
  await p.setInputFiles("#file-upload", {name:"drawing.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify({network}))});
  await ready(p,network.name);
  const dx = p.locator("#stabileo-dx");
  await dx.evaluate(e => e.value = "31");
  await p.click("#btn-open-mcp");
  await p.fill("#mcp-input",JSON.stringify(loop));
  await p.click("#btn-mcp-inject");
  await p.click("#btn-mcp-run");
  await p.click(check);
  await p.waitForSelector(apply);
  assert.match(await p.innerText("#mcp-review"),/line assignments \(1\)/);
  assert.equal(await dx.inputValue(),"31");
  await p.click(apply);
  await ready(p,"Two-Loop");
  assert.equal(await dx.inputValue(),"0");
  assert.ok((await save(p)).network.edges.every(e => !e.lineSpec));
  await p.reload();
  await ready(p,"Two-Loop");
  await dx.evaluate(e => e.value = "8");
  await p.click("#btn-undo");
  await ready(p,network.name);
  assert.equal(await dx.inputValue(),"0");
  assert.deepEqual((await save(p)).network.edges[0].lineSpec,network.edges[0].lineSpec);
});

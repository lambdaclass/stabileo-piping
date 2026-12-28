import test from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", {state:"attached"});
const dx = (p, id) => p.locator('#line-table [data-edge="'+id+'"][data-edit="x"]');
const x = (p, id) => p.locator('#points-table [data-point="'+id+'"][data-axis="0"]');
const focused = cell => cell.evaluate(el => el === document.activeElement);

async function start(t, grid, count=8) {
  const p = await open(t);
  p.setDefaultTimeout(25000);
  await p.setViewportSize({width:1500,height:960});
  const network = line(count,8);
  network.nodes[1].position[0] = 0.24;
  const done = p.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-"))
    .then(w => w.waitForEvent("close"));
  await p.setInputFiles("#file-upload", {name:"grid.json", mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await done;
  await ready(p);
  await p.click("#tab-button-line");
  await p.click('[data-line-grid="'+grid+'"]');
  return p;
}

for (const grid of ["runs","points"]) {
  test(grid+" · an equivalent decimal spelling advances immediately without a solve", async t => {
    const p = await start(t,grid);
    const cells = grid === "runs" ? [dx(p,1),dx(p,2)] : [x(p,2),x(p,3)];
    const before = await save(p);
    assert.equal(await cells[0].inputValue(),"0.240");
    await cells[0].fill("0,24");
    // Capture where Enter ended, before a delayed render can conceal a gap.
    const onRelease = await cells[1].evaluateHandle(el => {
      const state={};
      document.addEventListener("keyup", () => Object.assign(state,{
        focused:document.activeElement===el,
        selected:el.selectionStart===0 && el.selectionEnd===el.value.length,
        results:!!document.querySelector("#btn-export-md:enabled"),
      }), {once:true});
      return state;
    });
    await p.keyboard.press("Enter");
    assert.deepEqual(await onRelease.jsonValue(),{focused:true,selected:true,results:true});
    assert.deepEqual((await save(p)).network,before.network);
  });
}

test("two point coordinates entered without pausing both survive the live solve", async t => {
  const p = await start(t,"points");
  await x(p,2).fill("0,25");
  await p.keyboard.press("Enter");
  // A second locator.fill() would refocus the missing target and hide the loss.
  await p.keyboard.type("0,49");
  await p.keyboard.press("Enter");
  await ready(p);
  const atFourth = await focused(x(p,4));
  const {network} = await save(p);
  const values = [2,3].map(id => network.nodes.find(n => n.id===id).position[0]);
  assert.deepEqual({values,atFourth},{values:[0.25,0.49],atFourth:true});
});

test("a following Enter cannot cancel the pending run calculation by default", async t => {
  const p = await start(t,"runs",200);
  // Hold the real worker script to avoid depending on machine speed.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await p.route("**/worksheet-solve.worker-*.js", async route => {
    await gate;
    await route.fallback();
  });
  try {
    await dx(p,1).fill("0,25");
    await p.keyboard.press("Enter");
    const progress = p.locator("#edit-solve[open]");
    await progress.waitFor();
    assert.ok(await focused(dx(p,2)));
    await p.keyboard.press("Enter");
    assert.ok(await progress.isVisible(),"The edit was cancelled by a second Enter");
  } finally {
    release();
  }
  await ready(p);
  assert.ok(await focused(dx(p,3)));
  assert.equal((await save(p)).network.nodes[1].position[0],0.25);
});

test("a pause midway through a coordinate cannot commit only the trailing digits", async t => {
  const p = await start(t,"points");
  await x(p,2).fill("0,25");
  await p.keyboard.press("Enter");
  await p.keyboard.type("0,");
  // Pause inside the number, past the preceding edit's 220 ms debounce.
  // A future implementation can also defer solving while the new draft is active.
  await p.waitForTimeout(500);
  await p.keyboard.type("5");
  await p.keyboard.press("Enter");
  await ready(p);
  const {network} = await save(p);
  assert.deepEqual(network.nodes.slice(1,3).map(n=>n.position[0]),[0.25,0.5]);
});

test("two small-line offsets advance twice and move the downstream points", async t => {
  const p = await start(t,"runs");
  await dx(p,1).fill("0,25");
  await p.keyboard.press("Enter");
  await p.keyboard.type("0,28");
  await p.keyboard.press("Enter");
  await ready(p);
  assert.ok(await focused(dx(p,3)));
  const {network} = await save(p);
  assert.equal(network.nodes[1].position[0],0.25);
  assert.ok(Math.abs(network.nodes[2].position[0]-0.53)<1e-12);
});

const progress = "#edit-solve[open]";
async function holdWorker(p) {
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType: "application/javascript",
    body: 'self.onmessage=()=>self.postMessage({stage:"solving"});',
  }), {times:1});
}

test("a new offset while the previous worker runs keeps the prefix, then solves both as one revision", async t => {
  const p = await start(t,"runs",200);
  const before = await save(p);
  await holdWorker(p);
  await dx(p,1).fill("0,25");
  await p.keyboard.press("Enter");
  await p.waitForSelector(progress);
  assert.ok(await focused(dx(p,2)));
  assert.ok(await p.locator("#btn-save").evaluate(e=>!!e.closest("[inert]")));
  if (process.env.GRID_ENTRY_SHOTS) {
    await p.mouse.move(0,0);
    await p.screenshot({path:process.env.GRID_ENTRY_SHOTS+"/during.png"});
  }
  await p.keyboard.type("0,");
  await p.waitForSelector(progress,{state:"detached"});
  assert.equal(await dx(p,2).inputValue(),"0,");
  assert.equal(await p.locator("#btn-save").evaluate(e=>!!e.closest("[inert]")),false);
  assert.ok(await p.isDisabled("#btn-export-md"));
  assert.ok(await p.isDisabled("#btn-solve"));
  await p.keyboard.type("28");
  await p.keyboard.press("Enter");
  await ready(p);
  assert.ok(await focused(dx(p,3)));
  const after = await save(p);
  assert.equal(after.network.nodes[1].position[0],0.25);
  assert.ok(Math.abs(after.network.nodes[2].position[0]-0.53)<1e-12);
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled",{state:"attached"});
  await ready(p);
  assert.deepEqual((await save(p)).network,before.network);
  await p.click("#btn-redo");
  await p.waitForSelector("#btn-redo:disabled",{state:"attached"});
  await ready(p);
  assert.deepEqual((await save(p)).network,after.network);
});

test("Escape during a worker keeps the edit as a draft, Escape inside a number discards only that number", async t => {
  const p = await start(t,"points",200);
  const initial = await x(p,3).inputValue();
  await holdWorker(p);
  await x(p,2).fill("0,25");
  await p.keyboard.press("Enter");
  await p.waitForSelector(progress);
  await p.keyboard.press("Escape");
  await p.waitForSelector(progress,{state:"detached"});
  assert.equal(await p.locator("#solve-status").getAttribute("data-state"),"ready");
  assert.ok(await focused(x(p,3)));
  const draft = await save(p);
  assert.equal(draft.evaluation,undefined);
  assert.equal(draft.network.nodes[1].position[0],0.25);
  await x(p,2).fill("0,26");
  await p.keyboard.press("Enter");
  await p.keyboard.type("0,");
  await p.keyboard.press("Escape");
  await ready(p);
  assert.equal(await x(p,3).inputValue(),initial);
  const after = await save(p);
  assert.equal(after.network.nodes[1].position[0],0.26);
  assert.equal(after.network.nodes[2].position[0],Number(initial));
});

test("an invalid second point keeps the first and does not take focus from a later selection", async t => {
  const p = await start(t,"points");
  const initial = await x(p,3).inputValue();
  await x(p,2).fill("0,25");
  await p.keyboard.press("Enter");
  await p.keyboard.type("1e-800");
  await p.keyboard.press("Enter");
  await x(p,6).focus();
  await ready(p);
  assert.ok(await focused(x(p,6)));
  assert.equal(await x(p,3).inputValue(),initial);
  const after = await save(p);
  assert.equal(after.network.nodes[1].position[0],0.25);
  assert.equal(after.network.nodes[2].position[0],Number(initial));
});

test("solve and save shortcuts cannot replace a number that is still being typed", async t => {
  const p = await start(t,"points");
  const files = [];
  p.on("download", value => files.push(value));
  await x(p,2).fill("0,");
  for (const key of ["F5","Control+s","Meta+s","Control+Enter"]) {
    await p.keyboard.press(key);
    assert.ok(await focused(x(p,2)));
    assert.equal(await x(p,2).inputValue(),"0,");
    assert.match(await p.innerText("#toast-stack"),/Finish the cell first/);
  }
  await p.keyboard.type("25");
  await p.keyboard.press("Enter");
  await ready(p);
  assert.equal(files.length,0);
  assert.equal((await save(p)).network.nodes[1].position[0],0.25);
});

test("Supports · a pending solve cannot commit a partial friction coefficient", async t => {
  const p = await start(t,"runs");
  await p.click("#tab-button-supports");
  const cells = p.locator('#supports-table [data-sup="friction"]');
  const ids = await cells.evaluateAll(xs => xs.slice(0,2).map(x => Number(x.dataset.supNode)));
  await cells.nth(0).fill("0.31");
  await cells.nth(1).click();
  await p.keyboard.press("ControlOrMeta+a");
  await p.keyboard.type("0.45", {delay:120});
  assert.ok(await focused(cells.nth(1)));
  await p.keyboard.press("Enter");
  await ready(p);
  const {network} = await save(p);
  assert.deepEqual(ids.map(id => network.nodes.find(n => n.id === id).support.friction), [0.31,0.45]);
});

test("Ctrl+Z from the next offset cancels an in-flight append on a large model", async t => {
  const p = await start(t,"runs",210);
  await p.click("#pipe-stress");
  await p.click("[data-invoke=btn-add-pipe]");
  await p.selectOption("#add-from-node","211");
  await p.fill("#add-dx","0.5");
  // Dispatch before the worker can finish, independent of machine speed.
  await p.evaluate(() => {
    document.querySelector("#add-pipe-form").requestSubmit();
    if (document.activeElement.id !== "add-dx" || document.querySelector("#btn-export-md:enabled"))
      throw Error("Expected an active append calculation");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true,cancelable:true}));
  });
  await ready(p);
  assert.equal((await save(p)).network.edges.length,210);
  assert.equal(await p.inputValue("#add-from-node"),"211");
});

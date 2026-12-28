import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { open, download } from "./workbench.mjs";
import { line } from "./pressure-wall-models.mjs";

const invoke = (p, id) => p.locator("#btn-report-" + id).evaluate(button => button.click());
const all = p => download(p, () => invoke(p, "csv-all"));
const calls = p => p.evaluate(() => window.printed.length);
const printed = p => p.evaluate(() => window.printed.at(-1));

async function setup(t, network) {
  const p = await open(t);
  p.setDefaultTimeout(30000);
  if (network) {
    await p.setInputFiles("#file-upload", { name: "review.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({network})) });
    await p.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  }
  await p.waitForSelector("#btn-report-print:enabled", {state:"attached"});
  await p.evaluate(() => {
    window.printed = [];
    window.print = () => {
      window.printed.push(document.getElementById("print-root").textContent);
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  return p;
}

for (const first of ["print", "csv"]) {
  test(first + " prepares every load sheet and the envelope without visiting Support loads", async t => {
    const {network} = JSON.parse(await readFile(new URL("../../docs/examples/pressure-contact.json", import.meta.url)));
    const p = await setup(t, network);
    const selected = await p.inputValue("#report-select");
    assert.notEqual(selected, "supportLoads");
    if (first === "print") await invoke(p, "print");
    const csv = await all(p);
    if (first === "csv") await invoke(p, "print");
    assert.equal(await calls(p), 1);
    for (const output of first === "print" ? [await printed(p), csv] : [csv, await printed(p)]) {
      assert.match(output, /Support load envelope — all conditions/);
      for (const c of network.conditions) {
        assert.ok(output.includes("Support load sheet — " + c.name));
        assert.ok(output.includes("Support contact forces — " + c.name));
      }
      assert.doesNotMatch(output, /Not computed yet|Computing the support load sheet|Updating Stabileo/);
    }
    assert.equal(await p.inputValue("#report-select"), selected);
    await p.click('[data-workspace="deliverables"]');
    await p.selectOption("#report-select", "supportLoads");
    const one = await download(p, () => invoke(p, "csv"));
    assert.ok(csv.includes(one.trim()));
    const rows = selector => p.locator(selector + " .report-block").filter({hasText:"Support load sheet — Stick"})
      .locator("tbody tr").allTextContents();
    const expected = await rows("#report-body");
    assert.ok(expected.length);
    assert.deepEqual(await rows("#print-root"), expected);
  });
}

test("a pending preparation cannot print or download after an edit, even after Escape", async t => {
  for (const id of ["print", "csv-all"]) {
    const p = await setup(t);
    const files = [];
    p.on("download", file => files.push(file.suggestedFilename()));
    await p.evaluate(id => {
      document.getElementById("btn-report-" + id).click();
      const temp = document.getElementById("op-temp");
      temp.value = "";
      temp.dispatchEvent(new Event("input", { bubbles:true }));
      temp.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape", bubbles:true }));
    }, id);
    await p.waitForSelector("#btn-report-print:enabled", {state:"attached"});
    await invoke(p, "print");
    assert.equal(await calls(p), 1);
    assert.match(await printed(p), /Support load sheet —/);
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await calls(p), 1);
    assert.deepEqual(files, []);
  }
});

test("a large export stops without output and retries on the real worker", async t => {
  const p = await setup(t, line(200, 8));
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType: "application/javascript",
    body: 'self.onmessage=()=>self.postMessage({stage:"solving"})',
  }), {times:1});
  await invoke(p, "print");
  const dialog = p.locator("#sheets-solve");
  await dialog.getByText("Preparing support loads…").waitFor();
  await dialog.getByRole("button", {name:"Stop export"}).click();
  await dialog.waitFor({state:"detached"});
  assert.equal(await calls(p), 0);
  await p.getByText("Preparation stopped. No report was produced.").waitFor();
  const csv = await all(p);
  assert.match(csv, /Support load envelope — all conditions/);
  assert.match(csv, /Support load sheet —/);
  assert.equal(await calls(p), 0);
});

test("a solver failure stays visible in print and CSV", async t => {
  const p = await setup(t, line(200, 8));
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType: "application/javascript",
    body: 'self.onmessage=()=>self.postMessage({error:"Fixture <unsettled>"})',
  }));
  await invoke(p, "print");
  await p.waitForFunction(() => window.printed.length === 1);
  for (const text of [await printed(p), await all(p)]) {
    assert.match(text, /Support load sheet not available: Fixture <unsettled>/);
    assert.doesNotMatch(text, /Not computed yet|Computing the support load sheet/);
  }
  assert.equal(await p.locator("#print-root unsettled").count(), 0);
});

test("editing a model during the support worker aborts its export and drops its reply", async t => {
  const p = await setup(t, line(200,8));
  await p.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType: "application/javascript",
    body: 'self.onmessage=()=>self.postMessage({stage:"solving"})',
  }), {times:1});
  await invoke(p, "print");
  const panel = p.locator("#sheets-solve");
  await panel.getByText("Preparing support loads…").waitFor();
  await p.evaluate(() => {
    const field = document.getElementById("op-temp");
    field.value = "";
    field.dispatchEvent(new Event("input", {bubbles:true}));
    field.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}));
  });
  await panel.waitFor({state:"detached"});
  await p.waitForSelector("#btn-report-print:enabled", {state:"attached"});
  assert.equal(await calls(p), 0);
  assert.equal(await p.locator("#print-root table").count(), 0);
});

test("static preview explains the missing live calculation in print and CSV", async t => {
  const p = await open(t);
  await p.route("**/*.wasm", route => route.abort());
  await p.reload();
  await p.waitForSelector('#solve-status[data-state="preview"]');
  await p.evaluate(() => {
    window.printed = [];
    window.print = () => {
      window.printed.push(document.querySelector("#print-root").textContent);
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await invoke(p,"print");
  for (const text of [await printed(p),await all(p)]) {
    assert.match(text,/Static preview.*Solve the model to calculate support load sheets/);
    assert.doesNotMatch(text,/Not computed yet|Computing the support load sheet/);
  }
});

test("a large network without conditions uses the engine's single ambient sheet", async t => {
  const network = line(200, 8);
  network.conditions = [];
  const p = await setup(t, network);
  const csv = await all(p);
  await invoke(p, "print");
  for (const output of [csv, await printed(p)]) {
    assert.equal(output.match(/Support load sheet — Ambient/g)?.length, 1);
    assert.doesNotMatch(output, /Support load envelope|Support load sheet not available|Calculation interrupted/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const model = "../docs/examples/frame-rotation.json";
const reducer = "../docs/examples/commercial-review/DEMO_REDUCER_INPUT.XML";
const upload = (page, path) => page.setInputFiles("#file-upload", path);
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("stabileo-piping.autosave.v1")));
const ready = page => page.waitForSelector("#btn-export-md:enabled", { state:"attached" });

// Pause exactly one solve after startup. Closing the dialog must terminate
// that worker even when the engine never replies. Subsequent solves use WASM.
async function holdImport(page, start, title="Importing and solving…") {
  await page.route("**/worksheet-solve.worker-*.js", route => route.fulfill({
    contentType:"application/javascript",
    body:'self.onmessage=()=>self.postMessage({stage:"solving"});'
  }), { times:1 });
  const [worker] = await Promise.all([
    page.waitForEvent("worker", w => w.url().includes("worksheet-solve.worker-")),
    start()
  ]);
  const dialog = page.locator("#import-solve");
  await dialog.getByText(title, { exact:true }).waitFor();
  return async action => {
    await Promise.all([worker.waitForEvent("close", { timeout:10000 }), action(dialog)]);
    await dialog.waitFor({ state:"detached" });
  };
}

test("Stop import preserves the solved project and both history directions, then the same file opens with WASM", async t => {
  const p = await open(t);
  for (const temperature of [94,107]) {
    await p.locator("#op-temp").evaluate((field, value) => {
      field.value = String(value);
      field.dispatchEvent(new Event("input"));
    }, temperature);
    await ready(p);
  }
  await p.click("#btn-undo");
  await p.waitForSelector("#btn-redo:enabled");
  const before = await save(p);
  const session = await stored(p);
  assert.equal(before.network.conditions[0].temperatureC, 94);

  const stop = await holdImport(p, () => upload(p, model));
  await stop(dialog => dialog.getByRole("button", { name:"Stop import" }).click());
  assert.deepEqual(await stored(p), session);
  assert.deepEqual(await save(p), before);
  assert.ok(await p.isEnabled("#btn-undo"));
  assert.ok(await p.isEnabled("#btn-redo"));
  await p.click("#btn-redo");
  await ready(p);
  assert.equal((await save(p)).network.conditions[0].temperatureC, 107);

  await upload(p, model);
  await p.locator("#network-title").filter({ hasText:"Frame rotation demo" }).waitFor();
  await ready(p);
  const imported = await save(p);
  assert.equal(imported.network.name, "Frame rotation demo");
  assert.ok(imported.evaluation);
  assert.notEqual((await stored(p)).history.modelId, session.history.modelId);
  assert.ok(await p.isDisabled("#btn-undo"));
  assert.ok(await p.isDisabled("#btn-redo"));
});

test("a newer PCF import terminates the pending JSON solve and opens only the geometry draft", async t => {
  const p = await open(t);
  const replace = await holdImport(p, () => upload(p, model));
  await replace(() => upload(p, "../docs/examples/transfer-header.pcf"));
  await p.locator("#network-title").filter({ hasText:"CW-204" }).waitFor();
  const draft = await save(p);
  assert.equal(draft.importFormat, "pcf");
  assert.equal(draft.evaluation, undefined);
  assert.ok(await p.isDisabled("#btn-export-md"));
  const session = await stored(p);
  assert.equal(session.network.name, "CW-204");
  assert.equal(session.history.lastRevision, 1);
  assert.ok(await p.isDisabled("#btn-undo"));
});

test("Escape during the second XML solve discards the selected reducer and the preliminary pipe model", async t => {
  const p = await open(t);
  const before = await save(p);
  const session = await stored(p);
  await upload(p, reducer);
  const review = p.locator("#reducer-review");
  await review.getByRole("checkbox", { name:"Reducer 10 to 20" }).check();
  const stop = await holdImport(p, () => review.getByRole("button", { name:"Import selection" }).click(), "Solving with selected reducers…");
  await stop(() => p.keyboard.press("Escape"));
  assert.equal(await review.count(), 0);
  assert.deepEqual(await stored(p), session);
  assert.deepEqual(await save(p), before);
});

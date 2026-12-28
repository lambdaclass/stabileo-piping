import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";
import { ModelHistory, snapshotNetwork } from "../src/history.ts";

test("revision baselines retain the last accepted model after a failed edit and exclude redo", () => {
  const history = new ModelHistory();
  const states = [0, 1, 2].map(id => ({ id }));
  const labels = id => history.previous(states[id]).map(entry => entry.label);
  history.reset(snapshotNetwork(states[0]), {});
  assert.deepEqual(labels(0), []);
  assert.deepEqual(labels(2), ["Open model"]);
  history.record(snapshotNetwork(states[1]), "Edit", {});
  assert.deepEqual(labels(1), ["Open model"]);
  assert.deepEqual(labels(2), ["Edit", "Open model"]);
  history.undo();
  assert.deepEqual(labels(2), ["Open model"]);
  assert.equal(history.redoLabel, "Edit");
});

test("member actions use the selected component, station and load state", async (t) => {
  const p = await open(t);
  await p.click('[data-workspace="results"]');
  await p.click("#btn-member-diagram");
  await p.waitForSelector(".member-plot svg");
  assert.match(await p.innerText(".member-plot"), /Min .*kN·m.*Max/);
  assert.match(await p.innerText(".member-plot"), /positive in tension.*dMy.*dMz/);
  assert.match(await p.innerText(".review-panel"), /reference modulus.*support reaction.*modulus ratio/i);
  await p.selectOption('[aria-label="Diagram edge"]', "2");
  await p.waitForSelector(".member-plot svg");
  await p.selectOption('[aria-label="Stress state"]', { index: 1 });
  for (const key of ["axial", "shearY", "shearZ", "torsion", "momentZ", "momentY"]) {
    await p.selectOption('[aria-label="Local action"]', key);
    const axis = await p.getAttribute(".member-plot svg", "aria-label");
    assert.ok(axis.includes(["axial", "shearY", "shearZ"].includes(key) ? " kN at" : " kN·m at"));
    assert.doesNotMatch(axis, /NaN/);
  }
  assert.match(await p.innerText(".member-plot"), /Unit vectors in plant coordinates/);
  const marker = p.locator(".member-plot input");
  await marker.press("End");
  assert.equal(await p.getAttribute(".member-plot circle", "cx"), "679");
  await p.keyboard.press("F5");
  await p.waitForSelector(".member-plot", { state: "detached" });
});

test("normalized mode shapes can be paused, changed and cleared without editing the model", async (t) => {
  const p = await open(t);
  const original = await save(p);
  await p.click('[data-workspace="analysis"]');
  await p.click('[data-tool-command="solveModal"]');
  const bar = p.locator(".mode-playback");
  await bar.waitFor();
  assert.match(await p.innerText("#command-result .modal-coverage"), /Modal mass.*Warning · KnownIssue/);
  assert.match(await bar.locator("option").first().textContent(), /Mode 1 · [0-9.]+ Hz/);
  assert.match(await bar.innerText(), /Normalized translation/);
  await bar.getByText("Play shape").click();
  await bar.getByText("Pause").click();
  assert.ok(await bar.getByText("Resume").isVisible());
  await bar.locator("select").first().selectOption("1");
  await bar.getByText("Clear shape").click();
  assert.ok(await bar.getByText("Clear shape").isDisabled());
  await bar.getByText("Play shape").click();
  await p.click('[data-workspace="model"]');
  await p.click("#tab-button-tool");
  assert.ok(await bar.getByText("Play shape").isVisible());
  assert.deepEqual((await save(p)).network, original.network);
});

test("compare by stable ID against history and saved inputs without altering undo", async (t) => {
  const p = await open(t);
  const baseline = await save(p);
  await p.evaluate(() => {
    const input = document.querySelector("#op-temp");
    input.value = "94";
    input.dispatchEvent(new Event("input"));
  });
  await p.waitForSelector("#btn-undo:enabled");
  await p.click('[data-workspace="model"]');
  await p.click("#btn-compare-revisions");
  const table = p.locator(".revision-table tbody");
  assert.match(await table.innerText(), /temperatureC.*94/);
  await p.selectOption('[aria-label="Baseline revision"]', "file");
  const file = p.locator('[aria-label="Baseline file"]');
  const upload = (data) =>
    file.setInputFiles({
      name: "old.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  baseline.network.nodes.reverse();
  baseline.network.edges.reverse();
  await upload(baseline);
  await p.waitForSelector(".revision-table tbody tr");
  assert.equal(await table.locator("tr").count(), 1);
  await upload({ network: { nodes: [] } });
  await p.getByText("Choose a saved Piping network JSON file.").waitFor();
  assert.equal(await table.locator("tr").count(), 0);
  await p.click("#btn-undo");
  await p.waitForFunction(
    (v) => Number(document.querySelector("#op-temp").value) === v,
    baseline.network.conditions[0].temperatureC,
  );
});

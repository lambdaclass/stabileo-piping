import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";

const fixture = new URL("../../docs/examples/cooling-water-straight.json", import.meta.url);
const local = { temperatureC: 73.25, pressureAbsPa: 675432 };
const elbow = { kind: "elbow90", radiusRatio: 1.5 };
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });

function describe(project, edge) {
  const solved = project.evaluation.hydraulics.edges.find(row => row.edgeId === edge.id);
  const state = data => ({ temperatureC: data?.temperatureC, pressureAbsPa: data?.pressureAbsPa });
  return {
    kind: edge.kind.kind,
    bend: edge.kind.bend_radius_m ?? null,
    fittings: edge.hydraulicData?.fittings ?? [],
    saved: state(edge.hydraulicData),
    solved: state(solved?.fluidState),
  };
}

// E4 runs six metres from N4 to the elbow at N5. Select by connectivity after
// each edit so a different ID assignment cannot hide a misplaced fitting.
for (const valve of [false, true]) {
  test((valve ? "Inserting a gate valve" : "Splitting a pipe") +
    " keeps the elbow at N5 and uses the local fluid throughout", async t => {
    const page = await open(t);
    const doc = JSON.parse(readFileSync(fixture, "utf8"));
    const source = doc.network.edges.find(e => e.id === 4);
    assert.deepEqual(source.hydraulicData.fittings, [elbow]);
    Object.assign(source.hydraulicData, local);
    await page.setInputFiles("#file-upload", {
      name: "cooling-water-straight.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, doc.network.name);
    await ready(page);
    const before = await save(page);
    const original = before.network.edges.find(e => e.id === source.id);
    const far = { kind: "pipe", bend: 0.229, fittings: [elbow], saved: local, solved: local };
    assert.deepEqual(describe(before, original), far);

    await page.click("#tab-button-line");
    await page.selectOption("#quick-select", "edge:4");
    await page.fill("#ed-e-at", "2");
    if (valve) {
      await page.click("#btn-ed-valve");
      await page.selectOption("#valve-type", "gate");
      await page.click('#valve-form button[type="submit"]');
    } else {
      await page.click("#btn-ed-split");
    }
    const size = before.network.edges.length + (valve ? 2 : 1);
    await page.waitForFunction(n => document.querySelectorAll('#quick-select option[value^="edge:"]').length === n, size);
    await ready(page);
    const after = await save(page);
    const edges = after.network.edges;
    assert.equal(edges.length, size);
    const path = [];
    let node = original.from;
    for (let i = 0; i < (valve ? 3 : 2); i++) {
      const outgoing = edges.filter(e => e.from === node);
      assert.equal(outgoing.length, 1);
      path.push(describe(after, outgoing[0]));
      node = outgoing[0].to;
    }
    assert.equal(node, original.to);
    const near = { ...far, bend: null, fittings: [] };
    const gate = { ...near, kind: "valve", fittings: [{ kind: "gateValve" }] };
    assert.deepEqual(path, valve ? [near, gate, far] : [near, far]);
  });
}

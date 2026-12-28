import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

const source = new URL("../../docs/examples/cooling-water-straight.json", import.meta.url);
const state = { temperatureC: 70, pressureAbsPa: 500000 };
const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const edge = (net, id) => net.edges.find(e => e.id === id);

async function prepare(t, second) {
  const { network } = JSON.parse(readFileSync(source));
  // Split the straight line between N6 and N7 at its midpoint, free of restraints and demand.
  const original = edge(network, 6);
  const a = network.nodes.find(n => n.id === original.from);
  const b = network.nodes.find(n => n.id === original.to);
  const position = a.position.map((x, i) => (x + b.position[i]) / 2);
  network.nodes.push({ ...a, id: 10, name: "N10", position });
  network.edges.push({ ...original, id: 9, name: "L-9", from: 10, hydraulicData: second });
  original.to = 10;
  original.hydraulicData = state;
  const p = await open(t);
  await p.setViewportSize({ width: 1570, height: 990 });
  await p.setInputFiles("#file-upload", { name: "liquid-join.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await p.waitForFunction(() => document.querySelector("#toast-stack").textContent.includes("liquid-join.json"));
  await ready(p);
  await p.click("#tab-button-line");
  await p.selectOption("#quick-select", "node:10");
  const before = await save(p);
  assert.deepEqual(edge(before.network, 6).hydraulicData, state);
  assert.deepEqual(edge(before.network, 9).hydraulicData, second);
  assert.equal(before.evaluation.hydraulics.converged, true);
  assert.equal(await p.isEnabled("#btn-undo"), false);
  return { p, before };
}

for (const [label, second] of [
  ["temperature", { ...state, temperatureC: 90 }],
  ["inherited temperature", { pressureAbsPa: 500000 }],
  ["absolute pressure", { ...state, pressureAbsPa: 700000 }],
]) {
  test("removing a point preserves both pipes when hydraulic " + label + " differs", async t => {
    const { p, before } = await prepare(t, second);
    await p.click("#btn-ed-merge");
    const notice = await p.innerText("#toast-stack");
    if (label === "temperature") {
      assert.match(notice, /70 °C vs 90 °C/);
      if (process.env.JOIN_SHOTS) {
        await p.mouse.move(0, 0);
        await p.getByText("Point kept", { exact: true }).waitFor();
        await p.waitForTimeout(250);
        await p.screenshot({path:join(process.env.JOIN_SHOTS, "05-join.png")});
      }
    }
    await ready(p);
    const after = await save(p);
    assert.deepEqual(after.network, before.network, notice);
    assert.match(notice, /Point kept/);
    assert.match(notice, /N10[^\n]*(?:hydraulic|liquid|temperature|pressure|fluid)/i);
    assert.equal(await p.isEnabled("#btn-undo"), false);
    assert.deepEqual(after.evaluation.hydraulics.edges, before.evaluation.hydraulics.edges);
  });
}

test("equal hydraulic states allow the join, preserve solved properties and support undo", async t => {
  const { p, before } = await prepare(t, state);
  await p.click("#btn-ed-merge");
  assert.match(await p.innerText("#toast-stack"), /Point removed/);
  const station = p.locator('#quick-select option[value="node:10"]');
  await station.waitFor({ state: "detached" });
  await ready(p);
  const { network, evaluation } = await save(p);
  assert.equal(network.nodes.some(n => n.id === 10), false);
  assert.equal(edge(network, 9), undefined);
  const joined = edge(network, 6);
  assert.deepEqual([joined.from, joined.to], [6, 7]);
  assert.deepEqual(joined.hydraulicData, state);
  assert.equal(evaluation.hydraulics.converged, true);
  const liquid = evaluation.hydraulics.edges.find(e => e.edgeId === 6).fluidState;
  assert.equal(liquid.temperatureC, state.temperatureC);
  assert.equal(liquid.pressureAbsPa, state.pressureAbsPa);
  await p.click("#btn-undo");
  await station.waitFor({ state: "attached" });
  await ready(p);
  assert.deepEqual((await save(p)).network, before.network);
});

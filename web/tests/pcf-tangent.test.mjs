import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, export_pcf_json } from "../src/wasm/piping_wasm.js";
import { open, save, download } from "./workbench.mjs";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url))});
const execute = req => JSON.parse(execute_command_json(JSON.stringify(req)));
function run(request) {
  const result = execute(request);
  assert.equal(result.status, "ok", result.message);
  return result.data;
}

function station(span) {
  const network = run({command:"loadExample", name:"pump-to-vessel"});
  network.name = "Pump discharge · " + (span * 1000) + " mm offset";
  for (const id of [16, 17]) network.nodes.find(n => n.id === id).position[2] = 3.2 + span;
  for (const id of [15, 16]) network.edges.find(e => e.id === id).kind.bend_radius_m = .2525;
  return network;
}

function transient(network, historyNodes) {
  return run({
    command:"analyzeSurge", network,
    event:{kind:"pumpTrip", edgeId:4, inertia:{inertiaKgM2:1, speedRpm:1480}},
    options:{historyNodes, maxHistoryPoints:100, minReaches:4, durationS:.2, demandModel:"orifice", fluidBulkModulusPa:2190000000},
    stress:{timeHistory:true, modes:2, recordSupportHistory:true, recordProbeMotion:true, damping:.03, dynamicLoadFactor:2},
  });
}

function reimport(pcf, original) {
  const {network} = run({command:"importPcf", content:pcf});
  for (const id of [15, 16]) {
    const edge = network.edges.find(e => e.id === id);
    assert.equal(edge.kind.bend_radius_m, .2525);
    const source = original.edges.find(e => e.id === id);
    for (const end of ["from", "to"]) {
      assert.deepEqual(network.nodes.find(n => n.id === edge[end]).position, original.nodes.find(n => n.id === source[end]).position);
    }
  }
  return network;
}

// The public corners here are right angles. Compare at PCF's four
// decimal places in mm, by physical vertex, independent of node numbers.
const pcfUnits = metres => Math.round(metres * 1e7);
const corners = net => net.edges.filter(e => e.kind.bend_radius_m > 0).map(e => {
  const at = net.nodes.find(n => n.id === e.to).position;
  return [...at.map(pcfUnits), pcfUnits(e.kind.bend_radius_m)];
}).sort();
const publicNetwork = file => {
  const doc = JSON.parse(readFileSync(new URL("../../docs/examples/" + file + ".json", import.meta.url)));
  return doc.network ?? doc;
};

test("73 bend locations and radii survive public PCF round trips", () => {
  let bends = 0;
  for (const name of [
    "cooling-water-p101", "cooling-water-review", "cooling-water-straight", "industrial-station",
    "pressure-bend", "pressure-elbow", "pressure-guide", "pressure-rests", "pressure-three-rests",
    "tee-comparison", "twin-pump-station-table5", "twin-pump-station",
  ]) {
    const network = publicNetwork(name);
    const {pcf} = run({command:"exportPcf",network});
    const back = run({command:"importPcf",content:pcf}).network;
    assert.deepEqual(corners(back),corners(network),name);
    bends += corners(network).length;
  }
  assert.equal(bends,73);
  const terminal = execute({command:"exportPcf",network:publicNetwork("rotation-bend")});
  assert.equal(terminal.status,"error");
  assert.match(terminal.message,/bend radius on E2 at N3/);
});

const blocked = /PIPE E16.*N15 to N16.*252\.5.*252\.5.*-105.*400/;
test("an ignored bend in a pump trip cannot be exported as a smaller elbow", () => {
  const network = station(.4);
  const {structuralHistory:h, occasionalStress} = transient(network,[1,5,7,17]);
  assert.deepEqual(h.ignoredBendNodes, [16]);
  assert.ok(h.verificationIssues.includes("ignoredBend"));
  assert.equal(h.verified, false);
  assert.equal(h.edgePeaks.length, 17);
  assert.ok(h.edgePeaks.every(row => !row.passed));
  assert.equal(occasionalStress.passed, false);
  for (const result of [execute({command:"exportPcf",network}), JSON.parse(export_pcf_json(JSON.stringify(network)))]) {
    assert.equal(result.status,"error");
    assert.match(result.message,blocked);
    assert.equal(result.data?.pcf, undefined);
  }
});

test("a short straight between nominal elbows survives PCF and a new pump trip", () => {
  const network = station(.52);
  const {pcf} = run({command:"exportPcf",network});
  assert.equal(JSON.parse(export_pcf_json(JSON.stringify(network))).data.pcf,pcf);
  const back = reimport(pcf,network);
  assert.equal(back.edges.find(e=>e.id===4).kind.kind,"pump");
  for (const [model, ids] of [[network,[1,5,7,17]], [back,[10,50,90,170]]]) {
    const {structuralHistory:h} = transient(model,ids);
    assert.deepEqual(h.ignoredBendNodes ?? [], []);
    assert.equal(h.edgePeaks.length,17);
    assert.equal(h.verificationIssues.includes("ignoredBend"), false);
  }
});

test("a rejected PCF leaves no prior download and preserves the solved project", async t => {
  const page = await open(t);
  await page.setViewportSize({width:1480,height:940});
  page.setDefaultTimeout(20000);
  for (const span of [.52, .4]) {
    const network = station(span);
    await page.setInputFiles("#file-upload",{name:"pump.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({network}))});
    await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name, network.name);
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    const before = (await save(page)).network;
    await page.click('[data-workspace="deliverables"]');
    if (!await page.isVisible('[data-network-command="exportPcf"]')) await page.click("#deliverables-toggle");
    await page.click('[data-network-command="exportPcf"]');
    if (span === .52) {
      const pcf = await download(page,()=>page.click("#command-download"));
      reimport(pcf,network);
    } else {
      await page.locator("#command-result .issue-row.fail").waitFor();
      assert.match(await page.innerText("#command-result"), blocked);
      assert.ok(await page.isHidden("#command-download"));
      if (process.env.PCF_SHOTS) {
        await page.locator("#toast-stack .toast").evaluateAll(rows=>rows.forEach(row=>row.click()));
        await page.mouse.move(0,0);
        await page.screenshot({path:process.env.PCF_SHOTS+"/overlap.png"});
      }
    }
    await page.click("#command-tool [data-close-tool]");
    assert.deepEqual((await save(page)).network,before);
  }
});

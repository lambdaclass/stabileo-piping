import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { initSync, export_cii_json, execute_command_json, import_text_and_solve_json } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";

initSync({module:readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm",import.meta.url))});
const write = net => JSON.parse(export_cii_json(JSON.stringify(net), "{}"));
function reopen(net) {
  const r = write(net);
  assert.equal(r.status, "ok", r.message);
  const back = JSON.parse(import_text_and_solve_json(r.data.cii));
  assert.equal(back.status, "ok", back.message);
  return back.data;
}
function source() {
  const {network} = JSON.parse(readFileSync(new URL("../../docs/examples/rotation-bend.json",import.meta.url)));
  network.edges[0].kind.bend_radius_m = .3;
  network.edges[1].kind.bend_radius_m = null;
  network.nodes[1].support = {kind:"rest",friction:0};
  network.nodes[2].support = {kind:"anchor"};
  network.stressData = {};
  return network;
}

test("all eight CII chords retain one shared declaration through the actual neutral text", () => {
  const {network} = reopen(source());
  const {chords} = network.stressData.ciiBends[0];
  assert.equal(chords.length, 8);
  for (const count of [0,1,2]) {
    for (const id of chords) network.stressData.sections[id].bendFlangedEnds = count;
    network.edges.find(e => e.id === chords.at(-1)).kind.bend_radius_m = 0;
    const back = reopen(network);
    const data = back.network.stressData;
    assert.equal(data.ciiBends.length, 1);
    assert.equal(data.ciiBends[0].chords.length, 8);
    for (const id of data.ciiBends[0].chords) {
      assert.equal(data.sections[id].bendFlangedEnds ?? 0, count);
      assert.equal(data.sections[id].bendArc.radiusM, .3);
    }
    assert.doesNotThrow(() => normalizeBundle(back));
  }
});

test("export, solve and saved-result preview reject inconsistent parts of one CII bend", () => {
  const original = reopen(source());
  for (const [edit, reason] of [
    [n => n.stressData.sections[10].bendFlangedEnds = 2, /E3 and E10.*conflicting bendFlangedEnds/],
    [n => n.edges.find(e => e.id === 10).kind.bend_radius_m = .225, /E10.*bendArc.*bend_radius_m/],
  ]) {
    const network = structuredClone(original.network);
    edit(network);
    assert.throws(() => normalizeBundle({...original,network}), reason);
    const cmd = command => JSON.parse(execute_command_json(JSON.stringify({command,network})));
    for (const r of [write(network), cmd("exportCii"), cmd("exportPcf"), cmd("solveStress")]) {
      assert.equal(r.status, "error");
      assert.match(r.message, reason);
    }
  }
});

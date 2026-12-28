import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine, PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile } from "../src/calculation-record.ts";
import { checkPendingBranches, normalizeBundle } from "../src/types.ts";

const read = path => readFileSync(new URL(path,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode, "wasm");
function project(ids, format = "cii") {
  const file = JSON.parse(read("../../docs/examples/rack-restraints.json"));
  file.importFormat = format;
  file.network.stressData.pendingBranchSifs = Object.fromEntries(ids.map(n=>[n,"weldedOnFitting"]));
  return file;
}

for (const format of ["cii","pcf","stress"]) {
  test(format + " draft cannot silently lose a pending fitting during recovery", async () => {
    for (const ids of [[999],[2,999]]) {
      const source = project(ids, format);
      assert.throws(()=>normalizeBundle(source), /branch SIF.*N999/i);
      await assert.rejects(engine.importText(JSON.stringify(source)), /branch SIF.*N999/i);
    }
  });
}

test("a real pending fitting stays incomplete after recalculation, saving and preview", async () => {
  const {bundle} = await engine.importText(JSON.stringify(project([2])));
  const saved = {...bundle, network:toProjectNetwork(bundle.network)};
  const text = await calculatedFile(saved);
  const preview = new PipingEngine();
  for (const current of [bundle,(await engine.importText(text)).bundle,(await preview.importText(text)).bundle]) {
    assert.deepEqual(current.network.stressData.pendingBranchSifs, {2:"weldedOnFitting"});
    assert.ok(current.evaluation.stress.unverifiedSifNodes.includes(2));
    assert.equal(current.evaluation.designVerdict, "incomplete");
    assert.equal(current.evaluation.overallPass, false);
  }
  saved.evaluation.stress.unverifiedSifNodes = [];
  await assert.rejects(preview.importText(await calculatedFile(saved)), /branch SIF.*N2/i);
});

test("malformed branch maps cannot be repaired by pruning", () => {
  for (const value of [null, [], "2", {"02":"weldedOnFitting"}, {2:"unrecognized"}]) {
    const file = project([]);
    file.network.stressData.pendingBranchSifs = value;
    assert.throws(()=>normalizeBundle(file),/branch SIF/i);
  }
});

test("a solver which drops or changes the declared fitting cannot supply replacement results", () => {
  const input = project([2]).network;
  const solved = normalizeBundle({network:input}).network;
  checkPendingBranches(input,solved);
  solved.stressData.pendingBranchSifs[2] = "reinforcedTee";
  assert.throws(()=>checkPendingBranches(input,solved),/branch SIF.*N2/i);
  delete solved.stressData.pendingBranchSifs;
  assert.throws(()=>checkPendingBranches(input,solved),/branch SIF.*N2/i);
});

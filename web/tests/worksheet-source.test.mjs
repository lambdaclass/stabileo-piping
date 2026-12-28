import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile, recordMismatch } from "../src/calculation-record.ts";
import { parseReportInfo } from "../src/report-info.ts";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const live = new PipingEngine();
assert.equal((await live.init()).mode, "wasm");

test("the import worker reads each project once, preserving its source metadata and recalculating live inputs", async t => {
  const network = JSON.parse(read("../../docs/examples/pressure-tee.json")).network;
  const {bundle} = await live.importText(JSON.stringify({network}));
  const reportInfo = {project:"Public tee",revision:"A",preparedBy:123};
  const notes = {teeConditionId:network.conditions[0].id,importFormat:"cii",
    importWarnings:["Original note (line 7)"],importWarningRecords:[{code:"source",line:7,message:"Original note"}]};
  const project = {...bundle,network:toProjectNetwork(bundle.network),...notes,reportInfo};
  const original = await calculatedFile(project);

  // The real worker dispatches the request, including lazy engine startup.
  const previous = globalThis.self, messages = [];
  globalThis.self = {postMessage:data => messages.push(structuredClone(data))};
  t.after(()=>{ if (previous===undefined) delete globalThis.self; else globalThis.self=previous; });
  await import("../src/worksheet-solve.worker.ts");
  async function open(text, preview) {
    messages.length=0;
    const parse = JSON.parse;
    let fullReads = 0;
    JSON.parse = (source,...rest) => {
      if (source===text) fullReads++;
      return parse(source,...rest);
    };
    try {
      await self.onmessage({data:{kind:"import",file:new File([text],"project.json"),preview}});
    } finally { JSON.parse=parse; }
    assert.equal(fullReads,1);
    assert.deepEqual(messages.slice(0,2),[{stage:"reading"},{stage:"solving"}]);
    assert.equal(messages.length,3);
    return messages[2];
  }

  // Each browser worker starts in static mode before the first live job.
  const preview=(await open(original,true)).result;
  assert.deepEqual(preview.reportInfo,parseReportInfo(reportInfo));
  assert.equal(preview.bundle.teeConditionId,notes.teeConditionId);
  assert.deepEqual(preview.warningCodes,["staticPreview"]);
  assert.equal(preview.bundle.report,bundle.report);
  const stale=JSON.stringify({...JSON.parse(original),report:"stale",evaluation:{feasible:true}});
  assert.equal((await open(stale,true)).error,recordMismatch);
  const {result} = await open(stale,false);
  const {solveMs,...received}=result;
  assert.ok(Number.isFinite(solveMs));
  const {solveMs:_,...expected}=await live.importText(JSON.stringify({network:project.network}));
  Object.assign(expected.bundle,notes);
  assert.deepEqual(received,{...expected,reportInfo:parseReportInfo(reportInfo),xml:false});
});

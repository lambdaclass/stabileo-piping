import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { engine, PipingEngine, liveImport, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile, recordMismatch } from "../src/calculation-record.ts";
import { initSync, import_text_and_solve_with_options_json as solve } from "../src/wasm/piping_wasm.js";

const read = name => readFileSync(new URL(name,import.meta.url));
initSync({ module:read("../src/wasm/piping_wasm_bg.wasm") });
assert.equal((await engine.init()).mode,"wasm");
const example = () => JSON.parse(read("../../docs/examples/pressure-tee.json")).network;
const obsolete = {evaluation:{feasible:true, marker:"stale"},report:"stale"};
const options = JSON.stringify({workbenchHydraulics:true});

test("live solve drops only saved outputs and preserves every other project field", async () => {
  const {bundle} = await engine.importText(JSON.stringify({network:example()}));
  const project = {...bundle,network:toProjectNetwork(bundle.network),reportInfo:{revision:"C"},
    importWarnings:["source warning"],extra:{report:"embedded note",evaluation:"embedded note"}};
  const original = await calculatedFile(project);
  const parsed = JSON.parse(original);
  const {evaluation,report,...rest} = parsed;
  for (const content of [original,JSON.stringify(parsed)]) {
    const {input,wire} = liveImport(content);
    assert.deepEqual(input,parsed);
    assert.deepEqual(JSON.parse(wire),rest);
    assert.ok(wire.length<content.length);
    const {bundle:result} = await engine.importText(content);
    assert.deepEqual(result.evaluation,bundle.evaluation);
    assert.equal(result.report,bundle.report);
    assert.deepEqual(result.network,bundle.network);
  }
  const preview = new PipingEngine();
  const reopened = await preview.importText(original);
  assert.equal(reopened.bundle.report,report);
  parsed.report = "changed after solve";
  await assert.rejects(preview.importText(JSON.stringify(parsed)), {message:recordMismatch});
});

test("actual WASM agrees before and after trimming, including root precedence and bad geometry",()=>{
  const network=example(), other={...example(),name:"Alternate network"};
  const bad=example();
  bad.edges[0].to=99999;
  const draft=example();
  draft.nodes[0].hydraulic={kind:"junction",demand_m3_s:0};
  for (const doc of [
    {...network,...obsolete}, {network,...obsolete}, {network:bad,...obsolete},
    {...network,network:other,...obsolete}, {data:{network,...obsolete},status:"ok"},
    {data:{network,...obsolete},...obsolete},
    {network:draft,importFormat:"stress",...obsolete},
    {network:draft,command:"compareWeldingTees",conditionId:"LOW",...obsolete},
    {network,report:"stale",evaluation:null}
  ]) {
    const original=JSON.stringify(doc);
    const {wire,input}=liveImport(original);
    assert.ok(!wire.includes("stale"));
    assert.deepEqual(input,doc);
    assert.equal(solve(wire,options),solve(original,options));
  }
});

test("noncanonical source tokens and files without old outputs reach WASM unchanged", async ()=>{
  const modern=JSON.stringify({network:example(),...obsolete});
  const integer=modern.replace('"cycles":7000','"cycles":7000.0');
  const overflow=modern.replace('"cycles":7000','"previous":1e400,"cycles":7000');
  for (const text of [integer,overflow,modern.replace('"cycles":7000','"cycles":1,"cycles":7000'),
    modern.replace('"cycles":7000','"cycles":9007199254740993'), modern+"\n", JSON.stringify({network:example()}),
    JSON.stringify({network:example()},null,4), "PCF TEST", "  <CAESARII/>"]) {
    assert.notEqual(text,modern);
    assert.equal(liveImport(text).wire,text);
  }
  for (const text of [integer,overflow]) {
    assert.equal(JSON.parse(solve(text,options)).status,"error");
    await assert.rejects(engine.importText(text));
  }
});

test("legacy demand and stress-only import survive detection before pruning",async()=>{
  const {bundle} = await engine.importText(JSON.stringify({network:example()}));
  const network=bundle.network;
  const legacy = {network,...obsolete};
  assert.equal(network.nodes[2].hydraulic.demandM3S,.001);
  const restored = await engine.importText(JSON.stringify(legacy));
  assert.equal(restored.bundle.network.nodes[2].hydraulic.demandM3S,.001);
  assert.deepEqual(restored.bundle.evaluation,bundle.evaluation);
  network.nodes[0].hydraulic={kind:"junction",demandM3S:0};
  const draft=await engine.importText(JSON.stringify({...legacy,importFormat:"stress"}));
  assert.equal(draft.format,"stress");
  assert.ok(draft.solveError);
  const tee=await engine.importText(JSON.stringify({...legacy,command:"compareWeldingTees",conditionId:"LOW"}));
  assert.equal(tee.bundle.teeConditionId,"LOW");
  assert.ok(tee.solveError);
});

test("live wire omits drawing-only details and the original remains available for restoration",async()=>{
  const network=JSON.parse(read("../../docs/examples/cooling-water-straight.json")).network;
  const edge=network.edges.find(e=>e.id===1);
  edge.strainer={kind:"y",flow:"forward",lengthMm:450,bodyDiaMm:250,branchDiaMm:150,projectionMm:350,pullMm:500,rollDeg:0};
  const document={network,...obsolete};
  for (const doc of [document,{data:document}]) {
    const text=JSON.stringify(doc);
    const {input,wire}=liveImport(text);
    assert.deepEqual(input,doc);
    assert.ok(!wire.includes("strainer") && !wire.includes("stale"));
    const {bundle}=await engine.importText(text);
    assert.deepEqual(bundle.network.edges.find(e=>e.id===1).strainer,edge.strainer);
  }
});

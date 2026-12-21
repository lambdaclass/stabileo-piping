import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, pipe_metal_area_m2, execute_command_json } from '../src/wasm/piping_wasm.js';
import { auditImport } from '../src/import-audit.ts';
import { roundTrip, compareReceived } from '../src/import-audit-roundtrip.ts';

initSync({module: readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
function input(sections) {
  const edges = Object.keys(sections).map(Number).map(id=>({id,from:id,to:id+1,material:'a106',kind:{kind:'pipe',dn:100,schedule:'40'}}));
  const nodes = Array.from({length:edges.length+1},(_,i)=>({id:i+1,hydraulic:{kind:'junction'}}));
  return {network:{nodes,edges,conditions:[],stressData:{sections,corrosionAllowanceM:0.001}}};
}
test('equal gross metal areas can hide a different OD and wall',()=>{
  const original = {odM:0.1143,wallM:0.00602,corrosionAllowanceM:0};
  const t = 0.007;
  const sameArea = {odM:t+original.wallM*(original.odM-original.wallM)/t,wallM:t};
  const model = input({1:original,2:sameArea});
  const saved = structuredClone(model);
  const result = auditImport(model,pipe_metal_area_m2);
  assert.deepEqual(result.rows.map(r=>r.status),['recorded','difference']);
  assert.ok(Math.abs(result.rows[1].grossAreaDeltaPct) < 1e-9);
  assert.deepEqual(result.rows.map(r=>r.recorded.corrosionMm),[0,1]);
  assert.equal(result.missingHead.length,1);
  assert.deepEqual(model,saved);
});
test('zero-mass rigid elements and invalid dimensions never produce a catalogue match',()=>{
  const model = input({1:{rigidMassKg:0},2:{odM:0.1,wallM:0.06},3:{odM:0.1,wallM:0.01}});
  model.network.edges[0].kind.kind='valve';
  model.network.edges[2].kind.schedule='XX_UNKNOWN';
  model.network.stressData.sections[9]={rigidMassKg:1};
  const result = auditImport(model,pipe_metal_area_m2);
  assert.deepEqual(result.rows.map(r=>r.status),['rigid','invalid','unavailable']);
  assert.equal(result.rows[0].catalogue,undefined);
  assert.equal(result.rows[2].catalogue,undefined);
  assert.deepEqual(result.orphanSectionIds,['9']);
  assert.ok(result.rows.every(row=>row.grossAreaDeltaPct===undefined));
});
test('unavailable engine, unknown sections and ambiguous IDs fail closed',()=>{
  const model = input({1:{odM:0.1143,wallM:0.00602}});
  assert.equal(auditImport(model,()=>undefined).rows[0].status,'unavailable');
  model.network.edges.push(model.network.edges[0]);
  assert.throws(()=>auditImport(model,pipe_metal_area_m2),/Duplicate edge/);
  model.network.nodes.pop();
  assert.throws(()=>auditImport(model,pipe_metal_area_m2),/Missing endpoint/);
});
test('real PCF importer uses catalogue dimensions and preserves warnings independently of the current schedule',()=>{
  const content = `ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE STUDY
PIPE
    END-POINT 0 0 0 100
    END-POINT 1000 0 0 100
`;
  const r = JSON.parse(execute_command_json(JSON.stringify({command:'importPcf',content})));
  assert.equal(r.status,'ok');
  const source = {network:r.data.network,importFormat:'pcf',importWarnings:r.data.warnings.map(x=>x.message)};
  source.network.edges[0].kind.schedule='80';
  const report = auditImport(source,pipe_metal_area_m2);
  assert.match(report.importWarnings.join(' '),/Assumed Schedule 40/);
  assert.equal(report.rows[0].status,'catalogue');
  assert.equal(report.rows[0].recorded,undefined);
  assert.ok(Math.abs(report.rows[0].catalogue.wallMm-8.56)<1e-9);
});

// Opt in with a private fixture directory. Never include file names, source
// content, model labels or importer warnings in the emitted test evidence.
if (process.env.CAESAR_AUDIT_DIR) test('paired CAESAR XML inputs retain every recorded edge and explicit rigid mass', async t => {
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const files = JSON.parse(execFileSync('python3',['-B','-c',`
import os,json
from check_rerun_inputs import find_models
print(json.dumps([m['input'] for m in find_models(os.environ['CAESAR_AUDIT_DIR'])]))
`],{cwd:fileURLToPath(new URL('../../experimental/caesar-rerun/',import.meta.url))}));
  assert.ok(files.length);
  const counts = {models:files.length,edges:0,rigid:0,different:0,missingHead:0};
  const exchange = Object.fromEntries(['pcf','cii'].map(format=>[format,{
    rejected:0, pairedNodes:0, unpairedNodes:0, pairedEdges:0, unpairedEdges:0, fittingChanges:{},
  }]));
  for (const path of files) {
    const content = readFileSync(path,'utf8');
    const {data,status} = JSON.parse(execute_command_json(JSON.stringify({command:'importCaesarXml',content})));
    assert.equal(status,'ok');
    const returned = await compareReceived(data.network,new File([readFileSync(path)],"input.xml"),execute_command_json);
    assert.equal(returned.command,"importCaesarXml");
    assert.equal(returned.counts.returnedEdges,data.network.edges.length);
    assert.equal(returned.counts.returnedNodes,data.network.nodes.length);
    assert.ok(returned.changes.every(c=>c.group==="Topology"));
    const report = auditImport({network:data.network,importFormat:'cii'},pipe_metal_area_m2);
    assert.equal(report.rows.length,data.network.edges.length);
    assert.equal(report.orphanSectionIds.length,0);
    counts.missingHead += report.missingHead.length;
    for (const row of report.rows) {
      counts.edges++;
      const section = data.network.stressData.sections[row.edgeId];
      if (section?.rigidMassKg != null) {
        counts.rigid++;
        assert.equal(row.status,'rigid');
        assert.equal(row.recorded.rigidMassKg,section.rigidMassKg);
      }
      if (row.status==='difference') counts.different++;
      if (section && section.rigidMassKg == null) {
        assert.equal(row.recorded.odMm,section.odM*1000);
        assert.equal(row.recorded.wallMm,section.wallM*1000);
      }
      if (row.catalogue) {
        const {odMm,wallMm} = row.catalogue;
        const annulus = Math.PI/4*((odMm/1000)**2-((odMm-2*wallMm)/1000)**2);
        assert.ok(Math.abs(annulus-pipe_metal_area_m2(row.dn,row.schedule))<1e-12);
      }
    }
    for (const [format, stats] of Object.entries(exchange)) {
      let audit;
      try { audit=roundTrip(data.network,format,execute_command_json).audit; }
      catch(e) {
        if (!/^(?:export|import)(?:Cii|Pcf) ·/.test(e.message)) throw e;
        stats.rejected++;
        continue;
      }
      stats.pairedNodes+=audit.nodePairs.length;
      stats.unpairedNodes+=audit.counts.sourceNodes-audit.nodePairs.length;
      stats.pairedEdges+=audit.edgePairs.length;
      stats.unpairedEdges+=audit.counts.sourceEdges-audit.edgePairs.length;
      const pairs=new Map([...audit.edgePairs.map(([s,r])=>['E'+s,'E'+r]),
        ...audit.nodePairs.map(([s,r])=>['N'+s,'N'+r])]);
      for (const change of audit.changes.filter(c=>c.group==='Fittings')) {
        assert.ok(pairs.has(change.source) && pairs.get(change.source)===change.returned);
        const field=change.field;
        stats.fittingChanges[field]=(stats.fittingChanges[field]??0)+1;
      }
    }
  }
  t.diagnostic(JSON.stringify({...counts,exchange}));
});

// Optional pre-identified input XML and neutral model of the same job.
// Validate the pair with the Rust XML/CII test before comparing its frames.
if (process.env.CAESAR_XML_CII_PAIR) test("same-job XML and neutral transfer align in either direction",async t=>{
  const [xml,cii]=process.env.CAESAR_XML_CII_PAIR.split(":").map(p=>readFileSync(p));
  for(const [command,input,returned,name] of [["importCaesarXml",xml,cii,"return.cii"],["importCii",cii,xml,"return.xml"]]) {
    const {data,status}=JSON.parse(execute_command_json(JSON.stringify({command,content:input.toString()})));
    assert.equal(status,"ok");
    const net=data.network, id=net.nodes[0].id;
    const report=await compareReceived(net,new File([returned],name),execute_command_json,{current:id,received:id});
    assert.equal(report.nodePairs.length,net.nodes.length);
    assert.equal(report.edgePairs.length,net.edges.length);
    t.diagnostic(JSON.stringify({command,before:report.alignment.originalPairedRuns,paired:report.edgePairs.length,changes:report.changes.length}));
  }
});

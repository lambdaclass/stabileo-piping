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

test('PCF wall changes survive hydraulic assembly at a fixed 10 L/s demand', () => {
  const runs = ['ITEM-DESCRIPTION PIPE, SCH 160','WALL-THICKNESS 8.56','SCHEDULE 40'];
  const content = 'UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE CW-206\n' +
    runs.map((spec, i) => `PIPE
    END-POINT ${2000*i} 0 0 100
    END-POINT ${2000*(i+1)} 0 0 100
    ${spec}
`).join('');
  const call = command => {
    const result = JSON.parse(execute_command_json(JSON.stringify(command)));
    assert.equal(result.status, 'ok', result.message);
    return result.data;
  };
  const {network} = call({command:'importPcf',content});
  assert.deepEqual(network.edges.map(e=>e.kind.schedule), ['160','80','40']);
  network.nodes.find(n=>n.position[0]===6).hydraulic.demand_m3_s = 0.01;
  const solution = call({command:'solveHydraulics', network});
  assert.equal(solution.converged, true);
  const walls = [13.49,8.56,6.02];
  for (const [i, pipe] of network.edges.entries()) {
    const edge = solution.edges.find(e=>e.edgeId===pipe.id);
    const diameterM = (114.3 - 2*walls[i]) / 1000;
    const velocity = 4*0.01 / (Math.PI*diameterM**2);
    assert.ok(Math.abs(edge.flowM3S - 0.01) < 1e-10);
    assert.ok(Math.abs(edge.velocityMS - velocity) < 1e-8);
  }
});

test('PCF weight units propagate to the anchor force and moment exactly once', () => {
  const call = request => {
    const result = JSON.parse(execute_command_json(JSON.stringify(request)));
    assert.equal(result.status, 'ok', result.message);
    return result.data;
  };
  const anchorLoad = (value, units, kind = 'VALVE') => {
    const content = `UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT ${units}
PIPELINE-REFERENCE CW-207
PIPE
    END-POINT 0 0 0 100
    END-POINT 2100 0 0 100
${kind}
    END-POINT 2100 0 0 100
    END-POINT 2400 0 0 100
    SKEY VGFL
    WEIGHT ${value}
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
`;
    const {network} = call({command:'importPcf',content});
    const sheet = call({command:'supportLoadSheet',network});
    assert.equal(sheet.converged,true);
    assert.equal(sheet.supports.length,1);
    return sheet.supports[0].loads[sheet.cases.findIndex(c=>c.id==='Do')];
  };
  const baseline = anchorLoad(0,'KG');
  const weightKn = 45.359237 * 9.80665 / 1000;
  const expected = [0,0,-weightKn,0,2.25*weightKn,0];
  for (const load of [anchorLoad(100,'LBS'),anchorLoad(45.359237,'KG')]) {
    expected.forEach((v,i)=>assert.ok(Math.abs(load[i]-baseline[i]-v)<1e-8, 'anchor component '+i));
  }
  // On a flange or instrument the dry weight replaces the entire 300 mm
  // of steel. The unchanged bore water cancels in the difference.
  const shellKg = Math.PI * (0.1143 - 0.00602) * 0.00602 * 0.3 * 7850;
  for (const kind of ['FLANGE', 'INSTRUMENT']) {
    const load = anchorLoad(100, 'LBS', kind);
    expected.forEach((v,i) => assert.ok(Math.abs(load[i]-baseline[i]-v*(1-shellKg/45.359237))<1e-8,
      kind+' anchor component '+i+' delta '+(load[i]-baseline[i])));
  }
});

// Check each weighted span independently of the imported plant's boundaries.
// Report aggregate counts only. The source files stay outside the repository.
if (process.env.PCF_AUDIT_DIR) test('PCF dry masses reach isolated anchors with their original span and orientation', async t => {
  const {readdirSync} = await import('node:fs');
  const {join} = await import('node:path');
  const root = process.env.PCF_AUDIT_DIR;
  const counts = {loaded:0, rejected:0, weighted:0, spans:0, maxForceKn:0, maxMomentKnm:0};
  const run = request => JSON.parse(execute_command_json(JSON.stringify(request)));
  function anchor(network) {
    const sheet = run({command:'supportLoadSheet',network}).data;
    assert.ok(sheet?.converged && sheet.supports.length === 1);
    return sheet.supports[0].loads[sheet.cases.findIndex(c=>c.id==='Do')];
  }
  for (const file of readdirSync(root,{recursive:true}).filter(f=>/\.pcf$/i.test(f))) {
    const content=readFileSync(join(root,file),'utf8');
    const source=run({command:'importPcf',content}).data?.network;
    if (!source) { counts.rejected++; continue; }
    counts.loaded++;
    const spans=source.stressData?.inlineComponents ?? {};
    if (Object.keys(spans).length) counts.weighted++;
    for (const [id,span] of Object.entries(spans)) {
      const edge=source.edges.find(e=>String(e.id)===id);
      const [a,b]=[edge.from,edge.to].map(i=>source.nodes.find(n=>n.id===i).position);
      const delta=b.map((x,i)=>x-a[i]);
      const nodes=[
        {id:edge.from,position:[0,0,0],support:{kind:'anchor'},hydraulic:{kind:'reservoir',total_head_m:10}},
        {id:edge.to,position:delta,support:{kind:'free'},hydraulic:{kind:'junction',demand_m3_s:0}},
      ];
      const bare={...source,nodes,edges:[edge],stressData:{}};
      const base=anchor(bare);
      const actual=anchor({...bare,stressData:{inlineComponents:{[id]:span}}});
      const area=pipe_metal_area_m2(edge.kind.dn,edge.kind.schedule);
      const shell=area*source.materials[edge.material].densityKgM3*Math.hypot(...delta);
      const w=(span.massKg-shell)*9.80665/1000;
      // Gravity on the structure and its moment about the fixed end.
      const expected=[0,0,-w,-delta[1]*w/2,delta[0]*w/2,0];
      expected.forEach((v,i)=>{
        const error=Math.abs(actual[i]-base[i]-v);
        const key=i<3?'maxForceKn':'maxMomentKnm';
        counts[key]=Math.max(counts[key],error);
        assert.ok(error<1e-8,'anchor component '+i+' absolute error '+error);
      });
      counts.spans++;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.spans>0);
});

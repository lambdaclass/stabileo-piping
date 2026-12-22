import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {initSync,execute_command_json as execute,load_example_bundle_json} from '../src/wasm/piping_wasm.js';
import {createHash} from 'node:crypto';
import {compareWire,roundTrip,compareReceived} from '../src/import-audit-roundtrip.ts';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const pump=JSON.parse(load_example_bundle_json('pump-to-vessel')).data.network;

test('WASM PCF and CII neutral round trips expose changes behind equal node and edge counts',()=>{
  const snapshot=structuredClone(pump);
  for (const [format,id] of [['pcf',9],['cii',6]]) {
    const {audit:a}=roundTrip(pump,format,execute);
    assert.equal(a.nodePairs.length,17);
    assert.equal(a.edgePairs.length,17);
    assert.equal(new Map(a.edgePairs).get(6),id);
    assert.deepEqual(a.changes.filter(c=>c.field==='Component type').map(c=>[c.source,c.before,c.after]),
      []);
    if (format==='pcf') {
      assert.ok(a.importWarnings.some(w=>w.code==='pcfPumpExtension'));
      assert.deepEqual(a.changes.filter(c=>['E4','E6'].includes(c.source)),[]);
    } else {
      assert.ok(a.importWarnings.some(w=>w.code==='ciiPumpExtension'));
      for (const pumpId of [4,6])
        assert.ok(a.exportWarnings.some(w=>w.includes('Pump E'+pumpId+' uses a RIGID element')));
    }
    assert.ok(a.changes.some(c=>c.field==='minor_loss_k' && c.source==='E1' && c.before===0.5 && c.after===0));
    assert.ok(a.importWarnings.length>0);
  }
  assert.deepEqual(pump,snapshot);
});

test('matching uses geometry and reports orientation, changed supports, lost wall sections and loads',()=>{
  const a=structuredClone(pump);
  a.stressData={sections:{1:{odM:0.11,wallM:0.002}}};
  a.nodes[0].externalLoadKn=[1,0,0,0,0,0];
  const b=structuredClone(pump);
  b.nodes[0].support={kind:'free'};
  b.nodes[0].position[0]+=0.000001;
  [b.edges[0].from,b.edges[0].to]=[2,1];
  b.edges[0].kind.schedule='80';
  assert.deepEqual(compareWire(a,b).changes.map(c=>c.field).sort(),
    ['Direction','External load · kN, kN·m','Recorded section','Restraint','schedule']);
  b.nodes[0].position[0]+=0.00001;
  const r=compareWire(a,b);
  assert.equal(r.edgePairs.length,16);
  assert.ok(!r.changes.some(c=>c.field==='schedule'));
});

test('ambiguous endpoint and parallel edge pairings never compare attributes',()=>{
  for(const side of [0,1]) for (const kind of ['nodes','edges']) {
    const pair=[structuredClone(pump),structuredClone(pump)];
    const items=pair[side][kind];
    items.push({...items[0],id:70});
    const r=compareWire(...pair);
    assert.equal(r.edgePairs.length,16);
    assert.ok(r.changes.every(c=>c.group==='Topology'));
    items.at(-1).id=1;
    assert.throws(()=>compareWire(...pair),/Ambiguous/);
  }
});
test('an exchange error is explicit and does not produce an empty comparison',()=>{
  assert.throws(()=>roundTrip({...pump,edges:[]},'pcf',execute),/exportPcf/);
});

if (process.env.PCF_AUDIT_DIR) test('local PCF corpus keeps one-to-one run accounting through real WASM exchange',t=>{
  const root=process.env.PCF_AUDIT_DIR;
  const files=readdirSync(root,{recursive:true}).filter(name=>/\.pcf$/i.test(name)).sort();
  const stats={files:files.length,sourceRejected:0,exchangeRejected:0,compared:0,runs:0,paired:0,returned:0};
  for(const name of files) {
    const content=readFileSync(join(root,name),'utf8');
    const source=JSON.parse(execute(JSON.stringify({command:'importPcf',content})));
    if(source.status!=='ok') { stats.sourceRejected++; continue; }
    let result;
    try { result=roundTrip(source.data.network,'pcf',execute).audit; }
    catch(e) { if (!/exportPcf|importPcf/.test(e.message)) throw e; stats.exchangeRejected++; continue; }
    const {edgePairs,counts,changes}=result;
    for(const i of [0,1]) assert.equal(new Set(edgePairs.map(x=>x[i])).size,edgePairs.length);
    assert.equal(edgePairs.length+changes.filter(c=>c.source?.startsWith('E')&&!c.returned).length,counts.sourceEdges);
    assert.equal(edgePairs.length+changes.filter(c=>!c.source&&c.returned?.startsWith('E')).length,counts.returnedEdges);
    stats.compared++;
    stats.runs+=counts.sourceEdges;
    stats.paired+=edgePairs.length;
    stats.returned+=counts.returnedEdges;
  }
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.compared>0);
});

test('maintenance and obstacle boxes lost on exchange remain individually traceable by ID',()=>{
  const net=structuredClone(pump);
  const access={id:'ACCESS-E4-1',name:'Motor access',min:[3,-5,0],max:[4,-3,1],marginM:0};
  net.obstacles.push(access);
  for(const format of ['pcf','cii']) {
    const {audit}=roundTrip(net,format,execute);
    assert.deepEqual(audit.missingObstacleIds,['OBS-BAY-1',access.id]);
    const loss=audit.changes.find(c=>c.field==='Obstacle · '+access.id);
    assert.deepEqual(loss.before,access);
    assert.equal(loss.after,null);
  }
  const back=structuredClone(net);
  back.obstacles.reverse();
  assert.deepEqual(compareWire(net,back).changes,[]);
  back.obstacles[0].marginM=.25;
  assert.deepEqual(compareWire(net,back).changes.map(c=>c.field),['Obstacle · '+access.id]);
  back.obstacles.push(access);
  assert.throws(()=>compareWire(net,back),/Ambiguous obstacle/);
});

test('both formats retain pump geometry and disclose lost miter details',()=>{
  const net=structuredClone(pump);
  net.stressData={
    pumps:{6:{centerM:[4.25,2.5,1],shaftAxis:[1,0,0]}},
    branches:{3:'weldingTee'}, joints:{14:'threaded'}, miterBends:{7:{joints:2}},
  };
  for (const format of ['pcf','cii']) {
    const {audit}=roundTrip(net,format,execute);
    const rows=audit.changes.filter(c=>c.group==='Fittings');
    const e7 = format==='pcf' ? 'E5' : 'E7';
    assert.deepEqual(rows.map(c=>[c.source,c.returned,c.field,c.before,c.after]),[
      ...(format==='pcf' ? [
        ['N3','N30','Branch type','weldingTee',null],
        ['N14','N140','Pipe joint','threaded',null],
      ] : []),
      ['E7',e7,'Miter joints',2,null],
    ]);
    if (format==='pcf')
      assert.equal(audit.changes.some(c=>c.field==='Component type'),false);
  }
});

test('fitting labels follow paired IDs and distinguish changed ends from a reordered transfer',()=>{
  const a=structuredClone(pump), b=structuredClone(pump);
  a.stressData={branches:{3:'weldingTee'},joints:{14:'threaded'},ciiReducerMidpoints:[12],
    pumps:{6:{centerM:[4.25,2.5,1]}},miterBends:{7:{joints:2}}};
  b.nodes.forEach(n=>n.id+=100);
  b.edges.forEach(e=>{e.id+=100; e.from+=100; e.to+=100;});
  b.stressData={branches:{103:'weldingTee'},joints:{114:'threaded'},ciiReducerMidpoints:[112],
    pumps:{106:{centerM:[4.25,2.5,1]}},miterBends:{107:{joints:2}}};
  assert.deepEqual(compareWire(a,b).changes,[]);
  const miter=b.edges.find(e=>e.id===107);
  [miter.from,miter.to]=[miter.to,miter.from];
  b.stressData.ciiReducerMidpoints=[];
  b.stressData.pumps[106].shaftAxis=[1,0,0];
  b.stressData.branches[103]='reinforcedTee';
  const changes=()=>compareWire(a,b).changes.filter(c=>c.group==='Fittings');
  assert.deepEqual(changes().map(c=>[c.field,c.source,c.returned,c.before,c.after]),[
    ['Branch type','N3','N103','weldingTee','reinforcedTee'],
    ['CII reducer midpoint','N12','N112',true,false],
    ['Pump shaft axis','E6','E106',null,[1,0,0]],
    ['Miter location','E7','E107','At source end N8','At opposite end N105'],
  ]);
  b.nodes.push({...b.nodes[2],id:300});
  b.edges.push({...b.edges[5],id:360});
  assert.deepEqual(changes().map(c=>c.field),['CII reducer midpoint','Miter location']);
});

test('read a received PCF or neutral file once and identify original bytes including BOM and CRLF',async()=>{
  const before=structuredClone(pump);
  for (const format of ['pcf','cii']) {
    const {content,audit}=roundTrip(pump,format,execute);
    const bytes=Buffer.from('\uFEFF'+content.replace(/\r?\n/g,'\r\n'));
    const name='Return - C.'+format.toUpperCase();
    const commands=[];
    const received=await compareReceived(pump,new File([bytes],name),request=>{
      commands.push(JSON.parse(request).command);
      return execute(request);
    });
    assert.deepEqual(commands,[format==='pcf'?'importPcf':'importCii']);
    assert.equal(received.fileName,name);
    assert.equal(received.fileBytes,bytes.length);
    assert.equal(received.fileSha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(received.format,format);
    assert.deepEqual(received.changes,audit.changes);
    assert.deepEqual(received.importWarnings,audit.importWarnings);
    assert.equal(received.exportWarnings,undefined);
    assert.equal(received.content,undefined);
  }
  assert.deepEqual(pump,before);
});

test('reject malformed return files without falling back to a round trip',async()=>{
  for (const [name,bytes,why] of [
    ['empty.pcf','',/32 MiB/], ['bad.cii',new Uint8Array([255]),/UTF-8/],
    ['wrong.txt','PIPE',/Choose a PCF/],['nul.pcf','PIPE\0',/nonempty/],
    ['results.xml','<CAESARII XML_TYPE="Output"/>',/importCaesarXml/],
    ['bad.pcf','No geometry',/importPcf/], ['bad.cii','No geometry',/importCii/],
  ]) await assert.rejects(compareReceived(pump,new File([bytes],name),execute),why);
  await assert.rejects(compareReceived(pump,{name:'large.cii',size:32*1024*1024+1},execute),/32 MiB/);
});

test("tie points translate pump centres, never axes or loads, and require unique landmarks",async()=>{
  const current=structuredClone(pump);
  const point=current.nodes[0];
  current.obstacles=[{id:"pad",min:[0,1,2],max:[1,2,3]}];
  current.stressData={pumps:{4:{centerM:[3,1,2],shaftAxis:[1,0,0]}}};
  const other=structuredClone(current);
  for(const n of other.nodes) n.position[0]+=10;
  other.obstacles[0].min[0]+=10;
  other.obstacles[0].max[0]+=10;
  const motor=other.stressData.pumps[4];
  motor.centerM[0]+=10;
  const origin=other.nodes[0].id;
  const file=new File(["test"],"ret.pcf");
  const run=()=>compareReceived(current,file,()=>JSON.stringify({status:"ok",data:{network:other}}),
    {current:point.id,received:origin});
  const match=await run();
  assert.equal(match.nodePairs.length,current.nodes.length);
  assert.deepEqual(match.changes,[]);
  assert.deepEqual(motor.centerM,[13,1,2]);
  motor.shaftAxis=[0,1,0];
  assert.deepEqual((await run()).changes.map(c=>c.field),["Pump shaft axis"]);
  other.nodes[1].position=[...other.nodes[0].position];
  await assert.rejects(run(),/ambiguous reference/);
});

test("compare special support laws, linked degrees of freedom and load case values in paired node space",()=>{
  const a=structuredClone(pump);
  a.stressData={cases:{HOT:{loads:{1:[0,1,0,0,0,0]},movements:{2:[null,null,.03]}}},
    snubbers:{1:[{direction:[.6,.8,0]}]},bilinearStops:{2:[{dof:0,yieldLoad:10,secondStiffness:5}]},
    nodeLinks:[{a:1,b:2,dofs:[true,false,false,false,false,false]}]};
  const b=structuredClone(a);
  b.stressData.nodeLinks[0]={...b.stressData.nodeLinks[0],a:2,b:1};
  assert.deepEqual(compareWire(a,b).changes,[]);
  delete b.stressData;
  assert.deepEqual(compareWire(a,b).changes.map(x=>x.field).sort(),
    ["Bilinear stops","Snubbers","Linked node pairs · returned IDs","HOT · Load · kN, kN·m","HOT · Motion · m, rad"].sort());
});

test('component sizes respect the PCF bore header independently of coordinate units',()=>{
  const parse=(unit,size)=>JSON.parse(execute(JSON.stringify({command:'importPcf',
    content:`UNITS-BORE ${unit}\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0\n    END-POINT 1500 0 0\n    NOMINAL-BORE ${size}\n`})));
  for (const [unit,size] of [['INCH','NPS4'],['INCH','4"'],['MM','100 MM']]) {
    const {status,data}=parse(unit,size);
    assert.equal(status,'ok');
    assert.equal(data.network.edges[0].kind.dn,100);
    assert.equal(Math.abs(data.network.nodes[1].position[0]-data.network.nodes[0].position[0]),1.5);
  }
  for (const [unit,size] of [['MM','NPS4'],['INCH','100 MM'],['INCH-SIXTEENTH','4"']])
    assert.equal(parse(unit,size).status,'error');
});

test('a component bore supplies both plain endpoints, but an impossible elbow cannot drop out of a received file',async()=>{
  const pipe='UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0\n    END-POINT 1000 0 0\n    NOMINAL-BORE 25\n';
  const source=JSON.parse(execute(JSON.stringify({command:'importPcf',content:pipe})));
  assert.equal(source.status,'ok');
  assert.equal(source.data.network.edges[0].kind.dn,25);
  assert.ok(source.data.warnings.some(w=>w.code==='pcfComponentBore'));
  const elbow='ELBOW\n    END-POINT 1000 0 0\n    END-POINT 1000 1000 0\n    NOMINAL-BORE 25\n    RADIUS 38\n';
  await assert.rejects(compareReceived(pump,new File([pipe+elbow],'bad-elbow.pcf'),execute),/CENTRE-POINT.*exceeds twice/);
});

test("A weighted component survives PCF and its CII loss is explicit",()=>{
  const content = `UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE CW-105
FLANGE
    END-POINT 0 0 0 100
    END-POINT 250 0 0 100
    WEIGHT 20 lb
`;
  const {network}=JSON.parse(execute(JSON.stringify({command:"importPcf",content}))).data;
  const field=c=>c.field==="Inline dry mass";
  assert.equal(roundTrip(network,"pcf",execute).audit.changes.some(field),false);
  const {audit}=roundTrip(network,"cii",execute);
  assert.ok(audit.exportWarnings.some(w=>w.includes("dry masses are lost")));
  assert.equal(audit.changes.filter(field).length,1);
});

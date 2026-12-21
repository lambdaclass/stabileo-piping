import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync,execute_command_json as execute} from '../src/wasm/piping_wasm.js';
import {compareWire,compareReceived,roundTrip} from '../src/import-audit-roundtrip.ts';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
function chain(points,base=1) {
  const nodes=points.map((x,i)=>({id:base+i,position:[x,0,0],support:{kind:'free'},
    hydraulic:{kind:'junction',demand_m3_s:0}}));
  const edges=nodes.slice(1).map(({id})=>({id:id-1,from:id-1,to:id,material:'a106',
    kind:{kind:'pipe',dn:100,schedule:'40'}}));
  return {nodes,edges,stressData:{}};
}

test('ordered straight paths survive renumbering, reversal and reorder without changing direct pair counts',()=>{
  const current=chain([0,3,4]), back=chain([4,3,2,1,0],10);
  back.edges.reverse();
  back.nodes.reverse();
  const snapshot=structuredClone(back);
  const report=compareWire(current,back);
  assert.deepEqual(report.edgePairs,[[2,10]]);
  assert.equal(report.changes.filter(c=>c.field==='Unpaired return run').length,3);
  assert.equal(report.changes.filter(c=>c.field==='Unpaired run').length,1);
  assert.equal(report.segments.length,1);
  const [s]=report.segments;
  assert.equal(s.kind,'split');
  assert.deepEqual(s.returned,{nodeIds:[14,13,12,11],edgeIds:[13,12,11],stationsM:[0,1,2,3],reversedEdgeIds:[13,12,11],lengthM:3,maxOffsetM:0});
  assert.deepEqual(s.evidence.map(c=>c.field),['Direction','Direction','Direction']);
  assert.equal(compareWire(back,current).segments[0].kind,'merge');
  assert.deepEqual(back,snapshot);
});

test('unpaired supports, loads, case overrides and joints retain side, IDs and explicit zeroes',()=>{
  const a=chain([0,1,2]), b=chain([0,2],10);
  Object.assign(a.nodes[1],{support:{kind:'guide',clearance_m:0.003},externalLoadKn:[1,0,0,0,0,0],
    imposedDisplacementM:[0,0,0],hydraulic:{kind:'junction',demand_m3_s:0.1}});
  const motion=[null,null,0,null,null,null];
  a.stressData={snubbers:{2:[{direction:[1,0,0]}]},fixedDofs:{2:[true,false,false,false,false,false]},
    guideStops:{2:0}, joints:{2:'threaded'},cases:{L2:{movements:{2:motion},loads:{2:[0,0,-1,0,0,0]}}}};
  for(const [x,y,side,key] of [[a,b,'source','before'],[b,a,'returned','after']]) {
    const [span]=compareWire(x,y).segments;
    assert.equal(span.evidence.length,10);
    assert.ok(span.evidence.every(c=>c[side]==='N2'));
    const data=Object.fromEntries(span.evidence.map(c=>[c.field,c[key]]));
    assert.equal(data['Guide stop · m'],0);
    assert.equal(data.Restraint.clearance_m,0.003);
    assert.deepEqual(data['L2 · Motion · m, rad'],motion);
    assert.deepEqual(data['External load · kN, kN·m'],a.nodes[1].externalLoadKn);
    assert.equal(data['Pipe joint'],'threaded');
  }
});

test('changed cut positions compare overlapping runs only and include every different section',()=>{
  const a=chain([0,1,3]), b=chain([0,2,3],21);
  a.edges[1].material=b.edges[1].material='b';
  b.edges[1].kind.dn=150;
  a.stressData.sections={2:{odM:.1143,wallM:.00602}};
  b.stressData.cases={L4:{edges:{22:{pressurePa:1000}}}};
  const [s]=compareWire(a,b).segments;
  assert.equal(s.kind,'resegmented');
  assert.deepEqual(s.evidence.map(c=>[c.field,c.source,c.returned]),[
    ['Material ID','E2','E21'],['Recorded section','E2','E21'],['dn','E2','E22'],
    ['Recorded section','E2','E22'],['L4 · Run conditions','E2','E22'],
  ]);
});

test('no suggestions through branches, equipment, bends, uncertain points, competing paths or backtracking',()=>{
  for (const edit of [
    n=>{n.nodes.push({...n.nodes[1],id:9,position:[1,1,0]});n.edges.push({...n.edges[0],id:9,from:2,to:9});},
    n=>n.edges[0].kind.kind='pump',
    n=>n.edges[0].kind.kind='valve',
    n=>n.edges[1].kind.bend_radius_m=.15,
    n=>n.stressData={sections:{1:{rigidMassKg:0}}},
    n=>n.stressData={sections:{1:{bendArc:{radiusM:0.5}}}},
    n=>n.stressData={ciiBends:[{chords:[1]}]},
    n=>n.stressData={miterBends:{1:{joints:1}}},
    n=>n.stressData={branches:{2:'weldingTee'}},
    n=>n.stressData={ciiReducerMidpoints:[2]},
    n=>n.nodes.push({...n.nodes[0],id:7}),
    n=>n.nodes.push({...n.nodes[1],id:7}),
    n=>n.edges.push({...n.edges[0],id:7,to:3}),
    n=>{n.nodes.push({...n.nodes[1],id:7,position:[.5,0,0]});
      n.edges.push({...n.edges[0],id:7,to:7},{...n.edges[1],id:8,from:7});},
    n=>n.nodes[1].position[1]=0.0000101,
    n=>n.nodes[1].position[0]=-1,
    n=>n.nodes[1].position[0]=2.1,
  ]) {
    const a=chain([0,1,2]), b=chain([0,2]);
    edit(a);
    assert.deepEqual(compareWire(a,b).segments,[],String(edit));
    assert.deepEqual(compareWire(b,a).segments,[],String(edit));
  }
});

test('an apparent straight line must lie within tolerance of both endpoint axes',()=>{
  const a=chain([0,2]), b=chain([0,1,2]);
  for (const n of b.nodes) n.position[1]=n.id===2 ? -0.000009 : 0.000009;
  assert.deepEqual(compareWire(a,b).segments,[]);
  assert.deepEqual(compareWire(b,a).segments,[]);
});

test('paired tee is an allowable boundary and displacement below tolerance is recorded in 3D',()=>{
  const a=chain([0,1,2]),b=chain([0,.5,1,1.5,2]);
  for (const n of [a,b]) {
    const mid=n.nodes.find(p=>p.position[0]===1);
    n.nodes.push({...mid,id:31,position:[1,1,0]});
    n.edges.push({...n.edges[0],id:31,from:mid.id,to:31});
    n.stressData.branches={[mid.id]:'weldingTee'};
    for (const p of n.nodes) p.position[2]=p.position[0];
  }
  b.nodes[1].position[1]=.000009;
  const report=compareWire(a,b);
  assert.deepEqual(report.edgePairs,[[31,31]]);
  assert.deepEqual(report.segments.map(s=>s.returned.edgeIds),[[1,2],[3,4]]);
  assert.ok(Math.abs(report.segments[0].returned.maxOffsetM-.000009)<1e-12);
});

test('real imports of the same straight pipe support both CAESAR formats and translated PCF returns',async()=>{
  const pcf='ISOGEN-FILES ISOGEN.FLS\nUNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE FW\n'+
    'PIPE\n    END-POINT 0 0 0 100\n    END-POINT 2000 0 0 100\n';
  const single=JSON.parse(execute(JSON.stringify({command:'importPcf',content:pcf}))).data.network;
  const xml='<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input"><PIPINGMODEL xmlns="" NUMELT="2">'+
    [10,20].map(id=>'<PIPINGELEMENT FROM_NODE="'+id+'" TO_NODE="'+(id+10)+'" DELTA_X="1000" DELTA_Y="0" DELTA_Z="0" '+
      'DIAMETER="114.3" WALL_THICK="6.02" TEMP_EXP_C1="150" PRESSURE1="1000" MODULUS="203395328" '+
      'POISSONS="0.292" PIPE_DENSITY="0.007833" MATERIAL_NAME="A106 Grade B"></PIPINGELEMENT>').join('')+
    `<UNITS>
<LENGTH LABEL="mm." FACTOR="25.400000"/><FORCE LABEL="N." FACTOR="4.448222"/>
<MASS-DYNAMICS LABEL="Kg." FACTOR="0.453592"/><MOMENT-INPUT LABEL="N.m." FACTOR="0.112985"/>
<MOMENT-OUTPUT LABEL="N.m." FACTOR="0.112985"/><STRESS LABEL="KPa" FACTOR="6.894757"/>
<TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>
<EMOD LABEL="KPa" FACTOR="6.894757"/><PDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<IDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/><FDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<TRANS_STIFF LABEL="N. / cm." FACTOR="1.751269"/><ROTL_STIFF LABEL="N.m. / deg" FACTOR="0.112985"/>
<UNIF_LOAD LABEL="N. / cm." FACTOR="1.751269"/><G_LOAD LABEL="g's" FACTOR="1.000000"/>
<WIND_LOAD LABEL="KPa" FACTOR="6.894757"/><ELEVATION LABEL="m." FACTOR="0.025400"/>
<COMPOUND_LENGTH LABEL="mm." FACTOR="25.400000"/><DIAMETER LABEL="mm." FACTOR="25.400000"/>
<THICKNESS LABEL="mm." FACTOR="25.400000"/></UNITS></PIPINGMODEL></CAESARII>`;
  const double=JSON.parse(execute(JSON.stringify({command:'importCaesarXml',content:xml}))).data.network;
  const cii=roundTrip(double,'cii',execute).content;
  for (const [name,text] of [['two.xml',xml],['two.cii',cii]]) {
    const report=await compareReceived(single,new File([text],name),execute);
    assert.equal(report.segments[0].kind,'split');
    assert.equal(report.edgePairs.length,0);
    assert.equal(report.segments[0].evidence.filter(c=>c.field==='Recorded section').length,2);
  }
  const shifted=new File([pcf.replace('POINT 0 ','POINT 10000 ').replace('POINT 2000 ','POINT 12000 ')],'one.pcf');
  assert.deepEqual((await compareReceived(double,shifted,execute)).segments,[]);
  const report=await compareReceived(double,shifted,execute,{current:10,received:10});
  assert.deepEqual(report.alignment.translationM,[-10,0,0]);
  assert.equal(report.segments[0].kind,'merge');
});

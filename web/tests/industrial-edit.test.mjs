import {test} from 'node:test';
import assert from 'node:assert/strict';
import {relocate} from '../src/equipment-move.ts';
import {relocationClearance} from '../src/relocation-clearance.ts';
import {snapPoint} from '../src/plant-snap.ts';
import {editablePipes,applySheet,pasteBlock} from '../src/pipe-sheet.ts';
import {Box3,Vector3} from 'three';

const node=(id,position)=>({id,position,support:{kind:'free'},hydraulic:{kind:'junction',demandM3S:0}});
function plant(){
  return {nodes:[0,4,5,9].map((x,i)=>node(i+1,[x,0,0])),
    edges:[1,2,3].map(id=>({id,from:id,to:id+1,material:'steel',kind:id===2?{kind:'pump',dn:100}:
      {kind:'pipe',dn:100,schedule:'40',minorLossK:1.5,roughnessM:.000045,insulationThicknessM:.02,insulationDensityKgM3:150}})),
    materials:{steel:{}},obstacles:[],stressData:{pumps:{2:{centerM:[4.6,0,-.2],shaftAxis:[0,1,0]}}}};
}

test('both nozzle directions, shaft, centre and distributed properties survive transverse reconnection',()=>{
  const net=plant();
  net.edges[0].hydraulicData={fittings:[{kind:'exit'}],temperatureC:91};
  const before=structuredClone(net);
  const result=relocate(net,2,[.2,1,1],.15),{network}=result;
  assert.deepEqual(net,before);
  assert.deepEqual(network.stressData.pumps[2],{centerM:[4.8,1,.8],shaftAxis:[0,1,0]});
  assert.equal(network.edges.length,7);
  for(const {ids} of result.routes){
    const chain=ids.map(id=>network.edges.find(e=>e.id===id));
    assert.equal(chain.length,3);
    assert.equal(chain[0].to,chain[1].from);
    assert.equal(chain[1].to,chain[2].from);
    assert.equal(chain.reduce((s,e)=>s+(e.kind.minorLossK??0),0),1.5);
    assert.equal(chain.filter(e=>e.kind.bendRadiusM===.15).length,2);
    for(const e of [chain[0],chain[2]]){
      const [a,b]=[e.from,e.to].map(i=>network.nodes.find(n=>n.id===i).position);
      assert.ok(b[0]>a[0]);
      assert.deepEqual(a.slice(1),b.slice(1));
      assert.equal(e.kind.insulationThicknessM,.02);
    }
  }
  assert.equal(network.edges.filter(e=>e.hydraulicData?.fittings).length,1);
  assert.equal(network.edges.filter(e=>e.hydraulicData?.temperatureC===91).length,3);
});

test('valve axial extension retains IDs, unsafe connections and impossible tangents are rejected',()=>{
  const net=plant();
  net.edges[1].kind={kind:'valve',dn:100,schedule:'40',minorLossK:3};
  delete net.stressData;
  const {network}=relocate(net,2,[1,0,0],.2);
  assert.deepEqual(network.edges,net.edges);
  assert.deepEqual(network.nodes.map(n=>n.position[0]),[0,5,6,9]);
  assert.throws(()=>relocate(net,2,[4,0,0],.2),/collapse/);
  assert.throws(()=>relocate(net,2,[1,2,0],10),/tangent/);
  net.nodes[1].externalLoadKn=[1,0,0,0,0,0];
  assert.throws(()=>relocate(net,2,[0,1,0],.2),/boundary/);
  delete net.nodes[1].externalLoadKn;
  net.stressData={sections:{3:{odM:.12}}};
  assert.throws(()=>relocate(net,2,[0,1,0],.2),/sections/);
  delete net.stressData;
  net.edges.push({...net.edges[0],id:4});
  assert.throws(()=>relocate(net,2,[0,1,0],.2),/branched/);
});

test('translated motor volume hits a fixed obstacle outside the pipe envelope',()=>{
  const net=plant();
  net.obstacles=[{id:'platform',name:'Platform',min:[4,1.8,.85],max:[6,2.2,1.1]}];
  const volume={spec:{anchor:'edge',id:2,part:'motor'},bounds:new Box3(new Vector3(4,.9,.6),new Vector3(5,1.1,1)),error:0};
  const shift=[0,1,0];
  const check=relocationClearance(relocate(net,2,shift,.15),shift,[volume]);
  assert.deepEqual(check.hits,['motor E2 near Platform']);
  assert.equal(volume.bounds.min.y,.9);
});

test('centres, face centres and crossings use 3D segments and never weld axes by projection',()=>{
  const net=plant();
  net.nodes.push(node(5,[2,-1,0]),node(6,[2,1,0]));
  net.edges.push({id:4,from:5,to:6});
  const boxes=[{min:[-2,1,1],max:[4,3,3]}];
  assert.deepEqual(snapPoint(net,'B1-X',boxes),[-2,2,2]);
  assert.deepEqual(snapPoint(net,'B1',boxes),[1,2,2]);
  assert.deepEqual(snapPoint(net,'E2',boxes),[4.5,0,0]);
  assert.deepEqual(snapPoint(net,'E1/E4',boxes),[2,0,0]);
  assert.throws(()=>snapPoint(net,'E1/E3',boxes),/Parallel/);
  net.nodes.at(-1).position[2]=.001;
  assert.throws(()=>snapPoint(net,'E1/E4',boxes),/intersect/);
});

test('3,200-row paste is atomic across pages, including a bad last cell and section locks',()=>{
  const net=plant(), area=(dn,sch)=>dn===100&&['40','80'].includes(sch) ? .02 : undefined;
  net.edges=Array.from({length:3201},(_,i)=>({...net.edges[0],id:i+1}));
  net.stressData.sections={3201:{odM:.1}};
  const rows=editablePipes(net);
  assert.equal(rows.length,3200);
  const d=pasteBlock(rows,new Map(),0,1,'100\t 80 \r\n'.repeat(3200));
  assert.equal(d.size,3200);
  const broken=pasteBlock(rows,d,3199,2,'unknown');
  assert.throws(()=>applySheet(net,broken,area),/Unknown DN/);
  assert.throws(()=>pasteBlock(rows,d,3199,2,'40\n40'),/exceeds/);
  assert.throws(()=>pasteBlock(rows,d,0,1,'100\t80\n100'),/rectangular/);
  const fixed=applySheet(net,d,area);
  assert.equal(fixed.edges.filter(e=>e.kind.schedule==='80').length,3200);
  assert.ok(net.edges.every(e=>e.kind.schedule==='40'));
  assert.equal(fixed.edges.at(-1).kind.schedule,'40');
});

test('edits leave untouched tag, schedule and material IDs verbatim',()=>{
  const net=plant();
  net.edges[0].name='  P-101 ';
  net.edges[0].kind.schedule='40 ';
  net.edges[0].material=' steel ';
  net.materials[' steel ']={};
  const draft=pasteBlock(editablePipes(net),new Map(),0,5,'3');
  const updated=applySheet(net,draft,()=>.02);
  assert.deepEqual(updated.edges[0],{...net.edges[0],kind:{...net.edges[0].kind,minorLossK:3}});
});

test('Moving a pump carries the two line numbers through their own new elbows',()=>{
  const net=plant();
  net.edges[0].lineSpec={number:'CW-101',service:'Suction',pipingClass:'CS'};
  net.edges[2].lineSpec={number:'CW-102',service:'Discharge',pipingClass:'CS'};
  const {network,routes}=relocate(net,2,[.2,1,1],.15);
  for(const {source,ids} of routes)for(const id of ids)
    assert.deepEqual(network.edges.find(e=>e.id===id).lineSpec,net.edges.find(e=>e.id===source).lineSpec);
});

test('standard elbows stay on their own legs even if the connecting pipes shared overrides',()=>{
  const net=plant();
  net.edges[0].hydraulicData=net.edges[2].hydraulicData={temperatureC:91,pressureAbsPa:830000};
  const pattern={angle:45,inletFraction:.5,outletFraction:.5};
  const result=relocate(net,2,[0,1,0],.15,pattern);
  for(const {ids} of result.routes) {
    const data=ids.map(id=>result.network.edges.find(e=>e.id===id).hydraulicData);
    assert.deepEqual(data.map(d=>d.fittings?.map(f=>f.kind)??[]),[['elbow45'],['elbow45'],[]]);
    assert.ok(data.every(d=>d.temperatureC===91 && d.pressureAbsPa===830000));
    assert.equal(new Set(data).size,3);
  }
  assert.equal(net.edges[0].hydraulicData.fittings,undefined);
  net.edges[0].hydraulicData.fittings=[{kind:'elbow90'}];
  assert.throws(()=>relocate(net,2,[0,1,0],.15,pattern),/existing hydraulic fittings/);
});

test('axial equipment moves retain strainers only with enough straight length',()=>{
  const net=plant();
  const filter=net.edges[2].strainer={kind:'y',flow:'forward',lengthMm:600,bodyDiaMm:250,
    branchDiaMm:150,projectionMm:350,pullMm:500,rollDeg:0};
  assert.deepEqual(relocate(net,2,[1,0,0],.15).network.edges[2].strainer,filter);
  assert.throws(()=>relocate(net,2,[3.6,0,0],.15),/strainer.*does not fit/);
});

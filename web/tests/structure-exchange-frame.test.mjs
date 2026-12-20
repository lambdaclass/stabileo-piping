import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync} from '../src/wasm/piping_wasm.js';
import {fingerprint} from '../src/offline/snapshot.ts';
import {bareFrame,solveFrame} from '../src/structure-exchange-frame.ts';
import {readReturn,compareMotion} from '../src/structure-exchange.ts';

initSync({module:readFileSync(new URL('../src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const code = `stabileo-model 1
mode 3d
material 1 e=200000 nu=0.3
section 1 a=0.006 iy=0.00005 iz=0.00005 j=0.0001 declared=true
node 1 2 4 3
node 2 2 4 5
member 1 frame 1 2 materialId=1 sectionId=1
support 1 1 fixed3d
`;
const exchange = {
  pipingSha256:'demo',rackSha256:await fingerprint(code),
  entries:['ope:hot','sus:hot'].map((caseKey,i)=>({
    caseKey,revision:'demo'+i,mergedSha256:'merged',placement:{rotationZDeg:90},rackNodes:[2],
    supports:[{target:{kind:'node',modelNodeId:2,distanceM:0},pipe:4,pipeM:[0,0,0],
      referenceLoad:i?[0,0,-1,0,0,0]:[1,-2,-3,4,-5,6]}],
  })),
};

test('vertical cantilever agrees with the exact axial and bending responses after rotating all six components',async()=>{
  const report=await solveFrame(code,exchange);
  const cases=readReturn(exchange,JSON.stringify(report));
  const [ope,sus]=report.cases;
  const {fx,fy,fz,mx,my,mz}=ope.loads[0].data;
  const close = (a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' vs '+b);
  [fx,fy,fz,mx,my,mz].forEach((v,i)=>close(v,[2,1,-3,5,4,6][i]));
  const L=2,E=200000*1000,A=0.006,I=5e-5;
  const expected=[(2*L**3/3+4*L**2/2)/(E*I),(L**3/3-5*L**2/2)/(E*I),-3*L/(E*A)].map(v=>v*1000);
  ope.rows[0].xyz.forEach((v,i)=>close(v,expected[i]));
  close(sus.rows[0].xyz[2],-1000*L/(E*A));
  const delta=compareMotion(exchange.entries[0],cases.get(ope.caseKey)).rows[0].pipeMinusRackMm;
  delta.forEach((v,i)=>close(v,[-expected[1],expected[0],-expected[2]][i]));
  for(const c of report.cases){
    assert.ok(c.resultant.every(v=>Math.abs(v)<1e-10));
    assert.ok(c.relativeResidual<1e-10);
  }
});

test('bare rack rejects model data it cannot represent, stale geometry, unmatched and eccentric loads',async()=>{
  for(const altered of [code+'case 1 D "Dead"\n',code+'load nodal3d 1 nodeId=2 fx=1\n',code+'frame up="+Y"\n',
    code+'node 2 2 4 5\n',code+'support 2 1 fixed3d\n',code.replace('iz=0.00005','iz=0.00004'),
    code.replace('nu=0.3','nu=0.3 rho=75'),code.replace('nu=0.3','nu=NaN'),code.replace('sectionId=1','sectionId=2'),
    code.replace('fixed3d','pinned3d'), code.replace('materialId=1','materialId=1 rollAngle=5')])
    assert.throws(()=>bareFrame(altered));
  await assert.rejects(()=>solveFrame(code+'\n',exchange),/model changed/);
  for (const target of [{kind:'unmatched'}, {kind:'member'}, {kind:'node',modelNodeId:2,distanceM:0.0001}]){
    const changed=structuredClone(exchange);
    changed.entries[1].supports[0].target=target;
    await assert.rejects(()=>solveFrame(code,changed),/coincident structural node/);
  }
});

test('uniform self-weight recovers exact cantilever tip motion and fixed-end wrench in rack axes',async()=>{
  const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);
  const density=2700, E=200000*1000, A=0.006, I=5e-5;
  // Include a reversed member and the solver's near-vertical local-axis fallback.
  for (const [dx,dy,dz] of [[2,0,0],[0,0,2],[1,-2,3],[0.02,0.04,-2]]) {
    const text=code.replace('2 4 5',[2+dx,4+dy,3+dz].join(' ')).replace('frame 1 2','frame 2 1');
    const state=structuredClone(exchange);
    state.rackSha256=await fingerprint(text);
    const bare=await solveFrame(text,state);
    const withWeight=await solveFrame(text,state,density);
    const imported=readReturn(state,JSON.stringify(withWeight));
    const L=Math.hypot(dx,dy,dz), axis=[dx/L,dy/L,dz/L], q=-density*A*9.80665/1000;
    const W=-q*L;
    assert.equal(bare.selfWeight,null);
    assert.equal(withWeight.selfWeight.densityKgM3,density);
    close(withWeight.selfWeight.totalWeightKN,W);
    assert.equal(withWeight.selfWeight.loads.length,1);
    const load=withWeight.selfWeight.loads[0];
    assert.equal(load.type,'distributed');
    close(Math.hypot(load.data.qXI,load.data.qYI,load.data.qZI),-q);
    const weightResult=[0,0,-W,-W*(4+dy/2),W*(2+dx/2),0];
    withWeight.selfWeight.resultant.forEach((v,i)=>close(v,weightResult[i]));
    for(const [i,c] of withWeight.cases.entries()) {
      const base=bare.cases[i];
      assert.deepEqual(c.loads,base.loads);
      assert.match(imported.get(c.caseKey).resultCase,/self-weight \(2700 kg\/m³\)/);
      assert.ok(c.resultant.every(v=>Math.abs(v)<1e-9));
      // Decompose gravity into axial and transverse vectors, independently
      // of the solver's local y and z axes.
      c.rows[0].xyz.forEach((v,j)=>{
        const axial=q*axis[2]*axis[j], transverse=(j===2 ? q : 0)-axial;
        close(v-base.rows[0].xyz[j],1000*(axial*L**2/(2*E*A)+transverse*L**4/(8*E*I)));
      });
      const expected=[0,0,W,W*dy/2,-W*dx/2,0];
      ['fx','fy','fz','mx','my','mz'].forEach((key,j)=>
        close(c.reactions[0][key]-base.reactions[0][key],expected[j]));
    }
  }
});

test('self-weight rejects missing positive density, overflow and coincident member ends',async()=>{
  for (const density of [0,-1,NaN,Infinity,null,'7850',Number.MIN_VALUE])
    await assert.rejects(()=>solveFrame(code,exchange,density),/density|self-weight/);
  for (const text of [code.replace('2 4 5','2 4 3'),code.replace('a=0.006','a=1e308')])
    await assert.rejects(async()=>solveFrame(text,{...exchange,rackSha256:await fingerprint(text)},7850),/self-weight/);
});

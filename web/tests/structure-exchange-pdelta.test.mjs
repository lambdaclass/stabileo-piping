import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync,execute_command_json,solve_buckling_3d} from '../src/wasm/piping_wasm.js';
import {normalizeBundle} from '../src/types.ts';
import {toWasmNetwork} from '../src/engine.ts';
import {fingerprint} from '../src/offline/snapshot.ts';
import {prepareExchange} from '../src/structure-exchange.ts';
import {bareFrame,caseLoads,solveFrame} from '../src/structure-exchange-frame.ts';
import {SECOND_ORDER,solveSecondOrder} from '../src/structure-exchange-pdelta.ts';

const read=path=>readFileSync(new URL(path,import.meta.url));
initSync({module:read('../src/wasm/piping_wasm_bg.wasm')});
const close=(a,b,rel,msg='')=>assert.ok(Math.abs(a-b)<=rel*Math.max(Math.abs(b),1e-12),msg+' '+a+' vs '+b);

// Vertical cantilever, eight elements, fixed at the base. Closed form for a
// lateral tip load H with a constant axial compression P (beam-column):
//   Δ = H (tan kL − kL) / (P k),  k = √(P / EI),  base moment = H L + P Δ.
const L=4, n=8, E=200000*1000, I=5e-5, A=0.006;
const column=`stabileo-model 1
mode 3d
material 1 e=200000 nu=0.3
section 1 a=${A} iy=${I} iz=${I} j=0.0001 declared=true
${Array.from({length:n+1},(_,i)=>`node ${i+1} 0 0 ${L*i/n}`).join('\n')}
${Array.from({length:n},(_,i)=>`member ${i+1} frame ${i+1} ${i+2} materialId=1 sectionId=1`).join('\n')}
support 1 1 fixed3d
`;
const top=n+1;
const cantilever=async(P,H)=>({pipingSha256:'demo',rackSha256:await fingerprint(column),
  entries:['ope:hot','sus:hot'].map((caseKey,i)=>({caseKey,revision:'r'+i,mergedSha256:'m',placement:{rotationZDeg:0},
    rackNodes:[top],supports:[{pipe:1,target:{kind:'node',modelNodeId:top,distanceM:0},pipeM:null,
      referenceLoad:i ? [0,0,-P,0,0,0] : [H,0,-P,0,0,0]}]}))});

test('cantilever beam-column matches the closed-form P-Delta amplification and base moment',async()=>{
  const Pcr=Math.PI**2*E*I/(4*L*L);
  for (const P of [0.1*Pcr,0.5*Pcr,0.8*Pcr]) {
    const H=1, k=Math.sqrt(P/(E*I));
    const exact=H*(Math.tan(k*L)-k*L)/(P*k);
    const report=await solveSecondOrder(column,await cantilever(P,H));
    const [ope,sus]=report.cases;
    const tip=ope.rows.find(r=>r.node===top);
    close(tip.linearMm[0],1000*H*L**3/(3*E*I),1e-9,'linear tip');
    close(tip.secondOrderMm[0],1000*exact,2e-4,'P-Delta tip at P/Pcr='+P/Pcr);
    close(tip.secondOrderMm[2],-1000*P*L/(E*A),1e-6,'axial shortening');
    const base=ope.reactions.find(r=>r.nodeId===1);
    close(base.secondOrder[4],-(H*L+P*exact),2e-4,'base moment');
    close(base.linear[4],-H*L,1e-9,'linear base moment');
    assert.ok(ope.iterations>=1 && ope.iterations<=SECOND_ORDER.maxIterations);
    assert.ok(ope.relativeResidual<=SECOND_ORDER.maxRelativeResidual);
    const b=ope.deformedBalance;
    const [dx,,dz]=tip.secondOrderMm.map(v=>v/1000);
    close(b.centreM[0],dx/2,1e-9);
    close(b.centreM[2],(L+dz)/2,1e-9);
    close(b.diagonalM,Math.hypot(dx,L+dz),1e-9);
    close(b.applied[4],(H*(L+dz)+P*dx)/2,1e-9);
    close(b.residual[4],base.secondOrder[4]+H*(L+dz)+P*dx,1e-7);
    // Pure axial SUS has no sway to amplify.
    assert.ok(sus.rows.every(r=>Math.abs(r.secondOrderMm[0])<1e-9 && Math.abs(r.secondOrderMm[1])<1e-9));
    // The first-order part equals the linear bare rack for the same loads.
    const linear=await solveFrame(column,await cantilever(P,H));
    linear.cases[0].rows[0].xyz.forEach((v,i)=>close(tip.linearMm[i],v,1e-9,'solve_3d'));
  }
});

test('second order rejects loads beyond the critical load, non-convergence and stale models',async()=>{
  const Pcr=Math.PI**2*E*I/(4*L*L);
  await assert.rejects(solveSecondOrder(column,await cantilever(1.2*Pcr,1)),/Unstable|convergence/);
  const keep=SECOND_ORDER.maxIterations;
  SECOND_ORDER.maxIterations=1;
  try { await assert.rejects(solveSecondOrder(column,await cantilever(0.8*Pcr,1)),/No P-Delta convergence/); }
  finally { SECOND_ORDER.maxIterations=keep; }
  await assert.rejects(solveSecondOrder(column+'\n',await cantilever(1,1)),/model changed/);
  await assert.rejects(solveSecondOrder(column,await cantilever(1,1),-5),/density/);
});

// Braced example from docs/STRUCTURE_2.md with its real support sheet.
const {network}=normalizeBundle(JSON.parse(read('../../docs/examples/rack-braced.json')));
const braced=read('../../experimental/structure-exchange/braced.stabileo.txt').toString();
const cmd=request=>{
  const result=JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(result.status,'ok',result.message);
  return result.data;
};
const sheet=cmd({command:'supportLoadSheet',network:toWasmNetwork(network),conditionIndex:0,sheetOptions:{occasional:[]}});
const transfer=cmd({command:'exportStabileoLoads',sheet,options:{structuralModel:braced}});
const exchange=await prepareExchange({network,model:{text:braced},sheets:[sheet],exports:[transfer],
  cases:['OPE','SUS'].map(type=>({type,key:type.toLowerCase()+':HOT',conditionId:'HOT'}))});

test('braced rack: frozen pipe totals, linear part equals solve_3d and the small amplification is reported',async()=>{
  for (const density of [undefined,7850]) {
    const before=structuredClone(exchange);
    const report=await solveSecondOrder(braced,exchange,density);
    const linear=await solveFrame(braced,exchange,density);
    assert.deepEqual(exchange,before);
    assert.equal(report.format,'piping-rack-second-order/1');
    assert.deepEqual(report.selfWeight,linear.selfWeight);
    assert.deepEqual(report.cases.map(c=>c.caseKey),exchange.entries.map(e=>e.caseKey));
    for (const [i,c] of report.cases.entries()) {
      for (const {node,xyz} of linear.cases[i].rows) {
        const row=c.rows.find(r=>r.node===node);
        assert.ok(row.rack);
        xyz.forEach((v,j)=>close(row.linearMm[j],v,1e-9,'N'+node));
      }
      // Pipe actions are small for this frame: second order barely moves it.
      assert.ok(c.peak.ratio>1 && c.peak.ratio<1.01,c.caseKey+' '+c.peak.ratio);
      for (const r of c.rows) assert.ok(r.ratio===null || r.ratio>0.99);
      assert.ok(Number.isFinite(c.b2Factor) && c.b2Factor>=1-1e-9);
      assert.ok(c.relativeResidual<=SECOND_ORDER.maxRelativeResidual);
    }
  }
});

// Independent check: linear buckling of the same frame and loads gives λcr.
// Scaled to a fraction f of it, the peak sway amplification must sit between
// 1 and the single-mode estimate 1/(1 − f), grow with f, and past λcr the
// solve must be rejected. Near λcr the engine refuses on its residual.
test('braced rack scaled toward its critical load amplifies within 1/(1 − f) and is rejected past it',async()=>{
  const frame=bareFrame(braced);
  const entry=exchange.entries.find(e=>e.caseKey==='ope:HOT');
  const modes=JSON.parse(solve_buckling_3d(JSON.stringify({...frame,loads:caseLoads(frame,entry)}),1));
  const lambda=modes.modes[0].loadFactor;
  assert.ok(lambda>10,'λcr '+lambda);
  const scaled=f=>({...exchange,entries:[{...entry,supports:entry.supports.map(s=>({...s,referenceLoad:s.referenceLoad.map(v=>v*f*lambda)}))}]});
  const peak=async f=>(await solveSecondOrder(braced,scaled(f))).cases[0].peak.ratio;
  const low=await peak(0.05), high=await peak(0.1);
  assert.ok(low>1 && low<=1/(1-0.05),'0.05 λcr '+low);
  assert.ok(high>low && high<=1/(1-0.1),'0.1 λcr '+high);
  await assert.rejects(solveSecondOrder(braced,scaled(1.3)),/Unstable|convergence|refused/);
});

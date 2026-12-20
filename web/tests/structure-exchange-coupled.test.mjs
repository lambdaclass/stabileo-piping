import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync,execute_command_json,solve_pdelta_3d} from '../src/wasm/piping_wasm.js';
import {normalizeBundle} from '../src/types.ts';
import {toWasmNetwork} from '../src/engine.ts';
import {fingerprint} from '../src/offline/snapshot.ts';
import {prepareExchange,readReturn} from '../src/structure-exchange.ts';
import {solveFrame} from '../src/structure-exchange-frame.ts';
import {solveCoupled,solveFeedback,compareFeedback} from '../src/structure-exchange-coupled.ts';

const read=path=>readFileSync(new URL(path,import.meta.url));
initSync({module:read('../src/wasm/piping_wasm_bg.wasm')});
const {network}=normalizeBundle(JSON.parse(read('../../docs/examples/rack-braced.json')));
const text=read('../../experimental/structure-exchange/braced.stabileo.txt').toString();
const cmd=request=>{
  const result=JSON.parse(execute_command_json(JSON.stringify(request)));
  assert.equal(result.status,'ok',result.message);
  return result.data;
};
const sheet=cmd({command:'supportLoadSheet',network:toWasmNetwork(network),conditionIndex:0,sheetOptions:{occasional:[]}});
async function prepare(code,placement) {
  const transfer=cmd({command:'exportStabileoLoads',sheet,options:{structuralModel:code,placement}});
  return prepareExchange({network,model:{text:code},sheets:[sheet],exports:[transfer],
    cases:['OPE','SUS'].map(type=>({type,key:type.toLowerCase()+':HOT',conditionId:'HOT'}))});
}
const exchange=await prepare(text);
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);

test('coupled SUS and OPE solve the bare frame with gravity once and no sheet load',async()=>{
  for (const density of [undefined,7850]) {
    const before=structuredClone(exchange);
    const report=await solveCoupled(text,exchange,network,density);
    const linear=await solveFrame(text,exchange,density);
    assert.deepEqual(exchange,before);
    assert.deepEqual(report.frame,linear.frame);
    assert.deepEqual(report.selfWeight,linear.selfWeight);
    assert.throws(()=>readReturn(exchange,JSON.stringify(report)),/format/);
    const [review]=report.conditions;
    assert.deepEqual(review.attachments,network.nodes.map(n=>({pipeNode:n.id,rackNode:n.id+100})));
    const [sus,ope]=review.cases;
    assert.equal(sus.caseKey,'sus:HOT');
    assert.equal(ope.caseKey,'ope:HOT');
    assert.deepEqual(sus.connections.map(p=>p.state),['anchor','seated','seated','seated']);
    assert.deepEqual(ope.connections.map(p=>p.state),['anchor','seated','seated','lifted']);
    close(sus.connections[1].onPipe[2],density ? 1.0776320652 : 1.2171461764);
    close(ope.connections[3].clearanceM*1000,density ? 6.946785352 : 7.4197527432);
    close(ope.connections[3].forceKn,0);
    assert.equal(ope.iterations,2);
    assert.equal(review.condensedLoad.some(v=>v!==0),!!density);
    for (const c of review.cases) {
      assert.ok(c.maxForceResidualKn<1e-9 && c.maxMomentResidualKnm<1e-9);
      assert.ok(c.maxRotationResidualRad<1e-12 && c.maxTranslationResidualM<1e-12);
      for (const p of c.connections) {
        close(p.pipeMm,1000*Math.hypot(...p.pipeMotion.slice(0,3)));
        close(p.seatMm,1000*Math.hypot(...p.rackMotion.slice(0,3)));
        close(p.relativeMm,1000*Math.hypot(...p.pipeMotion.slice(0,3).map((v,i)=>v-p.seatMotion[i])));
      }
    }
    const changed=structuredClone(exchange);
    for (const entry of changed.entries) for (const s of entry.supports) s.referenceLoad=[1,2,-999,4,5,6];
    assert.deepEqual(await solveCoupled(text,changed,network,density),report);
  }
});

test('placement rotates the bare frame, preserves gap and rotates rack reactions',async()=>{
  const rotated=text.replace(/^node (\d+) (\S+) (\S+) (\S+)$/gm,(_,id,x,y,z)=>'node '+id+' '+[3-y,5+Number(x),z].join(' '));
  const state=await prepare(rotated,{rotationZDeg:90,translationM:[3,5,0]});
  const [review]=(await solveCoupled(rotated,state,network)).conditions;
  const ope=review.cases.find(c=>c.label==='OPE');
  close(ope.connections[3].clearanceM*1000,7.4197527432);
  const anchor=ope.connections[0];
  close(anchor.onRack[0],anchor.onPipe[1]);
  close(anchor.onRack[1],-anchor.onPipe[0]);
});

test('coupling rejects stale inputs, preloads, impossible connections and mismatched case pairs',async()=>{
  await assert.rejects(solveCoupled(text,exchange,{...network,name:'other'}),/network changed/);
  await assert.rejects(solveCoupled(text+' ',exchange,network),/model changed/);
  await assert.rejects(solveCoupled(text,exchange,network,-1),/density/);
  const loaded=text+'\nload nodal3d 1 nodeId=101 fx=1\n';
  await assert.rejects(solveCoupled(loaded,{...exchange,rackSha256:await fingerprint(loaded)},network),/bare frame/);
  for (const edit of [s=>s.entries.pop(),s=>s.entries[0].placement={rotationZDeg:8},
    s=>s.entries[1].supports[0].target={kind:'member'},s=>s.entries[1].supports[0].target.distanceM=2e-6,
    s=>s.entries[0].supports[0].target=s.entries[0].supports[1].target,
    s=>s.entries.forEach(e=>e.placement={rotationZDeg:10})]) {
    const invalid=structuredClone(exchange);
    edit(invalid);
    await assert.rejects(solveCoupled(text,invalid,network),/pair|placement|coincident|distinct/);
  }
});

test('feedback requires P-Δ metadata and matching cases, and compares each component in plant axes',async()=>{
  const [linear]=(await solveCoupled(text,exchange,network)).conditions;
  assert.throws(()=>compareFeedback(linear,linear),/P-Δ equilibrium/);
  const second=structuredClone(linear);
  for (const c of second.cases) {
    c.secondOrder={iterations:5,b2Factor:1.004,relativeResidual:1e-9,deformedEquilibriumOk:false,deformedMaxImbalance:0.5};
    c.connections.reverse();
    const p=c.connections.find(p=>p.pipeNode===2);
    p.seatMotion.splice(0,3,...[1,-2,3].map((v,i)=>p.seatMotion[i]+v/1e6));
    p.onPipe.splice(0,3,...[-2,4,-6].map((v,i)=>p.onPipe[i]+v/1e3));
  }
  second.cases.reverse();
  for (const c of compareFeedback(linear,second)) {
    const row=c.rows.find(r=>r.pipeNode===2);
    row.deltaSeatUm.forEach((v,i)=>close(v,[1,-2,3][i]));
    row.deltaOnPipeN.forEach((v,i)=>close(v,[-2,4,-6][i]));
  }
  for (const edit of [s=>s.networkFingerprint='stale',s=>s.cases[1].revision='old',
    s=>s.cases[0].connections[0].rackNode=99,s=>delete s.cases[0].secondOrder,
    s=>s.cases[1].secondOrder.relativeResidual=2e-6,s=>s.cases[1].secondOrder.b2Factor=null,
    s=>s.cases[0].secondOrder.deformedMaxImbalance=Infinity,s=>delete s.cases[0].secondOrder.deformedEquilibriumOk]) {
    const bad=structuredClone(second);
    edit(bad);
    assert.throws(()=>compareFeedback(linear,bad),/P-Δ|linear/);
  }
});

test('coupled P-Δ updates pipe reactions and exported rack actions reproduce the new movement',async()=>{
  for (const density of [undefined,7850]) {
    const original=structuredClone(exchange);
    const result=await solveFeedback(text,exchange,network,density);
    assert.deepEqual(exchange,original);
    assert.equal(result.format,'piping-rack-feedback/1');
    assert.throws(()=>readReturn(exchange,JSON.stringify(result)),/format/);
    const [{linear,secondOrder,comparisons}]=result.conditions;
    assert.deepEqual(linear.cases,(await solveCoupled(text,exchange,network,density)).conditions[0].cases);
    assert.ok(comparisons.some(c=>c.rows.some(r=>Math.hypot(...r.deltaOnPipeN)>1e-5)));
    assert.ok(comparisons.some(c=>c.rows.some(r=>Math.hypot(...r.deltaSeatUm)>1e-5)));
    for (const c of secondOrder.cases) {
      assert.ok(c.secondOrder.relativeResidual<=1e-6);
      assert.equal(c.connections.find(p=>p.pipeNode===4).state,c.label==='OPE'?'lifted':'seated');
      // Independent structural replay. Use the solved pipe actions, never
      // the original load sheet or the first-order coupled reactions.
      const loads=c.connections.map(({rackNode,onRack:[fx,fy,fz,mx,my,mz]})=>
        ({type:'nodal',data:{nodeId:rackNode,fx,fy,fz,mx,my,mz}}));
      loads.push(...(result.selfWeight?.loads ?? []));
      const rack=JSON.parse(solve_pdelta_3d(JSON.stringify({...result.frame,loads}),100,1e-10));
      assert.ok(rack.converged && rack.isStable);
      for (const p of c.connections) {
        const u=rack.results.displacements.find(d=>d.nodeId===p.rackNode);
        [u.ux,u.uy,u.uz].forEach((v,i)=>close(v,p.seatMotion[i]));
        p.onPipe.forEach((v,i)=>close(v,-p.onRack[i]));
        if (p.state==='lifted') {
          assert.ok(p.clearanceM>0);
          close(p.forceKn,0);
        } else close(p.pipeMotion[2],p.seatMotion[2]);
      }
    }
  }
  await assert.rejects(solveFeedback(text,exchange,{...network,name:'old'}),/network changed/);
});

test('P-Δ feedback in a placed rack leaves the comparison in plant axes, including with steel weight',async()=>{
  const rotated=text.replace(/^node (\d+) (\S+) (\S+) (\S+)$/gm,(_,id,x,y,z)=>'node '+id+' '+[3-y,5+Number(x),z].join(' '));
  const state=await prepare(rotated,{rotationZDeg:90,translationM:[3,5,0]});
  const [plain]=(await solveFeedback(text,exchange,network,7850)).conditions;
  const [placed]=(await solveFeedback(rotated,state,network,7850)).conditions;
  for(const c of placed.secondOrder.cases) {
    const ref=plain.secondOrder.cases.find(r=>r.caseKey===c.caseKey);
    for (const p of c.connections) {
      const base=ref.connections.find(s=>s.pipeNode===p.pipeNode);
      assert.equal(p.state,base.state);
      p.onPipe.forEach((v,i)=>close(v,base.onPipe[i]));
      p.seatMotion.forEach((v,i)=>close(v,base.seatMotion[i]));
      for (const i of [0,3]) {
        close(p.onRack[i],p.onPipe[i+1]);
        close(p.onRack[i+1],-p.onPipe[i]);
        close(p.onRack[i+2],-p.onPipe[i+2]);
      }
    }
  }
});

import {motionCase,measured} from "../src/coupled-motion.ts";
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
        close(p.seatMm,1000*Math.hypot(...p.seatMotion.slice(0,3)));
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

test('P-Δ matches restraint changes by signed axis and rejects ambiguous or altered faces',async()=>{
  const [linear]=(await solveCoupled(text,exchange,network)).conditions;
  const faces=c=>c.connections[1].restraints;
  const ref=linear.cases[0];
  ref.connections[1].restraints=[
    {kind:'guide',axis:[0,1,0],relativeM:.0009,state:'free',clearanceM:.001,forceKn:0},
    {kind:'lineStop',axis:[1,0,0],relativeM:-.001,state:'negative',clearanceM:.001,forceKn:3},
  ];
  const second=structuredClone(linear);
  for (const c of second.cases)
    c.secondOrder={iterations:5,b2Factor:1.004,relativeResidual:1e-9,deformedEquilibriumOk:true,deformedMaxImbalance:0};
  const [guide]=faces(second.cases[0]);
  Object.assign(guide,{relativeM:.001,state:'positive',forceKn:-.5});
  faces(second.cases[0]).reverse();
  const [stop,change]=compareFeedback(linear,second)[0].rows[1].restraints;
  assert.equal(stop.deltaForceN,0);
  assert.equal(change.linearState,'free');
  assert.equal(change.state,'positive');
  close(change.deltaRelativeUm,100);
  close(change.deltaForceN,-500);
  for (const edit of [r=>r.pop(),r=>r[0]=r[1],r=>r[1].axis[1]=-1,r=>r[1].relativeM=NaN,
    r=>r[1].clearanceM=.002,r=>r[1].state='spring']) {
    const bad=structuredClone(second);
    edit(faces(bad.cases[0]));
    assert.throws(()=>compareFeedback(linear,bad),/invalid P-Δ restraint/);
  }
});

test('permanent rack actions act once on both cases, independently of pipe totals and rack weight',async()=>{
  const actions=[{nodeId:3,fx:1,fy:-2,fz:-4,mx:.4,my:.125,mz:-.5},{nodeId:103,fx:0,fy:0,fz:-6,mx:0,my:0,mz:0}];
  const inputs=structuredClone(actions);
  const report=await solveFeedback(text,exchange,network,7850,actions);
  const [ref]=(await solveFeedback(text,exchange,network,7850)).conditions;
  const [{linear,secondOrder}]=report.conditions;
  assert.deepEqual(inputs,actions);
  assert.deepEqual(report.permanentRackLoads,actions.map(data=>({type:'nodal',data})));
  assert.notEqual(secondOrder.studyFingerprint,ref.secondOrder.studyFingerprint);
  assert.notEqual(linear.studyFingerprint,ref.linear.studyFingerprint);
  assert.deepEqual(linear.cases,(await solveCoupled(text,exchange,network,7850,actions)).conditions[0].cases);
  for (const c of secondOrder.cases) {
    const refCase=ref.secondOrder.cases.find(r=>r.label===c.label);
    assert.notDeepEqual(c.connections[0].onPipe,refCase.connections[0].onPipe);
    const loads=[...report.selfWeight.loads,...report.permanentRackLoads,
      ...c.connections.map(({rackNode,onRack:[fx,fy,fz,mx,my,mz]})=>
        ({type:'nodal',data:{nodeId:rackNode,fx,fy,fz,mx,my,mz}}))];
    const replay=JSON.parse(solve_pdelta_3d(JSON.stringify({...report.frame,loads}),100,1e-10));
    assert.ok(replay.converged && replay.isStable);
    // Rebuild both resultants without reading the engine equilibrium summary.
    const b=c.secondOrder.deformedBalance;
    const pos=new Map(replay.results.displacements.map(d=>{
      const n=report.frame.nodes[d.nodeId];
      return [d.nodeId,[n.x+d.ux,n.y+d.uy,n.z+d.uz]];
    }));
    const coords=[0,1,2].map(i=>[...pos.values()].map(p=>p[i]));
    const centre=coords.map(a=>(Math.max(...a)+Math.min(...a))/2);
    centre.forEach((v,i)=>close(v,b.centreM[i]));
    close(Math.hypot(...coords.map(a=>Math.max(...a)-Math.min(...a))),b.diagonalM);
    const total=list=>list.reduce((sum,{nodeId,fx,fy,fz,mx,my,mz})=>{
      const [x,y,z]=pos.get(nodeId).map((v,i)=>v-centre[i]);
      return [fx,fy,fz,mx+y*fz-z*fy,my+z*fx-x*fz,mz+x*fy-y*fx].map((v,i)=>sum[i]+v);
    },Array(6).fill(0));
    const imposed=loads.filter(l=>l.type==='nodal').map(l=>l.data);
    // A uniform member weight splits equally. Opposite nodal couples cancel.
    for(const {nodeI,nodeJ,sectionId} of Object.values(report.frame.elements)) {
      const [a,d]=[nodeI,nodeJ].map(i=>report.frame.nodes[i]);
      const length=Math.hypot(a.x-d.x,a.y-d.y,a.z-d.z);
      const fz=-7850*9.80665*length*report.frame.sections[sectionId].a/2000;
      for(const nodeId of [nodeI,nodeJ]) imposed.push({nodeId,fx:0,fy:0,fz,mx:0,my:0,mz:0});
    }
    const reactions=total(replay.results.reactions);
    total(imposed).forEach((v,i)=>{
      close(v,b.applied[i]); close(reactions[i],b.reactions[i]); close(v+reactions[i],b.residual[i]);
    });
    const bad=structuredClone(secondOrder);
    bad.cases[0].secondOrder.deformedBalance.residual[4]+=1;
    assert.throws(()=>compareFeedback(linear,bad),/deformed rack balance/);
    for (const p of c.connections) {
      const d=replay.results.displacements.find(d=>d.nodeId===p.rackNode);
      [d.ux,d.uy,d.uz].forEach((v,i)=>close(v,p.rackMotion[i]));
    }
  }
  for (const bad of [{nodeId:99},{nodeId:3},{mx:Infinity},{fz:null},{unknown:0}])
    await assert.rejects(solveFeedback(text,exchange,network,7850,[actions[0],{...actions[1],...bad}]),/rack node|Combine permanent|six components/);
});

test('permanent actions stay in rack axes while pipe placement rotates',async()=>{
  const rotated=text.replace(/^node (\d+) (\S+) (\S+) (\S+)$/gm,(_,id,x,y,z)=>'node '+id+' '+[3-y,5+Number(x),z].join(' '));
  const placed=await prepare(rotated,{rotationZDeg:90,translationM:[3,5,0]});
  const fixed={nodeId:103,fx:1.5,fy:-2,fz:-6,mx:1,my:.75,mz:-.2};
  const turned={...fixed,fx:2,fy:1.5,mx:-.75,my:1};
  const [original]=(await solveFeedback(text,exchange,network,7850,[fixed])).conditions;
  const [rotatedStudy]=(await solveFeedback(rotated,placed,network,7850,[turned])).conditions;
  for (const key of ['linear','secondOrder']) {
    for (const c of rotatedStudy[key].cases) {
      const reference=original[key].cases.find(base=>base.label===c.label);
      for (const p of c.connections) {
        const source=reference.connections.find(point=>point.pipeNode===p.pipeNode);
        assert.equal(p.state,source.state);
        p.onPipe.forEach((v,i)=>close(v,source.onPipe[i]));
        p.seatMotion.forEach((v,i)=>close(v,source.seatMotion[i]));
      }
    }
  }
  const zero={nodeId:103,fx:0,fy:0,fz:0,mx:0,my:0,mz:0};
  await assert.rejects(solveCoupled(text,exchange,network,undefined,[zero]),/nonzero action/);
});

test('support motion pairs the same case and revision, independent of row order',async()=>{
  const result=await solveCoupled(text,exchange,network);
  const entry=exchange.entries.find(c=>c.caseKey==='ope:HOT');
  const study=result.conditions[0];
  study.cases.reverse();
  study.cases[0].connections.reverse();
  const pairs=motionCase(exchange,entry,result).pairs;
  const row=pairs.find(r=>r.link.pipeNode===4);
  close(row.gap,7.4197527432);
  assert.ok(row.magnitude>21 && row.limit>=Math.max(...row.pipe.map(Math.abs)));
  for(const alter of [
    r=>r.format='piping-rack-return/1',
    r=>r.rackSha256='changed',r=>r.pipingSha256='changed',
    r=>r.conditions[0].cases[1].revision='stale',
    r=>r.conditions[0].cases[0].connections[0].rackNode=3,
    r=>r.conditions[0].cases[0].connections[0].clearanceM=0,
    r=>r.conditions[0].cases[1].connections.pop(),
    r=>r.conditions[0].cases[1].connections[0].pipeMotion[0]=null,
    r=>r.conditions[0].cases[1].caseKey='ope:HOT',
    r=>r.conditions.push(r.conditions[0])
  ]) {
    const copy=structuredClone(result);
    alter(copy);
    assert.throws(()=>motionCase(exchange,entry,copy));
  }
});

test('signed restraint travel is distinct from the rest gap and rack translation',()=>{
  const row={state:'guided',pipeNode:9,clearanceM:0,pipeMotion:[.002,0,.005,0,0,0],
    seatMotion:[0,0,.001,0,0,0],rackMotion:[.02,0,0,0,0,0],
    restraints:[{kind:'guide',axis:[-1,0,0],relativeM:-.002,clearanceM:.003}]};
  const result=measured(row);
  assert.equal(result.gap,undefined);
  assert.deepEqual(result.delta,[2,0,4]);
  assert.equal(measured({...row,state:'spring'}).gap,undefined);
  for(const patch of [{relativeM:.002},{axis:[1,0,0]},{axis:[-1,0]},{relativeM:undefined}])
    assert.throws(()=>measured({...row,restraints:[{...row.restraints[0],...patch}]}),/restraint travel/);
});

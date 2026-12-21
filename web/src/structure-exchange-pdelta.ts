import {checkBalance} from "./structure-exchange-balance.ts";
import { solve_pdelta_3d, version } from "./wasm/piping_wasm.js";
import { caseLoads, prepareFrame } from "./structure-exchange-frame.ts";
import type { Exchange } from "./structure-exchange.ts";
import type { Vec3 } from "./types.ts";

// Fixed engine settings. They are part of the exported evidence and never a
// user default: a different tolerance is a different diagnostic.
export const SECOND_ORDER = {maxIterations:50, tolerance:1e-8, maxRelativeResidual:1e-6};

type Six = [number,number,number,number,number,number];
type Reaction = {nodeId:number; fx:number; fy:number; fz:number; mx:number; my:number; mz:number};
type Results = {
  displacements:{nodeId:number; ux:number; uy:number; uz:number}[];
  reactions:Reaction[];
  structuredDiagnostics?:{severity:string; code?:string; message:string}[];
  equilibrium?:{relativeResidual:number; residualOk:boolean; equilibriumOk:boolean; maxImbalance:number; appliedForceSum:Six; reactionForceSum:Six};
};
type PDelta = {results:Results; linearResults:Results; iterations:number; converged:boolean; isStable:boolean; b2Factor:number|null};

const mm = (d:{ux:number;uy:number;uz:number}):Vec3 => [d.ux*1000,d.uy*1000,d.uz*1000];
const six = (r:Reaction):Six => [r.fx,r.fy,r.fz,r.mx,r.my,r.mz];

/**
 * Small-displacement P-Delta of the bare rack under frozen pipe actions.
 * Every OPE and SUS reference total is applied once, as in the linear bare
 * rack, so the pipe never sees the amplified rack motion. Any case without
 * convergence, with an indefinite tangent or an unresolved residual rejects
 * the whole report: a partial second-order result would read as complete.
 */
export async function solveSecondOrder(text:string, exchange:Exchange, densityKgM3?:number) {
  const {frame,selfWeight} = await prepareFrame(text,exchange,densityKgM3);
  const {maxIterations,tolerance,maxRelativeResidual} = SECOND_ORDER;
  const cases = exchange.entries.map(e=>{
    const loads = caseLoads(frame,e);
    let out:PDelta;
    try {
      out = JSON.parse(solve_pdelta_3d(JSON.stringify({...frame,loads:selfWeight ? [...loads,...selfWeight.loads] : loads}),
        maxIterations,tolerance));
    } catch (err) { throw Error("Second-order solve refused for "+e.caseKey+" · "+String(err)); }
    if (!out.converged || !Number.isInteger(out.iterations) || out.iterations<1 || out.iterations>maxIterations)
      throw Error("No P-Delta convergence for "+e.caseKey+" after "+out.iterations+" iterations. Result rejected.");
    if (!out.isStable || out.b2Factor===null || !Number.isFinite(out.b2Factor))
      throw Error("Unstable second-order tangent for "+e.caseKey+" (B2 unbounded). Result rejected.");
    const eq = out.results.equilibrium;
    const diagnostics = out.results.structuredDiagnostics ?? [];
    if (!eq?.residualOk || !Number.isFinite(eq.relativeResidual) || eq.relativeResidual<0 ||
        eq.relativeResidual>maxRelativeResidual || !Number.isFinite(eq.maxImbalance) || diagnostics.some(d=>d.severity==="error"))
      throw Error("Unresolved second-order residual for "+e.caseKey+". Result rejected.");
    // Check forces separately from the engine’s displaced wrench warning.
    const applied = [0,0,0];
    for (const {data} of loads) [data.fx,data.fy,data.fz].forEach((v,i)=>applied[i]+=v);
    selfWeight?.resultant.slice(0,3).forEach((v,i)=>applied[i]+=v);
    const net = applied.slice();
    for (const r of out.results.reactions) [r.fx,r.fy,r.fz].forEach((v,i)=>net[i]+=v);
    const scale = Math.max(1,...applied.map(Math.abs));
    if (!net.every(v=>Math.abs(v)<=1e-6*scale)) throw Error("Second-order force imbalance for "+e.caseKey+".");
    const linear = new Map(out.linearResults.displacements.map(d=>[d.nodeId,d]));
    const second = new Map(out.results.displacements.map(d=>[d.nodeId,d]));
    const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    const rows = Object.values(frame.nodes).map(({id,x,y,z})=>{
      const a = linear.get(id), b = second.get(id);
      if (!a || !b) throw Error("Missing second-order result at N"+id+".");
      if (![a.ux,a.uy,a.uz,b.ux,b.uy,b.uz].every(Number.isFinite)) throw Error("Missing translation at N"+id+".");
      [x+b.ux,y+b.uy,z+b.uz].forEach((p,i)=>{
        lo[i]=Math.min(lo[i],p);
        hi[i]=Math.max(hi[i],p);
      });
      const linearMm = mm(a), secondOrderMm = mm(b);
      if (![...linearMm,...secondOrderMm].every(Number.isFinite)) throw Error("Invalid displacement at N"+id+".");
      const l = Math.hypot(...linearMm), s = Math.hypot(...secondOrderMm);
      return {node:id, rack:e.rackNodes.includes(id), linearMm, secondOrderMm, linearAbsMm:l, secondOrderAbsMm:s,
        ratio: l>1e-6 ? s/l : null};
    }).sort((x,y)=>y.secondOrderAbsMm-x.secondOrderAbsMm || x.node-y.node);
    const firstOrder = new Map(out.linearResults.reactions.map(r=>[r.nodeId,r]));
    const reactions = out.results.reactions.map(r=>{
      const l = firstOrder.get(r.nodeId);
      if (!l || ![...six(l),...six(r)].every(Number.isFinite))
        throw Error("Missing or non-finite reaction at N"+r.nodeId+".");
      return {nodeId:r.nodeId, linear:six(l), secondOrder:six(r)};
    });
    const deformedBalance={
      centreM:lo.map((v,i)=>(v+hi[i])/2),
      diagonalM:Math.hypot(...lo.map((v,i)=>hi[i]-v)),
      applied:eq.appliedForceSum,reactions:eq.reactionForceSum,
      residual:eq.appliedForceSum.map((v,i)=>v+eq.reactionForceSum[i]),
    };
    checkBalance(deformedBalance,eq.maxImbalance,e.caseKey);
    const warnings = diagnostics.filter(d=>d.severity!=="info").map(d=>d.message);
    return {caseKey:e.caseKey, revision:e.revision, mergedSha256:e.mergedSha256,
      iterations:out.iterations, b2Factor:out.b2Factor, relativeResidual:eq.relativeResidual,
      deformedEquilibriumOk:eq.equilibriumOk, deformedMaxImbalance:eq.maxImbalance,
      deformedBalance,peak:rows[0], rows, reactions, loads, warnings};
  });
  return {format:"piping-rack-second-order/1", version:version(), pipingSha256:exchange.pipingSha256,
    rackSha256:exchange.rackSha256, settings:{engine:"solve_pdelta_3d",...SECOND_ORDER}, frame, selfWeight, cases,
    scope:"Diagnostic only, no approval. Stabileo small-displacement P-Delta of the bare rack, one element per declared member. "+
      "Pipe actions are the frozen OPE and SUS reference totals applied once each, without piping feedback. Run Coupled P-Δ separately for updated reactions. "+
      (selfWeight ? "Includes selfWeight.loads once. " : "No rack self-weight. ")+
      "Translations in rack axes, mm. Reactions in rack axes, kN and kN·m, linear and second order. "+
      "deformedBalance uses rack axes and moments about centreM of displaced bounds. "+
      "ratio is |second order| / |linear| per node. b2Factor is the engine's sway amplification estimate. "+
      "Any case without convergence, stability or residual is rejected."};
}

export type SecondOrderReport = Awaited<ReturnType<typeof solveSecondOrder>>;

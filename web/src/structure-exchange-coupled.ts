import { execute_command_json, version } from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { prepareFrame } from "./structure-exchange-frame.ts";
import type { Exchange } from "./structure-exchange.ts";
import { checkedSecondOrder,type RackReview } from "./rack-coupling.ts";
import type { PipingNetwork } from "./types.ts";

type Attachment = {pipeNode:number; rackNode:number};

function checkCases(review:RackReview, conditionId:string, attachments:Attachment[]) {
  if (review.conditionId!==conditionId || review.cases.length!==2 ||
      !["SUS","OPE"].every(label=>review.cases.some(c=>c.label===label)))
    throw Error("Missing or ambiguous coupled cases for "+conditionId+".");
  const within=(v:number,limit:number)=>Number.isFinite(v) && v>=0 && v<=limit;
  return review.cases.map(c=>{
    if (!Number.isSafeInteger(c.iterations) || c.iterations<1 ||
        !within(c.maxForceResidualKn,1e-6) || !within(c.maxMomentResidualKnm,1e-6) ||
        !within(c.maxTranslationResidualM,1e-9) || !within(c.maxRotationResidualRad,1e-9))
      throw Error("Unresolved coupled equilibrium for "+conditionId+" · "+c.label+".");
    const expected=new Map(attachments.map(a=>[a.pipeNode,a.rackNode]));
    const connections=c.connections.map(p=>{
      if (!expected.has(p.pipeNode) || expected.get(p.pipeNode)!==p.rackNode ||
          !Number.isFinite(p.clearanceM) || ![p.pipeMotion,p.seatMotion,p.rackMotion,p.onPipe,p.onRack].every(
            v=>Array.isArray(v) && v.length===6 && v.every(Number.isFinite)))
        throw Error("Invalid coupled result at N"+p.pipeNode+".");
      expected.delete(p.pipeNode);
      const magnitude=(v:number[])=>Math.hypot(v[0],v[1],v[2]);
      const relative=p.pipeMotion.map((v,i)=>v-p.seatMotion[i]);
      return {...p,pipeMm:1000*magnitude(p.pipeMotion),seatMm:1000*magnitude(p.seatMotion),
        relativeMm:1000*magnitude(relative),forceKn:magnitude(p.onPipe)};
    });
    if (expected.size) throw Error("Incomplete coupled connections.");
    return {...c,connections};
  });
}

function reviewCondition(wire:ReturnType<typeof toWasmNetwork>, conditionId:string,
  study:{attachments:Attachment[]}, entries:Exchange["entries"], rackSecondOrder:boolean) {
  const result=JSON.parse(execute_command_json(JSON.stringify({
    command:"reviewRackCoupling",network:wire,conditionId,study,...(rackSecondOrder ? {rackSecondOrder:true} : {}),
  })));
  if (result.status!=="ok") throw Error(conditionId+" · "+(result.message || "Coupled solve failed."));
  const review:RackReview=result.data;
  const cases=checkCases(review,conditionId,study.attachments).map(c=>{
    const caseKey=c.label.toLowerCase()+":"+conditionId;
    if (!rackSecondOrder && c.secondOrder) throw Error("Expected a linear coupled result for "+caseKey+".");
    const entry=entries.find(e=>e.caseKey===caseKey)!;
    return {...c,caseKey,revision:entry.revision};
  });
  return {...review,cases};
}

async function solvePairs(text:string, exchange:Exchange, network:PipingNetwork, densityKgM3:number|undefined, feedback:boolean) {
  if (await fingerprint(JSON.stringify(network))!==exchange.pipingSha256) throw Error("Pipe network changed.");
  const {frame,selfWeight}=await prepareFrame(text,exchange,densityKgM3);
  const wire=toWasmNetwork(network);
  // The engine computes the pipe actions. Never pass a merged model, sheet
  // totals, linear return or the study embedded in the original project file.
  const rack={...frame,loads:selfWeight?.loads ?? []};
  const conditions=[];
  const ids=network.conditions.length ? network.conditions.map(c=>c.id) : ["DEFAULT"];
  for (const conditionId of ids) {
    const entries=exchange.entries.filter(e=>e.conditionId===conditionId);
    if (entries.length!==2 || !["ope","sus"].every(t=>entries.some(e=>e.caseKey===t+":"+conditionId)))
      throw Error("Expected a SUS and OPE pair for "+conditionId+".");
    const mapped=entries.map(e=>{
      const attachments=e.supports.map(({pipe,target})=>{
        if (target.kind!=="node" || !(target.distanceM>=0 && target.distanceM<=1e-6) || !frame.nodes[target.modelNodeId])
          throw Error("N"+pipe+" needs a coincident rack node for coupling.");
        return {pipeNode:pipe,rackNode:target.modelNodeId};
      }).sort((a,b)=>a.pipeNode-b.pipeNode);
      if (new Set(attachments.map(a=>a.rackNode)).size!==attachments.length ||
          new Set(attachments.map(a=>a.pipeNode)).size!==attachments.length)
        throw Error("Coupling needs a distinct rack node for each pipe support.");
      return {attachments,placement:e.placement};
    });
    if (JSON.stringify(mapped[0])!==JSON.stringify(mapped[1])) throw Error("SUS and OPE placements differ.");
    const study={...mapped[0],frame:rack};
    const linear=reviewCondition(wire,conditionId,study,entries,false);
    const second=feedback ? reviewCondition(wire,conditionId,study,entries,true) : undefined;
    conditions.push({...mapped[0],linear,second});
  }
  return {version:version(),pipingSha256:exchange.pipingSha256,rackSha256:exchange.rackSha256,frame,selfWeight,conditions};
}

export async function solveCoupled(text:string, exchange:Exchange, network:PipingNetwork, densityKgM3?:number) {
  const {conditions,...inputs}=await solvePairs(text,exchange,network,densityKgM3,false);
  return {format:"piping-rack-coupled/1",...inputs,
    conditions:conditions.map(({attachments,placement,linear})=>({attachments,placement,...linear})),
    scope:"Two-way static diagnostic only. Design unchanged. Apply only selfWeight.loads once to the bare frame when present. "+
      "Motions in m and rad, actions in kN and kN·m. Pipe, seat and onPipe in plant axes. rackMotion and onRack in rack axes. "+
      "pipeMm, seatMm, relativeMm and forceKn are translation, relative translation and force magnitudes."};
}

export type CoupledReport=Awaited<ReturnType<typeof solveCoupled>>;

type Review=ReturnType<typeof reviewCondition>;

// Both complete equilibrium solutions must refer to the same case and
// attachments. A linear response from a legacy engine is never a P-Δ result.
export function compareFeedback(linear:Review, second:Review) {
  if (linear.conditionId!==second.conditionId || linear.networkFingerprint!==second.networkFingerprint)
    throw Error("Coupled P-Δ inputs do not match the linear reference.");
  return second.cases.map(c=>{
    const base=linear.cases.find(b=>b.caseKey===c.caseKey);
    if (!base || base.revision!==c.revision) throw Error("Missing linear reference for "+c.caseKey+".");
    const m=checkedSecondOrder(c.secondOrder,c.caseKey);
    const rows=c.connections.map(p=>{
      const ref=base.connections.find(r=>r.pipeNode===p.pipeNode && r.rackNode===p.rackNode);
      if (!ref) throw Error("No matching linear support at N"+p.pipeNode+".");
      const difference=(a:number[],b:number[],scale:number)=>a.slice(0,3).map((v,i)=>(v-b[i])*scale);
      const deltaSeatUm=difference(p.seatMotion,ref.seatMotion,1e6);
      const deltaOnPipeN=difference(p.onPipe,ref.onPipe,1e3);
      if (![...deltaSeatUm,...deltaOnPipeN].every(Number.isFinite))
        throw Error("P-Δ differences exceed numeric range at N"+p.pipeNode+".");
      return {pipeNode:p.pipeNode,rackNode:p.rackNode,linearState:ref.state,state:p.state,deltaSeatUm,deltaOnPipeN};
    });
    return {caseKey:c.caseKey,revision:c.revision,diagnostics:m,rows};
  });
}

export async function solveFeedback(text:string, exchange:Exchange, network:PipingNetwork, densityKgM3?:number) {
  const {conditions,...inputs}=await solvePairs(text,exchange,network,densityKgM3,true);
  return {format:"piping-rack-feedback/1",...inputs,
    conditions:conditions.map(({attachments,placement,linear,second})=>{
      if (!second) throw Error("Missing coupled P-Δ solution.");
      return {conditionId:linear.conditionId,attachments,placement,linear,secondOrder:second,
        comparisons:compareFeedback(linear,second)};
    }),
    scope:"Static diagnostic only. Linear and P-Δ both recalculate pipe actions under seat motion. No frozen sheet loads. "+
      "The bare rack includes selfWeight.loads once when present. Condensed matrices and loads are linear seeds only. "+
      "Motions in m and rad, actions in kN and kN·m. rackMotion and onRack use rack axes. Other vectors use plant axes. "+
      "Differences are coupled P-Δ minus coupled linear. deltaSeatUm is seat translation in µm, deltaOnPipeN force on pipe in N. "+
      "Review equilibrium warnings before use. No capacity or stability verdict."};
}

export type FeedbackReport=Awaited<ReturnType<typeof solveFeedback>>;

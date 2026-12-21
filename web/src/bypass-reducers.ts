import type { Bypass } from "./bypass.ts";
import { routeSection } from "./bypass-cost.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import type { PipingBundle, PipingEdge } from "./types.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";

function bore(edge:PipingEdge) {
  const {dn,schedule}=edge.kind;
  const od=exactPipeOdM(dn);
  const area=pipe_metal_area_m2(dn,schedule);
  const diameter=od && area && Math.sqrt(od*od-4*area/Math.PI);
  if (!diameter || !od || !(diameter>0 && diameter<od))
    throw Error("No exact bore for DN "+dn+" Sch "+schedule+".");
  return diameter;
}

// Geometry is shared by all schedules. Resolve the hydraulic bores only once
// the inner wall is known, without accumulating fittings on the shared draft.
export function sizedBypass(draft:Bypass, schedule?:string) {
  const {network,runIds,reducers}=draft;
  if (!reducers) return routeSection(network,runIds,schedule);
  const sized=routeSection(network,runIds.slice(1,-1),schedule);
  const edges=new Map(sized.edges.map(e=>[e.id,e]));
  const run=(i:number)=>edges.get(runIds.at(i)!)!;
  for (const [from,to,stub] of [[run(0),run(1),run(0)],[run(-2),run(-1),run(-1)]]) {
    const fromDiameterM=bore(from), toDiameterM=bore(to);
    if ((from.kind.dn-to.kind.dn)*(fromDiameterM-toDiameterM)<=0)
      throw Error("The bore change must follow the nominal diameter change.");
    const includedAngleDeg=360/Math.PI*Math.atan2(Math.abs(fromDiameterM-toDiameterM),2*reducers.lengthM);
    if (!(includedAngleDeg>0 && includedAngleDeg<180)) throw Error("Invalid reducer cone.");
    const hydraulicData={...stub.hydraulicData,fittings:[{kind:"transition" as const,fromDiameterM,toDiameterM,includedAngleDeg}]};
    edges.set(stub.id,{...stub,hydraulicData});
  }
  return {...sized,edges:[...edges.values()]};
}

// The transition is the sole fitting on its stub. Keep the pre-existing
// manual K (if any) out of the reported transition K. Both use stub velocity.
export function reducerReadings(draft:Bypass, solved:PipingBundle) {
  if (!draft.reducers) return;
  const {network,evaluation:{hydraulics,stress}}=solved;
  return draft.reducers.nodes.map((nodeId,index)=>{
    const edgeId=draft.runIds.at(index===0?0:-1)!;
    const stub=network.edges.find(e=>e.id===edgeId);
    const fitting=stub?.hydraulicData?.fittings?.[0];
    const flow=hydraulics.edges.find(e=>e.edgeId===edgeId);
    if (stub?.kind.kind!=="pipe" || fitting?.kind!=="transition" || !fitting.includedAngleDeg || !flow || !Number.isFinite(flow.flowM3S))
      throw Error("Missing transition data on E"+edgeId+".");
    if (stress.unverifiedSifNodes.includes(nodeId))
      throw Error("Reducer at N"+nodeId+" is outside the solver's SIF limits.");
    const inlet=flow.flowM3S<0?fitting.toDiameterM:fitting.fromDiameterM;
    const inletRe=flow.reynolds===undefined?undefined:flow.reynolds*bore(stub)/inlet;
    const k=flow.minorLossK===undefined?undefined:flow.minorLossK-(stub.kind.minorLossK??0);
    if (flow.flowM3S!==0 && (k===undefined || !Number.isFinite(k) || k<=0 ||
        inletRe===undefined || !Number.isFinite(inletRe) || inletRe<4000))
      throw Error("E"+edgeId+" needs transition K and turbulent inlet flow (Re ≥ 4000).");
    return {nodeId,edgeId,stubDn:stub.kind.dn,stubSchedule:stub.kind.schedule,
      ...fitting,includedAngleDeg:fitting.includedAngleDeg,flowM3S:flow.flowM3S,inletRe,kOnStub:flow.flowM3S===0?undefined:k};
  });
}

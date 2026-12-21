import { STANDARD_DNS, STANDARD_SCHEDULES, type PipingEdge, type PipingNetwork } from "./types.ts";
import type { StudyRow } from "./pipe-study.ts";

export interface RoutePricing {
  schedules: string[];
  shoeExtraUsd: number;
  steelExtraUsd: number;
  reducers?: { existingDn: number; usdEach: number };
  externalTieIns?: { nodes: number[]; existingDn: number; usdPerEnd: number };
}

// Only a terminal of the entire network can meet a pipe outside the model.
// The caller supplies the ordered, validated corridor and confirms each tie-in.
export function externalEnds(net:PipingNetwork, chain:PipingEdge[]) {
  return [chain[0].from,chain.at(-1)!.to].filter(id=>
    net.edges.filter(e=>e.from===id || e.to===id).length===1);
}

// These are incremental installation allowances. The network already prices a basic rest.
export function routePrice(cost: number | undefined, rests: number, pricing: RoutePricing, dn:number) {
  const { shoeExtraUsd, steelExtraUsd, externalTieIns } = pricing;
  let tieIns = 0, reducerExtra = 0;
  if (pricing.reducers) {
    const {existingDn,usdEach}=pricing.reducers;
    if (externalTieIns || !Number.isFinite(usdEach) || usdEach<0 || !(dn>0 && existingDn>0))
      throw Error("Check reducer cost and diameter. External tie-in charges cannot be combined with reducers.");
    if (dn!==existingDn) reducerExtra=2*usdEach;
  }
  if (externalTieIns) {
    const {nodes,existingDn,usdPerEnd} = externalTieIns;
    if (nodes.length < 1 || nodes.length > 2 || new Set(nodes).size !== nodes.length ||
        !Number.isFinite(usdPerEnd) || usdPerEnd < 0 || !(dn > 0 && existingDn > 0))
      throw Error("Check external tie-in nodes, diameters and unit cost.");
    if (dn !== existingDn) tieIns = nodes.length * usdPerEnd;
  }
  if (![shoeExtraUsd,steelExtraUsd].every(v => Number.isFinite(v) && v >= 0)
      || !Number.isInteger(rests) || rests < 0) throw Error("Check installation costs and support count.");
  const shoes = rests*shoeExtraUsd, steel = rests*steelExtraUsd;
  const total = cost === undefined ? undefined : cost + shoes + steel + tieIns + reducerExtra;
  if (!Number.isFinite(shoes+steel+tieIns+reducerExtra) || (total !== undefined && !Number.isFinite(total)))
    throw Error("Installation cost exceeds the numeric range.");
  return { shoes, steel, ...(externalTieIns && {tieIns}), ...(pricing.reducers && {reducerExtra}), total };
}

export function routeSchedules(original: string[], requested: string[]) {
  if (!requested.every(s => STANDARD_SCHEDULES.some(k=>k===s))) throw Error("Unknown pipe schedule.");
  // The unchanged chain can have a mix of wall thicknesses.
  return [undefined,...new Set(requested.filter(s=>original.some(o=>o!==s)))];
}

// Resize before routing: OD, elbow tangents, obstacle offsets, shoe gaps and
// available beams all depend on DN. With keepEnds the resized network is
// geometry input only. bypass() restores the original end stubs before solve.
export function routeDiameter(net:PipingNetwork,ids:number[],dn:number,keepEnds=false) {
  const selected=new Set(ids);
  const chain=net.edges.filter(e=>selected.has(e.id));
  if (!chain.length || chain.length!==ids.length || chain.some(e=>e.kind.kind!=="pipe" || e.kind.dn!==chain[0].kind.dn))
    throw Error("Choose a single-diameter chain of pipes.");
  if (chain[0].kind.dn===dn) return net;
  if (!STANDARD_DNS.some(n=>n===dn)) throw Error("Unknown route diameter.");
  const moved=new Set(chain.flatMap(e=>[e.from,e.to]));
  for (const e of net.edges) {
    if (selected.has(e.id) || (!moved.has(e.from) && !moved.has(e.to))) continue;
    if (keepEnds) {
      if (e.kind.dn!==chain[0].kind.dn)
        throw Error("Review tie-in at E"+e.id+". End stubs require adjoining pipes or ports of the original DN.");
    } else if (e.kind.kind!=="pipe" || e.kind.dn!==dn || net.stressData?.sections?.[e.id])
      throw Error("Review tie-in at E"+e.id+". Try keeping end sizes. The search cannot resize equipment.");
  }
  return {...net,edges:net.edges.map(e=>selected.has(e.id)?{...e,kind:{...e.kind,dn}}:e)};
}

// Within one DN the schedule does not change the outside geometry.
export function routeSection(net: PipingNetwork, runIds: number[], schedule?: string) {
  if (schedule===undefined) return net;
  const ids=new Set(runIds);
  return {...net,edges:net.edges.map(e=>ids.has(e.id)?{...e,kind:{...e.kind,schedule}}:e)};
}

type Priced = {result: StudyRow; total?: number; rackCheck?:{status:string; critical?:{ratio:number}}};
export function eligible(r:Priced,requireRack:boolean) {
  return r.result.status==="pass" && r.total!==undefined && (!requireRack || r.rackCheck?.status==="within");
}
// Round only the ranking key, keeping the unrounded estimates for export and sensitivity.
export function rankedUsd(x:number) {
  return Number(x.toFixed(2));
}
export function comparePrice(a:Priced,b:Priced,requireRack=false) {
  // Keep network-passing routes together so a rack exclusion is visible beside the shortlist.
  const rank = (r:Priced) => eligible(r,requireRack) ? 0 : requireRack && eligible(r,false) ? 1 : 2;
  const order=rank(a)-rank(b) || rankedUsd(a.total??Infinity)-rankedUsd(b.total??Infinity);
  if (order || !requireRack || rank(a)!==0) return order;
  return (a.rackCheck?.critical?.ratio??Infinity)-(b.rackCheck?.critical?.ratio??Infinity);
}

// A route costs C + r·p, where p is the *additional* installation cost
// per rest. Intersect all pairwise inequalities for the current winner.
type Option = Priced & {rests:number; tieIns?:number; reducerExtra?:number};
export function priceWindow<T extends Option>(best:T, alternatives:T[], requireRack:boolean) {
  if (!eligible(best,requireRack) || best.result.cost===undefined) return;
  let lower:{usd:number;route:T}|undefined, upper:typeof lower;
  for (const route of alternatives) {
    if (!eligible(route,requireRack) || route.result.cost===undefined || route.rests===best.rests) continue;
    // Hold transition and external tie-in rates fixed while varying the per-rest price.
    const usd=((route.result.cost+(route.tieIns??0)+(route.reducerExtra??0))-(best.result.cost+(best.tieIns??0)+(best.reducerExtra??0)))/(best.rests-route.rests);
    if (!(usd>=0) || !Number.isFinite(usd)) continue;
    if (route.rests<best.rests && (!upper || usd<upper.usd)) upper={usd,route};
    if (route.rests>best.rests && (!lower || usd>lower.usd)) lower={usd,route};
  }
  return {lower,upper};
}

// Every changed DN pays for the same external ends or two reducers. The two
// cheapest eligible detours before that charge determine the break-even rate.
export function tieInBreakEven(alternatives:(Priced & {dn:number;shoes:number;steel:number})[],
    tie:RoutePricing["externalTieIns"] | RoutePricing["reducers"], requireRack:boolean) {
  if (!tie) return;
  const count="nodes" in tie ? tie.nodes.length : 2;
  if (!count) return;
  let same=Infinity, changed=Infinity;
  for (const row of alternatives) {
    if (!eligible(row,requireRack) || row.result.cost===undefined) continue;
    const base=row.result.cost+row.shoes+row.steel;
    if (row.dn===tie.existingDn) same=Math.min(same,base);
    else changed=Math.min(changed,base);
  }
  if (Number.isFinite(same) && same>changed) return (same-changed)/count;
}

// Single-beam sensitivity within the already evaluated set, not a new solve.
// The original route is never a substitute for an eligible detour.
type OnBeams=Priced & {sites:{member:number}[]};
export function beamAlternatives<T extends OnBeams>(best:T,detours:T[],requireRack:boolean,pinned:number[]) {
  if (!eligible(best,requireRack)) return [];
  return best.sites.map(({member})=>{
    if (pinned.includes(member)) return {member,status:"required" as const};
    let alternative:T|undefined;
    for (const row of detours) {
      if (!eligible(row,requireRack) || row.sites.some(s=>s.member===member)) continue;
      if (!alternative || comparePrice(row,alternative,requireRack)<0) alternative=row;
    }
    return alternative ? {member,status:"available" as const,alternative,extraUsd:rankedUsd(rankedUsd(alternative.total!)-rankedUsd(best.total!))}
      : {member,status:"noneInStudy" as const};
  });
}

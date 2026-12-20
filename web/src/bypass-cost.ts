import { STANDARD_DNS, STANDARD_SCHEDULES, type PipingNetwork } from "./types.ts";
import type { StudyRow } from "./pipe-study.ts";

export interface RoutePricing {
  schedules: string[];
  shoeExtraUsd: number;
  steelExtraUsd: number;
}

// These are incremental installation allowances. The network already prices a basic rest.
export function routePrice(cost: number | undefined, rests: number, pricing: RoutePricing) {
  const { shoeExtraUsd, steelExtraUsd } = pricing;
  if (![shoeExtraUsd,steelExtraUsd].every(v => Number.isFinite(v) && v >= 0)
      || !Number.isInteger(rests) || rests < 0) throw Error("Check installation costs and support count.");
  const shoes = rests*shoeExtraUsd, steel = rests*steelExtraUsd;
  const total = cost === undefined ? undefined : cost + shoes + steel;
  if (!Number.isFinite(shoes+steel) || (total !== undefined && !Number.isFinite(total)))
    throw Error("Installation cost exceeds the numeric range.");
  return { shoes, steel, total };
}

export function routeSchedules(original: string[], requested: string[]) {
  if (!requested.every(s => STANDARD_SCHEDULES.some(k=>k===s))) throw Error("Unknown pipe schedule.");
  // The unchanged chain can have a mix of wall thicknesses.
  return [undefined,...new Set(requested.filter(s=>original.some(o=>o!==s)))];
}

// Resize before routing: OD, elbow tangents, obstacle offsets, shoe gaps and
// available beams all depend on DN. A change at an equipment port or another
// size needs an explicit transition, which the search cannot create.
export function routeDiameter(net:PipingNetwork,ids:number[],dn:number) {
  const selected=new Set(ids);
  const chain=net.edges.filter(e=>selected.has(e.id));
  if (!chain.length || chain.length!==ids.length || chain.some(e=>e.kind.kind!=="pipe" || e.kind.dn!==chain[0].kind.dn))
    throw Error("Choose a single-diameter chain of pipes.");
  if (chain[0].kind.dn===dn) return net;
  if (!STANDARD_DNS.some(n=>n===dn)) throw Error("Unknown route diameter.");
  const moved=new Set(chain.flatMap(e=>[e.from,e.to]));
  for (const e of net.edges) {
    if (selected.has(e.id) || (!moved.has(e.from) && !moved.has(e.to))) continue;
    if (e.kind.kind!=="pipe" || e.kind.dn!==dn || net.stressData?.sections?.[e.id])
      throw Error("Review tie-in at E"+e.id+". The search cannot insert a transition or resize equipment.");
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
type Option = Priced & {rests:number};
export function priceWindow<T extends Option>(best:T, alternatives:T[], requireRack:boolean) {
  if (!eligible(best,requireRack) || best.result.cost===undefined) return;
  let lower:{usd:number;route:T}|undefined, upper:typeof lower;
  for (const route of alternatives) {
    if (!eligible(route,requireRack) || route.result.cost===undefined || route.rests===best.rests) continue;
    const usd=(route.result.cost-best.result.cost)/(best.rests-route.rests);
    if (!(usd>=0) || !Number.isFinite(usd)) continue;
    if (route.rests<best.rests && (!upper || usd<upper.usd)) upper={usd,route};
    if (route.rests>best.rests && (!lower || usd>lower.usd)) lower={usd,route};
  }
  return {lower,upper};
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

import type { RouteRow } from "./bypass.worker.ts";

type Pair = {a?:number; b?:number};

// Match exact pipe proposals only. The steel clearance and beam top may
// differ on the same pipe geometry, so neither belongs in the key.
export function pairRoutes(left:RouteRow[], right:RouteRow[]) {
  function key(r:RouteRow) {
    const hash=r.result.networkSha256;
    if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw Error("Missing pipe revision for route comparison.");
    return JSON.stringify([hash,r.direction,r.dn,r.schedule,r.offset,r.secondOffset,r.runIds,
      r.addedRestNodes,r.sites.map(s=>s.member)]);
  }
  const pairs=new Map<string,Pair>();
  function add(side:keyof Pair,rows:RouteRow[]) {
    rows.forEach((r,i)=>{
      const k=key(r);
      const pair=pairs.get(k)??{};
      if (pair[side]!==undefined) throw Error("Ambiguous duplicate pipe layout in rack "+side.toUpperCase()+".");
      pair[side]=i;
      pairs.set(k,pair);
    });
  }
  add("a",left);
  add("b",right);
  if (!left.length || !right.length || key(left[0])!==key(right[0]) || left[0].direction || right[0].direction)
    throw Error("Both studies must start at the same original pipe model.");
  for (const {a,b} of pairs.values()) {
    if (a===undefined || b===undefined) continue;
    const x=left[a], y=right[b];
    if (x.result.status!==y.result.status || x.result.ratio!==y.result.ratio ||
        x.result.velocity!==y.result.velocity || x.result.cost!==y.result.cost)
      throw Error("Identical pipe layouts returned different network results.");
    const u=x.rackCheck,v=y.rackCheck;
    if (!u || !v || u.status==="unavailable" || v.status==="unavailable") continue;
    if (u.reviews.length!==v.reviews.length || u.reviews.some((r,i)=>
        r.conditionId!==v.reviews[i].conditionId || r.networkFingerprint!==v.reviews[i].networkFingerprint ||
        r.studyFingerprint===v.reviews[i].studyFingerprint))
      throw Error("Inconsistent pipe or rack identity for a shared layout.");
  }
  return [...pairs.values()];
}

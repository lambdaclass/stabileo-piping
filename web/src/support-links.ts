import { fingerprint } from "./offline/snapshot.ts";
import type { StabileoExport, StabileoSupportPlacement as Seat, StabileoTarget, SupportLoadSheet } from "./types.ts";

// Geometry for comparison only. A saved target is never submitted to the solver.
const format = "piping-support-links/v1";
export interface SupportLinks {
  format: typeof format;
  rackSha256: string;
  placement: StabileoExport["placement"];
  toleranceM: number;
  conditions: {conditionId: string; supports: Seat[]}[];
}
export interface LinkReview {
  held: boolean;
  message: string;
  rows: {conditionId:string; nodeId:number; before?:Seat; after?:Seat; reasons:string[]}[];
}
const same = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b);
const id = (x:number) => Number.isSafeInteger(x) && x >= 0;
const distance = (x:number) => Number.isFinite(x) && x >= 0;
const vector = (x:unknown) => Array.isArray(x) && x.length === 3 && x.every(Number.isFinite);
const unique = (values:(string|number)[]) => values.length > 0 && new Set(values).size === values.length;

function requireValid(valid:unknown): asserts valid {
  if (!valid) throw Error("Incomplete or invalid support link record.");
}
function target(t:StabileoTarget, tolerance:number):StabileoTarget {
  requireValid(t);
  if (t.kind === "unmatched") {
    requireValid(t.nearestM === undefined || distance(t.nearestM));
    return {kind:t.kind, nearestM:t.nearestM};
  }
  requireValid(t.kind !== "free" && distance(t.distanceM) && t.distanceM <= tolerance);
  if (t.kind === "node") {
    requireValid(id(t.modelNodeId));
    return {kind:t.kind, modelNodeId:t.modelNodeId, distanceM:t.distanceM};
  }
  const {kind,memberId,nodeI,nodeJ,aM,lengthM,fraction,distanceM} = t;
  requireValid(kind === "member" && [memberId,nodeI,nodeJ].every(id) && nodeI !== nodeJ &&
    distance(aM) && distance(lengthM) && aM > 0 && aM < lengthM && fraction === aM/lengthM);
  return {kind,memberId,nodeI,nodeJ,aM,lengthM,fraction,distanceM};
}

// Rebuild from an allowlist in a fixed order. Do not retain the model, load
// vectors, names of files, solver output, or arbitrary fields from a comparison.
function checked(record:SupportLinks):SupportLinks {
  requireValid(record?.format === format && typeof record.rackSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(record.rackSha256) && distance(record.toleranceM));
  const {rackSha256,toleranceM,placement:p,conditions} = record;
  requireValid(vector(p?.originM) && vector(p.translationM) && Number.isFinite(p.rotationZDeg));
  requireValid(Array.isArray(conditions) && unique(conditions.map(c=>c?.conditionId)));
  return {format,rackSha256,placement:{originM:p.originM,translationM:p.translationM,rotationZDeg:p.rotationZDeg},
    toleranceM,conditions:conditions.map(c=>{
      requireValid(typeof c?.conditionId === "string" && c.conditionId.trim() && Array.isArray(c.supports) &&
        unique(c.supports.map(s=>s?.nodeId)));
      return {conditionId:c.conditionId,supports:c.supports.map(s=>{
        requireValid(s && id(s.nodeId) && typeof s.tag === "string" && typeof s.supportType === "string" &&
          vector(s.plantPositionM) && vector(s.positionM));
        const {nodeId,tag,supportType,plantPositionM,positionM} = s;
        return {nodeId,tag,supportType,plantPositionM,positionM,target:target(s.target,toleranceM)};
      })};
    })};
}

export async function captureLinks(model:string, sheets:SupportLoadSheet[], outputs:StabileoExport[]):Promise<SupportLinks> {
  requireValid(model.trim() && sheets.length && sheets.length === outputs.length);
  const {placement,toleranceM} = outputs[0];
  const conditions = sheets.map((sheet,i)=>{
    const out=outputs[i];
    requireValid(out.mergedModel?.trim() && same(out.placement,placement) && out.toleranceM === toleranceM &&
      sheet.supports.length === out.supports.length);
    // The exporter preserves sheet order, including across different conditions.
    out.supports.forEach((s,j)=>{
      const row=sheet.supports[j];
      requireValid(s.nodeId===row.nodeId && s.supportType===row.supportType && s.tag===row.tag && same(s.plantPositionM,row.positionM));
    });
    return {conditionId:sheet.conditionId,supports:out.supports};
  });
  return checked({format,rackSha256:await fingerprint(model),placement,toleranceM,conditions});
}

export async function writeLinks(record:SupportLinks) {
  const links=checked(record);
  return JSON.stringify({...links,sha256:await fingerprint(JSON.stringify(links))},null,2);
}

export async function readLinks(text:string):Promise<SupportLinks> {
  const input=JSON.parse(text);
  const links=checked(input);
  if (await fingerprint(JSON.stringify(links)) !== input.sha256)
    throw Error("Support link record changed or truncated.");
  return links;
}

function byKey(record:SupportLinks) {
  const map = new Map<string,{conditionId:string;seat:Seat}>();
  for (const {conditionId,supports} of record.conditions)
    for (const seat of supports) map.set(JSON.stringify([conditionId,seat.nodeId]),{conditionId,seat});
  return map;
}

export function compareLinks(saved:SupportLinks, current:SupportLinks):LinkReview {
  const issues:string[] = [];
  if (saved.rackSha256 !== current.rackSha256) issues.push("Structural file changed ("+saved.rackSha256.slice(0,10)+" → "+current.rackSha256.slice(0,10)+")");
  if (!same(saved.placement,current.placement)) issues.push("Placement changed");
  if (saved.toleranceM !== current.toleranceM) issues.push("Tolerance changed ("+saved.toleranceM*1000+" → "+current.toleranceM*1000+" mm)");
  const prev = byKey(saved), next = byKey(current);
  const rows:LinkReview["rows"]=[];
  for (const key of new Set([...prev.keys(),...next.keys()])) {
    const a=prev.get(key), b=next.get(key);
    const {conditionId,seat}=a ?? b!;
    const before=a?.seat, after=b?.seat;
    const reasons:string[]=[];
    if (!before || !after) reasons.push(before ? "Removed" : "Added");
    else {
      if (before.tag !== after.tag || before.supportType !== after.supportType) reasons.push("Support changed");
      if (!same(before.plantPositionM,after.plantPositionM)) reasons.push("Pipe moved");
      if (!same(before.positionM,after.positionM)) reasons.push("Rack coordinates changed");
      if (!same(before.target,after.target)) reasons.push("Destination or offset changed");
    }
    if (reasons.length) rows.push({conditionId,nodeId:seat.nodeId,before,after,reasons});
  }
  if (rows.length) issues.push(rows.length + (rows.length === 1 ? " changed link" : " changed links"));
  const held = issues.length > 0;
  return {rows,held,message:held ? issues.join(" · ") + ". Structural downloads on hold. Review changes or clear the comparison."
    : "Support links unchanged · " + next.size + " compared. Geometry only."};
}

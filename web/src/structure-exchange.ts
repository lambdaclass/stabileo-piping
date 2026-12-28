import { checkSheetBasis } from "./support-transfer.ts";
import type { LoadCase } from "./load-cases.ts";
import type { PipingNetwork, StabileoExport, SupportLoadSheet, Vec3 } from "./types.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { relativeMotion } from "./spatial.ts";

export interface ExchangeSource {
  network: PipingNetwork;
  model: {name:string; text:string};
  sheets: SupportLoadSheet[];
  exports: StabileoExport[];
  cases: LoadCase[];
}

function vector(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

// Reuse the placement and signed sheet used by the model-code exporter. The
// reference totals identify the comparison state, never additional rack loads.
export async function prepareExchange(source: ExchangeSource) {
  const {network, model, sheets, exports: transfers, cases} = source;
  const conditions = network.conditions.length ? network.conditions.map(c=>c.id) : ["DEFAULT"];
  if (!sheets.length || transfers.length !== sheets.length || conditions.length !== sheets.length ||
      new Set(conditions).size !== conditions.length || conditions.some((id,i) => !id || sheets[i].conditionId !== id))
    throw Error("Missing or ambiguous operating conditions.");
  const pipingSha256 = await fingerprint(JSON.stringify(network));
  const rackSha256 = await fingerprint(model.text);
  const entries = [];
  for (const [i,sheet] of sheets.entries()) {
    const out = transfers[i];
    if (!sheet.converged || sheet.initialStiffnessOnly !== false || sheet.transferIssue || !out.mergedModel || !out.fragment)
      throw Error("The placed support export is unavailable for " + sheet.conditionId + ".");
    checkSheetBasis(sheet);
    const mergedSha256 = await fingerprint(out.mergedModel);
    const placed = new Map(out.supports.map(s=>[s.nodeId,s]));
    if (!placed.size || placed.size !== out.supports.length || placed.size !== sheet.supports.length ||
        new Set(sheet.supports.map(s=>s.nodeId)).size !== placed.size) throw Error("Ambiguous support placement.");
    for (const type of ["OPE","SUS"] as const) {
      const caseKey = type.toLowerCase() + ":" + sheet.conditionId;
      const matches = cases.filter(c=>c.key === caseKey);
      const lc = matches[0];
      const columns = sheet.cases.map(c=>c.id);
      const index = columns.indexOf(type);
      if (matches.length !== 1 || lc.conditionId !== sheet.conditionId || lc.type !== type ||
          index < 0 || !sheet.cases[index].reference || index !== columns.lastIndexOf(type))
        throw Error("Missing or ambiguous reference case " + caseKey + ".");
      const motion = new Map<number,Vec3>();
      for (const p of lc.displacements ?? []) {
        if (p.bendPoint) continue;
        if (motion.has(p.nodeId) || !vector(p.disp.translationM)) throw Error("Invalid pipe motion in " + caseKey + ".");
        motion.set(p.nodeId, p.disp.translationM);
      }
      const supports = sheet.supports.map(s => {
        const link = placed.get(s.nodeId);
        if (!link || !vector(link.plantPositionM) || link.plantPositionM.some((v,j)=>v!==s.positionM[j]))
          throw Error("Mismatched support N" + s.nodeId + ".");
        const load = s.loads[index];
        if (load?.length !== 6 || !load.every(Number.isFinite)) throw Error("Invalid reference load at N" + s.nodeId + ".");
        return {pipe:s.nodeId, tag:s.tag, target:link.target, pipeM:motion.get(s.nodeId) ?? null, referenceLoad:load};
      });
      const rackNodes = [...new Set(supports.flatMap(s=>s.target.kind==="node" ? [s.target.modelNodeId] : []))];
      if (!rackNodes.every(Number.isSafeInteger)) throw Error("Rack node outside the exact integer range.");
      const revision = await fingerprint(JSON.stringify([pipingSha256,rackSha256,mergedSha256,caseKey,
        out.placement,out.toleranceM,out.fragment,supports]));
      entries.push({caseKey, conditionId:sheet.conditionId, combo:lc.combo, mergedSha256, revision, supports, rackNodes,
        placement:out.placement, toleranceM:out.toleranceM, transferIndex:i, warnings:[...sheet.warnings,...out.warnings]});
    }
  }
  return {pipingSha256,rackSha256,entries};
}

export type Exchange = Awaited<ReturnType<typeof prepareExchange>>;
type Entry = Exchange["entries"][number];
type ReturnCase = {resultCase:string; rows:Map<number,Vec3>; warnings:string[]};

export function exchangeTemplate(exchange: Exchange) {
  return {format:"piping-rack-return/1", axes:"rack XYZ", unit:"mm",
    pipingSha256:exchange.pipingSha256, rackSha256:exchange.rackSha256,
    cases:exchange.entries.map(e=>({caseKey:e.caseKey, revision:e.revision, mergedSha256:e.mergedSha256,
      resultCase:"", rows:e.rackNodes.map(node=>({node,xyz:[null,null,null]}))}))};
}

/** Partial results are allowed. Reject the entire return on any invalid or stale row. */
export function readReturn(exchange: Exchange, text: string) {
  const data = JSON.parse(text);
  const template = exchangeTemplate(exchange);
  for (const key of ["format","axes","unit","pipingSha256","rackSha256"] as const)
    if (data?.[key] !== template[key]) throw Error("Mismatched " + key + ".");
  if (!Array.isArray(data.cases)) throw Error("Expected a cases array.");
  const result = new Map<string,ReturnCase>();
  const seen = new Set<string>();
  for (const c of data.cases) {
    const entry = exchange.entries.find(e=>e.caseKey===c?.caseKey);
    if (!entry || seen.has(c.caseKey) || c.revision !== entry.revision || c.mergedSha256 !== entry.mergedSha256)
      throw Error("Unknown, duplicate or stale load case.");
    seen.add(entry.caseKey);
    if (!Array.isArray(c.rows) || typeof c.resultCase !== "string") throw Error("Invalid case fields.");
    const allowed = new Set(entry.rackNodes);
    const rows = new Map<number,Vec3>();
    for (const row of c.rows) {
      if (!allowed.delete(row?.node)) throw Error("Duplicate or unmatched rack node.");
      if (Array.isArray(row.xyz) && row.xyz.length===3 && row.xyz.every((x:unknown)=>x===null)) continue;
      if (!vector(row.xyz)) throw Error("Expected all three rack displacements in mm.");
      rows.set(row.node,row.xyz);
    }
    if (!rows.size) continue;
    const resultCase = c.resultCase.trim();
    if (!resultCase) throw Error("Name the structural result case for " + c.caseKey + ".");
    const warnings = c.warnings ?? [];
    if (!Array.isArray(warnings) || warnings.some(w=>typeof w!=="string")) throw Error("Invalid structural warnings.");
    result.set(entry.caseKey,{resultCase,rows,warnings});
  }
  if (!result.size) throw Error("No rack displacements supplied.");
  return result;
}

export function compareMotion(entry: Entry, returned?: ReturnCase) {
  const rows = entry.supports.map(s=>{
    const rackMm = s.target.kind==="node" ? returned?.rows.get(s.target.modelNodeId) : undefined;
    const delta = s.pipeM && rackMm ? relativeMotion(s.pipeM,rackMm,entry.placement.rotationZDeg ?? 0).map(v=>v*1000) : null;
    const magnitudeMm = delta ? Math.hypot(...delta) : null;
    if (magnitudeMm !== null && !Number.isFinite(magnitudeMm)) throw Error("Relative displacement exceeds numeric range.");
    const status = s.target.kind!=="node" ? s.target.kind==="member" ? "Member load" : "Unmatched"
      : !s.pipeM ? "No pipe result" : !rackMm ? "No return" : "Compared";
    return {...s,rackMm:rackMm ?? null,pipeMinusRackMm:delta,magnitudeMm,status};
  });
  rows.sort((a,b)=>(b.magnitudeMm ?? -1)-(a.magnitudeMm ?? -1) || a.pipe-b.pipe);
  return {caseKey:entry.caseKey,resultCase:returned?.resultCase ?? null,compared:rows.filter(r=>r.magnitudeMm!==null).length,rows};
}

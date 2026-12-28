import { traceColumns, traceValues, type SurgeTrace } from "./surge-trace.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { textCell } from "./revision-quantities.ts";

type Data = Record<string,unknown>;
export type Vector = [number, number, number];
export type Reaction = {
  nodeId:number;
  timesS:number[];
  forceKn:Vector[];
  momentKnm:Vector[];
};
export type LoadSide = "onPipe" | "onStructure";

function vector(v:unknown):v is Vector {
  return Array.isArray(v) && v.length===3 && v.every(Number.isFinite) && Number.isFinite(Math.hypot(...v));
}

function matches(a:unknown,b:Vector) {
  return vector(a) && a.every((v,k)=>v===b[k]);
}

const norm2 = ([x,y,z]:Vector) => x*x+y*y+z*z;
export function peakIndex(values:Vector[]) {
  let index=0;
  for (let i=1;i<values.length;i++) if (norm2(values[i])>norm2(values[index])) index=i;
  return index;
}

// The saved peak vector includes its simultaneous companion (M at peak F,
// F at peak M). Reject stale rows even when all sample counts match.
function checkPeak(peakRows:unknown, row:Reaction, quantity:"forceKn"|"momentKnm") {
  const peaks = Array.isArray(peakRows) ? peakRows.filter(p=>p?.nodeId===row.nodeId) : [];
  const i = peakIndex(row[quantity]);
  if (peaks.length!==1 || peaks[0].timeS!==row.timesS[i] ||
      !matches(peaks[0].forceKn,row.forceKn[i]) || !matches(peaks[0].momentKnm,row.momentKnm[i]))
    throw Error("History and peak vectors disagree at N"+row.nodeId+". Repeat the event.");
}

export function supportHistories(h:Data, requested:number[]) {
  const entries = h.supportHistory;
  const histories = new Map<number,Reaction>();
  if (entries === undefined) return histories;
  const times = h.timesS;
  if (!Array.isArray(times) || times.length<2 || times[0]!==0 ||
      !times.every((t,i)=>Number.isFinite(t) && (!i || t>times[i-1])) || !Array.isArray(entries))
    throw Error("Invalid structural clock or support record.");
  const samples=times.length-1;
  for (const row of entries as Reaction[]) {
    if (!Number.isSafeInteger(row?.nodeId) || !requested.includes(row.nodeId) || histories.has(row.nodeId))
      throw Error("Unexpected or duplicate support. Check the selected probes.");
    if (!Array.isArray(row.timesS) || row.timesS.length!==samples ||
        !row.timesS.every((t,i)=>Number.isFinite(t) && t===(times[i]+times[i+1])/2) ||
        [row.forceKn,row.momentKnm].some(v=>!Array.isArray(v) || v.length!==samples ||
          !v.every(x=>vector(x) && Number.isFinite(norm2(x)))))
      throw Error("Missing midpoint or invalid vector at N"+row.nodeId+". Repeat the event.");
    checkPeak(h.supportPeaks,row,"forceKn");
    checkPeak(h.supportMomentPeaks,row,"momentKnm");
    histories.set(row.nodeId,row);
  }
  return histories;
}

export function signedReaction(row:Reaction,index:number,side:LoadSide) {
  const sign = side==="onPipe" ? 1 : -1;
  return [...row.forceKn[index], ...row.momentKnm[index]].map(x=>sign*x || 0);
}

// The receipt retains only a peak ratio and an aggregate modal verdict. Check
// their source series here, before the receiver loses access to those rows.
function checkReceipt(h:Data,histories:Map<number,Reaction>) {
  const {timesS,governingRatio,frequenciesHz,reducedModes,supportSensitivity} = h;
  if (!Array.isArray(timesS) || !Array.isArray(governingRatio) || governingRatio.length!==timesS.length ||
      !governingRatio.every(r=>Number.isFinite(r) && r>=0) ||
      !Array.isArray(frequenciesHz) || !frequenciesHz.every(f=>Number.isFinite(f) && f>0) ||
      typeof reducedModes!=="number" || !Number.isSafeInteger(reducedModes) || reducedModes<0 ||
      reducedModes>=frequenciesHz.length || !Array.isArray(supportSensitivity))
    throw Error("Incomplete stress history or modal basis.");
  const compared=new Set<number>();
  let review=false;
  for (const s of supportSensitivity) {
    const flags=[s.forceSensitive,s.momentSensitive,s.forceDifference?.sensitive,s.momentDifference?.sensitive];
    if (!Number.isSafeInteger(s.nodeId) || s.nodeId<0 || compared.has(s.nodeId) || flags.some(v=>typeof v!=="boolean"))
      throw Error("Invalid support comparison.");
    compared.add(s.nodeId);
    review ||= flags.some(Boolean);
    const row=histories.get(s.nodeId);
    if (!row) continue; // Comparisons cover all supports, histories only selected probes.
    for (const [delta,values] of [[s.forceDifference,row.forceKn],[s.momentDifference,row.momentKnm]] as const) {
      const i=row.timesS.indexOf(delta.timeS);
      if (i<0 || !matches(delta.full,values[i]))
        throw Error("History and modal comparison disagree.");
    }
  }
  const status=compared.size===0?"notCompared":review?"review":"withinThreshold";
  if (h.supportModeCheck!==status || (reducedModes===0)!==(compared.size===0))
    throw Error("Inconsistent modal verdict.");
  if (!compared.size) return;
  for (const peaks of [h.supportPeaks,h.supportMomentPeaks]) {
    if (!Array.isArray(peaks) || peaks.length!==compared.size ||
        new Set(peaks.map(p=>p.nodeId)).size!==compared.size || peaks.some(p=>!compared.has(p.nodeId)))
      throw Error("Missing support comparison.");
  }
}

// Hash numerical samples at run-record export, independent of CSV formatting and
// direction. Preserve every bit except the sign of zero, lost in JSON and CSV.
export function supportRecords(data:Data,h:Data,requested?:number[]) {
  if (h.supportHistory===undefined && !requested?.length) return {};
  const ids = Array.isArray(data.history) ? data.history.map(row=>row?.nodeId) : [];
  let histories:Map<number,Reaction>;
  try {
    histories=supportHistories(h,ids);
    if (requested && (histories.size!==requested.length || new Set(requested).size!==requested.length ||
        requested.some(id=>!histories.has(id)))) throw Error("Incomplete support request.");
    checkReceipt(h,histories);
  } catch { return { support_histories:[], support_history_error:true }; }
  return {support_histories:Array.from(histories.values(), row=>{
    const bytes=new Uint8Array(row.timesS.length*7*8);
    const view=new DataView(bytes.buffer);
    for (let i=0;i<row.timesS.length;i++) {
      view.setFloat64(i*56,row.timesS[i],true);
      for (let k=0;k<3;k++) {
        view.setFloat64(i*56+8+k*8,row.forceKn[i][k] || 0,true);
        view.setFloat64(i*56+32+k*8,row.momentKnm[i][k] || 0,true);
      }
    }
    return {node_id:row.nodeId, rows:row.timesS.length, full_modes:Array.isArray(h.frequenciesHz)?h.frequenciesHz.length:null,
      load_mode_check:h.supportModeCheck, on_pipe_sha256:sha256Hex(bytes)};
  })};
}

export function supportChecks(data: Data, h: Data) {
  const sep = data.columnSeparation as Data | undefined;
  return {
    hydraulicPass: data.pass === true,
    columnSeparation: !!sep && Object.keys(sep).length > 0,
    separationTimeS: Number.isFinite(sep?.timeS) ? sep?.timeS : null,
    stressVerified: h.verified === true && Array.isArray(h.verificationIssues) && !h.verificationIssues.length,
    stressIssues: h.verificationIssues ?? null,
    modeCheck: h.supportModeCheck,
  };
}

// An individual row must still identify the sign, load family, units, checks
// and run after a spreadsheet user sorts it or extracts a single load.
export function supportHistoryCsv(row:Reaction,side:LoadSide,data:Data,trace:SurgeTrace,index?:number) {
  const h=data.structuralHistory as Data;
  const issues=Array.isArray(h.verificationIssues) ? h.verificationIssues : undefined;
  const verified=h.verified===true && issues?.length===0;
  const codes=issues?.map(v=>typeof v==="string" && /^[a-z0-9]+$/i.test(v)?v:"unknownIssue").join("|");
  const check=h.supportModeCheck;
  const sep=data.columnSeparation as Data | undefined;
  const n=row.timesS.length;
  const count=index===undefined ? n : 1;
  if (index!==undefined && (!Number.isSafeInteger(index) || index<0 || index>=n)) throw Error("Invalid sample index.");
  const lines=["node_id,sample,time_s,fx_kn,fy_kn,fz_kn,mx_knm,my_knm,mz_knm,load_side,axes,scope,clock,full_modes,"+
    "history_rows,export_rows,hydraulic_pass,column_separation,separation_time_s,stress_verified,stress_issues,load_mode_check,review_only,"+traceColumns];
  const common=[side,"plantXYZ","dynamicOnly","midpoint",Array.isArray(h.frequenciesHz)?h.frequenciesHz.length:"",
    n,count,data.pass===true,!!sep && Object.keys(sep).length>0,Number.isFinite(sep?.timeS)?sep?.timeS:"",
    verified,textCell(codes || (verified?"":"unverified")),
    check==="review"||check==="withinThreshold"||check==="notCompared"?check:"unknown",true,traceValues(trace)].join(",");
  for (let i=index??0; i<(index??0)+count; i++)
    lines.push([row.nodeId,i+1,row.timesS[i],...signedReaction(row,i,side),common].join(","));
  return lines.join("\r\n")+"\r\n";
}

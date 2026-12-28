import { massColumns, massValues } from "./surge-mass.ts";
import { stressIssues, stressVerified, traceColumns, traceValues, type SurgeTrace } from "./surge-trace.ts";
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

// The signed time series is available only at selected probes. Both modal
// peak rows and the worst simultaneous differences cover all supports.
type Peak = {nodeId:number;timeS:number;forceKn:Vector;momentKnm:Vector};
type Difference = {timeS:number;full:Vector;reduced:Vector;magnitude:number;sensitive:boolean};
function midpointIndex(clock:number[], t:number) {
  let lo=0, hi=clock.length-2;
  while (lo<=hi) {
    const i=Math.floor((lo+hi)/2);
    const mid=(clock[i]+clock[i+1])/2;
    if (mid===t) return i;
    if (mid<t) lo=i+1;
    else hi=i-1;
  }
  return -1;
}

function validateQuantity(peak:Peak, small:Peak, delta:Difference, sensitive:boolean, key:"forceKn"|"momentKnm",
                          companion:Peak, reducedCompanion:Peak, clock:number[], series?:Reaction) {
  if (!delta || midpointIndex(clock,delta.timeS)<0 || !vector(delta.full) || !vector(delta.reduced))
    throw Error("Missing or invalid support difference.");
  // Match dot(v,v).sqrt() and strict > from transient.rs, even on threshold ties.
  const full=Math.sqrt(norm2(peak[key])), reduced=Math.sqrt(norm2(small[key]));
  const diff:Vector=[delta.full[0]-delta.reduced[0],delta.full[1]-delta.reduced[1],delta.full[2]-delta.reduced[2]];
  const magnitude=Math.sqrt(norm2(diff));
  const threshold=Math.max(0.05*full,1e-6);
  const invalid=()=>Error("Inconsistent support sensitivity at N"+peak.nodeId+". Repeat the event.");
  if (!Number.isFinite(magnitude) || delta.magnitude!==magnitude ||
      delta.sensitive!==(magnitude>threshold) || sensitive!==(Math.abs(full-reduced)>threshold) ||
      (magnitude===0 && delta.timeS!==(clock[0]+clock[1])/2)) throw invalid();

  // The force peak carries a simultaneous moment and vice versa. Retain
  // the first occurrence of a tie, as in Envelope and PairedEnvelope.
  const observations=(max:Peak,other:Peak,value:Vector)=>{
    const rows=new Map<number,Vector>([[max.timeS,max[key]]]);
    const add=(t:number,v:Vector)=>{
      const known=rows.get(t);
      const size=norm2(v), limit=norm2(max[key]);
      if ((known && !matches(v,known)) || size>limit || (t<max.timeS && size===limit)) throw invalid();
      rows.set(t,v);
    };
    add(other.timeS,other[key]);
    add(delta.timeS,value);
    return rows;
  };
  const high=observations(peak,companion,delta.full);
  const low=observations(small,reducedCompanion,delta.reduced);
  for (const [time,v] of low) {
    const known=high.get(time);
    const i=series ? midpointIndex(clock,time) : -1;
    const w=series ? series[key][i] : known;
    if (series && (series.timesS[i]!==time || !vector(w) || (known && !matches(w,known))))
      throw Error("History and modal comparison disagree.");
    if (!w) continue;
    const distance=Math.sqrt(norm2([w[0]-v[0],w[1]-v[1],w[2]-v[2]]));
    if (distance>magnitude || (distance===magnitude && time<delta.timeS)) throw invalid();
  }
}

function checkPair(force:Peak, moment:Peak) {
  if (norm2(force.forceKn)<norm2(moment.forceKn) || norm2(moment.momentKnm)<norm2(force.momentKnm) ||
      (force.timeS===moment.timeS && (!matches(force.forceKn,moment.forceKn) ||
        !matches(force.momentKnm,moment.momentKnm))))
    throw Error("Peak force and moment rows disagree at N"+force.nodeId+". Repeat the event.");
}

// Check before showing the verdict and again before reducing the vectors to a
// single load_mode_check in the receipt. The CSV reader lacks those vectors.
export function checkSupportComparison(h:Data,histories:Map<number,Reaction>) {
  const {timesS,frequenciesHz,reducedModes,supportSensitivity} = h;
  if (!Array.isArray(timesS) || timesS.length<2 || !timesS.every((t,i)=>Number.isFinite(t) && (!i||t>timesS[i-1])) ||
      !Array.isArray(frequenciesHz) || !frequenciesHz.every(f=>Number.isFinite(f) && f>0) ||
      typeof reducedModes!=="number" || !Number.isSafeInteger(reducedModes) || reducedModes<0 ||
      reducedModes>=frequenciesHz.length || !Array.isArray(supportSensitivity))
    throw Error("Incomplete support comparison or modal basis.");
  const validPeak=(p:Peak,id:number) => p?.nodeId===id && Number.isFinite(p.timeS) && midpointIndex(timesS,p.timeS)>=0 &&
    [p.forceKn,p.momentKnm].every(v=>vector(v) && Number.isFinite(norm2(v)));
  const index=(rows:unknown)=>{
    const map=new Map<number,Peak>();
    if (!Array.isArray(rows)) throw Error("Missing support peaks.");
    for (const p of rows) {
      if (!Number.isSafeInteger(p?.nodeId) || p.nodeId<0 || map.has(p.nodeId) || !validPeak(p,p.nodeId))
        throw Error("Invalid support peak.");
      map.set(p.nodeId,p);
    }
    return map;
  };
  const forces=index(h.supportPeaks), moments=index(h.supportMomentPeaks);
  if (forces.size!==moments.size || Array.from(forces.keys()).some(id=>!moments.has(id)) ||
      supportSensitivity.length!==(reducedModes ? forces.size : 0))
    throw Error("Missing support comparison.");
  for (const [id,p] of forces) checkPair(p,moments.get(id)!);
  const compared=new Set<number>();
  let review=false;
  for (const s of supportSensitivity) {
    const id=s?.nodeId;
    const force=forces.get(id), moment=moments.get(id);
    if (!force || !moment || compared.has(id) || !validPeak(s.reducedForcePeak,id) || !validPeak(s.reducedMomentPeak,id))
      throw Error("Invalid support comparison.");
    checkPair(s.reducedForcePeak,s.reducedMomentPeak);
    compared.add(id);
    const series=histories.get(id);
    validateQuantity(force,s.reducedForcePeak,s.forceDifference,s.forceSensitive,"forceKn",
      moment,s.reducedMomentPeak,timesS,series);
    validateQuantity(moment,s.reducedMomentPeak,s.momentDifference,s.momentSensitive,"momentKnm",
      force,s.reducedForcePeak,timesS,series);
    review ||= s.forceSensitive || s.momentSensitive || s.forceDifference.sensitive || s.momentDifference.sensitive;
  }
  const status=!compared.size?"notCompared":review?"review":"withinThreshold";
  if (h.supportModeCheck!==status) throw Error("Inconsistent modal verdict.");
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
    const {timesS,governingRatio}=h;
    if (!Array.isArray(timesS) || !Array.isArray(governingRatio) || governingRatio.length!==timesS.length ||
        !governingRatio.every(r=>Number.isFinite(r) && r>=0))
      throw Error("Incomplete stress history.");
    checkSupportComparison(h,histories);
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
    stressVerified: stressVerified(h),
    stressIssues: h.verificationIssues ?? null,
    modeCheck: h.supportModeCheck,
  };
}

// An individual row must still identify the sign, load family, units, checks
// and run after a spreadsheet user sorts it or extracts a single load.
export function supportHistoryCsv(row:Reaction,side:LoadSide,data:Data,trace:SurgeTrace,index?:number) {
  const h=data.structuralHistory as Data;
  let check=h.supportModeCheck;
  // Older standalone CSV writers have no comparison fields and can only report notCompared.
  if (check!=="notCompared" || h.reducedModes!==undefined || h.supportSensitivity!==undefined) {
    try { checkSupportComparison(h,new Map([[row.nodeId,row]])); }
    catch { check="unknown"; }
  }
  const sep=data.columnSeparation as Data | undefined;
  const n=row.timesS.length;
  const count=index===undefined ? n : 1;
  if (index!==undefined && (!Number.isSafeInteger(index) || index<0 || index>=n)) throw Error("Invalid sample index.");
  const lines=["node_id,sample,time_s,fx_kn,fy_kn,fz_kn,mx_knm,my_knm,mz_knm,load_side,axes,scope,clock,full_modes,"+
    "history_rows,export_rows,hydraulic_pass,column_separation,separation_time_s,stress_verified,stress_issues,load_mode_check,review_only,"+traceColumns+","+massColumns];
  const common=[side,"plantXYZ","dynamicOnly","midpoint",Array.isArray(h.frequenciesHz)?h.frequenciesHz.length:"",
    n,count,data.pass===true,!!sep && Object.keys(sep).length>0,Number.isFinite(sep?.timeS)?sep?.timeS:"",
    stressVerified(h),textCell(stressIssues(h)),
    check==="review"||check==="withinThreshold"||check==="notCompared"?check:"unknown",true,traceValues(trace),massValues(h.modalMass)].join(",");
  for (let i=index??0; i<(index??0)+count; i++)
    lines.push([row.nodeId,i+1,row.timesS[i],...signedReaction(row,i,side),common].join(","));
  return lines.join("\r\n")+"\r\n";
}

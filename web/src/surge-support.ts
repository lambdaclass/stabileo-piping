import { diagnosticColumns, diagnosticValues } from "./surge-diagnostics.ts";
import { massColumns, massValues } from "./surge-mass.ts";
import { stressIssues, stressVerified, traceColumns, traceValues, type SurgeTrace } from "./surge-trace.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { textCell } from "./revision-quantities.ts";

import { checkSupportComparison, signedReaction, supportHistories, type LoadSide, type Reaction } from "./surge-reactions.ts";
export { checkSupportComparison, peakIndex, signedReaction, supportHistories, type LoadSide, type Reaction, type Vector } from "./surge-reactions.ts";

type Data = Record<string,unknown>;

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
    "history_rows,export_rows,hydraulic_pass,column_separation,separation_time_s,stress_verified,stress_issues,load_mode_check,review_only,"+traceColumns+","+massColumns+","+diagnosticColumns];
  const common=[side,"plantXYZ","dynamicOnly","midpoint",Array.isArray(h.frequenciesHz)?h.frequenciesHz.length:"",
    n,count,data.pass===true,!!sep && Object.keys(sep).length>0,Number.isFinite(sep?.timeS)?sep?.timeS:"",
    stressVerified(h),textCell(stressIssues(h)),
    check==="review"||check==="withinThreshold"||check==="notCompared"?check:"unknown",true,traceValues(trace),massValues(h.modalMass),diagnosticValues(h.modalDiagnostics)].join(",");
  for (let i=index??0; i<(index??0)+count; i++)
    lines.push([row.nodeId,i+1,row.timesS[i],...signedReaction(row,i,side),common].join(","));
  return lines.join("\r\n")+"\r\n";
}

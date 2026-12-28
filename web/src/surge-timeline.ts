import { diagnosticColumns, diagnosticValues, readModalDiagnostics } from "./surge-diagnostics.ts";
import { massColumns, massValues, readModalMass, type ModalMass } from "./surge-mass.ts";
import { traceColumns, traceValues, type SurgeTrace } from "./surge-trace.ts";
// Structural time history retains every hydraulic step. Node histories can be
// decimated, including an irregular last interval. Both clocks use solver seconds.
type Motion = { point: "node" | "bendMidpoint"; translationM: [number,number,number][] };
type Probe = { nodeId: number; headM: number[]; motion?: Motion };
type Data = Record<string, unknown>;
export type Timeline = {
  modalMass?: ModalMass | null;
  modalDiagnostics?: ReturnType<typeof readModalDiagnostics>;
  times: number[];
  probes: Probe[];
  probeSteps: number[];
  probeIndex: Int32Array;
  maxDisplacementM: number[];
  governingRatio: number[];
};

function grid(a: unknown): a is number[] {
  return Array.isArray(a) && a.length >= 2 && a[0] === 0 &&
    a.every((v,i) => Number.isFinite(v) && (!i || v > a[i-1]));
}

function samples(a: unknown, count: number, scale = 1): a is number[] {
  return Array.isArray(a) && a.length === count && a.every(v => Number.isFinite(v) && Number.isFinite(v*scale));
}

export function surgeTimeline(hydraulic: Data, mechanical: Data): Timeline | undefined {
  const { historyTimesS: heads, history } = hydraulic;
  const { timesS: times, maxDisplacementM, governingRatio } = mechanical;
  if (!grid(times) || !grid(heads) || heads.at(-1) !== times.at(-1) ||
      !samples(maxDisplacementM, times.length, 1000) || !samples(governingRatio, times.length, 100) ||
      !Array.isArray(history) || !history.length) return;
  const byId = new Map<number,Probe>();
  for (const entry of history) {
    if (!Number.isSafeInteger(entry?.nodeId) || entry.nodeId < 0 || !samples(entry.headM, heads.length) ||
        byId.has(entry.nodeId)) return;
    byId.set(entry.nodeId, {nodeId:entry.nodeId,headM:entry.headM});
  }
  // Motion records can be reordered, incomplete by node or entirely absent.
  // A returned station must have a complete vector at every structural time.
  if (mechanical.probeMotion !== undefined) {
    if (!Array.isArray(mechanical.probeMotion)) return;
    for (const entry of mechanical.probeMotion) {
      const probe = byId.get(entry?.nodeId);
      if (!probe || probe.motion || !["node","bendMidpoint"].includes(entry.point) ||
          !Array.isArray(entry.translationM) || entry.translationM.length !== times.length ||
          !entry.translationM.every((v:unknown) => samples(v,3) && Number.isFinite(Math.hypot(...v)*1000))) return;
      probe.motion = entry;
    }
  }
  const probes = [...byId.values()];
  // Never infer correspondence from array lengths, endpoints or nearest times.
  const probeIndex = new Int32Array(times.length).fill(-1);
  const probeSteps: number[] = [];
  let i = 0;
  for (const [j,t] of heads.entries()) {
    while (i < times.length && times[i] < t) i++;
    if (times[i] !== t) return;
    probeIndex[i] = j;
    probeSteps.push(i);
  }
  return { times, probes, probeIndex, probeSteps, maxDisplacementM, governingRatio,
    modalMass:readModalMass(mechanical.modalMass), modalDiagnostics:readModalDiagnostics(mechanical.modalDiagnostics) };
}

/** Pointer position chooses a real sample. Ties go to the earlier time. */
export function nearestStep(times: number[], t: number) {
  let lo = 0, hi = times.length-1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < t) lo = mid+1;
    else hi = mid;
  }
  return lo > 0 && t - times[lo-1] <= times[lo] - t ? lo-1 : lo;
}

// Select extrema from each horizontal bin. The cursor, extrema and CSV always
// use the full arrays, including the mechanical samples between saved heads.
export function plotIndices(times: number[], values: number[], steps?: number[], bins = 640): number[] {
  const out: number[] = [];
  let bin = -1, low = 0, high = 0;
  const flush = () => {
    if (bin < 0) return;
    out.push(Math.min(low,high));
    if (low !== high) out.push(Math.max(low,high));
  };
  for (let i=0; i<values.length; i++) {
    const x = Math.floor(times[steps?.[i] ?? i] / times[times.length-1] * bins);
    if (x !== bin) {
      flush();
      bin = x;
      low = high = i;
    } else if (values[i] < values[low]) low = i;
    else if (values[i] > values[high]) high = i;
  }
  flush();
  if (out[0] !== 0) out.unshift(0);
  return out;
}

export function timelineCsv(data: Timeline, selected: number, stressVerified: boolean, issues: string, trace?: SurgeTrace) {
  const { times, probes, probeIndex, maxDisplacementM, governingRatio } = data;
  const {nodeId,headM,motion} = probes[selected];
  const suffix = trace ? "," + traceValues(trace) + "," + massValues(data.modalMass) + "," + diagnosticValues(data.modalDiagnostics) : "";
  const rows = ["time_s,probe_node_id,head_m,head_recorded,network_max_displacement_m,network_governing_ratio,stress_verified,stress_issues" +
    (motion ? ",probe_point,probe_ux_m,probe_uy_m,probe_uz_m,probe_displacement_m" : "") + (trace ? "," + traceColumns + "," + massColumns + "," + diagnosticColumns : "")];
  for (const [i,t] of times.entries()) {
    const j = probeIndex[i];
    const row = [t,nodeId,headM[j] ?? "",j >= 0,maxDisplacementM[i],governingRatio[i],stressVerified,issues];
    if (motion) {
      const u = motion.translationM[i];
      row.push(motion.point,...u,Math.hypot(...u));
    }
    rows.push(row.join(",") + suffix);
  }
  return rows.join("\r\n") + "\r\n";
}

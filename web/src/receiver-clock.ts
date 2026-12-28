// Compare the sampled input to a Newmark run, before constraints,
// initial-state calculation or response. Never replace the midpoint history.
import { type Reaction, signedReaction } from "./surge-support.ts";

export const MAX_RECEIVER_STEPS = 200_000; // Stabileo dynamic_validation::MAX_TIME_STEPS
const labels = ["|F|","|M|","Fx","Fy","Fz","Mx","My","Mz"];
type Peak = { timeS:number; value:number; components:number[] };

// For each extremum keep its entire simultaneous, signed row. Use strict
// comparisons so the earliest occurrence wins, including a constant zero.
function track() {
  const peaks: Peak[]=[];
  return {
    peaks,
    add(timeS:number, components:number[]) {
      for (let i=0;i<labels.length;i++) {
        const v=i<2 ? Math.hypot(components[i*3],components[i*3+1],components[i*3+2]) : components[i-2];
        if (!Number.isFinite(v)) throw Error("Non-finite support load.");
        if (!peaks[i] || Math.abs(v)>Math.abs(peaks[i].value))
          peaks[i]={ timeS, value:v, components:[...components] };
      }
    }
  };
}

/** Peak magnitudes and signed component extremes with their simultaneous load. */
export function historyPeaks(samples: number[][]) {
  const source = track();
  for (const row of samples) source.add(row[0], row.slice(1));
  return labels.map((label, i) => ({
    label, unit: i === 1 || i > 4 ? "kN·m" : "kN", ...source.peaks[i],
  }));
}

// row has already passed supportHistories(). Keep a moving bracket since
// receiver times increase. This also handles irregular source intervals.
export function receiverClock(row:Reaction, durationS:number, steps:number) {
  if (row.forceKn.length!==row.timesS.length || row.momentKnm.length!==row.timesS.length)
    throw Error("Missing midpoint loads.");
  return sampleClock(row.timesS, i=>signedReaction(row,i,"onStructure"),durationS,steps);
}

// A mapped load must be transformed at its own time before tracking any
// peaks. Never combine instantaneous maxima of separate components.
export function sampleClock(t:number[], loadAt:(i:number)=>number[], durationS:number, steps:number) {
  if (!Number.isSafeInteger(steps) || steps<1 || steps>MAX_RECEIVER_STEPS)
    throw Error("Use 1 to 200,000 whole steps.");
  const n=t.length, stepS=durationS/steps;
  if (!n || !Number.isFinite(durationS) || !(durationS>t[n-1]) || !(stepS>0) ||
      !t.every((v,i)=>Number.isFinite(v) && v-(i?t[i-1]:0)>=1e-15))
    throw Error("Invalid or unresolved midpoint times.");
  const source=track(), receiver=track();
  for(let i=0;i<n;i++) source.add(t[i],loadAt(i));
  let right=0;
  let a=Array(6).fill(0) as number[], b=loadAt(0);
  const components=Array(6).fill(0) as number[];
  // As in time_integration::interpolate_force_history_3d, a first record
  // after zero implies a ramp. Beyond the last record the value is held.
  for(let k=0;k<=steps;k++) {
    const timeS=k*stepS;
    while (right<n-1 && t[right]<timeS) {
      a=b;
      b=loadAt(++right);
    }
    const left=right ? t[right-1] : 0;
    const fraction=timeS>=t[right] ? 1 : (timeS-left)/(t[right]-left);
    for(let j=0;j<6;j++) components[j]=(1-fraction)*a[j]+fraction*b[j];
    receiver.add(timeS,components);
  }
  const metrics=labels.map((label,i)=>{
    const p=source.peaks[i], q=receiver.peaks[i], magnitude=Math.abs(p.value);
    const lossPercent=magnitude===0 ? null : 100*(1-Math.abs(q.value)/magnitude);
    const oppositePeakSign=i>=2 && p.value!==0 && q.value!==0 && Math.sign(p.value)!==Math.sign(q.value);
    return {label,unit:i===1 || i>4?"kN·m":"kN",source:p,receiver:q,lossPercent,oppositePeakSign};
  });
  return {steps,stepS,durationS,firstMidpointS:t[0],lastMidpointS:t[n-1],metrics};
}

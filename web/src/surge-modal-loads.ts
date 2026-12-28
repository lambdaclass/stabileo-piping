import { checkSupportComparison, supportHistories, type Reaction, type Vector } from "./surge-support.ts";
import type { SurgeRun } from "./surge-trace.ts";

type Data = Record<string,unknown>;

function selected(data: unknown, run: SurgeRun) {
  const { history, structuralHistory } = data as Data;
  const h = structuralHistory as Data;
  const probes = Array.isArray(history) ? history.map(row => row.nodeId) : [];
  const requested = run.requested_supports;
  const ids = run.settings.options.historyNodes;
  if (Array.isArray(ids) && ids.length && (ids.length !== probes.length || new Set(ids).size !== ids.length ||
      ids.some(id => !probes.includes(id)))) throw Error("The returned probes differ from the request.");
  const records = supportHistories(h, probes);
  if (!!run.settings.stress.recordSupportHistory !== !!requested.length ||
      records.size !== requested.length || new Set(requested).size !== requested.length ||
      requested.some(id => !records.has(id)))
    throw Error("Missing or unexpected support histories. Repeat with the same recorded supports.");
  checkSupportComparison(h, records);
  return records;
}

// Each row is validated against the midpoint of the same structural interval
// in both runs. Keep the first maximum and the two simultaneous signed vectors.
function largest(a: Reaction, b: Reaction, key: "forceKn" | "momentKnm") {
  let index = 0, magnitude = -1;
  let delta: Vector = [0,0,0];
  for (let i=0; i<a.timesS.length; i++) {
    const u = a[key][i], v = b[key][i];
    const x = v[0]-u[0], y = v[1]-u[1], z = v[2]-u[2];
    const size = Math.hypot(x,y,z);
    if (!Number.isFinite(size)) throw Error("Reaction difference exceeds the numeric range.");
    if (size > magnitude) {
      magnitude = size;
      index = i;
      delta = [x,y,z];
    }
  }
  return { timeS:a.timesS[index], magnitude, delta, original:a[key][index], second:b[key][index] };
}

// Call after checking both structural clocks and all saved heads.
export function modalLoads(base: unknown, refined: unknown, run: SurgeRun) {
  const a = selected(base,run), b = selected(refined,run);
  return run.requested_supports.map(nodeId => {
    const x = a.get(nodeId)!, y = b.get(nodeId)!;
    if (x.timesS.length !== y.timesS.length || x.timesS.some((t,i) => y.timesS[i] !== t))
      throw Error("Support midpoint clocks differ.");
    return { nodeId, intervals:x.timesS.length, forceKn:largest(x,y,"forceKn"), momentKnm:largest(x,y,"momentKnm") };
  });
}

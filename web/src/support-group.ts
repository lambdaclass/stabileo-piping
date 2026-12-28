import { sha256Hex } from "./offline/snapshot.ts";
import { historyPeaks } from "./receiver-clock.ts";
import { supportChecks, supportHistories, supportRecords, type Reaction, type Vector } from "./surge-support.ts";
import type { SurgeTrace } from "./surge-trace.ts";
import type { PipingNetwork } from "./types.ts";

function point(v: unknown): v is Vector {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

type Source = { row: Reaction; positionM: Vector };

// The history acts on the pipe. The lever is from the datum to the support.
// Transport each load at its own instant, before any summation or peak search.
export function atOrigin(source: Source, origin: Vector, i: number) {
  const { row, positionM: p } = source;
  const [x, y, z] = p.map((v, k) => v - origin[k]);
  const [fx, fy, fz] = row.forceKn[i];
  const [mx, my, mz] = row.momentKnm[i];
  return [-fx, -fy, -fz,
    -mx - y * fz + z * fy, -my - z * fx + x * fz, -mz - x * fy + y * fx];
}

// Use the exact network at dispatch. Never read coordinates from a later edit,
// the deformed display, an equipment seat offset or a rendered support glyph.
export function groupSource(data: Record<string, unknown>, trace: SurgeTrace, snapshot: string) {
  if (sha256Hex(new TextEncoder().encode(snapshot)) !== trace.revision)
    throw Error("The recorded network changed. Run the event again.");
  const network: PipingNetwork = JSON.parse(snapshot);
  if ((network.conditions[0]?.id ?? "DEFAULT") !== trace.condition)
    throw Error("The operating condition changed. Run the event again.");
  const h = data.structuralHistory as Record<string, unknown>;
  const probes = Array.isArray(data.history) ? data.history.map((row) => row?.nodeId) : [];
  const rows = supportHistories(h, probes);
  const records = supportRecords(data, h).support_histories;
  if (!records?.length) throw Error("Incomplete support record. Run the event again.");
  const sources = records.map((record) => {
    const id = record.node_id;
    const nodes = network.nodes.filter((n) => n.id === id);
    const node = nodes[0];
    const snubbers = network.stressData?.snubbers?.[id];
    const restrained = node?.support?.kind === "free" ? Array.isArray(snubbers) &&
      snubbers.some(s => point(s?.direction) && s.direction.some(x => x !== 0))
      : ["anchor", "rest", "guide", "lineStop", "spring", "flexible"].includes(node?.support?.kind);
    if (nodes.length !== 1 || !point(node.position) || !restrained)
      throw Error("Check the recorded position and restraint at N" + id + ".");
    return { row: rows.get(id)!, positionM: node.position, record };
  }).sort((a, b) => a.row.nodeId - b.row.nodeId);

  function review(ids: number[], originM: Vector) {
    if (!point(originM)) throw Error("Enter all three coordinates in mm.");
    const chosen = sources.filter((source) => ids.includes(source.row.nodeId));
    if (ids.length < 2 || ids.length > 3 || chosen.length !== ids.length)
      throw Error("Select two or three different recorded supports.");
    const samples = chosen[0].row.timesS.map((t, i) => {
      const total = [0, 0, 0, 0, 0, 0];
      for (const source of chosen) {
        const load = atOrigin(source, originM, i);
        for (let k = 0; k < 6; k++) total[k] += load[k];
      }
      return [t, ...total];
    });
    const report = {
      format: "piping-support-group/v1", reviewOnly: true, transferApproved: false, trace,
      loadSide: "onStructure", axes: "plantXYZ", scope: "dynamicOnly", clock: "midpoint",
      components: ["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
      checks: supportChecks(data, h),
      assumptions: { staticLoadsIncluded: false, responseCalculated: false, simultaneous: true },
      originM: [...originM],
      supports: chosen.map(({ record, positionM }) => ({ ...record, positionM })),
      samples, peaks: historyPeaks(samples),
    };
    return { report, chosen };
  }
  return { sources, review };
}

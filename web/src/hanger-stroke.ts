import { sha256Hex } from "./offline/snapshot.ts";
import type { HangerTravelRow } from "./hanger-travel.ts";

export type HangerKey = Pick<HangerTravelRow, "nodeId" | "conditionId">;
export interface Stroke extends HangerKey {
  upM: number;
  downM: number;
  source: string;
}

export const strokeKey = (row: HangerKey) => JSON.stringify([row.nodeId, row.conditionId]);

export function stroke(upM: number, downM: number, label: string, row: HangerKey): Stroke {
  if (![upM, downM].every(n => Number.isFinite(n) && Number.isFinite(n * 1000) && n >= 0))
    throw Error("Enter both distances from installed SUS. Use zero only for a known stop.");
  const source = label.trim();
  if (!source || source.length > 100 || /[\u0000-\u001f\u007f]/.test(source))
    throw Error("Identify the drawing, field record or other source in 1 to 100 characters.");
  return { nodeId: row.nodeId, conditionId: row.conditionId, upM, downM, source };
}

export function margin(row: HangerTravelRow, limit?: Stroke) {
  if (row.warning || row.travelM === undefined || !Number.isFinite(row.travelM))
    return { status: "Travel unavailable", tone: "warn" } as const;
  if (!limit || strokeKey(limit) !== strokeKey(row))
    return { status: "Limits missing", tone: "warn" } as const;
  const upM = limit.upM - row.travelM, downM = limit.downM + row.travelM;
  if (![upM, downM].every(v => Number.isFinite(v * 1000)))
    return { status: "Invalid range", tone: "warn" } as const;
  const status = upM < 0 ? "Up travel exceeded" : downM < 0 ? "Down travel exceeded" :
    upM === 0 && downM === 0 ? "At both stops" : upM === 0 ? "At upper stop" :
    downM === 0 ? "At lower stop" : "Inside stated stroke";
  const tone = upM < 0 || downM < 0 ? "fail" : upM === 0 || downM === 0 ? "warn" : undefined;
  return { upM, downM, status, tone } as const;
}

// A report attachment, independent of the solver input. Require the exact network
// and installed reference for each condition. Never transfer limits by tag alone.
const format = "piping-hanger-stroke/v1";
const datum = "installedSUS";
export const strokeRevision = (snapshot: string) => sha256Hex(new TextEncoder().encode(snapshot));

export function saveStroke(revision: string, limits: ReadonlyMap<string, Stroke>) {
  return JSON.stringify({ format, networkSha256: revision, datum, limits: [...limits.values()] }, null, 2);
}

export function readStroke(text: string, revision: string, rows: HangerTravelRow[]) {
  let doc;
  try { doc = JSON.parse(text); }
  catch { throw Error("Invalid stroke JSON."); }
  if (doc?.format !== format || doc.datum !== datum || Object.keys(doc).length !== 4 ||
      !Array.isArray(doc.limits) || !doc.limits.length)
    throw Error("Expected an installed SUS stroke file.");
  if (doc.networkSha256 !== revision)
    throw Error("This file belongs to a different model revision.");
  const next = new Map<string, Stroke>();
  const usable = new Set(rows.filter(r => !r.warning && r.travelM !== undefined).map(strokeKey));
  for (const limit of doc.limits) {
    if (!limit || Object.keys(limit).length !== 5 || typeof limit.source !== "string" ||
        ![limit.upM, limit.downM].every(Number.isFinite) || !usable.has(strokeKey(limit)))
      throw Error("Check the spring, condition, distances and source in the stroke file.");
    const key = strokeKey(limit);
    if (next.has(key)) throw Error("The stroke file repeats a spring and condition.");
    next.set(key, stroke(limit.upM, limit.downM, limit.source, limit));
  }
  return next;
}

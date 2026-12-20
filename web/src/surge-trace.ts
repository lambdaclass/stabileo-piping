import type { SurgeEventInput } from "./engine.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { textCell } from "./revision-quantities.ts";

export interface SurgeTrace {
  run: string;
  revision: string;
  condition: string;
  event: SurgeEventInput["kind"];
  edge: number;
}

// The revision matches the review snapshot. Even identical submissions get
// distinct run IDs, shared by every download from that particular solve.
export async function surgeTrace(snapshot: string, condition: string, event: SurgeEventInput): Promise<SurgeTrace> {
  const id = crypto.getRandomValues(new Uint8Array(16));
  const run = Array.from(id, b => b.toString(16).padStart(2, "0")).join("");
  return { run, condition, event: event.kind, edge: event.edgeId, revision: await fingerprint(snapshot) };
}

export const traceColumns = "run_id,network_sha256,condition_id,event,event_edge_id";
export function traceValues(t: SurgeTrace): string {
  return [t.run, t.revision, textCell(t.condition), t.event, t.edge].join(",");
}

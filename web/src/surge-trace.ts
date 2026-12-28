import type { PipingEngine, SurgeEventInput } from "./engine.ts";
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

type Data = Record<string, unknown>;
type HistorySettings = NonNullable<Parameters<PipingEngine["analyzeSurge"]>[3]>;

// Match the command transport, including omitted optional fields and nulls.
// A later form edit or refinement must never change an earlier run record.
export function captureSurgeSettings(event: SurgeEventInput, options: Data, stress: HistorySettings, supports: number[]) {
  const settings: { event: SurgeEventInput; options: Data; stress: HistorySettings } =
    JSON.parse(JSON.stringify({ event, options, stress }));
  return { settings: options.freezeLiquid === true
    ? { ...settings, hydraulicOptions: { useFluidProperties: true } } : settings,
    requested_supports: [...supports] };
}

// The structural solver samples every step. Hydraulic probe curves may skip
// steps and reactions are measured half a step later than the interval start.
export function resolveSurgeRun(submission: ReturnType<typeof captureSurgeSettings>, result: unknown) {
  const { event, options, stress } = submission.settings;
  const data = result as Data;
  const response = data?.event as Data | undefined;
  const h = data?.structuralHistory as Data | undefined;
  if (!h || !Array.isArray(h.timesS) || !h.timesS.length)
    throw Error("Structural history was requested but is missing. Repeat the event before reviewing loads.");
  const { timeStepS, steps, durationS } = data;
  // The engine echoes the event with defaults filled in. Compare every
  // submitted field, including inertia, while allowing those extra defaults.
  const agrees = Object.entries(event).every(([key, value]) => key === "inertia"
    ? Object.entries(value).every(([k, v]) => (response?.inertia as Data | undefined)?.[k] === v)
    : response?.[key] === value);
  if (!agrees || (event.kind === "pumpTrip" && Boolean(event.inertia) !== Boolean(response?.inertia)) ||
      (options.durationS !== undefined && durationS !== options.durationS))
    throw Error("The returned event or duration differs from the submitted request. Repeat the event.");
  if (typeof timeStepS !== "number" || !Number.isFinite(timeStepS) || timeStepS <= 0 ||
      typeof durationS !== "number" || !Number.isFinite(durationS) || durationS <= 0 ||
      steps !== Math.max(1, Math.ceil(durationS / timeStepS)) || h.timesS.length !== steps + 1 ||
      !h.timesS.every((t, i) => Number.isFinite(t) && t === i * timeStepS))
    throw Error("The structural clock is incomplete or inconsistent. Repeat the event.");
  if (!Number.isSafeInteger(stress.modes) || !Array.isArray(h.frequenciesHz) || !h.frequenciesHz.length ||
      h.frequenciesHz.length > Number(stress.modes) || !h.frequenciesHz.every(f => Number.isFinite(f) && f > 0))
    throw Error("The retained modes are missing or inconsistent with the request. Repeat the event.");
  return { ...submission, resolved: { timeStepS, steps, durationS,
    lastSampleS: steps * timeStepS, retainedModes: h.frequenciesHz.length } };
}

export type SurgeRun = ReturnType<typeof resolveSurgeRun>;

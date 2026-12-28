import { meshEvidence } from "./surge-mesh.ts";
import { supportEvidence } from "./surge-reactions.ts";
import { readModalDiagnostics } from "./surge-diagnostics.ts";
import { recordingEvidence } from "./surge-recording.ts";
import { readDamperEvidence } from "./surge-dampers.ts";
import { readModalMass } from "./surge-mass.ts";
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
function hasStressComparison(h: Data) {
  const { frequenciesHz, reducedModes, reducedPeakRatio } = h;
  return Array.isArray(frequenciesHz) && typeof reducedModes === "number" &&
    Number.isSafeInteger(reducedModes) && reducedModes > 0 && reducedModes < frequenciesHz.length &&
    typeof reducedPeakRatio === "number" && Number.isFinite(reducedPeakRatio) && reducedPeakRatio >= 0;
}

// A previous engine could report a passing history without ever running a
// smaller basis. Never propagate that verdict to a plot or a download.
export function stressVerified(h: Data): boolean {
  return h.verified === true && Array.isArray(h.verificationIssues) && h.verificationIssues.length === 0 &&
    h.unverifiedSifNodes === undefined && h.ignoredBendNodes === undefined && hasStressComparison(h);
}

export function stressIssues(h: Data): string {
  const issues = Array.isArray(h.verificationIssues) ? h.verificationIssues : [];
  const codes = issues.map(s => typeof s === "string" && /^[A-Za-z0-9]+$/.test(s) ? s : "unknownIssue");
  return codes.join("|") || (stressVerified(h) ? "" : "unverified");
}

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
  const { reducedModes, reducedPeakRatio, verificationIssues } = h;
  const missing = reducedModes === 0 && reducedPeakRatio === null;
  if ((!missing && !hasStressComparison(h)) || !Array.isArray(verificationIssues) ||
      verificationIssues.includes("modeNotCompared") !== missing ||
      (missing && verificationIssues.includes("modeSensitive")) ||
      h.verified !== (verificationIssues.length === 0))
    throw Error("Inconsistent modal stress comparison. Repeat the event with the current engine.");
  const reviewNodes = (code:string, ids:unknown, label:string): number[] | undefined => {
    if (verificationIssues.includes(code) !== (ids !== undefined) ||
        (ids !== undefined && (!Array.isArray(ids) || !ids.length ||
          !ids.every((id,i) => Number.isSafeInteger(id) && id >= 0 && (!i || id > ids[i-1])))))
      throw Error("Inconsistent " + label + " evidence. Repeat the event with the current engine.");
    return ids === undefined ? undefined : [...ids];
  };
  const sif = reviewNodes("unverifiedSif", h.unverifiedSifNodes, "stress intensification factor");
  const bends = reviewNodes("ignoredBend", h.ignoredBendNodes, "ignored bend");
  // A completed final interval may straddle the nominal duration. Count
  // positions on each clock, including equality, before any probe selection.
  const end = h.timesS[steps];
  const lastMidpointS = (h.timesS[steps-1]+end)/2;
  const sampleWindow = {
    lastMidpointS,
    timelineSamples: steps+1-Number(end>durationS),
    supportMidpoints: steps-Number(lastMidpointS>durationS)
  };
  const omissions = recordingEvidence(data, h, options.historyNodes, stress);
  return { ...submission, resolved: { timeStepS, steps, durationS, sampleWindow,
    ...(omissions ? { recordingOmissions:omissions } : {}),
    ...(sif ? { unverifiedSifNodes: sif } : {}),
    ...(bends ? { ignoredBendNodes: bends } : {}),
    ...supportEvidence(h),
    ...meshEvidence(h),
    ...readDamperEvidence(stress.dampers, h, steps),
    modalMass: readModalMass(h.modalMass),
    modalDiagnostics: readModalDiagnostics(h.modalDiagnostics),
    lastSampleS: steps * timeStepS, retainedModes: h.frequenciesHz.length, reducedModes, reducedPeakRatio } };
}

export type SurgeRun = ReturnType<typeof resolveSurgeRun>;

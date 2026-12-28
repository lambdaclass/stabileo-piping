// Projection onto a retained mode says the device can move on its axis.
// An event can still produce zero force, including inside a velocity deadband.
export interface DamperSetting {
  nodeId: number;
  axis: number[];
  dampingNsM: number;
  deadbandMS: number;
}

export interface DamperMotion {
  nodeId: number;
  modalMotion: boolean;
  reducedModalMotion: boolean | null;
}

type Data = Record<string, unknown>;

interface DamperEvidence {
  damperMotion?: DamperMotion[];
  damperModeCheck?: "withinThreshold" | "review" | "notCompared";
}

export function readDamperEvidence(settings: DamperSetting[] = [], h: Data, steps: number): DamperEvidence {
  const summaries = h.damperSummaries ?? [];
  const series = h.damperForcesN ?? [];
  const fail = (reason: string): never => {
    throw Error("Inconsistent damper " + reason + ". Repeat the event with the current engine.");
  };
  if (!Array.isArray(summaries) || summaries.length !== settings.length ||
      !Array.isArray(series) || series.length !== settings.length) return fail("count");
  const check = h.damperModeCheck;
  if (!settings.length) {
    if (check !== undefined && check !== "notCompared") return fail("comparison without devices");
    return {};
  }
  let sensitive = false;

  // A legacy response can omit both fields on every device. Never infer a
  // projection from force, sensitivity or a free-text warning.
  const legacy = summaries.every(s => s && s.modalMotion === undefined && s.reducedModalMotion === undefined);
  const paired = h.reducedModes !== 0;
  const result: DamperMotion[] = [];
  for (const [i, input] of settings.entries()) {
    const s = summaries[i], d = s?.device, values = series[i];
    if (!d || d.nodeId !== input.nodeId || d.dampingNsM !== input.dampingNsM ||
        d.deadbandMS !== input.deadbandMS || !Array.isArray(d.axis) || d.axis.length !== 3 ||
        input.axis.some((x, j) => x !== d.axis[j])) return fail("settings for device " + (i+1));
    const delta = s.forceDifference;
    if (!Array.isArray(values) || values.length !== steps || !values.every(Number.isFinite) ||
        !s.full || Boolean(s.reduced) !== paired || Boolean(delta) !== paired)
      return fail("response for device " + (i+1));
    // Compare the aggregate with both flags in this solve. A legacy
    // response without the aggregate must stay explicitly unassessed.
    if (check !== undefined) {
      if (paired) {
        if (typeof s.forceSensitive !== "boolean" || typeof delta.sensitive !== "boolean")
          return fail("comparison flags");
        sensitive ||= s.forceSensitive || delta.sensitive;
      } else if (s.forceSensitive !== null || delta !== null) return fail("comparison without reduced basis");
    }
    if (legacy) continue;
    const { modalMotion, reducedModalMotion } = s;
    if (typeof modalMotion !== "boolean" ||
        (paired ? typeof reducedModalMotion !== "boolean" : reducedModalMotion !== null) ||
        (!modalMotion && reducedModalMotion)) return fail("modal projection");
    if ((!modalMotion && (values.some(x => x !== 0) || s.full.peakForceN !== 0 ||
          s.full.dissipatedEnergyJ !== 0 || (paired && (delta.fullN !== 0 || delta.magnitudeN !== 0)))) ||
        (reducedModalMotion === false && (s.reduced.peakForceN !== 0 ||
          s.reduced.dissipatedEnergyJ !== 0 || delta.reducedN !== 0))) return fail("load without modal motion");
    result.push({ nodeId: input.nodeId, modalMotion, reducedModalMotion });
  }
  const evidence: DamperEvidence = legacy ? {} : { damperMotion: result };
  if (check !== undefined) {
    const expected = !paired ? "notCompared" : sensitive ? "review" : "withinThreshold";
    if (check !== expected) return fail("mode comparison");
    evidence.damperModeCheck = expected;
  }
  return evidence;
}

export function projectionWarning(d: Partial<Omit<DamperMotion, "nodeId">>): string {
  if (typeof d.modalMotion !== "boolean") return "Modal motion unknown";
  if (!d.modalMotion) return "No axial motion in retained modes";
  if (d.reducedModalMotion === false) return "No axial motion with fewer modes";
  return "";
}

export function projectionFlags(settings: DamperSetting[] = [], evidence?: DamperMotion[]): string[] {
  return settings.flatMap((d, i) => {
    const message = projectionWarning(evidence?.[i] ?? {});
    return message ? [`Damper ${i+1} at N${d.nodeId} · ${message}`] : [];
  });
}

// Both quantities are requested for each hydraulic probe. Some probes
// are free points, so only a subset is expected to have reactions.
type Data = Record<string, unknown>;
type Omission = {
  nodeId:number;
  quantity:"probeMotion" | "supportHistory";
  reason:"stationUnavailable" | "nonFiniteMotion" | "noReaction" | "incompleteHistory" | "sampleLimit";
};

const maxSamples = 250_000; // transient::MAX_PROBE_SAMPLES, per quantity
function invalid(): never {
  throw Error("Inconsistent recording omissions. Check the selected probes and repeat the event.");
}

export function recordingEvidence(data:Data, history:Data, selected:unknown,
  request:{recordProbeMotion?:boolean;recordSupportHistory?:boolean} | undefined): Omission[] | undefined {
  const raw = history.recordingOmissions;
  if (raw === undefined) return; // legacy results still need the independent series checks
  if (!Array.isArray(raw) || !raw.length || !Array.isArray(data.history) || !Array.isArray(history.timesS)) invalid();
  const ids = new Set<number>(data.history.map(r => r?.nodeId));
  if (!ids.size || [...ids].some(id => !Number.isSafeInteger(id) || id < 0)) invalid();
  if (selected !== undefined) {
    if (!Array.isArray(selected)) invalid();
    if (selected.length && (new Set(selected).size !== ids.size || selected.some(id => !ids.has(id)))) invalid();
  }
  const seen = { probeMotion:new Set<number>(), supportHistory:new Set<number>() };
  const samples = { probeMotion:history.timesS.length, supportHistory:history.timesS.length-1 };
  const enabled = { probeMotion:request?.recordProbeMotion === true,
    supportHistory:request?.recordSupportHistory === true };
  for (const key of ["probeMotion","supportHistory"] as const) {
    const rows = history[key];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || (rows.length && (!enabled[key] || ids.size * samples[key] > maxSamples))) invalid();
    for (const row of rows) {
      if (!ids.has(row?.nodeId) || seen[key].has(row.nodeId)) invalid();
      seen[key].add(row.nodeId);
    }
  }
  const reacting = new Set(Array.isArray(history.supportPeaks) ? history.supportPeaks.map(p=>p?.nodeId) : []);
  const omissions: Omission[] = [];
  for (const row of raw) {
    const {nodeId,quantity,reason} = row ?? {};
    if (quantity !== "probeMotion" && quantity !== "supportHistory") invalid();
    const key:Omission["quantity"] = quantity;
    if (!ids.has(nodeId) || seen[key].has(nodeId) || !enabled[key]) invalid();
    if (ids.size * samples[key] > maxSamples) {
      if (reason !== "sampleLimit") invalid();
    } else if (key === "probeMotion") {
      if (reason !== "stationUnavailable" && reason !== "nonFiniteMotion") invalid();
    } else if (reason !== "noReaction" && reason !== "incompleteHistory") invalid();
    if (reason === "noReaction" && reacting.has(nodeId)) invalid();
    seen[key].add(nodeId);
    omissions.push({nodeId, quantity, reason});
  }
  if ((request?.recordProbeMotion && seen.probeMotion.size !== ids.size) ||
      (request?.recordSupportHistory && seen.supportHistory.size !== ids.size)) invalid();
  return omissions;
}

export function recordingNote(entry:Omission, supports:number[]) {
  const name = "N" + entry.nodeId;
  const quantity = entry.quantity === "probeMotion" ? "motion" : "reaction";
  if (entry.reason === "noReaction" && !supports.includes(entry.nodeId))
    return name + " · Probe only. No support reaction was requested for export.";
  const reason = {
    sampleLimit:"Above 250,000 node-time samples. Use fewer probes or a shorter duration.",
    stationUnavailable:"No unique structural station in the retained modes.",
    nonFiniteMotion:"Invalid displacement in the motion history.",
    noReaction:"No reaction was recovered at this support.",
    incompleteHistory:"Incomplete set of midpoint reactions.",
  }[entry.reason];
  return name + " · " + quantity + " history unavailable. " + reason;
}

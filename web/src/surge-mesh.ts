// Final mesh for this specific modal solve. The division limit and the
// frequency cap are independent and may both apply.
type MeshRefinement = { limitedEdgeIds: number[]; targetHz: number; highestHz: number };

export function meshEvidence(h: Record<string, unknown>, edges?: readonly {id:number}[]) {
  if (h.meshRefinement === undefined) return {};
  const mesh = h.meshRefinement as MeshRefinement;
  const invalid = () => Error("Inconsistent modal mesh record. Repeat the event with the current engine.");
  if (!mesh || typeof mesh !== "object" || Array.isArray(mesh) || Object.keys(mesh).length !== 3) throw invalid();
  const {limitedEdgeIds: ids, targetHz, highestHz} = mesh;
  if (!Array.isArray(ids) || !ids.every((id,i) => Number.isSafeInteger(id) && id >= 0 && (!i || id > ids[i-1])) ||
      !Number.isFinite(targetHz) || targetHz <= 0 || targetHz > 10000 ||
      !Number.isFinite(highestHz) || highestHz <= 0 ||
      !Array.isArray(h.verificationIssues) ||
      h.verificationIssues.includes("spanMeshLimit") !== (ids.length > 0 || highestHz > targetHz)) throw invalid();
  // Both fields use the same omega / (2π) in the final extraction.
  if (!Array.isArray(h.frequenciesHz) || !h.frequenciesHz.every(f => Number.isFinite(f) && f > 0) ||
      h.frequenciesHz.reduce((high,f) => Math.max(high,f), 0) !== highestHz) throw invalid();
  if (ids.length && edges) {
    const known = new Set(edges.map(e=>e.id));
    if (ids.some(id=>!known.has(id))) throw invalid();
  }
  return { meshRefinement: { limitedEdgeIds:[...ids], targetHz, highestHz } };
}

export function meshSummary(mesh?: MeshRefinement) {
  if (!mesh) return { text:"Mesh detail unavailable", limited:false };
  const {limitedEdgeIds:ids, targetHz, highestHz} = mesh;
  const hz = (f:number) => Number(f.toPrecision(7)) + " Hz";
  const edges = ids.slice(0,12).map(id=>"E"+id).join(", ");
  const text = [
    "Target " + hz(targetHz), "Highest mode " + hz(highestHz),
    ids.length ? "Division limit at " + edges + (ids.length > 12 ? " and " + (ids.length-12) + " more" : "") : "",
    highestHz > targetHz ? "Highest mode exceeds the mesh target" : "",
  ].filter(Boolean).join(" · ");
  return {text, limited:ids.length > 0 || highestHz > targetHz};
}

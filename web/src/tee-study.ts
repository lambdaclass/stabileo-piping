import type { Vec3 } from "./types.ts";

type Stress = { seMpa: number; saMpa: number; slMpa: number; seRatio: number };
type Action = { nodeId: number; opeForceKn: Vec3; opeMomentKnm: Vec3; susForceKn: Vec3; susMomentKnm: Vec3 };
export type TeeStudy = {
  conditionId: string;
  options: { corrosionAllowanceM: number };
  joints: { nodeId: number; branchEdgeId: number; stiffnessKnmPerRad: Vec3 }[];
  edges: { edgeId: number; base: Stress; directional: Stress }[];
  reactions: { nodeId: number; base: Action; directional: Action }[];
  warnings: string[];
  scope: string;
  susResidualKnm: number;
  opeResidualKnm: number;
};
export const crossing = (e: TeeStudy["edges"][number]) => e.base.seRatio > 1 !== e.directional.seRatio > 1;
export function checkTeeStudy(s: TeeStudy, condition: string, mm: number) {
  const vector = (v: Vec3) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  const stress = (r: Stress) =>
    r && [r.seMpa, r.saMpa, r.slMpa, r.seRatio].every(Number.isFinite) && r.saMpa > 0 && r.seRatio >= 0;
  const action = (r: Action, id: number) =>
    r?.nodeId === id && [r.opeForceKn, r.opeMomentKnm, r.susForceKn, r.susMomentKnm].every(vector);
  if (
    !s ||
    s.conditionId !== condition ||
    s.options?.corrosionAllowanceM !== mm / 1000 ||
    !s.joints?.length ||
    !s.joints.every(
      (j) => Number.isInteger(j.nodeId) && Number.isInteger(j.branchEdgeId) && vector(j.stiffnessKnmPerRad),
    ) ||
    !s.edges?.length ||
    !s.edges.every((e) => Number.isInteger(e.edgeId) && stress(e.base) && stress(e.directional)) ||
    new Set(s.edges.map((e) => e.edgeId)).size !== s.edges.length ||
    !Array.isArray(s.reactions) ||
    !s.reactions.every(
      (r) => Number.isInteger(r.nodeId) && action(r.base, r.nodeId) && action(r.directional, r.nodeId),
    ) ||
    new Set(s.reactions.map((r) => r.nodeId)).size !== s.reactions.length ||
    ![s.susResidualKnm, s.opeResidualKnm].every((r) => Number.isFinite(r) && r >= 0 && r <= 1e-6) ||
    !Array.isArray(s.warnings) ||
    !s.scope
  )
    throw Error("Incomplete or mismatched tee study. Recalculate with the current engine.");
  return [...s.edges].sort(
    (a, b) =>
      Number(crossing(b)) - Number(crossing(a)) ||
      Math.max(b.base.seRatio, b.directional.seRatio) - Math.max(a.base.seRatio, a.directional.seRatio),
  );
}

import { LOCATIONS, type StiffnessReview, type StiffnessGroup } from "./station-stiffness.ts";
type Row = { node: number; actionKn: number[] };
type Study = {
  id: string;
  flexibleSteelBases: boolean;
  flexibleEquipment: boolean;
  steelBases: Row[];
  supports: Row[];
};

// Equipment forces are pipe on equipment. The steel solver returns ground on steel,
// so negate those reactions to compare to loads applied to each foundation.
export function checkSpringRanges(review: StiffnessReview, cases: Study[]) {
  const outside = [];
  for (const c of cases)
    for (const group of ["pump", "exchanger", "steelBase"] as StiffnessGroup[]) {
      const base = group === "steelBase";
      if (!(base ? c.flexibleSteelBases : c.flexibleEquipment)) continue;
      const rows = base ? c.steelBases : c.supports;
      for (const kind of ["translation", "rotation"] as const) {
        const { checkedRange } = review.groups[group][kind];
        for (const node of LOCATIONS[group][kind]) {
          const row = rows.find((r) => r.node === node);
          for (let j = kind === "translation" ? 0 : 3; j < (kind === "translation" ? 3 : 6); j++) {
            const value = row?.actionKn[j];
            if (value === undefined || !Number.isFinite(value))
              throw Error("Incomplete spring action at N" + node);
            const load = base ? -value : value;
            if (load < checkedRange.negative || load > checkedRange.positive)
              outside.push({
                case: c.id,
                group,
                node,
                component: ["Fx", "Fy", "Fz", "Mx", "My", "Mz"][j],
                load,
                checkedRange,
              });
          }
        }
      }
    }
  return outside;
}

export function checkStiffnessScope(
  review: StiffnessReview,
  sources: { network: { sha256: string }; frame: { sha256: string } },
) {
  if (
    review.scope.networkSha256 !== sources.network.sha256 ||
    review.scope.frameSha256 !== sources.frame.sha256
  )
    throw Error("Evidence belongs to a different pipe or steel reference.");
}

import { baseResultWarning, type LoadCase, type LoadCaseSet } from "./load-cases.ts";
import type { PipingBundle } from "./types.ts";

/** One modelled vertical spring in one condition. Positive travel is upward. */
export interface HangerTravelRow {
  nodeId: number;
  conditionId: string;
  susCase: string;
  opeCase: string;
  rateKnM: number;
  presetKn?: number;
  opeWithoutPreset?: boolean;
  susFzKn?: number;
  opeFzKn?: number;
  susDzM?: number;
  opeDzM?: number;
  /** Signed change from the same condition's installed SUS position. */
  travelM?: number;
  /** Nonempty means that travel must be withheld, including from stroke checks. */
  warning: string;
}

// A duplicate is ambiguous even if the first row happens to look plausible.
function byNode<T extends { nodeId: number }>(rows: T[] | undefined, z: (row: T) => number) {
  const map = new Map<number, number | undefined>();
  for (const row of rows ?? []) {
    const value = z(row);
    map.set(row.nodeId, !map.has(row.nodeId) && Number.isFinite(value) ? value : undefined);
  }
  return map;
}

function readings(lc?: LoadCase) {
  return {
    dz: byNode(lc?.displacements?.filter(d => !d.bendPoint), d => d.disp?.translationM?.[2]),
    fz: byNode(lc?.reactions, r => r.forceKn?.[2]),
  };
}

export function hangerTravel(bundle: PipingBundle, set: LoadCaseSet): HangerTravelRow[] {
  const { network, evaluation } = bundle;
  const springs = network.nodes.flatMap(node => node.support.kind === "spring" ? [{ node, spring: node.support }] : []);
  if (!springs.length) return [];
  const unique = new Map<number, boolean>();
  for (const { id } of network.nodes) unique.set(id, !unique.has(id));
  const conditions = network.conditions.length ? network.conditions : [{ id: "DEFAULT" }];
  const baseWarning = baseResultWarning(evaluation);
  const rows: HangerTravelRow[] = [];
  for (const { id } of conditions) {
    function primary(type: "SUS" | "OPE" | "EXP") {
      const matches = set.cases.filter(c => c.key === type.toLowerCase() + ":" + id);
      const lc = matches[0];
      return matches.length === 1 && lc.type === type && lc.conditionId === id && !lc.variantOf ? lc : undefined;
    }
    const sus = primary("SUS"), ope = primary("OPE"), exp = primary("EXP");
    const installed = readings(sus), operating = readings(ope);
    const change = byNode(exp?.displacements?.filter(d => !d.bendPoint), d => d.disp?.translationM?.[2]);
    const hasExp = set.cases.some(c => c.key === "exp:" + id);
    const settings = network.stressData?.cases?.[id];
    const opeWithoutPreset = !!settings && typeof settings === "object"
      && "withoutHangerPreset" in settings && settings.withoutHangerPreset === true;
    // buildLoadCases selects one result by id. A second result for that id invalidates the choice.
    const duplicate = conditions.filter(c => c.id === id).length !== 1 || (conditions.length > 1 && [
      evaluation.stress.conditionDisplacements, evaluation.stress.conditionReactions,
    ].some(list => (list?.filter(c => c.conditionId === id).length ?? 0) > 1));

    const stale = network.conditions.length === 1 && evaluation.stress.conditionId !== undefined
      && evaluation.stress.conditionId !== id;
    for (const { node, spring } of springs) {
      const nodeId = node.id;
      const row: HangerTravelRow = {
        nodeId, conditionId: id, susCase: sus?.name ?? "—", opeCase: ope?.name ?? "—",
        rateKnM: spring.rateKnM, presetKn: spring.coldLoadKn, opeWithoutPreset, warning: "",
      };
      rows.push(row);
      const susDzM = installed.dz.get(nodeId), opeDzM = operating.dz.get(nodeId);
      // Rust StressCase::movement treats an explicit zero as prescribed. In contrast,
      // zeros in the legacy node vector are inert. Neither moves a spring seat.
      const motion = settings?.movements?.[nodeId];
      const prescribed = (motion !== undefined && (!Array.isArray(motion) || motion.some(v => v !== null)))
        || node.imposedDisplacementM?.some(v => v !== 0);
      if (!unique.get(nodeId)) {
        row.warning = "Duplicate spring node ID.";
      } else if (duplicate || stale || !id || !sus || !ope) {
        row.warning = "Missing or ambiguous installed SUS / OPE pair.";
      } else if (baseWarning || sus.verified !== true || ope.verified !== true) {
        row.warning = "Unverified. " + (baseWarning || "Recalculate both load cases.");
      } else if (hasExp && exp?.verified !== true) {
        row.warning = "Unverified or ambiguous EXP case.";
      } else if (prescribed) {
        row.warning = "Prescribed motion at a spring is unsupported. Check the seat.";
      } else if (!(Number.isFinite(row.rateKnM) && row.rateKnM > 0)
          || (row.presetKn !== undefined && !Number.isFinite(row.presetKn))) {
        row.warning = "Invalid spring rate or preset.";
      } else if (susDzM === undefined || opeDzM === undefined || !Number.isFinite(opeDzM - susDzM)) {
        row.warning = "Missing or ambiguous vertical displacement.";
      } else {
        const travel = opeDzM - susDzM;
        // Rust also stores this difference in EXP. Check consistency at floating-point
        // precision without substituting the held state or an inter-condition range.
        const dz = change.get(nodeId);
        const roundoff = 4 * Number.EPSILON * Math.max(Math.abs(opeDzM), Math.abs(susDzM), Math.abs(travel));
        if (exp?.displacements && (dz === undefined || Math.abs(dz - travel) > roundoff)) {
          row.warning = "Inconsistent EXP displacement. Recalculate the model.";
          continue;
        }
        row.susDzM = susDzM;
        row.opeDzM = opeDzM;
        row.travelM = travel;
        row.susFzKn = installed.fz.get(nodeId);
        row.opeFzKn = operating.fz.get(nodeId);
      }
    }
  }
  return rows;
}

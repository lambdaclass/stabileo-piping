import { comparisonDialog, duplicateKeys, type Comparison, type Results } from "./comparison-dialog.ts";
import { baseResultWarning } from "./load-cases.ts";
import type { Cell, ReportTable } from "./reports.ts";
import type { BendPoint, PipingNode, Vec3 } from "./types.ts";

type Station = { id: number; name?: string; point?: BendPoint; position: Vec3 };

function stationLabel({ id, name, point }: Station) {
  return [`N${id}`, point && "bend " + point, name].filter(Boolean).join(" · ");
}

/** An untrimmed corner is not a station on a bend. Do not pick a
 * tangent on behalf of someone who selected only the corner number. */
export function stations({ bundle, set }: Results) {
  const bends = new Set<number>();
  for (const c of set.cases) for (const p of c.displacements ?? []) {
    if (p.bendPoint) bends.add(p.nodeId);
  }
  return bundle.network.nodes.flatMap((node: PipingNode): Station[] =>
    bends.has(node.id) ? (["near", "mid", "far"] as const).map(point =>
      ({ id: node.id, name: node.name, position: node.position, point })) : [node]);
}

function vector(v?: Vec3): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

export function stationComparison(source: Results, station: Station): ReportTable {
  const { bundle, set, preview, units } = source;
  const duplicate = duplicateKeys(set);
  const { id, point } = station;
  const rows = set.cases.map(lc => {
    const matches = lc.displacements?.filter(d => d.nodeId === id && d.bendPoint === point) ?? [];
    const missing = duplicate.has(lc.key) ? "Ambiguous load case."
      : matches.length > 1 ? "Duplicate station in this case."
      : !matches.length ? lc.displacementsNA || "No displacement at this station." : "";
    return { lc, missing, d: missing ? undefined : matches[0] };
  });
  // A bend has no single nominal node position to use as a tie breaker.
  const position = point ? rows.find(r => r.d)?.d?.positionM : station.position;
  const mismatch = rows.some(({ d }) => d && (!vector(position) || !vector(d.positionM) ||
    !d.positionM.every((v, i) => v === position[i])));
  const hold = bundle.evaluation.unlinkedPreview ? "Saved results are not linked to this model."
    : mismatch ? "Station coordinates differ. Recalculate before comparison." : "";
  const axes = ["X", "Y", "Z"];
  const location = !hold && position && units.head("Station XYZ", "length") + " " +
    position.map(v => Number(units.value("length", v).toPrecision(10))).join(", ") + ".";
  return {
    title: `${bundle.network.name} · ${stationLabel(station)} · All cases`,
    caption: [
      preview && "Saved preview.", hold || location,
      "Global axes, Z up. EXP between operating conditions uses the signed change in position. — means unavailable.",
      baseResultWarning(bundle.evaluation), set.actionNote,
    ].filter(Boolean).join(" "),
    columns: ["Case", "Motion", ...axes.map(a => units.head("D" + a, "displacement")),
      ...axes.map(a => units.head("R" + a, "rotation")), "Basis and review"],
    numeric: [2, 3, 4, 5, 6, 7],
    rows: rows.map(({ lc, d, missing }) => {
      const { translationM, rotationRad } = d?.disp ?? {};
      const first: Cell = { text: lc.name + " " + lc.type };
      let values: string[];
      let reason = hold || missing;
      if (!reason && vector(translationM) && vector(rotationRad)) {
        first.caseTarget = { id, point, caseKey: lc.key, caseName: lc.name, report: "displacements" };
        values = [...translationM.map(v => units.fmt("displacement", v)), ...rotationRad.map(v => units.fmt("rotation", v))];
      } else {
        reason ||= "Incomplete motion components.";
        values = Array<string>(6).fill("—");
      }
      const note: Cell = { text: [
        reason, lc.verified !== true && (lc.displacementCombo ? "Unverified operating range." : "Unverified load case."),
        lc.type === "OPE" && lc.conditionId ? lc.conditionId : lc.description,
      ].filter(Boolean).join(" ") };
      if (reason || lc.verified !== true) note.tone = "warn";
      return [first, { text: lc.displacementCombo ?? lc.combo }, ...values.map(text => ({ text })), note];
    }),
  };
}

export function compareStationCases(source: Comparison) {
  comparisonDialog(source, "station", stations(source), stationLabel, stationComparison, query => {
    const ref = /^n?(\d+)(?:\s+(near|mid|far))?$/i.exec(query);
    const tag = query.toLowerCase();
    return s => ref ? s.id === Number(ref[1]) && (!ref[2] || s.point === ref[2].toLowerCase())
      : (s.name ?? "").toLowerCase().includes(tag);
  });
}

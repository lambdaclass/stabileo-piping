import type { PipingBundle, PipingEdge, PipingNetwork, Vec3 } from "./types.ts";

/**
 * Pipe quantities of two revisions compared by DN, schedule and material.
 *
 * Length base: the distance between the two nodes of each `pipe` edge, i.e. the same value the
 * engine's BOM uses (`PipingNetwork::edge_length` in `piping-interop`).
 * - valves, pumps and imported rigid links are outside the bare pipe schedule.
 * - bend arcs are not added and fitting take-out is not deducted: a bend is measured by the straight
 *   distance between its nodes, exactly as the BOM does, and flanges, gaskets or weld overlays are
 *   not part of the length;
 * - an edge with a missing node, a self loop, or a run of 1e-6 m or less is ignored, as the BOM does;
 * - mass requires density and either a recorded section or an exact catalog lookup per run.
 *   Never approximate an unknown schedule, nor substitute a catalog value for a bad override.
 */

/** Comparison state of one (DN, schedule, material) group. */
export type QuantityState = "added" | "removed" | "changed" | "unchanged";

export interface QuantityRow {
  dn: number;
  schedule: string;
  /** Material ID as recorded on the edges; grouping key, so unrelated IDs never merge. */
  material: string;
  /** Name of the material spec when the network resolves the ID. */
  materialName?: string;
  /** Compares run count, length and mass (including changes in availability). */
  state: QuantityState;
  runsBefore: number;
  runsAfter: number;
  deltaRuns: number;
  lengthBeforeM: number;
  lengthAfterM: number;
  deltaLengthM: number;
  /** Null when any run of that revision has no reliable mass; never estimated. */
  massBeforeKg: number | null;
  massAfterKg: number | null;
  /** Null unless both sides report a mass. */
  deltaMassKg: number | null;
}

interface Group {
  dn: number;
  schedule: string;
  material: string;
  runs: number;
  lengthM: number;
  /** Null as soon as one run of the group has no reliable mass. */
  massKg: number | null;
}

const LENGTH_EPSILON_M = 1e-6;

function round6(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

function groupKey(dn: number, schedule: string, material: string): string {
  return JSON.stringify([dn, schedule, material]);
}

export type MetalArea = (dn: number, schedule: string) => number | undefined;
function unitMassKgM(network: PipingNetwork, edge: PipingEdge, catalog?: MetalArea): number | null {
  const section = network.stressData?.sections?.[String(edge.id)];
  const density = network.materials?.[edge.material]?.densityKgM3;
  if (!Number.isFinite(density) || density <= 0) return null;
  if (!section) {
    if (edge.kind.kind !== "pipe") return null;
    const area = catalog?.(edge.kind.dn, edge.kind.schedule);
    return area && area > 0 && Number.isFinite(area) ? area * density : null;
  }
  const odM = section.odM;
  const wallM = section.wallM;
  if (!Number.isFinite(odM) || !Number.isFinite(wallM)) return null;
  if (odM <= 0 || wallM <= 0 || 2 * wallM >= odM) return null;
  const idM = odM - 2 * wallM;
  return (Math.PI / 4) * (odM * odM - idM * idM) * density;
}

function accumulate(bundle: PipingBundle, catalog?: MetalArea): Map<string, Group> {
  const network = bundle.network;
  const positions = new Map<number, Vec3>();
  for (const node of network.nodes ?? []) {
    if (positions.has(node.id)) throw new Error("Duplicate node ID in a revision: " + node.id + ".");
    positions.set(node.id, node.position);
  }

  const groups = new Map<string, Group>();
  const seen = new Set<number>();
  for (const edge of network.edges ?? []) {
    if (seen.has(edge.id)) throw new Error("Duplicate edge ID in a revision: " + edge.id + ".");
    seen.add(edge.id);
    if (edge.kind?.kind !== "pipe" || network.stressData?.inlineComponents?.[edge.id] || network.stressData?.sections?.[edge.id]?.rigidMassKg != null) continue;
    const start = positions.get(edge.from);
    const end = positions.get(edge.to);
    if (!start || !end) continue;
    const lengthM = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
    if (!Number.isFinite(lengthM) || lengthM <= LENGTH_EPSILON_M) continue;

    const key = groupKey(edge.kind.dn, edge.kind.schedule, edge.material);
    let group = groups.get(key);
    if (!group) {
      group = {
        dn: edge.kind.dn,
        schedule: edge.kind.schedule,
        material: edge.material,
        runs: 0,
        lengthM: 0,
        massKg: 0,
      };
      groups.set(key, group);
    }
    group.runs += 1;
    group.lengthM += lengthM;
    const unitMass = unitMassKgM(network, edge, catalog);
    group.massKg = group.massKg === null || unitMass === null ? null : group.massKg + unitMass * lengthM;
  }
  return groups;
}

function materialNameOf(network: PipingNetwork, material: string): string | undefined {
  const name = network.materials?.[material]?.name;
  return name && name.trim() ? name : undefined;
}

export function compareQuantities(before: PipingBundle, after: PipingBundle, catalog?: MetalArea): QuantityRow[] {
  const baseline = accumulate(before, catalog);
  const current = accumulate(after, catalog);
  const rows: QuantityRow[] = [];

  for (const key of new Set([...baseline.keys(), ...current.keys()])) {
    const left = baseline.get(key);
    const right = current.get(key);
    const source = right ?? left!;
    const runsBefore = left?.runs ?? 0;
    const runsAfter = right?.runs ?? 0;
    const lengthBeforeM = round6(left?.lengthM ?? 0);
    const lengthAfterM = round6(right?.lengthM ?? 0);
    const deltaRuns = runsAfter - runsBefore;
    const deltaLengthM = round6(lengthAfterM - lengthBeforeM);
    const massBeforeKg = !left ? 0 : left.massKg === null ? null : round6(left.massKg);
    const massAfterKg = !right ? 0 : right.massKg === null ? null : round6(right.massKg);
    const state: QuantityState = !left
      ? "added"
      : !right
        ? "removed"
        : deltaRuns === 0 && deltaLengthM === 0 && massBeforeKg === massAfterKg
          ? "unchanged"
          : "changed";

    rows.push({
      dn: source.dn,
      schedule: source.schedule,
      material: source.material,
      materialName: materialNameOf(after.network, source.material) ?? materialNameOf(before.network, source.material),
      state,
      runsBefore,
      runsAfter,
      deltaRuns,
      lengthBeforeM,
      lengthAfterM,
      deltaLengthM,
      massBeforeKg,
      massAfterKg,
      deltaMassKg:
        massBeforeKg === null || massAfterKg === null ? null : round6(massAfterKg - massBeforeKg),
    });
  }

  return rows.sort(
    (a, b) =>
      a.dn - b.dn ||
      a.schedule.localeCompare(b.schedule, "en", { numeric: true }) ||
      a.material.localeCompare(b.material, "en", { numeric: true }),
  );
}

const CSV_HEADER = [
  "DN",
  "Schedule",
  "Material",
  "Material name",
  "State",
  "Runs before",
  "Runs after",
  "Runs delta",
  "Length before (m)",
  "Length after (m)",
  "Length delta (m)",
  "Mass before (kg)",
  "Mass after (kg)",
  "Mass delta (kg)",
];

/** RFC 4180 cell, with a leading apostrophe when a spreadsheet would run the text as a formula. */
export function spreadsheetText(value: string): string {
  return /^\s*[=+\-@＝＋－＠\t\r]/.test(value) ? "'" + value : value;
}

export function textCell(value: string): string {
  const guarded = spreadsheetText(value);
  return /[",\n\r]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
}

function numberCell(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "";
  return value === Number(value.toFixed(3)) ? value.toFixed(3) : value.toFixed(6);
}

function dnCell(value: number): string {
  return Number.isFinite(value) ? String(value) : "";
}

export function quantitiesCsv(rows: QuantityRow[]): string {
  const lines = [CSV_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        dnCell(row.dn),
        textCell(row.schedule),
        textCell(row.material),
        textCell(row.materialName ?? ""),
        textCell(row.state),
        String(row.runsBefore),
        String(row.runsAfter),
        String(row.deltaRuns),
        numberCell(row.lengthBeforeM),
        numberCell(row.lengthAfterM),
        numberCell(row.deltaLengthM),
        numberCell(row.massBeforeKg),
        numberCell(row.massAfterKg),
        numberCell(row.deltaMassKg),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

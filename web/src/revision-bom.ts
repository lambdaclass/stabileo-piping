import type { PipingNetwork } from "./types.ts";
import { textCell, type QuantityState } from "./revision-quantities.ts";

const supportNames = {
  anchor: "Anchor", rest: "Sliding rest", guide: "Guide", lineStop: "Line stop",
  spring: "Spring", flexible: "Flexible restraint",
};

export const bomSections = {
  flangeSpan: "Flange spans", inlineSpan: "Inline component spans", fitting: "Fittings", valve: "Valves", pump: "Pumps", support: "Supports", insulation: "Insulation",
};

type Section = keyof typeof bomSections;
type MassBasis = "estimated" | "entered" | "mixed" | "calculated" | "unavailable";

interface BomGroup {
  section: Section;
  item: string;
  specification: string;
  unit: "ea" | "m";
  quantity: number;
  massKg: number | null;
  basis: MassBasis;
  volumeM3?: number;
}

export interface BomChange {
  group: BomGroup;
  state: QuantityState;
  quantity: number[];
  massKg: (number | null)[];
  volumeM3?: number[];
  basisBefore?: MassBasis;
  basisAfter?: MassBasis;
}

interface Equipment {
  kind: "valve" | "pump" | "flangeSpan" | "inlineSpan";
  dn: number;
  schedule: string;
  count: number;
  totalMassKg: number;
}
interface Fitting {
  description: string;
  primaryDn: number;
  secondaryDn?: number;
  materialName: string;
  schedule: string;
  count: number;
  totalMassKg: number;
}
interface Bom {
  fittings: Fitting[];
  valvesAndPumps: Equipment[];
  supports: {category: keyof typeof supportNames; count: number}[];
  insulation: {thicknessMm: number; densityKgM3: number; totalLengthM: number; volumeM3: number; totalMassKg: number}[];
}

// Use the freshly generated BOM totals. The bare pipe view separately uses
// as-entered wall dimensions and avoids fallback schedules.
function index(data: unknown, network: PipingNetwork) {
  const b = (data as {bom?: Bom})?.bom;
  if (!b || ![b.fittings, b.valvesAndPumps, b.supports, b.insulation].every(Array.isArray))
    throw new Error("Incomplete material list. Rebuild the workbench engine.");
  const groups = new Map<string, BomGroup>();
  function add(key: unknown[], group: BomGroup) {
    const id = JSON.stringify([group.section, ...key]);
    if (groups.has(id)) throw new Error("Ambiguous material list group: " + group.item);
    const nonnegative = (v?: number) => typeof v === "number" && Number.isFinite(v) && v >= 0;
    if (!nonnegative(group.quantity) || (group.unit === "ea" && !Number.isSafeInteger(group.quantity)) ||
        (group.section === "insulation" && !nonnegative(group.volumeM3)))
      throw new Error("Invalid quantity in material list: " + group.item);
    if (group.massKg === null || !nonnegative(group.massKg)) {
      group.massKg = null;
      group.basis = "unavailable";
    }
    groups.set(id, group);
  }
  for (const f of b.fittings) {
    if (typeof f.description !== "string" || typeof f.materialName !== "string" ||
        typeof f.schedule !== "string" || !Number.isSafeInteger(f.primaryDn) ||
        (f.secondaryDn != null && !Number.isSafeInteger(f.secondaryDn)))
      throw new Error("Invalid fitting in material list.");
    // The engine's description includes the angle for custom bends.
    const dn = f.primaryDn + (f.secondaryDn == null ? "" : " × " + f.secondaryDn);
    add([f.description, f.primaryDn, f.secondaryDn, f.schedule, f.materialName], {
      section: "fitting", item: f.description, specification: "DN " + dn + " · Sch " + f.schedule + " · " + f.materialName,
      unit: "ea", quantity: f.count, massKg: f.totalMassKg, basis: "estimated",
    });
  }
  // The engine substitutes an estimated gate-valve mass for each nonpositive input.
  const entered = new Map<string, number>();
  const valveKey = (dn: number, schedule: string) => JSON.stringify([dn, schedule]);
  const positions = new Map(network.nodes.map(n => [n.id, n.position]));
  for (const {kind, from, to} of network.edges) {
    if (kind.kind !== "valve" || (kind.massKg ?? 0) <= 0) continue;
    // Match generateBom's length cutoff when classifying the source of valve weights.
    const a = positions.get(from), b = positions.get(to);
    if (!a || !b) continue;
    const length = Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
    if (!Number.isFinite(length) || length <= 1e-6) continue;
    const key = valveKey(kind.dn, kind.schedule);
    entered.set(key, (entered.get(key) ?? 0) + 1);
  }
  for (const e of b.valvesAndPumps) {
    const span = e.kind === "flangeSpan" || e.kind === "inlineSpan";
    if ((!span && e.kind !== "valve" && e.kind !== "pump") || !Number.isSafeInteger(e.dn) || typeof e.schedule !== "string")
      throw new Error("Unknown equipment in material list.");
    const count = span ? e.count : e.kind === "valve" ? entered.get(valveKey(e.dn, e.schedule)) ?? 0 : 0;
    add([e.dn, e.schedule], {
      section: e.kind, item: {pump:"Pump", valve:"Valve", flangeSpan:"Flange span", inlineSpan:"Inline component span"}[e.kind], specification: "DN " + e.dn + " · Sch " + e.schedule,
      unit: "ea", quantity: e.count, massKg: e.totalMassKg, basis: count === 0 ? "estimated" : count === e.count ? "entered" : "mixed",
    });
  }
  for (const s of b.supports) {
    if (!Object.hasOwn(supportNames, s.category)) throw new Error("Unknown support in material list.");
    add([s.category], {
      section: "support", item: supportNames[s.category], specification: "Support",
      unit: "ea", quantity: s.count, massKg: null, basis: "unavailable",
    });
  }
  for (const i of b.insulation) {
    if (!Number.isFinite(i.thicknessMm) || !Number.isFinite(i.densityKgM3))
      throw new Error("Invalid insulation in material list.");
    // Rust groups the thickness and density to a hundredth before aggregation.
    add([Math.round(i.thicknessMm*100), Math.round(i.densityKgM3*100)], {
      section: "insulation", item: "Insulation", specification: i.thicknessMm + " mm · " + i.densityKgM3 + " kg/m³",
      unit: "m", quantity: i.totalLengthM, volumeM3: i.volumeM3, massKg: i.totalMassKg, basis: "calculated",
    });
  }
  return groups;
}

const difference = (a: number, b: number) => [a, b, Number((b - a).toFixed(6))];

export function compareBom(oldBom: unknown, newBom: unknown, oldNet: PipingNetwork, newNet: PipingNetwork): BomChange[] {
  const a = index(oldBom, oldNet), b = index(newBom, newNet);
  const rows: BomChange[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(id), right = b.get(id);
    const group = right ?? left!;
    const quantity = difference(left?.quantity ?? 0, right?.quantity ?? 0);
    const volumeM3 = group.section === "insulation" ? difference(left?.volumeM3 ?? 0, right?.volumeM3 ?? 0) : undefined;
    // A missing group contributes zero. The engine never provides support weights.
    const absent = group.section === "support" ? null : 0;
    const prev = left ? left.massKg : absent, next = right ? right.massKg : absent;
    const massKg = prev === null || next === null ? [prev, next, null] : difference(prev, next);
    const state = !left ? "added" : !right ? "removed"
      : quantity[2] || volumeM3?.[2] || prev !== next || left.basis !== right.basis ? "changed" : "unchanged";
    rows.push({group, state, quantity, volumeM3, massKg, basisBefore: left?.basis, basisAfter: right?.basis});
  }
  const sections = Object.keys(bomSections);
  return rows.sort(({group:x}, {group:y}) => sections.indexOf(x.section) - sections.indexOf(y.section) ||
    x.item.localeCompare(y.item, "en", {numeric:true}) || x.specification.localeCompare(y.specification, "en", {numeric:true}));
}

export function bomChangesCsv(rows: BomChange[]) {
  const lines = ["Section,Item,Specification,State,Unit,Baseline,Current,Delta,Mass before (kg),Mass after (kg),Mass delta (kg),Basis before,Basis after,Volume before (m3),Volume after (m3),Volume delta (m3)"];
  for (const {group:g, state, quantity, massKg, basisBefore, basisAfter, volumeM3} of rows) {
    lines.push([g.section, textCell(g.item), textCell(g.specification), state, g.unit, ...quantity,
      ...massKg, basisBefore, basisAfter, ...(volumeM3 ?? [null,null,null])].join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

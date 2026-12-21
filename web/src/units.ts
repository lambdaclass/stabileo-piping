/**
 * Display units. The engine works in SI; these only convert what a table shows.
 *
 * English units follow the CAESAR II "English" set: in, psi, °F, lb, ft·lb, deg.
 */
export type UnitSystem = "SI" | "English";

export type Quantity =
  | "length"        // coordinates, m | ft
  | "displacement"  // mm | in
  | "rotation"      // deg | deg
  | "force"         // kN | lb
  | "moment"        // kN·m | ft·lb
  | "stress"        // MPa | psi
  | "pressure"      // bar g | psi g
  | "temperature"   // °C | °F
  | "stiffness"     // kN/m | lb/in
  | "diameter";     // mm | in

interface UnitDef {
  label: string;
  /** SI base value (m, m, rad, kN, kN·m, MPa, Pa, °C, kN/m, m) → displayed value. */
  convert: (v: number) => number;
  digits: number;
}

const LB_PER_KN = 224.80894;
const FTLB_PER_KNM = 737.56215;
const PSI_PER_MPA = 145.03774;
const PSI_PER_PA = PSI_PER_MPA / 1e6;
const IN_PER_M = 39.370079;
const FT_PER_M = 3.2808399;
const LBIN_PER_KNM = LB_PER_KN / IN_PER_M;
const RAD_TO_DEG = 180 / Math.PI;

const UNITS: Record<UnitSystem, Record<Quantity, UnitDef>> = {
  SI: {
    length: { label: "m", convert: (v) => v, digits: 3 },
    displacement: { label: "mm", convert: (v) => v * 1000, digits: 2 },
    rotation: { label: "deg", convert: (v) => v * RAD_TO_DEG, digits: 4 },
    force: { label: "kN", convert: (v) => v, digits: 2 },
    moment: { label: "kN·m", convert: (v) => v, digits: 2 },
    stress: { label: "MPa", convert: (v) => v, digits: 1 },
    pressure: { label: "bar g", convert: (v) => v / 1e5, digits: 2 },
    temperature: { label: "°C", convert: (v) => v, digits: 1 },
    stiffness: { label: "kN/m", convert: (v) => v, digits: 1 },
    diameter: { label: "mm", convert: (v) => v * 1000, digits: 1 },
  },
  English: {
    length: { label: "ft", convert: (v) => v * FT_PER_M, digits: 3 },
    displacement: { label: "in", convert: (v) => v * IN_PER_M, digits: 3 },
    rotation: { label: "deg", convert: (v) => v * RAD_TO_DEG, digits: 4 },
    force: { label: "lb", convert: (v) => v * LB_PER_KN, digits: 0 },
    moment: { label: "ft·lb", convert: (v) => v * FTLB_PER_KNM, digits: 0 },
    stress: { label: "psi", convert: (v) => v * PSI_PER_MPA, digits: 0 },
    pressure: { label: "psi g", convert: (v) => v * PSI_PER_PA, digits: 1 },
    temperature: { label: "°F", convert: (v) => v * 1.8 + 32, digits: 1 },
    stiffness: { label: "lb/in", convert: (v) => v * LBIN_PER_KNM, digits: 0 },
    diameter: { label: "in", convert: (v) => v * IN_PER_M, digits: 3 },
  },
};

export class Units {
  readonly system: UnitSystem;
  constructor(system: UnitSystem) { this.system = system; }

  label(q: Quantity): string {
    return UNITS[this.system][q].label;
  }

  value(q: Quantity, si: number): number {
    return UNITS[this.system][q].convert(si);
  }

  /** Formatted display value, or "—" for a missing / non-finite input. */
  fmt(q: Quantity, si: number | undefined, digits?: number): string {
    if (si === undefined || !Number.isFinite(si)) return "—";
    const def = UNITS[this.system][q];
    const v = def.convert(si);
    const d = digits ?? def.digits;
    const out = v.toFixed(d);
    // Avoid "-0.00".
    return /^-0(\.0+)?$/.test(out) ? out.slice(1) : out;
  }

  /** Header text "Name (unit)". */
  head(name: string, q: Quantity): string {
    return `${name} (${this.label(q)})`;
  }

  describe(): string {
    return this.system === "SI" ? "m / mm · kN · kN·m · MPa · bar · °C" : "ft / in · lb · ft·lb · psi · °F";
  }
}

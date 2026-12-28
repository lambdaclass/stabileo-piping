// The surge command uses ModalOptions::default for the participation target.
// Preserve the raw fractions. Display precision must not decide the warning.
const axes = ["x","y","z"] as const;
export type ModalMass = Record<typeof axes[number] | "target", number>;

export function readModalMass(value: unknown): ModalMass | null {
  if (value == null) return null;
  const mass = value as ModalMass;
  if (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4 ||
      mass.target !== 0.9 || axes.some(k => !Number.isFinite(mass[k]) || mass[k] < 0 || mass[k] > 1))
    throw Error("Invalid cumulative modal mass or target. Repeat the event with the current engine.");
  return { x:mass.x, y:mass.y, z:mass.z, target:mass.target };
}

export function massSummary(value: unknown) {
  const m = readModalMass(value);
  if (!m) return { text:"Modal mass unavailable", warning:"Review modal mass · No record" };
  const below = axes.filter(k => m[k] < m.target).map(k => k.toUpperCase());
  const target = (100*m.target).toFixed(0) + "%";
  const percent = (fraction:number) => {
    const shown = (fraction*100).toFixed(1);
    return fraction < m.target && Number(shown) >= 100*m.target ? "<"+target : shown+"%";
  };
  return {
    text:axes.map(k => k.toUpperCase()+" "+percent(m[k])).join(" · "),
    warning:below.length ? "Review modal mass · "+below.join(", ")+" below "+target+" target" : ""
  };
}

// Copy the original binary64 fractions with round-trip decimal precision.
// Four blanks distinguish missing evidence from a measured zero.
export const massColumns = "modal_mass_x,modal_mass_y,modal_mass_z,modal_mass_target";
export function massValues(value: unknown): string {
  const m = readModalMass(value);
  return m ? [m.x,m.y,m.z,m.target].join(",") : ",,,";
}

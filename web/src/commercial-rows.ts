export const units = {
  Translation: "mm",
  Rotation: "°",
  Force: "kN",
  "End force": "kN",
  "End moment": "kN·m",
  "End S_L": "MPa",
  "End S_E": "MPa",
  Moment: "kN·m",
  S_L: "MPa",
  S_E: "MPa",
  S_h: "MPa",
  S_A: "MPa",
  SIF: "factor",
} as const;
export type Quantity = keyof typeof units;
export type Limits = Partial<Record<Quantity, number>>;
export type Row = {
  node: number;
  to: number | null;
  quantity: Quantity;
  partialEnds?: [positive: number, printed: number];
  reference: number[];
  calculated: number[];
};

export function difference(r: Row, limits: Limits) {
  if (
    !Object.hasOwn(units, r.quantity) ||
    ![1, 3].includes(r.reference.length) ||
    r.reference.length !== r.calculated.length ||
    ![...r.reference, ...r.calculated].every(Number.isFinite)
  )
    throw Error("Incomplete or non-finite reference or calculated values.");
  const delta = r.calculated.map((x, i) => x - r.reference[i]),
    error = Math.hypot(...delta),
    threshold = limits[r.quantity];
  if (!Number.isFinite(error) || (threshold !== undefined && (!Number.isFinite(threshold) || threshold < 0)))
    throw Error("Invalid error or tolerance.");
  return { delta, error, above: r.partialEnds || threshold === undefined ? null : error > threshold };
}

export const isEndAction = (r: Row) => r.quantity === "End force" || r.quantity === "End moment";
export const isEndpoint = (r: Row) => isEndAction(r) || r.quantity === "End S_L" || r.quantity === "End S_E";
export const locationLabel = (r: Row) =>
  "N" + r.node + (r.to === null ? "" : (isEndpoint(r) ? " → N" : "–N") + r.to);

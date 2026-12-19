/** ASME B36.10M / B36.19M DN (mm) to outside diameter (m). */
const ASME_DN_OD_M: Record<number, number> = {
  15: 0.0213,
  20: 0.0267,
  25: 0.0334,
  32: 0.0422,
  40: 0.0483,
  50: 0.0603,
  65: 0.073,
  80: 0.0889,
  90: 0.1016,
  100: 0.1143,
  125: 0.1413,
  150: 0.1683,
  200: 0.2191,
  250: 0.2731,
  300: 0.3239,
  350: 0.3556,
  400: 0.4064,
  450: 0.4572,
  500: 0.508,
  550: 0.5588,
  600: 0.6096,
  650: 0.6604,
  700: 0.7112,
  750: 0.762,
  800: 0.8128,
  900: 0.9144,
  1000: 1.016,
  1200: 1.2192,
};

export function getPipeOdM(dn: number): number {
  const exact = ASME_DN_OD_M[dn];
  if (exact !== undefined) return exact;
  return Math.max(0.02, (dn / 1000) * 1.07 + 0.006);
}

/** ASME B36.10 outside diameter for a tabulated DN, or undefined. Never approximated. */
export function exactPipeOdM(dn: number): number | undefined {
  return ASME_DN_OD_M[dn];
}

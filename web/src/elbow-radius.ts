/**
 * 90° long-radius elbow centre-to-end A (mm) of ASME B16.9-2012 Table 1 for the sizes this app
 * offers, keyed by DN. Copied from the engine's table (piping-ir catalog B16_9_LONG_RADIUS_MM).
 */
const LONG_RADIUS_MM: Record<number, number> = {
  25: 38, 40: 57, 50: 76, 65: 95, 80: 114, 100: 152, 125: 190, 150: 229, 200: 305,
  250: 381, 300: 457, 350: 533, 400: 610, 450: 686, 500: 762, 600: 914,
};

/** Long-radius (1.5D) elbow bend radius for a DN, in metres; 0 when the size is not tabulated. */
export function longRadiusM(dn: number): number {
  return (LONG_RADIUS_MM[dn] ?? 0) / 1000;
}

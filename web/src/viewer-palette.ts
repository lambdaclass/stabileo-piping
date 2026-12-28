import type { PartColor } from "./viewer-parts.ts";

// Model-mode palette (sRGB).
export const HEX = {
  pipe: 0x87919b,
  weld: 0x56606b,
  flange: 0x7c8690,
  bolt: 0x30353b,
  gasket: 0x1d242c,
  valveBody: 0x35628f,
  reliefBody: 0xb0372f,
  rigid: 0x8a6c42,
  rigidWeightless: 0xb8a882,
  handwheel: 0xc23b2c,
  actuator: 0xa9bbcc,
  spring: 0x6f7d8b,
  pumpCasing: 0x2c7a6c,
  motor: 0x3b4855,
  couplingGuard: 0xd9a21b,
  baseplate: 0x5d6873,
  vessel: 0xc8d0d8,
  vesselSkirt: 0x7f8a95,
  insulation: 0xe7e1cf,
  post: 0x8b949d,
  supportPlate: 0x48525d,
  flowArrow: 0xf3f6f9,
  closedMarker: 0xd7261e,
} as const;

export function fixed(hex: number): PartColor {
  return { kind: "fixed", hex };
}

export function edgeColor(edgeId: number, role: "pipe" | "body", modelHex: number): PartColor {
  return { kind: "edge", edgeId, role, modelHex };
}

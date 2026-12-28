/** Adjustable Studio lighting: user gains over the built-in rig and a turn of the rig about vertical. */
export interface LightingOptions {
  /** Key (main, shadow-casting) light, percent of the built-in intensity. */
  keyLight: number;
  /** Fill light, percent of the built-in intensity. */
  fillLight: number;
  /** Turn of key and fill about the vertical axis, degrees. Positive is counter-clockwise seen from above. */
  lightAzimuth: number;
}

export const DEFAULT_LIGHTING: Readonly<LightingOptions> = { keyLight: 100, fillLight: 100, lightAzimuth: 0 };
export const LIGHTING_KEYS = ["keyLight", "fillLight", "lightAzimuth"] as const;
export type LightingKey = typeof LIGHTING_KEYS[number];
export const LIGHTING_RANGE: Readonly<Record<LightingKey, readonly [min: number, max: number, step: number]>> = {
  keyLight: [0, 200, 5],
  fillLight: [0, 200, 5],
  lightAzimuth: [-180, 180, 5],
};

/** A finite value inside the control range; anything else (an old saved view, a bad file) is the default. */
export function lightingValue(key: LightingKey, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LIGHTING[key];
  const [min, max] = LIGHTING_RANGE[key];
  return Math.min(max, Math.max(min, value));
}

/** Complete, bounded lighting from any stored display record. */
export function sanitizeLighting(source: Partial<Record<LightingKey, unknown>> | undefined): LightingOptions {
  return {
    keyLight: lightingValue("keyLight", source?.keyLight),
    fillLight: lightingValue("fillLight", source?.fillLight),
    lightAzimuth: lightingValue("lightAzimuth", source?.lightAzimuth),
  };
}

export function isDefaultLighting(l: LightingOptions): boolean {
  return LIGHTING_KEYS.every(key => l[key] === DEFAULT_LIGHTING[key]);
}

export function formatLighting(key: LightingKey, value: number): string {
  if (key !== "lightAzimuth") return `${Math.round(value)} %`;
  const deg = Math.round(value);
  return `${deg > 0 ? "+" : deg < 0 ? "−" : ""}${Math.abs(deg)}°`;
}

/**
 * Key and fill intensities. `adjust` is false outside the Studio model view, where the
 * built-in rig stays untouched so result colours and the technical styles read the same.
 */
export function lightIntensities(inspection: boolean, adjust: boolean, l: LightingOptions): { key: number; fill: number } {
  const key = inspection ? 2.15 : 1.8;
  const fill = inspection ? 0.86 : 0.28;
  return adjust ? { key: key * l.keyLight / 100, fill: fill * l.fillLight / 100 } : { key, fill };
}

/** Horizontal light offset turned about the vertical axis. Zero degrees returns the input exactly. */
export function turnOffset(x: number, y: number, degrees: number): [number, number] {
  if (!degrees) return [x, y];
  const a = degrees * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
}

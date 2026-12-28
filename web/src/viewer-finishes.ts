/**
 * Studio surface finishes of the 3-D viewer.
 *
 * Illustrative only: a finish is derived from the recorded material name or grade of a run and
 * from the drawing role of a part. Nothing here is analysis data, and nothing is assumed when the
 * model records no recognisable material: such a run keeps the neutral steel finish.
 *
 * A finish is a pair of scales applied to the roughness and metalness of the shared batch
 * material, so the view styles that tune those materials keep working and no draw call is added.
 */

/** Visual family of a pipe material. `unknown` means the model does not say. */
export type SteelClass = "stainless" | "carbon" | "alloy" | "galvanized" | "unknown";

/** Batch a part is drawn in. Mirrors the shaded members of the viewer's `Finish`. */
export type FinishBatch = "metal" | "paint" | "support";

/** [roughness scale, metalness scale] relative to the batch material. */
export type SurfaceScale = readonly [number, number];

export const NEUTRAL_SURFACE: SurfaceScale = [1, 1];

const GRADE_CLASS: Record<string, SteelClass> = {
  a106grb: "carbon", a106grc: "carbon", a53grb: "carbon", a333gr6: "carbon",
  api5lgrb: "carbon", api5lx52: "carbon",
  a335p11: "alloy", a335p22: "alloy", a335p5: "alloy", a335p9: "alloy", a335p91: "alloy",
  a312tp304: "stainless", a312tp304l: "stainless", a312tp316: "stainless", a312tp316l: "stainless",
  a312tp321: "stainless", a312tp347: "stainless",
};

const squash = (text: string | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Classifies a material from its catalogue grade first and its free-text name second.
 * A coating named in the text wins over the base metal, because it is what the surface shows.
 */
export function steelClassOf(material: { name?: string; grade?: string } | undefined): SteelClass {
  if (!material) return "unknown";
  const name = (material.name ?? "").toLowerCase();
  if (/galvani[sz]|galvanizad|\bhdg\b|zinc[- ]coated/.test(name)) return "galvanized";
  const grade = squash(material.grade);
  if (Object.hasOwn(GRADE_CLASS, grade)) return GRADE_CLASS[grade];
  const flat = squash(name);
  if (/stainless|inox|austenitic|duplex|a312|a358|a376|tp(304|316|321|347|310|317)|\bss[- ]?(304|316|321|347)l?\b/.test(name)
    || /a312tp|tp3(04|16|21|47)/.test(flat)) return "stainless";
  if (/a335|crmo|chromemoly|chromiummolybdenum/.test(flat) || /cr[- .0-9]*mo\b/.test(name)) return "alloy";
  if (/a106|a53gr|a333|api5l|carbonsteel|aceroalcarbono/.test(flat)) return "carbon";
  return "unknown";
}

/** Bare pipe wall by steel family. */
const PIPE_SURFACE: Record<SteelClass, SurfaceScale> = {
  stainless: [0.72, 1.45],
  carbon: [1.35, 0.85],
  alloy: [1.55, 0.8],
  galvanized: [1.75, 1.2],
  unknown: NEUTRAL_SURFACE,
};

/** Studio tint of a bare pipe wall. Absent: the palette colour of the view applies. */
const PIPE_TINT: Partial<Record<SteelClass, number>> = {
  stainless: 0xc9d4db,
  galvanized: 0xaab7bf,
  alloy: 0x7aa3b8,
};

/** Parts by drawing role, keyed by the name of their colour in the component palette. */
const ROLE_SURFACE: Record<FinishBatch, Record<string, SurfaceScale>> = {
  metal: {
    weld: [1.7, 0.9],
    flange: [1.2, 1.05],
    bolt: [1.5, 1.1],
    gasket: [2.2, 0],
    spring: [0.9, 1],
    vessel: [1.15, 0.9],
    supportPlate: [1.4, 1],
  },
  paint: {
    valveBody: [0.85, 1],
    reliefBody: [0.85, 1],
    pumpCasing: [0.85, 1],
    motor: [0.9, 1],
    rigid: [1.1, 1],
    rigidWeightless: [1.1, 1],
    handwheel: [0.7, 1],
    couplingGuard: [0.7, 1],
    actuator: [0.75, 1.5],
    baseplate: [1.5, 0.5],
    vesselSkirt: [1.5, 0.5],
    supportPlate: [1.4, 0.8],
    bolt: [1.4, 2],
    spring: [0.9, 2],
    gasket: [2.2, 0],
  },
  support: {
    post: [1.2, 1.2],
    supportPlate: [1.45, 0.8],
    spring: [0.9, 1.3],
    bolt: [1.4, 1.2],
  },
};

/**
 * Surface of one part. `role` is the palette name of its colour (`pipe`, `flange`, `bolt`…);
 * `steel` is consulted only for the bare pipe wall, the one part whose material the model records.
 */
export function surfaceOf(batch: FinishBatch, role: string | undefined, steel: SteelClass = "unknown"): SurfaceScale {
  if (!role) return NEUTRAL_SURFACE;
  if (role === "pipe") return batch === "metal" ? PIPE_SURFACE[steel] : NEUTRAL_SURFACE;
  return ROLE_SURFACE[batch][role] ?? NEUTRAL_SURFACE;
}

/** Studio colour of a bare pipe wall of this family, or undefined to keep the palette colour. */
export function pipeTintOf(steel: SteelClass): number | undefined {
  return PIPE_TINT[steel];
}

export function isNeutralSurface(surface: SurfaceScale): boolean {
  return surface[0] === 1 && surface[1] === 1;
}

/** Fragment/vertex patch that applies the per-vertex `surface` attribute, gated by `surfaceMix`. */
export const SURFACE_SHADER = {
  vertexHead: "attribute vec2 surface;\nvarying vec2 vSurface;\n",
  vertexAnchor: "#include <begin_vertex>",
  vertexBody: "#include <begin_vertex>\n  vSurface = surface;",
  fragmentHead: "uniform float surfaceMix;\nvarying vec2 vSurface;\n",
  fragmentAnchor: "#include <metalnessmap_fragment>",
  // The attribute stores scale − 1, so geometry without it reads as the neutral finish.
  fragmentBody: `#include <metalnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor * (1.0 + surfaceMix * vSurface.x), 0.04, 1.0);
  metalnessFactor = clamp(metalnessFactor * (1.0 + surfaceMix * vSurface.y), 0.0, 1.0);`,
} as const;

/** Applies the surface patch to a standard-material shader. Returns false if an anchor is missing. */
export function patchSurfaceShader(shader: { vertexShader: string; fragmentShader: string }): boolean {
  const s = SURFACE_SHADER;
  if (!shader.vertexShader.includes(s.vertexAnchor) || !shader.fragmentShader.includes(s.fragmentAnchor)) return false;
  shader.vertexShader = s.vertexHead + shader.vertexShader.replace(s.vertexAnchor, s.vertexBody);
  shader.fragmentShader = s.fragmentHead + shader.fragmentShader.replace(s.fragmentAnchor, s.fragmentBody);
  return true;
}

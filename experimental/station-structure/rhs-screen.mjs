// Partial capacity screen for the HX-201 square hollow frame members.
// Synthetic inputs and a hold in every row: never an approval. Units: m, kN, kN/m².
// Formulas, sources and a hand calculation: docs/STATION_RHS.md
const PHI = 0.9; // tension, compression, flexure, shear and torsion alike
const DESIGN_WALL = 0.93; // product standard unknown, so take the thinner wall
const ACTIONS = { n: "n", my: "my", mz: "mz", vStrong: "vz", vWeak: "vy", torsion: "mx" };
const TOL = 1e-9;

export const RHS_HOLDS = Object.freeze([
  "Assumed yield strength, wall thickness factor and corner radii",
  "Assumed effective length factor and platform bracing",
  "Actions sampled at segment ends only",
  "Joints, welds, wall distortion at connections and net section rupture not checked",
  "Deflection, vibration, fatigue and platform live load not checked",
]);

// Square outline with four corner fillets of radius r removed.
function solid(b, r) {
  const cut = (1 - Math.PI / 4) * r * r;
  const c = r * (10 - 3 * Math.PI) / (12 - 3 * Math.PI); // fillet centroid from the corner
  const own = r ** 4 * (1 / 3 - Math.PI / 16) - cut * (r - c) ** 2;
  const arm = b / 2 - c;
  return { a: b * b - 4 * cut, i: b ** 4 / 12 - 4 * (own + cut * arm ** 2), z: b ** 3 / 4 - 4 * cut * arm };
}

/** Design properties of a square tube. Outer radius 2t, inner radius t. */
export function squareTube(b, nominalT) {
  const t = DESIGN_WALL * nominalT;
  const outer = solid(b, 2 * t), inner = solid(b - 2 * t, t);
  const [a, i, z] = ["a", "i", "z"].map((k) => outer[k] - inner[k]);
  return { b, t, flat: b - 3 * t, a, i, s: 2 * i / b, z, r: Math.sqrt(i / a),
    c: 2 * (b - t) ** 2 * t - 4.5 * (4 - Math.PI) * t ** 3 };
}

/** Design resistances for effective length kl. Compact square tubes only. */
export function tubeResistance(p, kl, e, fy) {
  if (p.flat / p.t > 1.12 * Math.sqrt(e / fy)) throw Error("RHS wall is not compact");
  const fe = Math.PI ** 2 * e / (kl / p.r) ** 2;
  const fcr = fy / fe <= 2.25 ? 0.658 ** (fy / fe) * fy : 0.877 * fe;
  return { tensionKn: PHI * fy * p.a, compressionKn: PHI * fcr * p.a, momentKnm: PHI * fy * p.z,
    shearKn: PHI * 0.6 * fy * 2 * p.flat * p.t, torsionKnm: PHI * 0.6 * fy * p.c };
}

const lengthOf = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const isVertical = (a, b) => Math.hypot(b.x - a.x, b.y - a.y) < TOL;

// A post drawn as two stacked members is one physical post: a rail at
// mid-height does not brace it, because the rails sway with the posts.
function physicalLength(frame, e, tubes) {
  const ends = (m) => [frame.nodes[m.nodeI], frame.nodes[m.nodeJ]];
  if (!isVertical(...ends(e))) return lengthOf(...ends(e));
  const run = new Set([e]), nodes = new Set([e.nodeI, e.nodeJ]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of tubes)
      if (!run.has(m) && m.sectionId === e.sectionId && isVertical(...ends(m)) && (nodes.has(m.nodeI) || nodes.has(m.nodeJ))) {
        run.add(m); nodes.add(m.nodeI).add(m.nodeJ); grew = true;
      }
  }
  return [...run].reduce((sum, m) => sum + lengthOf(...ends(m)), 0);
}

/** Same arguments as screen() in member-screen.mjs. Covers RHS frame members only. */
export function rhsScreen(frame, built, forces, material, strength) {
  if (![material.eMPa, strength.yieldMPa, strength.columnK, strength.otherK].every((v) => Number.isFinite(v) && v > 0))
    throw Error("Invalid RHS material or strength");
  const e = material.eMPa * 1000, fy = strength.yieldMPa * 1000;
  // No tube end is held against sway by an independent brace, rails included.
  const k = Math.max(strength.columnK, strength.otherK);
  const tubes = Object.values(frame.elements).filter((m) => m.type === "frame" && frame.preview.sections[m.sectionId].shape === "RHS");
  if (!tubes.length) throw Error("No RHS frame members");
  const rows = new Map(tubes.map((m) => {
    const { b, h, t } = frame.preview.sections[m.sectionId];
    if (Math.abs(b - h) > TOL || !(t > 0 && t < b / 4)) throw Error("Only square RHS are covered");
    const lengthM = physicalLength(frame, m, tubes), section = squareTube(b, t);
    const slenderness = k * lengthM / section.r;
    return [m.id, { member: m.id, section: m.sectionId, ratio: -1, check: null, holds: [...RHS_HOLDS], ends: 0,
      lengthM, k, slenderness, properties: section, capacity: tubeResistance(section, k * lengthM, e, fy), firstYield: null }];
  }));
  const wanted = Object.keys(built.input.elements).map(Number).filter((id) => !built.armIds.has(id) && rows.has(built.origin[id]));
  const missing = new Set(wanted), owner = new Set(wanted.map((id) => built.origin[id]));
  if (owner.size !== rows.size) throw Error("RHS member absent from the solved model");

  for (const f of forces) {
    if (built.armIds.has(f.elementId)) continue;
    const row = rows.get(built.origin[f.elementId]);
    if (!row) {
      if (!(f.elementId in built.input.elements)) throw Error("Unexpected member force");
      continue;
    }
    if (!missing.delete(f.elementId)) throw Error("Duplicate or unexpected RHS member force");
    for (const end of ["Start", "End"]) {
      const actions = Object.fromEntries(Object.entries(ACTIONS).map(([name, key]) => [name, f[key + end]]));
      if (!Object.values(actions).every(Number.isFinite)) throw Error("Incomplete RHS member actions");
      const [n, my, mz, vStrong, vWeak, torsion] = Object.values(actions).map(Math.abs);
      const { capacity: c, properties: p } = row;
      const axial = n / (actions.n < 0 ? c.compressionKn : c.tensionKn);
      const flexure = (my + mz) / c.momentKnm;
      // Both shear directions are added, although different walls carry them.
      const shear = (vStrong + vWeak) / c.shearKn, twist = torsion / c.torsionKnm;
      const checks = { "Axial, biaxial bending, shear and torsion": axial + flexure + (shear + twist) ** 2, "Shear and torsion": shear + twist };
      const [check, ratio] = Object.entries(checks).reduce((a, b) => (b[1] > a[1] ? b : a));
      // Separate elastic estimate. Peak normal and shear stresses are placed at one point.
      const normal = n / p.a + (my + mz) / p.s;
      const wallShear = (vStrong + vWeak) * p.z / 2 / (p.i * 2 * p.t) + torsion / p.c;
      const stressMPa = Math.hypot(normal, Math.sqrt(3) * wallShear) / 1000;
      if (![ratio, stressMPa].every(Number.isFinite)) throw Error("Invalid RHS check");
      row.ends++;
      const place = { segment: f.elementId, end };
      if (ratio > row.ratio) Object.assign(row, { ratio, check, ...place, actions, parts: { axial, flexure, shear, torsion: twist } });
      if (!row.firstYield || stressMPa > row.firstYield.stressMPa)
        row.firstYield = { stressMPa, ratio: stressMPa / strength.yieldMPa, ...place };
      if (actions.n < -TOL && row.slenderness > 200) row.slender = true;
    }
  }
  if (missing.size) throw Error("Missing RHS member forces");
  const results = [...rows.values()].map(({ slender, ...row }) => {
    if (slender) row.holds.push("Compression slenderness KL/r above 200");
    return row;
  });
  return { results, highest: results.reduce((a, b) => (b.ratio > a.ratio ? b : a)), over: results.filter((r) => r.ratio > 1).map((r) => r.member) };
}

// Synthetic HX-201 member screen. Keep each set of end actions together.
// All engine inputs use metres and kN, including stress in kN/m².
import { check_steel_members } from "../../web/src/wasm/piping_wasm.js";

export function memberData(frame, m, material, strength) {
  const e = frame.elements[m],
    a = frame.nodes[e.nodeI],
    b = frame.nodes[e.nodeJ];
  const L = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const k = a.x === b.x && a.y === b.y ? strength.columnK : strength.otherK;
  const { a: ag, iy, iz, j } = frame.sections[e.sectionId];
  const { shape, h, b: width, tw, tf, t } = frame.preview.sections[e.sectionId];
  const common = {
    e: material.eMPa * 1000,
    g: (material.eMPa * 1000) / (2 * (1 + material.nu)),
    fy: strength.yieldMPa * 1000,
    ag,
    iy,
    iz,
    j,
    depth: h,
    ry: Math.sqrt(iy / ag),
    rz: Math.sqrt(iz / ag),
    sy: (2 * iy) / h,
    sz: (2 * iz) / width,
    lby: L,
    lbz: L,
    ky: k,
    kz: k,
    lb: L,
    cb: 1,
  };
  if (shape === "RHS") {
    // Only axial trusses use this path. RHS frames need their own flexure check.
    if (e.type !== "truss") return null;
    return {
      ...common,
      cw: 0,
      zy: (width * h ** 2 - (width - 2 * t) * (h - 2 * t) ** 2) / 4,
      zz: (h * width ** 2 - (h - 2 * t) * (width - 2 * t) ** 2) / 4,
      compressionElements: [width, h].map((v) => ({ kind: "hssWall", b: v - 3 * t, t, count: 2 })),
    };
  }
  if (!["H", "I"].includes(shape)) throw Error("Unknown HX-201 section");
  const web = h - 2 * tf;
  return {
    ...common,
    loadPosition: "topFlange",
    flangeSlenderness: width / (2 * tf),
    aw: h * tw,
    awWeak: 2 * width * tf,
    cv1: 1,
    cw: (width ** 3 * tf * (h - tf) ** 2) / 24,
    zy: width * tf * (h - tf) + (tw * web ** 2) / 4,
    zz: (tf * width ** 2) / 2 + (web * tw ** 2) / 4,
    compressionElements: [
      { kind: "rolledFlange", b: width / 2, t: tf, count: 4 },
      { kind: "web", b: web, t: tw, count: 1 },
    ],
  };
}

export function screen(frame, built, forces, material, strength) {
  const members = [],
    actions = [],
    locations = [];
  const missing = new Set(
    Object.keys(built.input.elements)
      .map(Number)
      .filter((id) => !built.armIds.has(id)),
  );
  const rows = Object.values(frame.elements).map((e) => {
    const properties = memberData(frame, e.id, material, strength);
    return {
      member: e.id,
      section: e.sectionId,
      properties,
      peak: null,
      ends: 0,
      gross: null,
      holds: new Set(properties ? [] : ["See separate RHS check"]),
    };
  });
  const byMember = new Map(rows.map((row) => [row.member, row]));
  for (const f of forces) {
    if (built.armIds.has(f.elementId)) continue;
    const row = byMember.get(built.origin[f.elementId]);
    if (!missing.delete(f.elementId) || !row) throw Error("Duplicate or unexpected member force");
    for (const end of ["Start", "End"]) {
      const [n, my, mz, vStrong, vWeak, torsion] = ["n", "my", "mz", "vz", "vy", "mx"].map((key) => f[key + end]);
      if (![n, my, mz, vStrong, vWeak, torsion].every(Number.isFinite)) throw Error("Incomplete member actions");
      // Extreme normal stress at the four outer corners. This is also
      // available for rectangular frames outside the engine's I-shape check.
      const { a, iy, iz } = frame.sections[row.section];
      const { h, b } = frame.preview.sections[row.section];
      const stressMPa = (Math.abs(n) / a + (Math.abs(my) * h) / (2 * iy) + (Math.abs(mz) * b) / (2 * iz)) / 1000;
      const ratio = stressMPa / strength.yieldMPa;
      if (!Number.isFinite(ratio)) throw Error("Invalid gross stress");
      if (!row.gross || ratio > row.gross.ratio) row.gross = { stressMPa, ratio, segment: f.elementId, end };
      if (!row.properties) continue;
      if (Math.abs(torsion) > 1e-8) row.holds.add("Torsion requires separate review");
      if (
        frame.elements[row.member].type === "truss" &&
        Math.max(...[my, mz, vStrong, vWeak, torsion].map(Math.abs)) > 1e-8
      )
        throw Error("Non-axial brace action");
      // Each end needs its own ID. Stabileo pairs by ID, taking the first match.
      const elementId = members.length + 1;
      members.push({ ...row.properties, elementId });
      actions.push({ elementId, n, my, mz, vStrong, vWeak });
      locations.push({ row, segment: f.elementId, end, torsion });
    }
  }
  if (missing.size) throw Error("Missing member forces");
  const checks = JSON.parse(check_steel_members(JSON.stringify({ members, forces: actions })));
  if (checks.length !== members.length) throw Error("Missing steel checks");
  for (const [i, c] of checks.entries()) {
    const { row, segment, end, torsion } = locations[i];
    if (c.elementId !== i + 1 || !Number.isFinite(c.unityRatio) || c.unityRatio < 0 || !Array.isArray(c.unevaluated))
      throw Error("Unresolved steel check");
    if (
      ![c.phiPnCompression, c.phiPnTension, c.phiMnY, c.phiMnZ, c.phiVn, c.phiVnWeak].every(
        (v) => Number.isFinite(v) && v >= 0,
      )
    )
      throw Error("Invalid member resistance");
    row.ends++;
    for (const issue of c.unevaluated) row.holds.add(issue);
    const { n, my, mz, vStrong, vWeak } = actions[i];
    if (!row.peak || c.unityRatio > row.peak.ratio)
      row.peak = {
        ratio: c.unityRatio,
        check: c.governingCheck,
        segment,
        end,
        n,
        my,
        mz,
        vStrong,
        vWeak,
        torsion,
        axialKn: n < 0 ? c.phiPnCompression : c.phiPnTension,
        myKnm: c.phiMnY,
        mzKnm: c.phiMnZ,
        strongKn: c.phiVn,
        weakKn: c.phiVnWeak,
      };
  }
  const results = rows.map(({ properties, holds, ...r }) => ({ ...r, holds: [...holds] }));
  const ranked = results.filter((r) => r.peak).sort((a, b) => b.peak.ratio - a.peak.ratio);
  return {
    checked: ranked.length,
    omitted: results.length - ranked.length,
    ends: checks.length,
    grossPeak: results.reduce((a, b) => (a.gross.ratio > b.gross.ratio ? a : b)),
    highest: ranked[0],
    over: ranked.filter((r) => r.peak.ratio > 1).map((r) => r.member),
    results,
  };
}

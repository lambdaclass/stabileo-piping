// Illustrative seat-to-steel diagnostic for the synthetic HX-201 proposed seats.
// It reports demand, never a capacity or an approval. Units: m, kN, kN·m.
//
// Assumed detail: shoe fixed to the pipe, free to slide on a square bearing
// plate. The PLATE is welded to the beam's top flange. The SHOE is not.
// Loads are pipe actions on the support, so negative Fz pushes down.

const TINY = 1e-9;
const freeze = (v) => {
  Object.values(v).forEach((x) => typeof x === "object" && x && freeze(x));
  return Object.freeze(v);
};

/** Invented dimensions, chosen to fit the 160 x 140 mm proposed seat beams. */
export function defaultShoeConfig() {
  return {
    synthetic: true,
    beam: { halfDepthM: 0.08, flangeWidthM: 0.14 },
    pipeOuterRadiusM: 0.08415,
    // Square, so results do not depend on the unknown beam or pipe direction.
    plate: { sideM: 0.12, thicknessM: 0.01 },
    // Continuous equal-leg fillet on all four plate edges.
    weld: { legM: 0.005 },
    // Same value as the station's rests and guide. Not a measured coefficient.
    friction: 0.3,
    frictionTolerance: 1e-3,
    geometryToleranceM: 1e-5,
  };
}

const cross = ([x, y, z], [fx, fy, fz]) => [y * fz - z * fy, z * fx - x * fz, x * fy - y * fx];
const minus = (a, b) => a.map((v, i) => v - b[i]);
const clean = (v) => (v === 0 ? 0 : v);

/** Same action, with its moment taken about `to` instead of `from`. */
export function transfer(load, from, to) {
  const arm = cross(minus(from, to), load.slice(0, 3));
  return load.map((v, i) => clean(i < 3 ? v : v + arm[i - 3]));
}

/**
 * Elastic demand on a closed square fillet weld treated as a line.
 * All six components go through the weld. Flow is kN/m, throat stress MPa.
 */
export function weldDemand([fx, fy, fz, mx, my, mz], sideM, legM) {
  const c = sideM / 2;
  const length = 4 * sideM;
  const inertia = (2 * sideM ** 3) / 3; // Per unit throat, about x or y.
  const polar = 2 * inertia;
  const throatM = legM / Math.SQRT2;
  const flowAt = (x, y) => [
    fx / length - (mz * y) / polar,
    fy / length + (mz * x) / polar,
    fz / length + (mx * y - my * x) / inertia,
  ];
  // Each component is linear along an edge, so the resultant peaks at a corner.
  const corners = [[-c, -c], [c, -c], [c, c], [-c, c]].map(([x, y]) => {
    const flow = flowAt(x, y);
    return { xM: x, yM: y, flowKnPerM: flow, resultantKnPerM: Math.hypot(...flow) };
  });
  const peak = corners.reduce((a, b) => (b.resultantKnPerM > a.resultantKnPerM ? b : a));
  return { lengthM: length, throatM, corners, peakFlowKnPerM: peak.resultantKnPerM, peakThroatMPa: peak.resultantKnPerM / throatM / 1000 };
}

/** Bearing between shoe and plate, from the action at the sliding plane. */
export function contactCheck([, , fz, mx, my], sideM) {
  const normalKn = -fz;
  if (normalKn <= TINY) return { state: fz > TINY ? "uplift" : "open", normalKn: 0, eccentricityM: null, linearPeakMPa: null, uniformMPa: null };
  // Where the vertical reaction must act to balance the moments.
  const eccentricityM = [clean(-my / fz), clean(mx / fz)];
  const [ex, ey] = eccentricityM.map(Math.abs);
  const clearX = sideM - 2 * ex, clearY = sideM - 2 * ey;
  if (Math.min(clearX, clearY) <= TINY) return { state: "tipping", normalKn, eccentricityM, linearPeakMPa: null, uniformMPa: null };
  const full = (ex + ey) / sideM <= 1 / 6 + 1e-12;
  return {
    state: full ? "full" : "partial",
    normalKn,
    eccentricityM,
    // The linear formula would imply tension once contact is partial.
    linearPeakMPa: full ? (normalKn / sideM ** 2) * (1 + (6 * (ex + ey)) / sideM) / 1000 : null,
    // Uniform pressure on the rectangle centred on the reaction.
    uniformMPa: normalKn / (clearX * clearY) / 1000,
  };
}

function slipCheck([fx, fy, fz], type, mu, tolerance) {
  const horizontalKn = Math.hypot(fx, fy);
  const normalKn = Math.max(-fz, 0);
  const limitKn = mu * normalKn;
  const out = { horizontalKn, limitKn, ratio: limitKn > TINY ? horizontalKn / limitKn : null };
  if (normalKn <= TINY) return { ...out, state: horizontalKn > TINY ? "no-friction-path" : "unloaded" };
  // A guide stop can carry part of the force, and this row cannot separate it.
  if (type !== "rest") return { ...out, state: "not-separated" };
  if (out.ratio > 1 + tolerance) return { ...out, state: "exceeds-friction" };
  return { ...out, state: out.ratio >= 1 - tolerance ? "at-limit" : "below-limit" };
}

function validConfig(c) {
  const positive = [c?.beam?.halfDepthM, c?.beam?.flangeWidthM, c?.pipeOuterRadiusM, c?.plate?.sideM, c?.plate?.thicknessM, c?.weld?.legM,
    c?.friction, c?.frictionTolerance, c?.geometryToleranceM];
  if (!positive.every((v) => Number.isFinite(v) && v > 0)) throw Error("Invalid shoe configuration.");
  if (c.weld.legM > c.plate.thicknessM) throw Error("The fillet leg exceeds the plate thickness.");
  if (c.plate.sideM + 2 * c.weld.legM > c.beam.flangeWidthM) throw Error("The plate and its welds do not fit on the beam flange.");
}

const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);

const COMMON_HOLDS = [
  "Shoe, plate and weld dimensions are assumed. No project detail exists.",
  "Weld, plate, shoe, flange and web resistances are not checked.",
  "Pipe travel on the plate is not checked. The shoe must still cover the plate after moving.",
];

/** @returns demand by seat for one case, with pipe actions scaled by pipeFactor. */
export function shoeScreen(seats, caseId, pipeFactor = 1, config = defaultShoeConfig()) {
  if (!["SUS", "OPE"].includes(caseId)) throw Error("Shoe screen case must be SUS or OPE.");
  if (!Number.isFinite(pipeFactor) || pipeFactor <= 0) throw Error("Invalid pipe factor.");
  if (!Array.isArray(seats) || !seats.length) throw Error("No seats to screen.");
  validConfig(config);
  const { beam, plate, weld, friction, geometryToleranceM: tol } = config;
  const seen = new Set();

  const results = seats.map((s) => {
    const name = "N" + s?.node;
    if (!Number.isInteger(s?.node) || seen.has(s.node)) throw Error("Missing or repeated seat " + name + ".");
    seen.add(s.node);
    if (s.role !== "steel" || !Number.isInteger(s.member)) throw Error(name + " is not a steel seat.");
    if (![s.positionM, s.footM, s.offsetM].every((v) => vector(v, 3)) || !Number.isFinite(s.bareGapM) || !vector(s.loads?.[caseId], 6))
      throw Error("Incomplete seat " + name + ".");
    if (minus(s.positionM, s.footM).some((v, i) => Math.abs(v - s.offsetM[i]) > tol)) throw Error(name + " offset does not match its positions.");
    // Catches a wrong beam depth, for example the original 240 mm section.
    if (Math.abs(s.offsetM[2] - beam.halfDepthM - s.bareGapM - config.pipeOuterRadiusM) > tol)
      throw Error(name + " gap does not match the assumed beam depth and pipe radius.");
    const shoeHeightM = s.bareGapM - plate.thicknessM;
    if (shoeHeightM <= 0) throw Error(name + " has no room for a shoe above the plate.");

    const above = (z) => [s.footM[0], s.footM[1], s.footM[2] + z];
    const pipeAction = s.loads[caseId].map((v) => clean(v * pipeFactor));
    const beamTopM = above(beam.halfDepthM);
    const atBeamAxis = transfer(pipeAction, s.positionM, s.footM);
    const atBeamTop = transfer(pipeAction, s.positionM, beamTopM);
    const atSlidingPlane = transfer(pipeAction, s.positionM, above(beam.halfDepthM + plate.thicknessM));

    const contact = contactCheck(atSlidingPlane, plate.sideM);
    const slip = slipCheck(atSlidingPlane, s.type, friction, config.frictionTolerance);
    const holds = [];
    if (contact.state === "open") holds.push("No contact force in this case. Lift-off gap and re-seating are not checked.");
    if (contact.state === "uplift") holds.push("Upward action. This sliding shoe has no hold-down.");
    if (contact.state === "tipping") holds.push("The reaction falls on or outside the plate edge. Bearing alone cannot balance the moment.");
    if (contact.state === "partial") holds.push("Bearing is partial. Check pressure and shoe rocking with the real stiffness.");
    if (slip.state === "at-limit") holds.push("Horizontal force is at the assumed friction limit. Treat the shoe as sliding.");
    if (slip.state === "exceeds-friction") holds.push("Horizontal force exceeds assumed friction. A rest has no other horizontal path.");
    if (slip.state === "no-friction-path") holds.push("Horizontal force without contact has no path through this shoe.");
    if (slip.state === "not-separated") holds.push("The " + s.type + " needs its own stop detail. Stop force, height and friction are not separated.");
    if (Math.abs(atSlidingPlane[5]) > TINY) holds.push("Moment about the vertical axis is left out of the friction check.");
    // A demand is shown only if the assumed detail can deliver it to the plate.
    const delivered = ["full", "partial"].includes(contact.state) && !["exceeds-friction", "no-friction-path"].includes(slip.state);
    const idle = contact.state === "open" && atBeamTop.every((v) => Math.abs(v) <= TINY);
    const plateWeld = delivered || idle ? weldDemand(atBeamTop, plate.sideM, weld.legM) : null;
    if (!plateWeld) holds.push("No weld stress is reported because the assumed shoe cannot carry this action.");
    return { node: s.node, tag: s.tag, type: s.type, member: s.member, beamTopM, shoeHeightM, pipeAction, atBeamAxis, atBeamTop, atSlidingPlane,
      contact, slip, plateWeld, capacity: null, ratio: null, holds: [...holds, ...COMMON_HOLDS] };
  });

  const stressed = results.filter((r) => r.plateWeld);
  return {
    format: "hx201-shoe-screen/1",
    status: "hold",
    verdict: null,
    caseId,
    pipeFactor,
    config: freeze(structuredClone(config)),
    assumptions: [
      "The shoe is fixed to the pipe and slides on the plate. Only the plate is welded to the beam.",
      "Forces act at the pipe centre and moments include their full offset to each level.",
      "The weld line carries all six components with no help from bearing under the plate. This is a simple demand model, not a proven upper bound.",
      "Weld throat is leg / √2 for an equal-leg fillet. Ends, defects, fatigue and flange flexibility are ignored.",
      "Uniform bearing pressure is a static equilibrium value on a reduced rectangle, not a predicted peak.",
      "Shoe and plate weight are ignored.",
    ],
    results,
    peakWeldNode: stressed.length ? stressed.reduce((a, b) => (b.plateWeld.peakThroatMPa > a.plateWeld.peakThroatMPa ? b : a)).node : null,
    withoutWeldDemand: results.filter((r) => !r.plateWeld).map((r) => r.node),
  };
}

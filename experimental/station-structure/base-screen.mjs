// Statics of assumed column bases. Read-only diagnostic, never an approval.
// Each reaction is the action of the ground on the steel, [Fx Fy Fz Mx My Mz] in kN and
// kN·m on plant axes (Z up), taken at the base node. See docs/STATION_BASES.md.

const HOLDS = {
  "anchors-unverified": "No anchor type, layout, embedment or capacity is recorded. No anchor resistance is used.",
  uplift: "The base has no net compression. Bearing and friction on the plate are not available.",
  "contact-needs-anchors": "The load resultant is on or beyond the plate edge. Compression alone cannot balance it.",
  "contact-partial": "The load resultant is outside the plate kern. The linear full-contact peak does not apply.",
  "contact-bearing-over-assumed": "Contact pressure exceeds the assumed bearing limit.",
  "contact-sliding-over-assumed": "Base shear exceeds the assumed plate friction. The remainder needs another shear path.",
  "soil-no-compression": "Foundation weight does not overcome the uplift.",
  "soil-overturning": "The resultant is on or beyond the footing edge. Soil compression alone cannot balance it.",
  "soil-partial": "The resultant is outside the footing kern. The linear full-contact peak does not apply.",
  "soil-bearing-over-assumed": "Soil pressure exceeds the assumed limit.",
  "soil-sliding-over-assumed": "Base shear exceeds the assumed soil friction.",
  "footing-overlap": "The assumed isolated footing overlaps another one. Its soil result does not apply as drawn.",
};
const FORCE_FLOOR = 1e-6; // kN, the scenario's equilibrium tolerance

export const defaultBaseConfig = () => ({
  format: "station-base-assumptions/1",
  illustrative: true,
  statement: "Invented plate, footing and limits for a demonstration. No drawing, survey, concrete test or soil report supports them.",
  loadBasis: "unfactored",
  plate: { xM: 0.35, yM: 0.35 },
  foundation: { type: "isolated rectangular block", xM: 1, yM: 1, depthM: 0.6, unitWeightKnM3: 24 },
  limits: { contactBearingMPa: 5, contactFriction: 0.3, soilBearingKPa: 75, soilFriction: 0.3 },
  anchors: { status: "unverified" },
  positionsM: null,
});

function checkConfig(c) {
  const bad = (what) => { throw Error("Invalid base assumptions: " + what + "."); };
  const keys = (o, names, what) => {
    if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).sort().join() !== [...names].sort().join()) bad(what + " fields");
  };
  const positive = (o, names, what) => { for (const k of names) if (!(Number.isFinite(o[k]) && o[k] > 0)) bad(what + " " + k); };
  keys(c, Object.keys(defaultBaseConfig()), "top-level");
  if (c.format !== "station-base-assumptions/1" || c.illustrative !== true || typeof c.statement !== "string" || !c.statement) bad("format");
  if (!["unfactored", "factored"].includes(c.loadBasis)) bad("load basis");
  keys(c.plate, ["xM", "yM"], "plate");
  positive(c.plate, ["xM", "yM"], "plate");
  const size = ["xM", "yM", "depthM", "unitWeightKnM3"], limits = ["contactBearingMPa", "contactFriction", "soilBearingKPa", "soilFriction"];
  keys(c.foundation, ["type", ...size], "foundation");
  if (c.foundation.type !== "isolated rectangular block") bad("only isolated rectangular blocks are supported");
  positive(c.foundation, size, "foundation");
  if (c.plate.xM > c.foundation.xM || c.plate.yM > c.foundation.yM) bad("the plate is larger than the footing");
  keys(c.limits, limits, "limit");
  positive(c.limits, limits, "limit");
  keys(c.anchors, ["status"], "anchor");
  if (c.anchors.status !== "unverified") bad("anchor capacity is not supported, so anchors must stay unverified");
  if (c.positionsM !== null && (typeof c.positionsM !== "object" || Array.isArray(c.positionsM))) bad("positions");
}

/**
 * Pressure on a rectangle centred at the moment point, in kPa. The reaction's
 * resultant acts at x = -My/N, y = Mx/N, because M = r × F.
 */
function bearing(n, mx, my, a, b) {
  if (!(n > FORCE_FLOOR)) return { state: "no compression", eccentricityMm: null, kernUse: null, effectiveMm: null, effectiveKPa: null, linearKPa: null };
  const ex = -my / n, ey = mx / n, kern = 6 * Math.abs(ex) / a + 6 * Math.abs(ey) / b;
  const sides = [a - 2 * Math.abs(ex), b - 2 * Math.abs(ey)];
  const out = { eccentricityMm: [ex * 1000, ey * 1000], kernUse: kern };
  if (Math.min(...sides) <= 1e-9) return { state: "outside", ...out, effectiveMm: null, effectiveKPa: null, linearKPa: null };
  const full = kern <= 1 + 1e-9;
  return { state: full ? "full" : "partial", ...out, effectiveMm: sides.map((v) => v * 1000), effectiveKPa: n / (sides[0] * sides[1]),
    linearKPa: full ? { min: Math.max(0, n / (a * b) * (1 - kern)), max: n / (a * b) * (1 + kern) } : null };
}

export function baseScreen(components, config = defaultBaseConfig()) {
  checkConfig(config);
  const { plate, foundation: f, limits, positionsM } = config, compare = config.loadBasis === "unfactored";
  if (!Array.isArray(components) || !components.length) throw Error("Missing base components.");
  const rows = components.flatMap((c) => {
    if (!Array.isArray(c?.reactions) || !c.reactions.length) throw Error("Missing base reactions for frame " + c?.component + ".");
    return c.reactions.map((r) => ({ node: r.node, component: c.component, force: r.secondOrder }));
  });
  const nodes = new Set();
  for (const { node, force } of rows) {
    if (!Number.isInteger(node) || nodes.has(node)) throw Error("Invalid or duplicate base node " + node + ".");
    nodes.add(node);
    if (!Array.isArray(force) || force.length !== 6 || !force.every(Number.isFinite)) throw Error("Incomplete second-order reaction at base " + node + ".");
    if (positionsM && !(Array.isArray(positionsM[node]) && positionsM[node].length === 2 && positionsM[node].every(Number.isFinite))) throw Error("Missing plan position for base " + node + ".");
  }

  const footingWeightKn = f.xM * f.yM * f.depthM * f.unitWeightKnM3;
  const over = (ratio) => ratio !== null && ratio > 1 + 1e-9;
  const results = rows.map(({ node, component, force }) => {
    const [fx, fy, fz, mx, my, mz] = force, shearKn = Math.hypot(fx, fy);
    const ids = ["anchors-unverified"];
    const surface = (n, momentX, momentY, a, b, limitKPa, friction) => {
      const p = bearing(n, momentX, momentY, a, b), pressed = p.state !== "no compression";
      return { ...p, compressionKn: n, bearingRatio: compare && p.effectiveKPa !== null ? p.effectiveKPa / limitKPa : null,
        linearRatio: compare && p.linearKPa ? p.linearKPa.max / limitKPa : null,
        requiredFriction: pressed ? shearKn / n : null, slidingRatio: compare && pressed ? shearKn / (friction * n) : null };
    };
    const contact = surface(fz, mx, my, plate.xM, plate.yM, limits.contactBearingMPa * 1000, limits.contactFriction);
    const requiresAnchors = ["no compression", "outside"].includes(contact.state);
    // Move the reaction from the plate to the footing underside: r = (0, 0, depth).
    const soil = { ...surface(fz + footingWeightKn, mx - f.depthM * fy, my + f.depthM * fx, f.xM, f.yM, limits.soilBearingKPa, limits.soilFriction),
      conditionalOnAnchors: requiresAnchors };
    const overlaps = positionsM ? [...nodes].filter((n) => n !== node &&
      Math.abs(positionsM[n][0] - positionsM[node][0]) < f.xM - 1e-9 && Math.abs(positionsM[n][1] - positionsM[node][1]) < f.yM - 1e-9) : null;

    if (contact.state === "no compression") ids.push("uplift");
    if (contact.state === "outside") ids.push("contact-needs-anchors");
    if (contact.state === "partial") ids.push("contact-partial");
    if (over(contact.bearingRatio) || over(contact.linearRatio)) ids.push("contact-bearing-over-assumed");
    if (over(contact.slidingRatio)) ids.push("contact-sliding-over-assumed");
    if (soil.state === "no compression") ids.push("soil-no-compression");
    if (soil.state === "outside") ids.push("soil-overturning");
    if (soil.state === "partial") ids.push("soil-partial");
    if (over(soil.bearingRatio) || over(soil.linearRatio)) ids.push("soil-bearing-over-assumed");
    if (over(soil.slidingRatio)) ids.push("soil-sliding-over-assumed");
    if (overlaps?.length) ids.push("footing-overlap");
    return { node, component, reaction: [...force], upliftKn: Math.max(0, -fz), shearKn, torsionKnm: mz, requiresAnchors, contact, soil, overlaps,
      holds: ids.map((id) => ({ id, detail: HOLDS[id] })) };
  });

  const highest = (get) => results.reduce((m, r) => {
    const value = get(r);
    return value !== null && (!m || value > m.value) ? { node: r.node, value } : m;
  }, null);
  const flagged = {};
  for (const r of results) for (const h of r.holds) (flagged[h.id] ??= []).push(r.node);
  const holds = [
    { id: "base-assumptions", detail: "Plate, footing, weights, friction and bearing limits are invented inputs." },
    { id: "base-strength", detail: "Plate bending, welds, anchors, concrete strength, reinforcement, settlement and soil capacity are not checked." },
    { id: "base-torsion", detail: "Torsion about the vertical axis is reported but not combined with sliding." },
    ...(positionsM ? [] : [{ id: "footing-spacing", detail: "No plan positions were supplied, so footing overlap is not checked." }]),
    ...(compare ? [] : [{ id: "load-basis", detail: "The loads are factored and the limits are not. No limit ratio is given." }]),
  ];
  return { format: "station-base-screen/1", status: "hold", verdict: null, config: structuredClone(config), footingWeightKn,
    units: { force: "kN", moment: "kN·m", pressure: "kPa", length: "mm", axes: "plant", reaction: "ground on steel" }, holds, results,
    summary: { bases: results.length, flagged, upliftNodes: flagged.uplift ?? [], requiresAnchors: results.filter((r) => r.requiresAnchors).map((r) => r.node),
      highest: {
        contactKPa: highest((r) => r.contact.effectiveKPa), contactRequiredFriction: highest((r) => r.contact.requiredFriction),
        contactEccentricityMm: highest((r) => r.contact.eccentricityMm && Math.hypot(...r.contact.eccentricityMm)),
        soilKPa: highest((r) => r.soil.effectiveKPa), soilRequiredFriction: highest((r) => r.soil.requiredFriction),
        soilEccentricityMm: highest((r) => r.soil.eccentricityMm && Math.hypot(...r.soil.eccentricityMm)),
      } } };
}

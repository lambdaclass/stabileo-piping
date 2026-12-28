// Independent statics and contact check of the HX-201 pipe/steel OPE iteration.
// It uses only the submitted numbers: no solver, stiffness or station model.
// Actions are pipe on support, plant axes, kN and kN·m. Openings are metres.
//
// The iteration moves supports but does not change the loads on the pipe, so
// the 27 support actions must keep their total force and moment. Moments are
// taken about the plant origin at the original pipe-centre positions, as in
// the small-displacement pipe model.

/** Entered station data. Not read from the solver under test. */
export const FEEDBACK_ASSUMPTIONS = Object.freeze({
  friction: 0.3,
  // N12 runs along X. Its side stops act along Y and carry no friction.
  guide: Object.freeze({ node: 12, axial: 0, lateral: 1 }),
  supports: 27,
  steelSeats: 20,
});

/** Absolute limits: numerical noise only, not engineering allowances. */
export const FEEDBACK_TOLERANCE = Object.freeze({
  forceKn: 1e-5, // total force and each contact law
  momentKnm: 1e-4, // total moment; the station has arms up to about 25 m
  releasedMomentKnm: 1e-6, // rests and the guide have no moment restraint
  openingM: 1e-9, // a smaller opening counts as closed
});

const fail = (message) => {
  throw Error("Feedback check: " + message);
};
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const vector = (v, length) => Array.isArray(v) && v.length === length && Array.from(v).every(Number.isFinite);
const maxAbs = (v) => Math.max(...v.map(Math.abs));

function sameKeys(value, nodes, name) {
  if (!isObject(value)) fail(name + " must be an object keyed by pipe node.");
  const wanted = new Set(nodes.map(String));
  const missing = [...wanted].filter((id) => !Object.hasOwn(value, id));
  const extra = Object.keys(value).filter((id) => !wanted.has(id));
  if (missing.length || extra.length)
    fail(name + " nodes differ. Missing: " + (missing.join(", ") || "none") + ". Unexpected: " + (extra.join(", ") || "none") + ".");
}

// Compensated sum, so that support order does not affect the residual.
function sum(values) {
  let total = 0, lost = 0;
  for (const v of values) {
    const next = total + v;
    lost += Math.abs(total) >= Math.abs(v) ? total - next + v : v - next + total;
    total = next;
  }
  return total + lost;
}

function wrenchTerms([fx, fy, fz, mx, my, mz], [x, y, z]) {
  return [[fx], [fy], [fz], [mx, y * fz, -z * fy], [my, z * fx, -x * fz], [mz, x * fy, -y * fx]];
}

function checkContact(row, action, openingM) {
  const { forceKn, releasedMomentKnm, openingM: closedM } = FEEDBACK_TOLERANCE;
  const { friction, guide } = FEEDBACK_ASSUMPTIONS;
  const name = "N" + row.node;
  const [fx, fy, fz] = action;
  const isGuide = row.type === "guide";
  if (maxAbs(action.slice(3)) > releasedMomentKnm) fail(name + " carries a moment without a rotational restraint.");
  if (fz > forceKn) fail(name + " pulls the pipe down. Its vertical contact is one-way.");
  const open = openingM !== undefined && openingM > closedM;
  if (open && Math.abs(fz) > forceKn) fail(name + " is open but carries vertical load.");

  const normalKn = open ? 0 : Math.max(0, -fz);
  const limitKn = friction * normalKn;
  // Only the guide's lateral stop can exceed the friction available.
  const frictionKn = isGuide ? Math.abs(action[guide.axial]) : Math.hypot(fx, fy);
  if (frictionKn > limitKn + forceKn)
    fail(name + (isGuide ? " axial" : " horizontal") + " force " + frictionKn + " kN exceeds friction limit " + limitKn + " kN.");
  const result = {
    node: row.node, type: row.type, role: row.role, normalKn, frictionKn, frictionLimitKn: limitKn,
    frictionExcessKn: frictionKn - limitKn,
    // null: equipment rests have no submitted opening.
    openingM: openingM ?? null,
    state: open ? "open" : normalKn > forceKn ? "bearing" : "zero-load",
  };
  if (isGuide) {
    // Least stop force that leaves the lateral friction inside the Coulomb disc.
    const lateralFrictionKn = Math.sqrt(Math.max(0, limitKn ** 2 - frictionKn ** 2));
    result.minimumStopForceKn = Math.max(0, Math.abs(action[guide.lateral]) - lateralFrictionKn);
  }
  return result;
}

/**
 * Throws on invalid or physically inconsistent data. Otherwise returns the
 * residuals (largest absolute component) and contact diagnostics.
 * Passing is a set of necessary conditions, not proof that the iteration converged.
 */
export function checkFeedback(supports, actions, openings) {
  const { guide } = FEEDBACK_ASSUMPTIONS;
  if (!Array.isArray(supports) || supports.length !== FEEDBACK_ASSUMPTIONS.supports) fail("expected all 27 pipe supports.");
  for (const s of supports) {
    if (!isObject(s) || !Number.isInteger(s.node)) fail("a support has no node.");
    if (!vector(s.positionM, 3) || !vector(s.loads?.OPE, 6)) fail("N" + s.node + " has an invalid position or OPE action.");
    if (!["anchor", "rest", "guide"].includes(s.type)) fail("N" + s.node + " has unreviewed type " + s.type + ".");
    if (!["steel", "equipment", "ambiguous"].includes(s.role)) fail("N" + s.node + " has unreviewed role " + s.role + ".");
    if ((s.type === "guide") !== (s.node === guide.node)) fail("N" + guide.node + " must be the only guide.");
    if (s.role === "steel" && s.type === "anchor") fail("N" + s.node + " is an anchor. Steel seats must be rests or the guide.");
  }
  const nodes = supports.map((s) => s.node);
  if (new Set(nodes).size !== nodes.length) fail("a support node is repeated.");
  const steel = supports.filter((s) => s.role === "steel");
  if (steel.length !== FEEDBACK_ASSUMPTIONS.steelSeats) fail("expected 20 steel seats.");
  sameKeys(actions, nodes, "actions");
  sameKeys(openings, steel.map((s) => s.node), "openings");
  for (const id of nodes) if (!vector(actions[id], 6)) fail("N" + id + " needs six finite action components.");
  for (const { node } of steel)
    if (!Number.isFinite(openings[node]) || openings[node] < 0) fail("N" + node + " needs a finite opening of zero or more.");

  // Sum the terms before subtracting totals, so rounding of the totals cancels.
  const terms = [[], [], [], [], [], []];
  for (const s of supports) {
    wrenchTerms(actions[s.node], s.positionM).forEach((t, i) => terms[i].push(...t));
    wrenchTerms(s.loads.OPE, s.positionM).forEach((t, i) => terms[i].push(...t.map((v) => -v)));
  }
  const residual = terms.map(sum);
  const forceResidualKn = maxAbs(residual.slice(0, 3));
  const momentResidualKnm = maxAbs(residual.slice(3));
  if (!(forceResidualKn <= FEEDBACK_TOLERANCE.forceKn)) fail("total force changed by " + forceResidualKn + " kN.");
  if (!(momentResidualKnm <= FEEDBACK_TOLERANCE.momentKnm)) fail("total moment changed by " + momentResidualKnm + " kN·m.");

  const contacts = supports.filter((s) => s.type !== "anchor")
    .map((s) => checkContact(s, actions[s.node], s.role === "steel" ? openings[s.node] : undefined));
  const changes = supports.map((s) => ({
    node: s.node,
    forceKn: maxAbs(actions[s.node].slice(0, 3).map((v, i) => v - s.loads.OPE[i])),
    momentKnm: maxAbs(actions[s.node].slice(3).map((v, i) => v - s.loads.OPE[i + 3])),
  }));
  const largest = (key) => changes.reduce((a, b) => (b[key] > a[key] ? b : a));
  const inState = (state) => contacts.filter((c) => c.state === state).map((c) => c.node);
  return {
    forceResidualKn,
    momentResidualKnm,
    residual,
    // Positive only within tolerance. Negative means every contact is below its limit.
    maxFrictionExcessKn: Math.max(...contacts.map((c) => c.frictionExcessKn)),
    // Closed or nearly closed with no load: allowed, but the state is not resolved.
    zeroLoadNodes: inState("zero-load"),
    openNodes: inState("open"),
    guide: contacts.find((c) => c.type === "guide"),
    maxForceChange: { node: largest("forceKn").node, kn: largest("forceKn").forceKn },
    maxMomentChange: { node: largest("momentKnm").node, knm: largest("momentKnm").momentKnm },
    contacts,
    tolerance: FEEDBACK_TOLERANCE,
    notChecked: [
      "pipe or steel stiffness, displacement compatibility and convergence",
      "friction direction, slip history and other friction equilibria",
      "whether the guide's 5 mm side clearance is closed when a stop force is required",
      "openings of equipment rests, which are not submitted",
      "second-order moments from support movement",
    ],
  };
}

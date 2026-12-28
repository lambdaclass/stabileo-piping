import { STUB, nextId, fixed, coupledFrame } from "../../web/src/seat-coupling.ts";
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { splitMembers, solveSteel } from "../../web/src/seat-frame.ts";
import { rackGravity } from "../../web/src/structure-exchange-frame.ts";
export const THERMAL_FEEDBACK_SCHEMA = "hx201-thermal-feedback/1";
/** Numerical acceptance limits, not engineering allowances. A failed check throws. */
export const THERMAL_FEEDBACK_LIMITS = Object.freeze({
  engineResidual: 1e-6, // kN, kN·m, m and rad at the cycle endpoints
  frictionKn: 1e-6, // shear rebuilt from the previous step
  compatibilityM: 1e-7, // pipe minus seat motion from the two separate solves
  steelMotionM: 1e-9, // rebuilt steel against the coupled endpoint
  steelModelM: 1e-9, // this frame against the station feedback runner
  anchorKn: 1e-5, // rebuilt anchor force against the coupled endpoint
  anchorKnm: 1e-4,
  forceKn: 1e-5, // total of the 27 support actions against the support sheet
  momentKnm: 1e-4,
});
export const LIMITATIONS = Object.freeze([
  "Synthetic station with proposed seats. Diagnostic hold: no design, support, nozzle or construction approval.",
  "Installation applies pipe weight with contents and steel self-weight in one step from an unstressed state. Erection, filling and hydrotest sequences are not modelled.",
  "Heating and cooling scale the thermal strain uniformly over the whole line. There is no time, thermal gradient or line-by-line start-up.",
  "Pressure elongation is off. The pipe uses the ambient modulus at every step.",
  "Small displacements. The coupled steel is linear. Its P-Delta effect is measured at each step but does not feed back.",
  "The six equipment connections and N1 use near-rigid stubs. Equipment and foundation flexibility are excluded, and pump reactions are sensitive to it.",
  "The elastic shear stiffness before sliding is an assumption, not a measured shoe property.",
  "While a seat is open its friction reference follows the pipe. After reseating, friction depends on the step size.",
  "One quasi-static path was followed. This does not prove that the friction solution is unique.",
]);

const SHEAR_STIFFNESS = 1e5; // kN/m per rough contact

const ACTIVE = 1e-6;
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const maxAbs = (v) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);


function check(ok, message) {
  if (!ok) throw Error("Thermal feedback: " + message);
}
function command(request) {
  const r = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  if (r.status !== "ok") throw Error(r.message ?? "Engine command failed.");
  return r.data;
}
/** Same value a reader gets from the JSON file. JSON would turn a non-finite number into null. */
const plainJson = (value) =>
  JSON.parse(JSON.stringify(value, (key, v) => {
    check(typeof v !== "number" || Number.isFinite(v), "non-finite " + key + ".");
    return v;
  }));

/** The station steel of the feedback runner: split members, stiff seat arms, own weight once. */
function steelFrame(station, source) {
  const { scenario, seats } = station;
  const [localYx, localYy, localYz] = scenario.verticalMembersLocalY;
  const { nodes, elements, feet } = splitMembers(source, seats, scenario.mesh.segmentsPerFrameMember, scenario.verticalMembersLocalY);
  const supports = Object.fromEntries(scenario.bases.nodes.map((nodeId, i) => [i + 1, fixed(nodeId)]));
  const { eMPa: e, nu, densityKgM3 } = scenario.material;
  const frame = { nodes, elements, sections: { ...source.sections }, supports, materials: { 1: { id: 1, e, nu } } };
  frame.loads = rackGravity(frame, densityKgM3).loads; // Before the arms, which stay weightless.
  const factor = scenario.seat.armStiffnessFactor;
  frame.sections[99] = { id: 99, ...Object.fromEntries(["a", "iy", "iz", "j"].map((k) => [k, factor * source.sections[1][k]])) };
  const tops = {};
  for (const s of seats) {
    const top = nextId(nodes), arm = nextId(elements), [x, y, z] = s.positionM;
    nodes[top] = { id: top, x, y, z };
    elements[arm] = { id: arm, type: "frame", nodeI: feet[s.node], nodeJ: top, materialId: 1, sectionId: 99, localYx, localYy, localYz };
    tops[s.node] = top;
  }
  return { frame, tops };
}
/** Force of each support on the pipe, summed over its surfaces (kN, plant axes). */
function contactForces(step) {
  const forces = {};
  for (const c of step.contacts)
    forces[c.pipeNode] = add(forces[c.pipeNode] ?? [0, 0, 0], c.axis.map((a, i) => a * c.normalKn + c.tangentKn[i]));
  return forces;
}

/**
 * Operating response of the pipe held only by its anchors, with the contact forces
 * as loads. That model is linear. Reactions are unscaled from the hot modulus,
 * which the engine applies to its report but the coupled command does not.
 */
function anchoredPipe(network, conditionId, forces, hot) {
  const net = structuredClone(network);
  if (!hot) net.conditions.find((c) => c.id === conditionId).temperatureC = net.installTemperatureC;
  for (const n of net.nodes) if (["rest", "guide"].includes(n.support.kind)) n.support = { kind: "free" };
  net.stressData.cases = { [conditionId]: { loads: Object.fromEntries(Object.entries(forces).map(([n, f]) => [n, [...f, 0, 0, 0]])) } };
  const r = command({ command: "solveStress", network: net });
  check(r.converged !== false, "a rebuilt pipe step did not converge.");
  return {
    motionM: Object.fromEntries(r.displacements.filter((d) => !d.bendPoint).map((d) => [d.nodeId, d.ope.translationM])),
    anchorsKn: Object.fromEntries(r.reactions.map((q) => {
      const base = [...q.susForceKn, ...q.susMomentKnm];
      return [q.nodeId, [...q.opeForceKn, ...q.opeMomentKnm].map((v, i) => base[i] + (v - base[i]) / q.reactionModulusRatio)];
    })),
  };
}

/**
 * Separate pipe and steel solves of each step. The full thermal increment is found
 * once and scaled by the load factor. Scaling the temperature would be wrong:
 * tabulated expansion is not linear in it.
 */
function rebuild({ network, conditionId, frame, tops, secondOrder, steps }) {
  const cold = anchoredPipe(network, conditionId, steps[0].forces, false);
  const hot = anchoredPipe(network, conditionId, steps[0].forces, true);
  return steps.map(({ factor, forces }, index) => {
    const base = index === 0 ? cold : anchoredPipe(network, conditionId, forces, false);
    const heated = (key) => Object.fromEntries(Object.entries(base[key]).map(([node, v]) =>
      [node, v.map((x, i) => x + factor * (hot[key][node][i] - cold[key][node][i]))]));
    const loads = Object.entries(tops).map(([node, nodeId]) => {
      const [fx, fy, fz] = forces[node].map((v) => -v);
      return { type: "nodal", data: { nodeId, fx, fy, fz, mx: 0, my: 0, mz: 0 } };
    });
    const steel = solveSteel({ ...frame, loads: [...frame.loads, ...loads] }, secondOrder, "Thermal feedback steel");
    const motion = (r) => {
      const all = new Map(r.displacements.map((d) => [d.nodeId, [d.ux, d.uy, d.uz]]));
      return Object.fromEntries(Object.entries(tops).map(([node, id]) => [node, all.get(id)]));
    };
    return {
      pipeM: heated("motionM"),
      anchorsKn: heated("anchorsKn"),
      seatM: motion(steel.linear),
      seatSecondOrderM: motion(steel.second),
      b2Factor: steel.b2Factor,
    };
  });
}

/** Largest error in the Coulomb law, rebuilt from this and the previous step only. */
function frictionError(history, friction, stiffness) {
  let error = 0;
  const before = new Map();
  for (const step of history.steps)
    step.contacts.forEach((c, j) => {
      const last = before.get(j) ?? { relativeM: [0, 0, 0], tangentKn: [0, 0, 0], normalKn: 0 };
      const mu = c.kind === "rest" ? friction.get(c.pipeNode) : 0;
      const limit = mu * Math.max(0, c.normalKn);
      const kept = last.normalKn > ACTIVE ? last.tangentKn : [0, 0, 0];
      const trial = kept.map((t, i) => (c.axis[i] ? 0 : t - stiffness * (c.relativeM[i] - last.relativeM[i])));
      const size = Math.hypot(...trial);
      const expected = mu === 0 || limit === 0 ? [0, 0, 0] : size <= limit ? trial : trial.map((t) => (t * limit) / size);
      error = Math.max(error, maxAbs(sub(expected, c.tangentKn)), Math.hypot(...c.tangentKn) - limit);
      if (c.kind === "rest") error = Math.max(error, -c.normalKn);
      before.set(j, c);
    });
  return error;
}

/** Sum of support actions about the plant origin, at the original positions. */
const wrench = (rows, supports) =>
  rows.reduce((sum, r, i) => {
    const [x, y, z] = supports[i].positionM, [fx, fy, fz, mx, my, mz] = r.actionKn;
    return add(sum, [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx]);
  }, Array(6).fill(0));

const force = (row) => row.actionKn.slice(0, 3);
/** Force change at each support between two states, largest first. */
const changes = (a, b) =>
  a
    .map((r, i) => ({ node: r.node, fromKn: force(r), toKn: force(b[i]), differenceKn: Math.hypot(...sub(force(b[i]), force(r))) }))
    .sort((p, q) => q.differenceKn - p.differenceKn);
/** Largest change of a contact force between two histories on the same steps. */
function historyDifference(a, b, every = 1) {
  let worst = { differenceKn: 0, node: null, step: null };
  a.steps.forEach((s, index) => {
    if (index % every) return;
    const x = contactForces(s), y = contactForces(b.steps[index]);
    for (const node in x) {
      const differenceKn = Math.hypot(...sub(x[node], y[node]));
      if (differenceKn > worst.differenceKn) worst = { differenceKn, node: Number(node), step: index };
    }
  });
  return worst;
}

/** The engine repeats one orientation notice per element. Keep a single line with the count. */
function compactWarnings(list) {
  const oriented = list.filter((w) => /^Element \d+ is nearly vertical/.test(w));
  const rest = list.filter((w) => !oriented.includes(w));
  return oriented.length
    ? [...rest, oriented.length + " engine notices about default local axes on nearly vertical elements are grouped here. Read them by element in the engine output."]
    : rest;
}

export async function thermalFeedback({source,frame:rawFrame,station},runTask,{ stepsPerLeg = 16, cycles = 2 } = {}) {
  check(Number.isInteger(stepsPerLeg) && stepsPerLeg >= 2 && stepsPerLeg <= 32, "use 2 to 32 steps per leg.");
  check(Number.isInteger(cycles) && cycles >= 1 && cycles <= 4, "use 1 to 4 cycles.");
  const limits = THERMAL_FEEDBACK_LIMITS;
  const { network } = normalizeBundle(source);
  check(network.conditions.length === 1, "expected one operating condition.");
  check(!Object.keys(network.stressData?.cases ?? {}).length, "unreviewed condition loads.");
  const condition = network.conditions[0];
  const plain = toWasmNetwork(network);
  const { scenario, seats } = station;
  const supports = station.baseline.supports.map((s) => {
    const support = network.nodes.find((n) => n.id === s.node).support;
    return { node: s.node, type: s.type, role: s.role, member: s.member ?? null, mu: support.friction ?? 0, positionM: s.positionM };
  });
  check(supports.length === 27 && seats.length === 20 && supports.every((s) => s.type === "anchor" || s.mu > 0), "unexpected supports.");
  const friction = new Map(supports.map((s) => [s.node, s.mu]));

  // The steel rebuilt here must respond like the steel of the station feedback runner.
  const { frame, tops } = steelFrame(station,rawFrame);
  const probe = Object.fromEntries(supports.map((s) => [s.node, station.baseline.supports.find((b) => b.node === s.node).loads.OPE]));
  const known = station.steel(probe).motion;
  const probed = solveSteel(
    { ...frame, loads: [...frame.loads, ...seats.map(({ node }) => {
      const [fx, fy, fz, mx, my, mz] = probe[node];
      return { type: "nodal", data: { nodeId: tops[node], fx, fy, fz, mx, my, mz } };
    })] }, scenario.secondOrder, "Steel comparison").second;
  const steelModelM = Math.max(...seats.map(({ node }) => {
    const d = probed.displacements.find((q) => q.nodeId === tops[node]);
    return maxAbs(sub([d.ux, d.uy, d.uz], known[node]));
  }));

  const localY = scenario.verticalMembersLocalY;
  const request = (stubs, seatTops, stiffness) => {
    const { frame: rack, nodeOf } = coupledFrame(frame, seatTops, stubs, localY);
    return { command: "reviewRackCoupling", network: plain, conditionId: condition.id, study: {
      frame: rack, attachments: supports.map((s) => ({ pipeNode: s.node, rackNode: nodeOf[s.node] })),
      frictionStepsPerLeg: stepsPerLeg, frictionCycles: cycles, tangentialStiffnessKnM: stiffness } };
  };
  const held = supports.filter((s) => s.role !== "steel");
  const [coupled, softer, rigid] = await Promise.all([
    request(held, tops, SHEAR_STIFFNESS),
    request(held, tops, SHEAR_STIFFNESS / 10),
    request(supports, {}, SHEAR_STIFFNESS), // Same solver and path with every seat fixed.
  ].map((r, i) => {
    const task = runTask({ kind: "couple", request: r });
    // The two comparisons may fail alone. Their values are then withheld, never replaced.
    return i === 0 ? task : task.catch((e) => ({ withheld: e.message }));
  }));
  const history = coupled.frictionHistory;
  const turn = 2 * stepsPerLeg, last = turn * cycles;
  check(history.steps.length === last + 1 && coupled.cases.length === 2 * cycles + 1, "the coupled history is incomplete.");

  // Separate pipe and steel solves of every step, shared between threads.
  const jobs = history.steps.map((s) => ({ factor: s.factor, forces: contactForces(s) }));
  const size = Math.ceil(jobs.length / 4);
  const rebuilt = (await Promise.all(
    [0, 1, 2, 3].map((i) => jobs.slice(i * size, (i + 1) * size)).filter((c) => c.length).map((steps) =>
      runTask({ kind: "rebuild", network: plain, conditionId: condition.id, frame, tops, secondOrder: scenario.secondOrder, steps })),
  )).flat();

  const sheet = command({ command: "supportLoadSheet", network: plain, conditionIndex: 0, sheetOptions: { occasional: [] } });
  const column = sheet.cases.findIndex((c) => c.id === "OPE" && c.reference);
  check(sheet.converged === true && column >= 0, "the independent support sheet did not converge.");
  const reference = wrench(supports.map((s) => ({ actionKn: sheet.supports.find((q) => q.nodeId === s.node).loads[column] })), supports);

  const worst = { compatibilityM: 0, steelMotionM: 0, anchorKn: 0, anchorKnm: 0, forceKn: 0, momentKnm: 0, engineResidual: 0 };
  const raise = (key, value) => (worst[key] = Math.max(worst[key], value));
  let secondOrderM = 0;
  const steps = history.steps.map((step, index) => {
    const own = rebuilt[index];
    const rows = supports.map(({ node, type, role }) => {
      const pipeMotionM = own.pipeM[node];
      if (type === "anchor") return { node, state: "anchor", actionKn: own.anchorsKn[node].map((v) => -v), pipeMotionM, seatMotionM: null };
      const contacts = step.contacts.filter((c) => c.pipeNode === node);
      const bearing = contacts.find((c) => c.kind === "rest");
      check(bearing && contacts.length === (type === "guide" ? 2 : 1), "unreviewed contact at N" + node + ".");
      const seatMotionM = role === "steel" ? own.seatM[node] : null;
      raise("compatibilityM", maxAbs(sub(sub(pipeMotionM, seatMotionM ?? [0, 0, 0]), bearing.relativeM)));
      if (seatMotionM) secondOrderM = Math.max(secondOrderM, Math.hypot(...sub(seatMotionM, own.seatSecondOrderM[node])));
      const guide = contacts.find((c) => c !== bearing);
      const open = bearing.face === "lifted";
      return {
        node,
        state: open ? "open" : bearing.state,
        actionKn: [...contactForces({ contacts })[node].map((v) => -v), 0, 0, 0],
        normalKn: bearing.normalKn,
        frictionKn: bearing.tangentKn.slice(0, 2).map((v) => -v),
        frictionLimitKn: bearing.limitKn,
        ...(guide ? { guideYKn: -guide.normalKn * guide.axis[1] } : {}),
        openingM: open ? bearing.relativeM[2] : 0,
        relativeM: bearing.relativeM,
        pipeMotionM,
        seatMotionM,
      };
    });
    const residual = sub(wrench(rows, supports), reference);
    raise("forceKn", maxAbs(residual.slice(0, 3)));
    raise("momentKnm", maxAbs(residual.slice(3)));
    const phase = index % turn;
    return {
      index,
      cycle: index === 0 ? 0 : Math.ceil(index / turn),
      leg: index === 0 ? "installation" : phase > 0 && phase <= stepsPerLeg ? "heating" : "cooling",
      factor: step.factor,
      slidingWorkJ: step.cumulativeSlidingWorkJ,
      maxSeatMotionM: Math.max(...rows.filter((r) => r.seatMotionM).map((r) => Math.hypot(...r.seatMotionM))),
      openNodes: rows.filter((r) => r.state === "open").map((r) => r.node),
      slidingNodes: rows.filter((r) => r.state === "slide").map((r) => r.node),
      residual,
      supports: rows,
    };
  });

  // The coupled command returns full connections only at installation, hot and cold ends.
  coupled.cases.forEach((c, i) => {
    raise("engineResidual", Math.max(c.maxForceResidualKn, c.maxMomentResidualKnm, c.maxTranslationResidualM, c.maxRotationResidualRad));
    const own = rebuilt[i * stepsPerLeg];
    for (const q of c.connections) {
      if (q.pipeNode in tops) raise("steelMotionM", maxAbs(sub(q.rackMotion.slice(0, 3), own.seatM[q.pipeNode])));
      if (q.state !== "anchor") continue;
      const d = sub(q.onPipe, own.anchorsKn[q.pipeNode]);
      raise("anchorKn", maxAbs(d.slice(0, 3)));
      raise("anchorKnm", maxAbs(d.slice(3)));
    }
  });
  const item = (id, text, value, limit, unit) => ({ id, text, value, limit, unit, passed: value <= limit });
  const checks = [
    item("engineResidual", "Coupled pipe and steel residual at the cycle ends", worst.engineResidual, limits.engineResidual, "kN, kN·m, m or rad"),
    item("frictionMemory", "Shear rebuilt from the previous step with the Coulomb law", frictionError(history, friction, SHEAR_STIFFNESS), limits.frictionKn, "kN"),
    item("compatibility", "Pipe minus seat motion from separate solves, every step", worst.compatibilityM, limits.compatibilityM, "m"),
    item("steelMotion", "Separate steel solve against the coupled seats, cycle ends", worst.steelMotionM, limits.steelMotionM, "m"),
    item("steelModel", "Steel model against the station feedback runner", steelModelM, limits.steelModelM, "m"),
    item("anchorForce", "Separate pipe solve against the coupled anchor forces, cycle ends", worst.anchorKn, limits.anchorKn, "kN"),
    item("anchorMoment", "Separate pipe solve against the coupled anchor moments, cycle ends", worst.anchorKnm, limits.anchorKnm, "kN·m"),
    item("totalForce", "Total support force against the independent sheet, every step", worst.forceKn, limits.forceKn, "kN"),
    item("totalMoment", "Total support moment about the plant origin, every step", worst.momentKnm, limits.momentKnm, "kN·m"),
  ];
  const failed = checks.filter((c) => !c.passed);
  check(!failed.length, "failed checks: " + failed.map((c) => c.id + " " + c.value + " " + c.unit).join(", ") + ".");

  const events = [];
  for (let i = 1; i < steps.length; i++)
    steps[i].supports.forEach((s, j) => {
      if ((steps[i - 1].supports[j].state === "open") !== (s.state === "open"))
        events.push({ node: s.node, event: s.state === "open" ? "lift" : "reseat", step: i, cycle: steps[i].cycle, leg: steps[i].leg, factorFrom: steps[i - 1].factor, factorTo: steps[i].factor });
    });
  const at = (i) => steps[i].supports;
  const half = stepsPerLeg % 2 === 0 ? stepsPerLeg / 2 : null;
  const memory = {
    firstReturn: changes(at(0), at(turn)),
    lastCycleKn: cycles > 1 ? changes(at(last - turn), at(last))[0].differenceKn : null,
    halfHeating: half === null ? null : changes(at(half), at(turn - half)), // Same strain, opposite travel.
  };
  // Contact forces only. Anchor forces are not rebuilt for the fixed-seat history.
  const seatEffect = rigid.withheld ? null : [["installed", 0], ["firstHot", stepsPerLeg], ["firstCold", turn]].map(([state, i]) => {
    const flexible = contactForces(history.steps[i]), still = contactForces(rigid.frictionHistory.steps[i]);
    return { state, step: i, supports: Object.keys(flexible).map((node) => ({
      node: Number(node), fixedSeatKn: still[node].map((v) => -v), flexibleSeatKn: flexible[node].map((v) => -v),
      differenceKn: Math.hypot(...sub(flexible[node], still[node])) })).sort((a, b) => b.differenceKn - a.differenceKn) };
  });
  const peak = steps.reduce((a, b) => (b.maxSeatMotionM > a.maxSeatMotionM ? b : a));
  const peakSeat = peak.supports.filter((r) => r.seatMotionM).reduce((a, b) => (Math.hypot(...b.seatMotionM) > Math.hypot(...a.seatMotionM) ? b : a));
  const shear = softer.withheld ? { withheld: softer.withheld } : {
    ...historyDifference(history, softer.frictionHistory),
    cycleEnds: historyDifference(history, softer.frictionHistory, stepsPerLeg),
  };
  const top = ([c]) => ({ node: c.node, differenceKn: c.differenceKn });
  return plainJson({
    schema: THERMAL_FEEDBACK_SCHEMA,
    status: "hold",
    verdict: null,
    synthetic: true,
    station: network.name,
    layout: "Proposed seats",
    frameSha256: station.frameSha256,
    condition: { id: condition.id, installTemperatureC: network.installTemperatureC, temperatureC: condition.temperatureC, pressurePa: condition.pressurePa },
    convention: "Actions of the pipe on the support, kN and kN·m. Motions in m. Global axes, Z up. Relative motion is pipe minus seat. Factor 0 is installed weight and 1 is full thermal strain.",
    coupling: {
      command: "reviewRackCoupling", flexibleSeats: seats.length, rigidStubs: held.map((s) => s.node),
      steel: "linear, full three-dimensional frame", pipe: "linear beams with unilateral contact and Coulomb friction",
      shearStiffnessKnM: SHEAR_STIFFNESS, stub: STUB,
    },
    path: { stepsPerLeg, cycles, steps: steps.length },
    summary: {
      peakSeatMotion: { node: peakSeat.node, step: peak.index, motionM: peakSeat.seatMotionM, magnitudeM: peak.maxSeatMotionM },
      coldReturnChange: top(memory.firstReturn),
      halfStrainChange: memory.halfHeating && top(memory.halfHeating),
      lastCycleChangeKn: memory.lastCycleKn,
      hotSeatEffect: seatEffect && top(seatEffect[1].supports),
      openNodes: { installed: steps[0].openNodes, firstHot: steps[stepsPerLeg].openNodes, firstCold: steps[turn].openNodes },
      slidingWorkJ: steps[last].slidingWorkJ,
      checksPassed: checks.length,
    },
    supports,
    steps,
    events,
    memory,
    seatEffect,
    ...(rigid.withheld ? { seatEffectWithheld: rigid.withheld } : {}),
    checks,
    sensitivity: {
      // Differences, not error bounds.
      stepHalving: { maxForceChangeKn: history.maxRefinementChangeKn, maxMotionChangeM: history.maxRefinementMotionM, stateChanged: history.contactChangedOnRefinement },
      shearStiffnessTenth: { shearStiffnessKnM: SHEAR_STIFFNESS / 10, ...shear },
      omittedPDelta: { maxSeatMotionM: secondOrderM, maxB2Factor: Math.max(...rebuilt.map((r) => r.b2Factor)) },
    },
    referenceWrench: reference,
    limitations: [...LIMITATIONS],
    warnings: compactWarnings([...new Set([...coupled.warnings, ...sheet.warnings])]),
  });
}


export function solveTask(task) {
  if (task.kind === "rebuild") return rebuild(task);
  const { frictionHistory, cases, warnings } = command(task.request);
  return { frictionHistory, cases, warnings };
}

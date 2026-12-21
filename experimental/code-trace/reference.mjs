export function example(reverse = false) {
  const conditions = [
    { id: 'PUSH', pressurePa: 300000, temperatureC: 60 },
    { id: 'PULL', pressurePa: 2000000, temperatureC: 100 },
  ].map(c => ({ ...c, name: c.id, cycles: 7000 }));
  return {
    name: 'Cantilever', version: 1, installTemperatureC: 20,
    fluid: { name: 'Water', densityKgM3: 998, dynamicViscosityPaS: 0.001, vaporPressurePa: 2300 },
    materials: { steel: {
      name: 'Reference steel', grade: 'custom', eAmbientMpa: 200000, nu: 0.3,
      densityKgM3: 7850, alphaPerC: 1.2e-5, scMpa: 138, shMpa: 138, syMpa: 241,
    } },
    conditions,
    nodes: [
      { id: 11, position: [0, 0, 0], support: { kind: 'anchor' },
        hydraulic: { kind: 'reservoir', total_head_m: 70 } },
      { id: 22, position: [3, 0, 0], support: { kind: 'free' },
        hydraulic: { kind: 'junction', demand_m3_s: 0.001 },
        externalLoadKn: [-8, 1.4, -1.8, 1.2, 0.5, -0.3] },
    ],
    edges: [{ id: 7, from: reverse ? 22 : 11, to: reverse ? 11 : 22, material: 'steel',
      kind: { kind: 'pipe', dn: 150, schedule: '40', roughness_m: 0.000045 } }],
    stressData: { cases: {
      PUSH: { loads: { 22: [2, 1, -2, 1.1, -5, -3] } },
      PULL: { loads: { 22: [-3, -2, 1, -1.2, 4, 3] } },
    } },
  };
}

export function restrained(reverse, rotationScale = 1) {
  const net = example(reverse);
  net.name = 'Restrained span with imposed end rotation';
  net.conditions = [{ ...net.conditions[0], id: 'HOT', name: 'HOT' }];
  net.nodes[1].support = { kind: 'anchor' };
  delete net.nodes[1].externalLoadKn;
  const rotations = [0.003, 0.004, -0.005].map(r => r * rotationScale);
  net.stressData.cases = { HOT: { movements: { 22: [0, 0, 0, ...rotations] } } };
  return net;
}

export const constraints = {
  coupleEdgePressures: false, coupleThermalProfile: false,
  stressOptions: { recordEndActions: true, corrosionAllowanceM: 0.001 },
};

// Dimensions in m for DN150 Sch 40. The reference uses no solver outputs.
function section(loss) {
  const D = 0.1683;
  const d = D - 2 * (0.00711 - loss);
  const I = Math.PI * (D ** 4 - d ** 4) / 64;
  return { I, Z: 2 * I / D, A: Math.PI * (D ** 2 - d ** 2) / 4, bore: Math.PI * d ** 2 / 4 };
}
const nominal = section(0);
const reduced = section(constraints.stressOptions.corrosionAllowanceM);
const winner = rows => rows.reduce((a, b) => a.ratio > b.ratio ? a : b);

function check(station, id, actions, section, thrust, allowable) {
  const [n, t, y, z] = actions;
  const normal = Math.abs(n + (thrust ?? 0)) / section.A + Math.hypot(y, z) / section.Z;
  const stress = Math.hypot(normal, t / section.Z) / 1000;
  return { ...station, id, actions, section, thrust, stress, allowable, ratio: stress / allowable };
}

// Closed forms for these fixtures only. Global X points from 11 to 22.
// In the trace convention reversing the span changes the sign of Mz.
export function reference(net) {
  if (net.nodes[1].support.kind === 'rest') return restReference(net);
  const steel = net.materials.steel;
  const tip = net.nodes[1];
  const L = tip.position[0];
  const w = lineWeight(net);
  const sign = net.edges[0].from === 11 ? 1 : -1;
  const clamped = tip.support.kind === 'anchor';
  function cut([x, y, z, tx, ty, tz], arm, q) {
    return [x, -tx, -ty + arm * z - q * arm ** 2 / 2, -sign * (tz + arm * y)];
  }
  function imposed({ id, temperatureC }, right) {
    const E = steel.eAmbientMpa * 1000;
    const G = E / (2 * (1 + steel.nu));
    const [, , , rx, ry, rz] = net.stressData.cases[id].movements[22];
    const k = (right ? -4 : 2) * E * nominal.I / L;
    return [-E * nominal.A * steel.alphaPerC * (temperatureC - net.installTemperatureC),
      -G * 2 * nominal.I * rx / L, k * ry, sign * k * rz];
  }

  const stations = net.nodes.map(({ id }) => {
    const station = { node: id, start: net.edges[0].from === id };
    const right = id === 22;
    const arm = right ? 0 : L;
    const sustained = clamped
      ? [0, 0, -w * L ** 2 / 12, 0]
      : cut(tip.externalLoadKn, arm, w);
    const sl = winner(net.conditions.map(c => check(station, c.id, sustained, reduced,
      c.pressurePa * reduced.bore / 1000, steel.shMpa)));
    const sa = 1.25 * steel.scMpa + 0.25 * steel.shMpa + Math.max(steel.shMpa - sl.stress, 0);
    const singles = net.conditions.map(c => {
      const vector = clamped ? imposed(c, right) : cut(net.stressData.cases[c.id].loads[22], arm, 0);
      return check(station, c.id, vector, nominal, undefined, sa);
    });
    const [a, b] = singles;
    const ranges = [...singles];
    if (b) {
      const difference = a.actions.map((v, i) => v - b.actions[i]);
      ranges.push({ ...check(station, a.id, difference, nominal, undefined, sa), subtract: b.id });
    }
    return { sl, ranges: ranges.map(r => ({ ...r, credit: sl })) };
  });
  // Both ends tie exactly for the clamped sustained case. Accept either in the test.
  const sl = winner(stations.map(s => s.sl));
  const candidates = stations[0].ranges.map((r, i) => winner([r, stations[1].ranges[i]]));
  if (candidates.length === 3) {
    // The paired range is the largest for these inputs. All cases have 7000 cycles.
    const [a, b, pair] = candidates;
    if (pair.stress <= Math.max(a.stress, b.stress)) throw Error('Expected a dominant pair');
    const n = Math.ceil(7000 * (1 + (a.stress / pair.stress) ** 3 + (b.stress / pair.stress) ** 3));
    const f = Math.min(1, 20 * n ** -0.333);
    if (f < 1) {
      pair.equivalent = n;
      pair.allowable *= f;
      pair.ratio = pair.stress / pair.allowable;
    }
  }
  return { sl, se: winner(candidates), tiedEnds: clamped ? stations.map(s => s.sl) : [sl] };
}

// One frictionless vertical rest at the tip. Forces are positive along global Z,
// moments by the right-hand rule about Y. The two threshold probes straddle
// zero free displacement by 10 N while the final operating moment is −0.1 kN·m.
export function propped(reverse, id) {
  const net = example(reverse);
  net.name = 'Unilateral rest';
  const tip = net.nodes[1];
  tip.support = { kind: 'rest', friction: 0 };
  const w = lineWeight(net);
  const L = tip.position[0];
  const threshold = 3 * w * L / 8 - 3 * 0.1 / (2 * L);
  const [installed, operating] = {
    LIFT: [-1, 1], SEAT: [1, -1], CLOSED: [-1, -2], OPEN: [1, 2],
    BELOW: [-1, threshold - 0.01], ABOVE: [-1, threshold + 0.01],
  }[id];
  tip.externalLoadKn = [0, 0, installed, 0, 0.1, 0];
  net.conditions = [{ ...net.conditions[0], id, name: id }];
  net.stressData.cases = { [id]: { loads: { 22: [0, 0, operating - installed, 0, -0.2, 0] } } };
  return net;
}

function lineWeight(net) {
  return (net.materials.steel.densityKgM3 * nominal.A + net.fluid.densityKgM3 * nominal.bore) * 9.80665 / 1000;
}

// Closed-form Euler–Bernoulli compliance with the documented finite contact
// stiffness. A frozen support pattern can have a negative spring reaction.
function restReference(net) {
  const tip = net.nodes[1];
  const [condition] = net.conditions;
  const { id } = condition;
  const steel = net.materials.steel;
  const L = tip.position[0];
  const w = lineWeight(net);
  const EI = steel.eAmbientMpa * 1000 * nominal.I;
  const compliance = L ** 3 / (3 * EI);
  const k = 10000 / compliance; // Between the two penalty limits for this span.
  const [, , force, , moment] = tip.externalLoadKn;
  const [, , df, , dm] = net.stressData.cases[id].loads[22];

  function solve(f, m, frozen) {
    const free = f * compliance - m * L ** 2 / (2 * EI) - w * L ** 4 / (8 * EI);
    const closed = frozen ?? (free < 0);
    const z = closed ? free / (1 + k * compliance) : free;
    const reaction = closed ? -k * z : 0;
    const cut = x => -m + (f + reaction) * x - w * x ** 2 / 2;
    return { closed, z, reaction, cut, rootForce: w * L - f - reaction };
  }
  const sus = solve(force, moment);
  const ope = solve(force + df, moment + dm);
  const split = sus.closed !== ope.closed;
  const held = solve(force, moment, ope.closed);
  const stations = net.nodes.map(({ id: node }) => {
    const station = { node, start: net.edges[0].from === node };
    const x = node === 11 ? L : 0;
    const evaluate = (state, sustained, allowable) => {
      const my = sustained ? state.cut(x) : ope.cut(x) - state.cut(x);
      const base = split ? (state === sus ? 'installed' : 'operating') : undefined;
      const section = sustained ? reduced : nominal;
      const thrust = sustained ? condition.pressurePa * reduced.bore / 1000 : undefined;
      return { ...check(station, id, [0, 0, my, 0], section, thrust, allowable), base };
    };
    const installed = evaluate(sus, true, steel.shMpa);
    const sl = winner([installed, evaluate(held, true, steel.shMpa)]);
    const sa = 1.25 * steel.scMpa + 0.25 * steel.shMpa + Math.max(steel.shMpa - sl.stress, 0);
    const se = winner([evaluate(held, false, sa), evaluate(sus, false, sa)]);
    return { installed, sl, se: { ...se, credit: sl } };
  });
  const sl = winner(stations.map(s => s.sl));
  const se = winner(stations.map(s => s.se));
  const installedPeak = split ? winner(stations.map(s => s.installed)).stress : undefined;
  return { sl, se, tiedEnds: [sl], contact: { sus, ope, held, split, installedPeak, L } };
}

// E7 points along +X in space. The other two free legs make E7 either a
// through leg or the branch of a declared equal welding tee at the anchor.
export function tee({ branch = false, reverse = false, plane = 'up', tip = false } = {}) {
  const [c, s] = { flat: [1, 0], vertical: [0, 1], up: [0.8, 0.6], down: [0.8, -0.6] }[plane];
  const net = example(reverse);
  net.name = 'Welding tee · E7 ' + (branch ? 'branch' : 'run') + ' · ' + plane + (tip ? ' · tip' : '');
  net.conditions.length = 1;
  const load = tip ? [5, 0.9, -2, 1.1, -5, -3] : [10, 1, 2.6, 5.2, -6, 0.4];
  net.stressData = { branches: { 11: 'weldingTee' }, cases: { PUSH: { loads: { 22: load } } } };
  const transverse = [0, 3 * c, 3 * s];
  for (const [id, position] of [[33, branch ? transverse.map(v => -v) : [-3, 0, 0]], [44, transverse]]) {
    net.nodes.push({ id, position, support: { kind: 'free' },
      hydraulic: { kind: 'junction', demand_m3_s: 0.001 } });
    net.edges.push({ ...net.edges[0], id: id === 33 ? 8 : 9, from: 11, to: id });
  }
  return net;
}

// Specialization to this one geometry. Compute stresses in the physical
// frame, then map signed actions and the plane normal into the trace frame.
export function teeReference(net) {
  const [, tip, opposite, transverse] = net.nodes;
  const L = tip.position[0];
  const [, c, s] = transverse.position.map(v => v / L);
  const branch = opposite.position[0] === 0;
  const sign = net.edges[0].from === 11 ? 1 : -1;
  const [condition] = net.conditions;
  const steel = net.materials.steel;
  const thrust = condition.pressurePa * reduced.bore / 1000;
  // Equal diameter and thickness, nominal mean radius / wall thickness.
  const r = (168.3 - 7.11) / (2 * 7.11);
  const factors = branch
    ? [0.33, 0.42, 0.42].map(k => k * r ** (2 / 3))
    : [0.98 * r ** 0.35, 0.61 * r ** 0.29, 0.34 * r ** (2 / 3)];
  const offset = branch ? 0.1683 / 2 : 0;
  function station(x, node) {
    const a = L - x;
    const root = x === 0;
    const [ii, io, it] = root ? factors : [1, 1, 1];
    const ib = Math.max(1, 0.75 * Math.max(ii, io));
    const sus = [1, ib, ib, Math.max(1, 0.75 * it)];
    const exp = [io, ii, io, it];
    function evaluate([fx, fy, fz, tx, ty, tz], indices, section, pressure, allowable) {
      // No gravity on the rigid stub. Tip forces still act over the full arm.
      const weightMoment = lineWeight(net) * (a ** 2 - Math.max(0, offset - x) ** 2) / 2;
      const y = -ty + a * fz - (pressure === undefined ? 0 : weightMoment);
      const z = -tz - a * fy;
      const [axial, inPlane, outPlane, torsion] = indices;
      const bending = Math.hypot(inPlane * (c * z - s * y), outPlane * (-c * y - s * z));
      const normal = axial * Math.abs(fx + (pressure ?? 0)) / section.A + bending / section.Z;
      const stress = Math.hypot(normal, torsion * tx / section.Z) / 1000;
      return { node, id: condition.id, start: net.edges[0].from === node,
        element: branch && root ? 4 : 1, actions: [fx, -tx, y, sign * z], indices,
        plane: root && pressure === undefined ? [-s, sign * c] : undefined,
        section, thrust: pressure, stress, allowable, ratio: stress / allowable };
    }
    const sl = evaluate(tip.externalLoadKn, sus, reduced, thrust, steel.shMpa);
    const sa = 1.25 * steel.scMpa + 0.25 * steel.shMpa + Math.max(steel.shMpa - sl.stress, 0);
    const se = evaluate(net.stressData.cases[condition.id].loads[22], exp, nominal, undefined, sa);
    return { sl, se: { ...se, credit: sl } };
  }
  const cuts = [station(0, 11), station(L, 22)];
  if (branch) cuts.push(station(offset)); // Also bound the plain cut at the run surface.
  const sl = winner(cuts.map(r => r.sl));
  const se = winner(cuts.map(r => r.se));
  if (!sl.node || !se.node) throw Error('Unexpected governing cut at the run surface');
  return { branch, factors, sl, se, tiedEnds: [sl] };
}

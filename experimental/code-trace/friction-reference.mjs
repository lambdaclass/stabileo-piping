// Closed-form beam compliance and a scalar Coulomb solve for one horizontal
// cantilever. Geometry, external loads and material inputs are the only data.
// No frame matrices, fitted forces, solver output or production stress routines.
import { example, constraints } from './reference.mjs';

function section(loss) {
  const od = 0.1683, id = od - 2 * (0.00711 - loss);
  const I = Math.PI / 64 * (od ** 4 - id ** 4);
  return { A: Math.PI / 4 * (od ** 2 - id ** 2), I, Z: 2 * I / od, bore: Math.PI / 4 * id ** 2 };
}

const gross = section(0);
const corroded = section(constraints.stressOptions.corrosionAllowanceM);
const minus = (a, b) => a.map((v, i) => v - b[i]);
const sum = (a, b) => a.map((v, i) => v + b[i]);

function beam(net) {
  const L = net.nodes[1].position[0];
  const steel = net.materials.steel;
  const E = steel.eAmbientMpa * 1000;
  const w = (gross.A * steel.densityKgM3 + gross.bore * net.fluid.densityKgM3) * 9.80665 / 1000;
  const cx = L / (E * gross.A), cy = L ** 3 / (3 * E * gross.I);
  return { L, w, cx, cy, k: 10000 / cy, steel };
}

export const scenarios = ['STICK', 'BELOW', 'ABOVE', 'HEAT', 'COOL', 'BASE', 'REVERSE', 'OVERLOAD',
  'DRAG', 'COMPRESSION', 'BOTH'];

export function frictionSpan(id, reverse = false) {
  if (!scenarios.includes(id)) throw Error('Unknown friction case');
  const net = example(reverse);
  net.name = 'Frictional rest · ' + id;
  const tip = net.nodes[1];
  tip.support = { kind: 'rest', friction: 0.35 };
  tip.externalLoadKn = [0.25, 0.2, -2, 0.15, 0.1, -0.1];
  let temperatureC = 60;
  const total = [-1.05, 1.9, -3, 0.85, -0.1, -0.3];
  if (['STICK', 'BELOW', 'ABOVE'].includes(id)) {
    // Prescribe a trial sticking demand in a 3:4 direction on the two sides
    // of the friction circle. Force components alone are not the criterion.
    const { L, w, cx, cy, k } = beam(net);
    const mu = tip.support.friction;
    const normal = (3 + 3 * w * L / 8 - 3 * 0.1 / (2 * L)) / (1 + 1 / (k * cy));
    const demand = { STICK: 0.4, BELOW: 0.99, ABOVE: 1.01 }[id] * mu * normal;
    temperatureC = net.installTemperatureC;
    total[0] = 0.6 * demand * (1 + 1 / (cx * mu * k));
    total[1] = 0.8 * demand * (1 + 1 / (cy * mu * k)) - 3 * total[5] / (2 * L);
  }
  if (id === 'COOL') temperatureC = 5;
  if (id === 'BASE') tip.imposedDisplacementM = [0.003, 0.001, 0.002];
  if (id === 'REVERSE') {
    tip.externalLoadKn = [0.25, -2.1, -2, 0.15, 0.1, -0.1];
    total[0] = 1;
  }
  // Force all four combinations of the sustained and expansion envelope winners.
  if (id === 'COMPRESSION' || id === 'BOTH') tip.externalLoadKn = [-0.5, 0, -2, 0.15, 0.1, 0];
  if (id === 'DRAG' || id === 'BOTH') {
    tip.imposedDisplacementM = [0, 0.003, 0];
    total[0] = tip.externalLoadKn[0] + 0.1;
    total[1] = tip.externalLoadKn[1];
    total[5] = tip.externalLoadKn[5];
  }
  if (id === 'OVERLOAD') total[1] = -20;
  net.conditions = [{ ...net.conditions[0], id, name: id, temperatureC }];
  net.stressData.cases = { [id]: { loads: { 22: minus(total, tip.externalLoadKn) } } };
  return net;
}

// p = unsupported horizontal travel relative to the base. Let f denote the
// load on the base. Then w = p - C f and w = d f. In stick d = 1 / kt.
// In slip, |f| decreases strictly with d, so bracket it and bisect.
function friction(p, compliance, kt, limit) {
  if (limit === 0) return { drag: [0, 0], regime: 'free' };
  const force = d => p.map((x, i) => x / (compliance[i] + d));
  let lo = 1 / kt;
  const trial = Math.hypot(...force(lo)) / limit;
  if (trial <= 1) return { drag: force(lo), regime: 'stick', trial };
  let hi = Math.hypot(...p) / limit;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (Math.hypot(...force(mid)) > limit) lo = mid;
    else hi = mid;
  }
  return { drag: force(hi), regime: 'slide', trial };
}

export function frictionReference(net, frictionless = false) {
  const { L, w, cx, cy, k, steel } = beam(net);
  const tip = net.nodes[1];
  const [condition] = net.conditions;
  const mu = frictionless ? 0 : tip.support.friction;
  const sign = net.edges[0].from === 11 ? 1 : -1;
  function state([fx, fy, fz, tx, ty, tz], dt, [bx, by, bz] = [0, 0, 0]) {
    const x = cx * fx + steel.alphaPerC * dt * L;
    const y = cy * (fy + 3 * tz / (2 * L));
    const z = cy * (fz - 3 * ty / (2 * L) - 3 * w * L / 8);
    const normal = (bz - z) / (cy + 1 / k);
    if (!(normal > 0)) throw Error('This reference requires a seated rest');
    const f = friction([x - bx, y - by], [cx, cy], mu * k, mu * normal);
    const [dx, dy] = f.drag;
    const translation = [x - cx * dx, y - cy * dy, z + cy * normal];
    const seat = [-dx, -dy, normal, 0, 0, 0];
    const root = [dx - fx, dy - fy, w * L - fz - normal, -tx,
      -ty + L * (fz + normal) - w * L ** 2 / 2, -tz - L * (fy - dy)];
    // Member actions in the trace sign convention at N11 and N22.
    const cuts = [[fx - dx, -tx, root[4], sign * root[5]], [fx - dx, -tx, -ty, -sign * tz]];
    return { ...f, normal, seat, root, translation, cuts };
  }
  const sus = state(tip.externalLoadKn, 0);
  const ope = state(sum(tip.externalLoadKn, net.stressData.cases[condition.id].loads[22]),
    condition.temperatureC - net.installTemperatureC, tip.imposedDisplacementM);
  function stress(i, actions, section, allowable, thrust = 0) {
    const [n, t, my, mz] = actions;
    const normal = Math.abs(n + thrust) / section.A + Math.hypot(my, mz) / section.Z;
    const mpa = Math.hypot(normal, t / section.Z) / 1000;
    const node = net.nodes[i].id;
    return {
      node, start: node === net.edges[0].from, frictionless, actions,
      section, thrust, mpa, allowable, ratio: mpa / allowable,
    };
  }
  const sustained = sus.cuts.map((cut, i) => stress(i, cut, corroded, steel.shMpa,
    condition.pressurePa * corroded.bore / 1000));
  const expansion = ope.cuts.map((cut, i) => {
    const credit = sustained[i].mpa;
    const sa = 1.25 * steel.scMpa + 0.25 * steel.shMpa + Math.max(steel.shMpa - credit, 0);
    return { ...stress(i, minus(cut, sus.cuts[i]), gross, sa), credit };
  });
  const worst = ([a, b]) => b.ratio > a.ratio ? b : a;
  return { sus, ope, sl: worst(sustained), se: worst(expansion) };
}

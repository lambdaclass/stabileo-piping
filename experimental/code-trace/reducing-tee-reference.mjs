// Independent statics for one remotely anchored, three-leg welding tee.
// Only the input builder is shared with the equal-tee checks.
import { tee } from './reference.mjs';

const X = [1, 0, 0], Z = [0, 0, 1];
const plus = (a, b) => a.map((v, i) => v + b[i]);
const scale = (a, k) => a.map(v => v * k);
const minus = (a, b) => plus(a, scale(b, -1));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const unit = a => scale(a, 1 / Math.hypot(...a));

export function reducingTee(dn, plane, reverse, load) {
  const net = tee({ plane });
  const [center, run, anchor, tip] = net.nodes;
  net.name = 'DN150 × ' + dn + ' · ' + plane + ' · ' + reverse + ' · ' + load;
  center.support = { kind: 'free' };
  anchor.support = { kind: 'anchor' };
  anchor.position = [-0.9, 0, 0];
  run.position = [1.7, 0, 0];
  tip.position = scale(unit(tip.position), 1.2);
  net.edges[2].kind = { ...net.edges[2].kind, dn };
  net.edges.forEach((edge, i) => {
    if (reverse & (1 << i)) [edge.from, edge.to] = [edge.to, edge.from];
  });
  run.externalLoadKn = [-2, 0.28, -0.36, 0.24, 0.1, -0.06];
  tip.externalLoadKn = [0.4, -0.2, 0.3, 0.5, 0.2, 0.6];
  const loads = net.stressData.cases.PUSH.loads;
  loads[22] = [2.5, 0.25, 0.65, 1.3, -1.5, 0.1];
  // A cancelling couple lets the unreinforced free end govern instead.
  const force = [-0.65, 1.3, 0.65];
  loads[44] = load === 'counter'
    ? [...force, ...minus([0.1, -0.05, 0.04], cross(tip.position, force))]
    : scale([...force, 1.04, -0.52, 2.6], load === 'overload' ? 2 : 1);
  return net;
}

const sizes = { 65: [0.073, 0.00516], 80: [0.0889, 0.00549],
  100: [0.1143, 0.00602], 150: [0.1683, 0.00711] };
const [D, T] = sizes[150], R = D / 2;
function section(dn, loss = 0) {
  const [od, wall] = sizes[dn], id = od - 2 * (wall - loss);
  const I = Math.PI * (od ** 4 - id ** 4) / 64;
  const bore = Math.PI * id ** 2 / 4;
  const A = Math.PI * od ** 2 / 4 - bore;
  return { I, Z: 2 * I / od, A, bore, weight: (7850 * A + 998 * bore) * 9.80665 / 1000 };
}

// Specialize B31J sketch 2.1 to the three Sch 40 pairs. For these sizes
// the run out-of-plane intensifier floors to one.
export function factors(dn) {
  const [d, t] = sizes[dn], r = (D - T) / (2 * T), x = (d - t) / (D - T), h = t / T;
  const power = r ** (2 / 3);
  const run = [0.98 * r ** 0.35 * x ** 0.72 * h ** -0.52, 1,
    Math.max(1, 0.34 * power * x / Math.sqrt(h))];
  const branch = [0.33 * power * x ** 0.18 * h ** 0.7,
    0.42 * power * (x * h) ** 0.37, Math.max(1, 0.42 * power * (x * h) ** 1.1)];
  const kIn = (1.91 - 4.32 * x + 2.7 * x * x) * r ** 0.77 * x ** 1.47 * h;
  const kOut = (0.34 - 0.49 * x + 0.18 * x * x) * r ** 1.46 * x * h;
  return { run, branch, k: [Math.max(1, kIn), Math.max(1, kOut), 1] };
}

export function reference(net) {
  const [center, run, anchor, tip] = net.nodes;
  const dn = net.edges[2].kind.dn, b = unit(tip.position), n = cross(X, b);
  if (![65, 80, 100].includes(dn)) throw Error('Unsupported reducing tee fixture');
  const factor = factors(dn), L = Math.hypot(...tip.position);
  const surface = scale(b, R), intersection = sizes[dn][0] > R;
  const loads = net.stressData.cases.PUSH.loads;
  // Cut away the anchor side. Transport every outboard force to the cut
  // in global coordinates before projecting onto any member axes.
  function wrench(edge, cut, expansion) {
    let F = [0, 0, 0], M = [0, 0, 0];
    function add(point, force) {
      F = plus(F, force);
      M = plus(M, cross(minus(point, cut), force));
    }
    function weight(a, z, size) {
      if (!expansion) add(scale(plus(a, z), 0.5), scale(Z, -Math.hypot(...minus(a, z)) * section(size).weight));
    }
    function point(node) {
      const values = expansion ? loads[node.id] : node.externalLoadKn;
      add(node.position, values.slice(0, 3));
      M = plus(M, values.slice(3));
    }
    if (edge !== 9) {
      point(run);
      weight(cut, run.position, 150);
    }
    if (edge !== 7) {
      point(tip);
      weight(edge === 9 && dot(cut, b) > R ? cut : surface, tip.position, dn);
    }
    return { F, M };
  }
  const reactions = [false, true].map(exp => {
    const { F, M } = wrench(8, anchor.position, exp);
    return scale([...F, ...M], -1);
  });
  const edges = net.edges.map(edge => {
    const branch = edge.id === 9, feed = edge.id === 8;
    const tangent = branch ? b : X;
    const sign = edge.from === (feed ? anchor.id : center.id) ? 1 : -1;
    const ex = scale(tangent, sign), ey = unit(cross(Math.abs(ex[2]) > 0.999 ? X : Z, ex));
    const ez = cross(ex, ey);
    const sif = branch ? factor.branch : factor.run;
    function station(at, node, intensified, element, start) {
      const [ii, io, it] = intensified ? sif : [1, 1, 1];
      function check(expansion, allowable) {
        const { F, M } = wrench(edge.id, at, expansion);
        const axial = dot(F, tangent);
        const actions = [axial, ...[ex, ey, ez].map(v => -sign * dot(M, v))];
        const ib = Math.max(1, 0.75 * Math.max(ii, io));
        const indices = expansion ? [io, ii, io, it] : [1, ib, ib, Math.max(1, 0.75 * it)];
        const sec = section(edge.kind.dn, expansion ? 0 : 0.001);
        const thrust = expansion ? undefined : 300 * sec.bore;
        const bending = Math.hypot(indices[1] * dot(n, M), indices[2] * dot(cross(n, tangent), M));
        const normal = indices[0] * Math.abs(axial + (thrust ?? 0)) / sec.A + bending / sec.Z;
        const stress = Math.hypot(normal, indices[3] * dot(tangent, M) / sec.Z) / 1000;
        const plane = intensified && expansion ? [dot(n, ey), dot(n, ez)] : undefined;
        return { node, start, element, actions, indices, thrust, plane, sec, stress, allowable, ratio: stress / allowable };
      }
      const sl = check(false, 138), se = check(true, 207 + Math.max(0, 138 - sl.stress));
      return { sl, se: { ...se, credit: sl.stress } };
    }
    const outer = branch ? tip : feed ? anchor : run, element = edge.id - 6;
    const cuts = [station(outer.position, outer.id, false, element, edge.from === outer.id)];
    const first = edge.from === 11;
    if (branch) {
      cuts.push(station(surface, 46, !intersection, 3, first));
      if (intersection) cuts.push(station(center.position, 11, true, 4, first));
    } else cuts.push(station(center.position, 11, true, element, first));
    const worst = key => cuts.map(c => c[key]).reduce((a, b) => a.ratio > b.ratio ? a : b);
    return { id: edge.id, sif, sl: worst('sl'), se: worst('se') };
  });
  // Integrate the exact (at most quadratic) moment field, then add the
  // slope jump from the joint. Refer to N11 so the feed rotation cancels.
  const aligned = b[1] === 0 || b[2] === 0;
  const EI = 200e6 * section(dn).I;
  const [od, wall] = sizes[dn];
  function rotation(expansion, directional = true) {
    const moment = x => wrench(9, scale(b, x), expansion).M;
    const integral = (a, z) => scale(plus(plus(moment(a), moment(z)), scale(moment((a + z) / 2), 4)), (z - a) / 6);
    const integrated = plus(scale(integral(0, R), 0.01), integral(R, L));
    // Circular pipe GJ = EI/(1 + nu).
    let angle = scale(plus(integrated, scale(b, 0.3 * dot(b, integrated))), 1 / EI);
    for (const [i, axis] of [n, X, b].entries()) {
      const k = factor.k[directional ? i : 0];
      const compliance = (k > 1 ? k : 1e-4) * (od - wall) / EI;
      angle = plus(angle, scale(axis, compliance * dot(axis, moment(R))));
    }
    return angle;
  }
  return { edges, sus: reactions[0], ope: plus(...reactions), aligned,
    rotation: { sus: rotation(false), exp: rotation(true) }, base: rotation(true, aligned) };
}

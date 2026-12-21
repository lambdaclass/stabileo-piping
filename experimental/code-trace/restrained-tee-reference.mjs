// Six redundants on a released tee. The kinematic calculation uses only
// virtual work on free bodies. No assembled stiffness matrix or solver calls.
import { reducingTee, factors, reference } from './reducing-tee-reference.mjs';

const X = [1, 0, 0], R = 0.1683 / 2;
const plus = (a, b) => a.map((v, i) => v + b[i]);
const times = (a, k) => a.map(v => v * k);
const minus = (a, b) => plus(a, times(b, -1));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const unit = a => times(a, 1 / Math.hypot(...a));
const basis = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => Number(i === j)));

export function restrainedTee(dn, plane, reverse, load, restraint) {
  const net = reducingTee(dn, plane, reverse, 'normal');
  const tip = net.nodes.find(n => n.id === 44);
  net.name = ['DN150 × ' + dn, plane, reverse, restraint, load].join(' · ');
  const loads = net.stressData.cases.PUSH.loads;
  if (load === 'combined') {
    net.conditions[0].temperatureC = 140;
    for (const [id, values] of Object.entries(loads)) loads[id] = times(values, 6);
  } else if (load === 'vertical') {
    net.conditions[0].temperatureC = 20;
    loads[22] = [0, 0, -19.82, 0, 0, 0];
    loads[44] = [0, 0, 0, 0, 0, 0];
  } else if (load !== 'normal') throw Error('Unknown loading');
  if (restraint === 'anchor') tip.support = { kind: 'anchor' };
  else if (restraint === 'spring') tip.support = {
    kind: 'flexible', k_trans_kn_m: [1800, 1800, 1800], k_rot_knm_rad: [300, 300, 300],
  };
  else if (restraint === 'pin') tip.support = {
    kind: 'flexible', k_trans_kn_m: [3000, 3000, 3000], k_rot_knm_rad: [0, 0, 0],
  };
  else throw Error('Unknown branch end restraint');
  return net;
}

function section(dn, net) {
  const [od, wall] = { 65: [.073, .00516], 80: [.0889, .00549],
    100: [.1143, .00602], 150: [.1683, .00711] }[dn];
  const steel = net.materials.steel, E = 1000 * steel.eAmbientMpa;
  const id = od - 2 * wall, A = Math.PI * (od ** 2 - id ** 2) / 4;
  const I = Math.PI * (od ** 4 - id ** 4) / 64;
  const weight = (A * steel.densityKgM3 + Math.PI * id ** 2 / 4 * net.fluid.densityKgM3) * 9.80665e-3;
  return { EA: E * A, EI: E * I, nu: steel.nu, mean: od - wall, weight };
}

function wrench(position, values, cut) {
  const f = values.slice(0, 3);
  return { f, m: plus(values.slice(3), cross(minus(position, cut), f)) };
}

// Solve the symmetric positive definite flexibility system by Cholesky.
function solve(A, rhs) {
  const L = A.map(row => row.map(() => 0));
  for (let i = 0; i < A.length; ++i) for (let j = 0; j <= i; ++j) {
    const value = A[i][j] - dot(L[i], L[j]);
    if (j === i && !(value > 0)) throw Error('Singular restrained fixture');
    L[i][j] = i === j ? Math.sqrt(value) : value / L[j][j];
  }
  const r = rhs.slice();
  for (let i = 0; i < r.length; ++i) {
    for (let j = 0; j < i; ++j) r[i] -= r[j] * L[i][j];
    r[i] /= L[i][i];
  }
  for (let i = r.length - 1; i >= 0; --i) {
    for (let j = i + 1; j < r.length; ++j) r[i] -= r[j] * L[j][i];
    r[i] /= L[i][i];
  }
  return r;
}

export function restrainedReference(net, directional = true) {
  const [center, run, root, tip] = net.nodes;
  const dn = net.edges[2].kind.dn, b = unit(tip.position), L = Math.hypot(...tip.position);
  const main = section(150, net), branch = section(dn, net), surface = times(b, R);
  const aligned = b[1] === 0 || b[2] === 0;
  const k = factors(dn).k;
  const compliance = [cross(X, b), X, b].map((axis, i) => {
    const factor = k[directional || aligned ? i : 0];
    return { axis, c: (factor > 1 ? factor : 1e-4) * branch.mean / branch.EI };
  });
  const spring = tip.support.kind === 'anchor' ? basis.map(() => 0)
    : [...tip.support.k_trans_kn_m, ...tip.support.k_rot_knm_rad].map(k => k ? 1 / k : null);
  const strain = net.materials.steel.alphaPerC * (net.conditions[0].temperatureC - net.installTemperatureC);
  const loads = net.stressData.cases.PUSH.loads;
  // For the virtual tip wrench the free continuation from N11 to N22
  // carries no internal load. Its real resultant acts on the feed only.
  function displacement(test, expansion) {
    const mechanical = test !== undefined;
    const thermal = !mechanical && expansion ? strain : 0;
    const dead = !mechanical && !expansion;
    const load = node => expansion ? loads[node.id] : node.externalLoadKn;
    function cutAt(p, feed) {
      const w = wrench(tip.position, test ?? load(tip), p);
      if (mechanical) return w;
      function add(loc, values) {
        const q = wrench(loc, values, p);
        w.f = plus(w.f, q.f);
        w.m = plus(w.m, q.m);
      }
      function weight(a, end, sec) {
        if (dead) add(times(plus(a, end), .5), [0, 0, -sec.weight * Math.hypot(...minus(end, a)), 0, 0, 0]);
      }
      if (feed) {
        add(run.position, load(run));
        weight(p, run.position, main);
      }
      weight(feed || dot(p, b) < R ? surface : p, tip.position, branch);
      return w;
    }
    const q = basis.map(() => 0);
    function work(p, feed, density) {
      const w = cutAt(p, feed);
      for (const [i, e] of basis.entries()) q[i] += density(w, wrench(tip.position, e, p));
    }
    // Integrands are at most cubic, including self-weight and the
    // transported virtual tip force. Two Gauss points integrate exactly.
    function integrate(a, axis, length, sec, stiff = 1) {
      for (const sign of [-1, 1]) {
        const p = plus(a, times(axis, length * (1 + sign / Math.sqrt(3)) / 2));
        work(p, sec === main, (w, v) => {
          const axial = dot(v.f, axis) * (dot(w.f, axis) / (stiff * sec.EA) + thermal);
          const rotation = dot(v.m, w.m) + sec.nu * dot(v.m, axis) * dot(w.m, axis);
          return length / 2 * (axial + rotation / (stiff * sec.EI));
        });
      }
    }
    integrate(root.position, X, -root.position[0], main);
    integrate(center.position, b, R, branch, 100);
    integrate(surface, b, L - R, branch);
    work(surface, false, (w, v) => dot(w.f, v.f) / 2.5e11 +
      compliance.reduce((s, { axis, c }) => s + c * dot(w.m, axis) * dot(v.m, axis), 0));
    return q;
  }
  const columns = basis.map(e => displacement(e, false));
  const fixed = spring.flatMap((c, i) => c === null ? [] : [i]);
  const compatibility = fixed.map(i => fixed.map(j => columns[j][i] + (i === j ? spring[i] : 0)));
  const states = [false, true].map(expansion => {
    const free = displacement(undefined, expansion);
    const active = solve(compatibility, fixed.map(i => -free[i]));
    const reaction = basis.map(() => 0);
    fixed.forEach((axis, i) => { reaction[axis] = active[i]; });
    const motion = free.map((x, i) => x + columns.reduce((s, c, j) => s + c[i] * reaction[j], 0));
    return { reaction, motion };
  });
  const [sus, exp] = states;
  // Reuse the statically determinate free-body stress calculation with the
  // solved reaction on the released tip. No measured forces enter it.
  const released = structuredClone(net);
  released.nodes[3].support = { kind: 'free' };
  released.nodes[3].externalLoadKn = plus(tip.externalLoadKn, sus.reaction);
  released.stressData.cases.PUSH.loads[44] = plus(loads[44], exp.reaction);
  const base = reference(released);
  return {
    aligned, columns, spring, sus, exp, ope: plus(sus.reaction, exp.reaction),
    root: { sus: base.sus, ope: base.ope }, edges: base.edges,
  };
}

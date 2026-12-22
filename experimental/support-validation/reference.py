"""Independent planar reference for a riser between friction guides (kN, m, kPa).

The pipe is a cantilever: horizontal run, 90 degree corner, vertical riser. A rest
carries the run. Two guides with clearance on both sides hold the riser. Everything
stays in the XZ plane, so every contact has one normal and one tangential component.

1. Unit-load integrals give the flexibility C and the gravity motion of the three
   supported points. No stiffness matrix is assembled.
2. Each load increment enumerates every contact pattern: the rest is open, sticking or
   sliding either way (4), each guide is open or does the same on either face (7), so
   4 x 7 x 7 = 196 linear systems. Exactly one must satisfy all the inequalities.
3. Each face keeps its own slider origin between increments.

No production solver, result or stiffness is read. `python3 -B reference.py` rewrites
reference.json from the synthetic input files in this directory.
"""
from itertools import product
from math import pi
from pathlib import Path
import json

import numpy as np

HERE = Path(__file__).resolve().parent
OD, WALL = 0.1683, 0.00711  # DN150 schedule 40
G = 9.80665
CONTACTS = 3  # rest, lower guide, upper guide
TIE_KN = 1e-10  # rounding allowance on the force inequalities
TIE_M = 1e-16
# (face, state, direction of the tangential force on the pipe)
REST = [(0, 'open', 0), (1, 'stick', 0), (1, 'slide', 1), (1, 'slide', -1)]
GUIDE = [(0, 'open', 0)] + [(f, s, d) for f in (1, -1)
                            for s, d in (('stick', 0), ('slide', 1), ('slide', -1))]
PATTERNS = list(product(REST, GUIDE, GUIDE))


class Line:
    """Flexibility, free motion and contact data derived from the input network."""

    def __init__(self, net):
        nodes = {n['id']: n for n in net['nodes']}
        route = [nodes[i] for i in (1, 2, 3, 4, 5)]
        self.points = np.array([n['position'] for n in route])[:, [0, 2]]
        assert all(n['position'][1] == 0 for n in route)
        seats = [nodes[i] for i in (2, 4, 5)]
        self.nodes = [n['id'] for n in seats]
        steel = net['materials']['steel']
        self.e = steel['eAmbientMpa'] * 1000
        self.nu, self.alpha = steel['nu'], steel['alphaPerC']
        bore = OD - 2*WALL
        self.area = pi*(OD**2 - bore**2)/4
        self.bore = pi*bore**2/4
        self.inertia = pi*(OD**4 - bore**4)/64
        self.weight = G*(steel['densityKgM3']*self.area
                         + net['fluid']['densityKgM3']*self.bore)/1000
        self.mu = np.array([n['support']['friction'] for n in seats])
        self.gap = np.array([n['support'].get('clearance_m', 0.) for n in seats])
        self.seat = np.array([n.get('imposedDisplacementM', [0., 0., 0.])
                              for n in seats])[:, [0, 2]]
        # Support springs of the modelled idealization: 1e4 x 3EI/L^3 normal to the
        # face, L along the pipe to the nearest support or anchor, and mu times that
        # in the tangential direction.
        s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(self.points, axis=0), axis=1))]
        held = s[[0, 1, 3, 4]]
        near = np.array([np.min(np.abs(np.delete(held, i) - held[i])) for i in (1, 2, 3)])
        self.kn = 3e4*self.e*self.inertia/near**3
        self.kt = self.mu*self.kn
        self.at = self.points[[1, 3, 4]]
        corner = nodes[3].get('externalLoadKn', [0.]*6)
        assert corner[:2] + corner[3:] == [0.]*5
        self.lift = corner[2]  # constant upward force at the corner
        self.c, self.gravity = self.flexibility()
        # Normal axis (0 = X, 1 = Z) of the rest and the guides.
        self.axis = [1, 0, 0]

    def moments(self, x, start, end, segment):
        """Section actions at x: moment about Y and axial force, for six unit forces
        at the supports and for the constant loads (weight, corner force) downstream of x."""
        t = (end - start)/np.linalg.norm(end - start)
        m, a = np.zeros(7), np.zeros(7)
        for i, (p, last) in enumerate(zip(self.at, (0, 2, 3))):
            if segment <= last:
                m[2*i], m[2*i+1] = p[1] - x[1], -(p[0] - x[0])
                a[2*i], a[2*i+1] = t
        pieces = [(x, end)] + list(zip(self.points[segment+1:-1], self.points[segment+2:]))
        for p, q in pieces:
            load = self.weight*np.linalg.norm(q - p)
            m[6] += load*((p[0] + q[0])/2 - x[0])
            a[6] -= load*t[1]
        if segment <= 1:
            m[6] -= self.lift*(self.points[2, 0] - x[0])
            a[6] += self.lift*t[1]
        return m, a

    def flexibility(self):
        work = np.zeros((6, 7))
        for k, (p, q) in enumerate(zip(self.points, self.points[1:])):
            # Unit moments are linear and weight moments quadratic along a straight
            # segment. Simpson's rule integrates their cubic products exactly.
            for f, w in ((0., 1/6), (.5, 4/6), (1., 1/6)):
                m, a = self.moments(p + f*(q-p), p, q, k)
                work += w*np.linalg.norm(q-p)*(np.outer(m[:6], m)/(self.e*self.inertia)
                                               + np.outer(a[:6], a)/(self.e*self.area))
        np.testing.assert_allclose(work[:, :6], work[:, :6].T, atol=1e-18, rtol=0)
        assert np.linalg.eigvalsh(work[:, :6]).min() > 0
        return work[:, :6], work[:, 6]

    def pressure_strain(self, kpa):
        return (1 - 2*self.nu)*kpa*self.bore/(self.e*self.area)

    def weight_total(self):
        lengths = np.linalg.norm(np.diff(self.points, axis=0), axis=1)
        return self.weight*lengths.sum()

    def anchor(self, force):
        """Anchor force (X, Z) and moment about Y on the pipe, by statics alone."""
        m, _ = self.moments(self.points[0], self.points[0], self.points[1], 0)
        f = force.reshape(3, 2)
        return [-f[:, 0].sum(), self.weight_total() - self.lift - f[:, 1].sum(),
                -(m[:6] @ force + m[6])]


def solve_pattern(line, pattern, free, seat, origin):
    """Linear equilibrium for one contact pattern, or None when an inequality fails."""
    a, b = np.zeros((6, 6)), np.zeros(6)
    for i, (face, state, sign) in enumerate(pattern):
        n, t = 2*i + line.axis[i], 2*i + 1 - line.axis[i]
        if face == 0:
            a[n, n] = a[t, t] = 1
            continue
        # face*F_n + kn*(face*(u_n - seat) + gap) = 0
        a[n] = line.kn[i]*face*line.c[n]
        a[n, n] += face
        b[n] = -line.kn[i]*(face*(free[n] - seat[n]) + line.gap[i])
        if state == 'stick':
            a[t] = line.kt[i]*line.c[t]
            a[t, t] += 1
            b[t] = -line.kt[i]*(free[t] - seat[t] - origin[i][face])
        else:
            a[t, t], a[t, n] = 1, -sign*line.mu[i]*face
    force = np.linalg.solve(a, b)
    move = free + line.c @ force - seat
    for i, (face, state, sign) in enumerate(pattern):
        n, t = 2*i + line.axis[i], 2*i + 1 - line.axis[i]
        if face == 0:
            faces = (1,) if i == 0 else (1, -1)
            if min(f*move[n] + line.gap[i] for f in faces) < -TIE_M:
                return None
            continue
        normal = face*force[n]
        trial = -line.kt[i]*(move[t] - origin[i][face])
        excess = (sign*trial if state == 'slide' else abs(trial)) - line.mu[i]*normal
        if normal <= 0 or (excess > TIE_KN if state == 'stick' else excess < -TIE_KN):
            return None
    return force, move


class NotUnique(Exception):
    """No admissible solution, or several distinct ones, at one load increment."""

    def __init__(self, patterns, forces):
        self.step = None
        self.forces = forces
        self.count = len(patterns)
        super().__init__(f'{self.count} solutions: {patterns}')


def admissible(line, strain, seat, origin):
    """All distinct solutions. Patterns that meet on a boundary count once."""
    free = line.gravity + strain*line.at.ravel()
    seat = np.asarray(seat, float).ravel()
    found = []
    for p in PATTERNS:
        r = solve_pattern(line, p, free, seat, origin)
        if r and not any(np.abs(r[0]-q[0]).max() < 1e-7 for _, q in found):
            found.append((p, r))
    return found


def advance(line, strain, seat, origin):
    """The only admissible solution for this load, then the updated slider origins."""
    found = admissible(line, strain, seat, origin)
    if len(found) != 1:
        raise NotUnique([p for p, _ in found], [force for _, (force, _) in found])
    pattern, (force, move) = found[0]
    rows = []
    for i, (face, state, _) in enumerate(pattern):
        n, t = 2*i + line.axis[i], 2*i + 1 - line.axis[i]
        # Distance of the trial shear from the friction limit, before the origin moves.
        margin = abs(abs(line.kt[i]*(move[t] - origin[i][face])) - line.mu[i]*abs(force[n])) \
            if face else None
        for f in ((1,) if i == 0 else (1, -1)):
            if f != face:
                origin[i][f] = move[t]  # an open face follows the pipe
            elif state == 'slide':
                slid = move[t] + force[t]/line.kt[i]
                assert force[t]*(slid - origin[i][f]) < 1e-15  # friction dissipates
                origin[i][f] = slid
        rows.append(dict(node=line.nodes[i], face=face, state=state, slip_margin=margin,
                         force=force[2*i:2*i+2].tolist(), motion=move[2*i:2*i+2].tolist()))
    return dict(contacts=rows, anchor=line.anchor(force))


def history(line, load, count, cycles=2, forget=False):
    """`load(factor)` gives axial strain and seat positions. `forget` is the negative
    control: at every reversal it returns the slider origins to the installed position."""
    origin = [{1: 0., -1: 0.} for _ in range(CONTACTS)]
    steps = []
    for index in range(2*count*cycles + 1):
        phase = index % (2*count)
        factor = min(phase, 2*count - phase)/count
        if forget and index % count == 1 and index > 1:
            origin = [{1: 0., -1: 0.} for _ in range(CONTACTS)]
        strain, seat = load(factor)
        try:
            steps.append(dict(factor=factor, **advance(line, strain, seat, origin)))
        except NotUnique as error:
            error.step = index
            raise
    return steps


def pressure_load(line, start_kpa, end_kpa):
    return lambda f: (line.pressure_strain((1-f)*start_kpa + f*end_kpa), line.seat)


def thermal_load(line, rise_c):
    return lambda f: (f*line.alpha*rise_c, f*line.seat)


def load_input(name):
    return json.loads((HERE/f'{name}.json').read_text())['network']


def pack(steps):
    """[face, state, Fx, Fz, relative X, relative Z] at the rest, lower and upper guide."""
    return [dict(factor=s['factor'], anchor=[round(v, 11) for v in s['anchor']],
                 contacts=[[c['face'], c['state'], *(round(v, 11) for v in c['force']),
                            *(round(v, 14) for v in c['motion'])] for c in s['contacts']])
            for s in steps]


def elastic(line):
    return dict(flexibility=line.c.tolist(), gravity=line.gravity.tolist(),
                points=line.at.ravel().tolist(), normal_stiffness=line.kn.tolist())


def build():
    """Every history of the comparison, plus the control that forgets friction."""
    net = load_input('pressure-guides')
    line = Line(net)
    low, high = (c['pressurePa']/1000 for c in net['conditions'])
    runs = []
    for start, end, a, b in ((low, high, 'LOW', 'HIGH'), (high, low, 'HIGH', 'LOW')):
        load = pressure_load(line, start, end)
        for count in (8, 16):
            runs.append({'from': a, 'to': b, 'steps_per_leg': count,
                         'strain': [load(0)[0], load(1)[0]],
                         'steps': pack(history(line, load, count))})
    forget = pack(history(line, pressure_load(line, low, high), 16, forget=True))
    pressure = dict(elastic(line), runs=runs, control=forget)

    net = load_input('moving-guides')
    line = Line(net)
    rise = net['conditions'][0]['temperatureC'] - net['installTemperatureC']
    runs = [dict(steps_per_leg=n, steps=pack(history(line, thermal_load(line, rise), n)))
            for n in (8, 16)]
    moving = dict(elastic(line), runs=runs)

    # Inputs of the solver defects. See docs/SUPPORT_CONTACT_VALIDATION.md.
    net = load_input('defect-first-load')
    line = Line(net)
    low, high = (c['pressurePa']/1000 for c in net['conditions'])
    first = {'from': 'LOW', 'to': 'HIGH', 'steps_per_leg': 8,
             'steps': pack(history(line, pressure_load(line, low, high), 8, 1))}
    net = load_input('defect-friction-limit')
    line = Line(net)
    rise = net['conditions'][0]['temperatureC'] - net['installTemperatureC']
    limit = dict(elastic(line), runs=[
        dict(steps_per_leg=8, steps=pack(history(line, thermal_load(line, rise), 8, 1)))])
    net = load_input('defect-static-friction')
    line = Line(net)
    pressure_kpa = net['conditions'][0]['pressurePa']/1000
    static = pack(history(line, pressure_load(line, pressure_kpa, pressure_kpa), 1, 1))[0]
    return dict(pressure=pressure, moving=moving, first_load=first, friction_limit=limit,
                static_friction=static)


def dump(data):
    """One load step per line."""
    text = json.dumps(data, allow_nan=False, separators=(",", ":"))
    return text.replace('{"factor"', '\n{"factor"') + '\n'


if __name__ == '__main__':
    (HERE/'reference.json').write_text(dump(build()))

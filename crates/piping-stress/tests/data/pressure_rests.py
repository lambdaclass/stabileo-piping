"""Force-method reference for docs/examples/pressure-rests.json (m, kN, kPa).
Run with Python and NumPy. No Piping results or stiffness matrices are inputs.
"""
import itertools
import json
from math import pi

import numpy as np

E, NU = 2e8, 0.3
R, OD, WALL = 0.2286, 0.1683, 0.00711
ID = OD - 2 * WALL
BORE = pi / 4 * ID**2
A = pi / 4 * (OD**2 - ID**2)
I = pi / 64 * (OD**4 - ID**4)
Z = 2 * I / OD
WEIGHT = 9.80665e-3 * (7850 * A + 998.2 * BORE)

# Tangent, tangent, eight bend chords, outlet.
ANGLE = np.linspace(0, pi / 2, 9)
BEND = np.column_stack((3 - R + R * np.sin(ANGLE), R - R * np.cos(ANGLE)))
P = np.vstack(([0, 0], [1.5, 0], BEND, [3, 2]))
REST = P[[1, -1]]
LENGTH = np.linalg.norm(np.diff(P, axis=0), axis=1)
KN = 3e4 * E * I / np.array([LENGTH[0], sum(LENGTH[1:])])**3
MU = np.array([0.3, 0.25])

# Bend flexibility and in-plane SIF, tabulated separately in pressure_elbow.rs.
FACTORS = {100: (6.586008819716613, 2.2633137611842433),
           8000: (6.005212417429273, 2.0369573826160696)}


def influence(k):
    """Unit loads at the two bearings and a distributed vertical weight.
    Two Gauss points integrate every product through cubic degree exactly.
    """
    vertical = np.zeros((2, 3))  # last column for the weight
    planar = np.zeros((4, 4))    # Xa, Ya, Xb, Yb
    for i, (p, q, length) in enumerate(zip(P, P[1:], LENGTH)):
        flex = k if 2 <= i < 10 else 1.
        t = (q-p)/length
        active = np.array([i == 0, True])
        # Remaining first moment of each complete downstream segment.
        tail = (P[i+1:-1] + P[i+2:]) / 2
        for f in (0.5 - 0.5/np.sqrt(3), 0.5 + 0.5/np.sqrt(3)):
            x = p + f * (q-p)
            r = (REST-x) * active[:, None]
            axial = np.kron(active, t)
            mz = np.column_stack((-r[:, 1], r[:, 0])).ravel()
            planar += length/2 * (np.outer(axial, axial)/(E*A) + flex*np.outer(mz, mz)/(E*I))
            # The weight after this cut includes the remainder of this segment.
            gravity = -WEIGHT * (LENGTH[i+1:] @ (tail-x) + length*(1-f)*(q-x)/2)
            arms = np.vstack((r, gravity))
            bend = arms @ t
            twist = arms @ np.array([-t[1], t[0]])
            vertical += length/2 * (flex*np.outer(bend[:2], bend)
                                    + (1+NU)*np.outer(twist[:2], twist))/(E*I)
    return vertical[:, :2], vertical[:, 2], planar


def disc_minimum(h, b, radius):
    """Minimize 1/2 xᵀHx + bᵀx within a circular force limit."""
    if radius == 0:
        return np.zeros(2)

    def trial(lam):
        return np.linalg.solve(h + lam*np.eye(2), -b)

    if np.linalg.norm(trial(0)) <= radius:
        return trial(0)
    lo, hi = 0., np.linalg.norm(b) / radius
    for _ in range(55):
        mid = (lo+hi)/2
        if np.linalg.norm(trial(mid)) > radius:
            lo = mid
        else:
            hi = mid
    return trial(hi)


def response(pressure, rise, operating=False, lift=0., hold_open=False):
    v, gravity, c = influence(FACTORS[pressure][0])
    up = np.array([0., lift])
    free_z = gravity + v @ up
    # First try both seated. A negative trial at B releases the end.
    h = v + np.diag(1/KN)
    n = np.linalg.solve(h, -free_z)
    if hold_open or n[1] < 0:
        n[:] = [-free_z[0]/h[0, 0], 0.]
    z = free_z + v @ n
    assert n[0] > 0 and n[1] >= 0
    for i in range(2):
        if n[i] > 0:
            assert abs(z[i] + n[i]/KN[i]) < 1e-14
        else:
            assert hold_open or z[i] >= 0

    strain = (1-2*NU)*pressure*BORE/(E*A) + 1.2e-5*rise
    seat = np.array([0., 0., 0.0022 if operating else 0., 0.])
    travel = (strain*REST).ravel() - seat
    # Minimize a strictly convex quadratic over two discs by alternating
    # exact block solves. Friction stiffness in stick is mu * Kn.
    h = c + np.diag(np.repeat(1/(MU*KN), 2))
    assert np.linalg.eigvalsh(h).min() > 0
    force = np.zeros(4)
    for _ in range(500):
        old = force.copy()
        for i, radius in enumerate(MU*n):
            s = slice(2*i, 2*i+2)
            force[s] = 0
            force[s] = disc_minimum(h[s, s], travel[s] + h[s] @ force, radius)
        if np.linalg.norm(force-old) < 1e-13:
            break
    else:
        raise ArithmeticError('block iteration did not converge')

    u = (travel + c @ force).reshape(2, 2)
    force = force.reshape(2, 2)
    state = []
    for i, distance in enumerate(np.linalg.norm(u, axis=1)):
        state.append('open' if n[i] == 0 else 'slide' if KN[i]*distance > n[i] else 'stick')
        stiffness = min(KN[i], n[i]/distance) if distance else KN[i]
        expected = -MU[i]*stiffness*u[i]
        np.testing.assert_allclose(force[i], expected, atol=1e-9, rtol=0)
    reactions = np.column_stack((force, n))
    motion = np.column_stack((u + seat.reshape(2, 2), z))
    return dict(state=state, force=reactions, motion=motion)


def ranges(load, sif):
    """Recover member-end changes from the downstream free body at each cut."""
    peak = np.zeros(3)
    for i, (p, q, length) in enumerate(zip(P, P[1:], LENGTH)):
        edge = 0 if i == 0 else 2 if i == 10 else 1
        t = (q-p)/length
        ii, io = (sif, sif*0.75/0.9) if 2 <= i < 10 else (1., 1.)
        first = int(i > 0)
        forces = load[first:]
        axial = abs(forces[:, :2].sum(axis=0) @ t)
        for x in (p, q):
            arms = np.column_stack((REST[first:] - x, np.zeros(len(forces))))
            moment = np.cross(arms, forces).sum(axis=0)
            torsion = moment[:2] @ t
            out = moment[:2] @ [-t[1], t[0]]
            bending = np.hypot(ii*moment[2], io*out)
            stress = np.hypot(axial/A + bending/Z, torsion/Z)/1000
            peak[edge] = max(peak[edge], stress)
    return peak


def generate():
    states, increments, pairs = {}, {}, []
    for name, p, rise, lift in [('COLD_LOW', 100, 0, 0.), ('COLD_HIGH', 8000, 0, 0.),
                                ('HOT_LOW', 100, 60, 0.), ('HOT_HIGH', 8000, 60, 0.),
                                ('HOT_LIFT', 8000, 60, 1.1)]:
        installed = response(p, 0)
        ope = response(p, rise, operating=True, lift=lift)
        held = response(p, 0, hold_open=ope['state'][1] == 'open')
        states[name] = dict(sus=installed, held=held, ope=ope)
        applied = ope['force'].copy()
        applied[1, 2] += lift
        increments[name] = (p, applied-installed['force'], applied-held['force'])
    for a, b in itertools.combinations(states, 2):
        pa, ia, ha = increments[a]
        pb, ib, hb = increments[b]
        sif = max(FACTORS[pa][1], FACTORS[pb][1])
        pairs.append(dict(a=a, b=b, equal_pressure=pa == pb,
                          installed=ranges(ia-ib, sif), held=ranges(ha-hb, sif)))
    return dict(states=states, pairs=pairs)


if __name__ == '__main__':
    # One line per contact scenario or stress pair for reviewable fixture diffs.
    data = generate()

    def encode(row):
        return json.dumps(row, allow_nan=False, default=lambda x: x.round(12).tolist())

    print('{"states": {')
    groups = []
    for name, cases in data['states'].items():
        lines = [f'    "{case}": {encode(row)}' for case, row in cases.items()]
        groups.append(f'  "{name}": {{\n' + ',\n'.join(lines) + '\n  }')
    print(',\n'.join(groups))
    print('}, "pairs": [')
    print(',\n'.join('  ' + encode(pair) for pair in data['pairs']))
    print(']}')

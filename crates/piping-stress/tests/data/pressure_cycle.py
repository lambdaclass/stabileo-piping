"""Cyclic force-method reference for pressure-rests.json, using kN, m and kPa.

Run python3 -B pressure_cycle.py > pressure_cycle.json with NumPy installed.
The inputs are geometric properties, loads and bend factors. No production
solver, output or stiffness matrix is used.
"""
import json
from functools import lru_cache

import numpy as np

from pressure_rests import A, BORE, E, FACTORS, KN, MU, NU, REST, disc_minimum, influence

KT = KN * MU
SEAT = np.array([[0., 0.], [0.0022, 0.]])


@lru_cache(None)
def problem(p):
    # For this elbow k is above the lower bound throughout. Its reciprocal
    # is affine in pressure between the independently tabulated end values.
    t = (p-100)/7900
    k = 1/((1-t)/FACTORS[100][0] + t/FACTORS[8000][0])
    v, gravity, c = influence(k)
    n = np.linalg.solve(v + np.diag(1/KN), -gravity)
    assert np.all(n > 0)  # Both seats remain closed for this planar study.
    z = gravity + v @ n
    np.testing.assert_allclose(z, -n/KN, atol=1e-14, rtol=0)
    strain = (1-2*NU)*p*BORE/(E*A)
    free = strain*REST - SEAT
    h = c + np.diag(np.repeat(1/KT, 2))
    assert np.linalg.eigvalsh(h).min() > 0 and np.linalg.norm(c[:2, 2:]) > 0
    return n, z, free, c, h


def advance(p, offset):
    # Solve the strictly convex complementary-energy problem on the product
    # of the two Coulomb discs by alternating exact block minimizations.
    n, z, free, c, h = problem(p)
    b = (free-offset).ravel()
    forces = np.zeros(4)
    for _ in range(500):
        old = forces.copy()
        for i, radius in enumerate(MU*n):
            s = slice(2*i, 2*i+2)
            forces[s] = 0
            forces[s] = disc_minimum(h[s, s], b[s] + h[s] @ forces, radius)
        if np.linalg.norm(forces-old) < 1e-13:
            break
    else:
        raise ArithmeticError("block iteration did not converge")

    u = free + (c @ forces).reshape(2, 2)
    shear = forces.reshape(2, 2)
    next_offset = offset.copy()
    contacts = []
    for i, trial in enumerate(-KT[:, None]*(u-offset)):
        # Check the return mapping independently of the energy minimization.
        limit = MU[i]*n[i]
        slide = np.linalg.norm(trial) > limit
        expected = trial*limit/np.linalg.norm(trial) if slide else trial
        np.testing.assert_allclose(shear[i], expected, atol=1e-9, rtol=0)
        if slide:
            next_offset[i] = u[i] + shear[i]/KT[i]
            assert shear[i] @ (next_offset[i]-offset[i]) < 0
        contacts.append(dict(state="slide" if slide else "stick", normal=round(float(n[i]), 12),
                             shear=shear[i].round(12).tolist(), motion=[*u[i].round(12).tolist(), round(float(z[i]), 12)]))
    return contacts, next_offset


def history(start, end, count):
    offset = np.zeros((2, 2))
    for i in range(4*count + 1):
        phase = i % (2*count)
        p = start + (end-start)*min(phase, 2*count-phase)/count
        samples, offset = advance(p, offset)
        yield dict(pressure_kpa=p, contacts=samples)


if __name__ == '__main__':
    runs = []
    for a, b in [(100, 8000), (8000, 100)]:
        for count in [8, 16]:
            steps = ',\n'.join('    '+json.dumps(row, allow_nan=False) for row in history(a, b, count))
            runs.append(f'  {{"steps_per_leg": {count}, "steps": [\n{steps}\n  ]}}')
    print('[\n' + ',\n'.join(runs) + '\n]')

"""Spatial cantilever reference for docs/examples/pressure-3d.json (m, kN, kPa).

Run python3 -B pressure_3d.py > pressure_3d.json with NumPy. No production
solver, results or stiffness matrices are inputs.
"""
from itertools import product
import json

import numpy as np

from pressure_rests import A, BORE, E, I, NU, WEIGHT

P = np.array([[0, 0, 0], [.5, 0, 0], [1., 0, 0], [1., 0, 1.5], [1., .5, 1.5]])
SEATS = P[[1, 4]]
MU = np.array([.30, .25])
KN = 3e4 * E * I / np.array([.5, 2.5])**3


def influence(points=P, flex=None):
    """Six unit forces at the seats and distributed gravity, by virtual work."""
    lengths = np.linalg.norm(np.diff(points, axis=0), axis=1)
    work = np.zeros((6, 7))
    for i, (p, q, length) in enumerate(zip(points, points[1:], lengths)):
        t = (q-p)/length
        # At a cut, only downstream force systems act on the free body.
        loads = np.vstack((np.eye(3)*(i == 0), np.eye(3)))
        tail = (points[i+1:-1] + points[i+2:])/2
        # Two Gauss points integrate unit moments times weight moments
        # exactly, including the weight on the remainder of this member.
        for f in (.5-.5/np.sqrt(3), .5+.5/np.sqrt(3)):
            x = p + f*(q-p)
            gravity = np.array([0., 0., -WEIGHT])
            weight = gravity*(length*(1-f) + lengths[i+1:].sum())
            arm = lengths[i+1:] @ (tail-x) + length*(1-f)*(q-x)/2
            moments = np.vstack((np.cross(np.repeat(SEATS-x, 3, axis=0), loads),
                                 np.cross(arm, gravity)))
            axial = np.vstack((loads, weight)) @ t
            twist = moments @ t
            # J = 2I and G = E/(2(1+nu)) for the circular section.
            # k multiplies only the two bending contributions.
            k = 1. if flex is None else flex[i]
            work += length/2 * (np.outer(axial[:6], axial)/(E*A)
                                + (k * (moments[:6] @ moments.T) + (1+NU-k)*np.outer(twist[:6], twist))/(E*I))
    return work[:, :6], work[:, 6]


C, GRAVITY = influence()
np.testing.assert_allclose(C, C.T, rtol=0, atol=1e-16)
assert np.linalg.eigvalsh(C).min() > 0
assert abs(C[2, 3]) > 1e-5  # Upper-seat shear affects lower-seat normal motion.


def candidates(states, b, compliance):
    """For each sliding direction d, solve linear equilibrium with T = mu N d.
    Rotate d until the irreversible slip is parallel to d. The sign of slip
    and admissibility of the other contacts are checked separately.
    """
    H = compliance
    slide = [i for i, state in enumerate(states) if state == 'slide']
    matrix, rhs = H.copy(), -b
    for i, state in enumerate(states):
        if state != 'stick':
            rows = slice(3*i, 3*i + (3 if state == 'open' else 2))
            matrix[rows] = np.eye(6)[rows]
            rhs[rows] = 0
    if not slide:
        yield np.linalg.solve(matrix, rhs)
        return

    # Batched multistart Newton on at most two angles. Differentiating
    # M(theta) F = rhs gives M dF = -dM F for each sliding seat.
    grid = np.arange(8)*np.pi/4 + .13
    angle = np.array(list(product(grid, repeat=len(slide))))
    matrices = np.tile(matrix, (len(angle), 1, 1))
    loads = np.broadcast_to(rhs[:, None], (len(angle), 6, 1))
    for _ in range(24):
        d = np.stack((np.cos(angle), np.sin(angle)), axis=-1)
        perp = np.stack((-np.sin(angle), np.cos(angle)), axis=-1)
        for j, i in enumerate(slide):
            matrices[:, 3*i:3*i+2, 3*i+2] = -MU[i]*d[:, j]
        force = np.linalg.solve(matrices, loads)[..., 0]
        slip = (force @ H.T + b).reshape(-1, 2, 3)[:, slide, :2]
        residual = (slip*perp).sum(axis=2)
        assert np.isfinite(residual).all()
        if np.max(np.abs(residual)) < 1e-16:
            break
        deriv = np.zeros((len(angle), 6, len(slide)))
        for j, i in enumerate(slide):
            deriv[:, 3*i:3*i+2, j] = MU[i]*force[:, 3*i+2, None]*perp[:, j]
        ds = H @ np.linalg.solve(matrices, deriv)
        ds = ds.reshape(-1, 2, 3, len(slide))[:, slide, :2]
        jac = np.einsum('bikj,bik->bij', ds, perp)
        for j in range(len(slide)):
            jac[:, j, j] -= (slip[:, j]*d[:, j]).sum(axis=1)
        angle -= np.clip(np.linalg.solve(jac, residual[..., None])[..., 0], -1., 1.)
    yield from force[np.max(np.abs(residual), axis=1) < 1e-16]


def advance(pressure, offset, compliance=C, gravity=GRAVITY, kn=KN):
    kt = MU*kn
    h = compliance + np.diag(np.column_stack((1/kt, 1/kt, 1/kn)).ravel())
    free = gravity + (1-2*NU)*pressure*BORE/(E*A)*SEATS.ravel()
    b = free - offset.ravel()
    solution = None
    for states in product(('open', 'stick', 'slide'), repeat=2):
        for force in candidates(states, b, h):
            motion = (free + compliance @ force).reshape(2, 3)
            reaction = force.reshape(2, 3)
            normal = reaction[:, 2]
            shear = reaction[:, :2]
            slip = motion[:, :2] - offset[:, :2] + shear/kt[:, None]
            valid = True
            for i, state in enumerate(states):
                if state == 'open':
                    valid &= motion[i, 2] > 0
                elif state == 'stick':
                    valid &= np.linalg.norm(shear[i]) < MU[i]*normal[i]
                else:
                    valid &= normal[i] > 0 and shear[i] @ slip[i] < 0
            if not valid:
                continue
            if solution is not None:
                assert solution[0] == states and np.max(np.abs(solution[1]-force)) < 1e-9
            else:
                solution = (states, force, motion)
    assert solution is not None
    states, force, motion = solution
    out = []
    for i, (tx, ty, n) in enumerate(force.reshape(2, 3)):
        t = np.array([tx, ty])
        if states[i] == 'open':
            assert n == 0 and tx == 0 and ty == 0
        assert abs(max(-kn[i]*motion[i, 2], 0.) - n) < 1e-9
        trial = -kt[i]*(motion[i, :2]-offset[i, :2])
        expected = trial if np.linalg.norm(trial) <= MU[i]*n else MU[i]*n*trial/np.linalg.norm(trial)
        np.testing.assert_allclose(t, expected, atol=1e-9, rtol=0)
        # Open seats track the free pipe. On recontact the origin is
        # the previous free position, with no shear carried across lift-off.
        if states[i] != 'stick':
            offset[i, :2] = motion[i, :2] + t/kt[i]
        out.append(dict(state=states[i], normal=round(float(n), 11),
                        shear=t.round(11).tolist(), motion=motion[i].round(12).tolist()))
    return out


def history(start, end, count):
    offset = np.zeros((2, 3))
    for step in range(4*count + 1):
        phase = step % (2*count)
        pressure = start + (end-start)*min(phase, 2*count-phase)/count
        yield dict(pressure_kpa=pressure, contacts=advance(pressure, offset))


if __name__ == '__main__':
    runs = []
    for a, b in [(100, 8000), (8000, 100)]:
        for count in [8, 16]:
            steps = ',\n'.join('    '+json.dumps(row, allow_nan=False) for row in history(a, b, count))
            runs.append(f'  {{"steps_per_leg": {count}, "steps": [\n{steps}\n  ]}}')
    print('[\n' + ',\n'.join(runs) + '\n]')

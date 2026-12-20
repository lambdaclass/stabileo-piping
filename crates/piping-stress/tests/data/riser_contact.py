"""Core 11 two-seat contact experiment on the harmonic wall. SI lengths, kN, MPa.

The wall elements come from Core 10. Elimination, contact and stepping here
are separate implementations. No reference history is used to solve a step.
"""
import json
from pathlib import Path

import numpy as np
from scipy.linalg import cho_factor, cho_solve
from scipy.optimize import root
from scipy.linalg.blas import dgemm

from harmonic_riser import (E, RI, RO, NOMINAL, stations, basis, coordinates,
                            element, traction)

ROOT = Path(__file__).parent
MU = np.array([.30, .25])
I = np.pi*(RO**4 - RI**4)/4
KN = 3e4*E*I/np.array([.5, 2.5+(np.pi-4)*NOMINAL])**3
KT = MU*KN


def mesh(n, levels, sites):
    """Bisect straight elements at clamp, both sides of N2, and at N5."""
    if n < 4 or levels < 0 or not set(sites) <= set(ALL):
        raise ValueError("invalid local mesh")
    frames = list(stations(n, NOMINAL))
    cuts = {}
    if 'clamp' in sites:
        cuts[0] = 0
    if 'N2' in sites:
        cuts.update({n-1: 1, n: 0})
    if 'N5' in sites:
        cuts[6*n-1] = 1
    for i in range(6*n):
        a, m, b = frames[2*i:2*i+3]
        if i not in cuts or levels == 0:
            yield (a, m, b), i == n-1, i == 6*n-1
            continue
        # Bisect the half adjacent to the end each time. Keep the other
        # stretches unchanged, including the isoparametric quadratic elbows.
        edges = [0.] + [2.**(-k) for k in range(levels, -1, -1)]
        if cuts[i]:
            edges = [1-t for t in reversed(edges)]
        def frame(t):
            return (a[0] + t*(b[0]-a[0]), a[1], a[2])
        for x, y in zip(edges, edges[1:]):
            yield (frame(x), frame((x+y)/2), frame(y)), i == n-1 and y == 1, i == 6*n-1 and y == 1


ALL = ('clamp', 'N2', 'N5')


def condense(n, levels, sites=ALL, order=6):
    """Eliminate each clamped prefix, retaining only its right end section.

    For K=[[A,B],[B',D]], loads F=[P;Q], eliminate the left block.
    Accumulate the Gram contribution P' A^-1 P, then continue with
    D-B' A^-1 B and Q-B' A^-1 P. The first six RHS are unit seat loads.
    """
    volume, bore, cap = [basis(order, face) for face in (None, 'bore', 'cap')]
    width = 9*(2*order+1)
    work = np.zeros((8, 8))
    k_end, f_end = None, None
    for frames, lower, upper in mesh(n, levels, sites):
        x = coordinates(frames, order)
        k, g = element(x, volume)
        f = np.zeros((3*width, 8))
        if lower or upper:
            col = 0 if lower else 3
            for i in (2*width, 2*width+2*width//3):
                f[i:i+3, col:col+3] = .5*np.eye(3)
        f[2::3, 6] = g
        f[:, 7] = traction(x, bore, False).ravel()
        if upper:
            f[:, 7] += traction(x, cap, True).ravel()
        if k_end is None:  # fixed inlet
            k, f = k[width:, width:], f[width:]
        else:
            k[:width, :width] += k_end
            f[:width] += f_end
        b = k[:-width, -width:]
        p = f[:-width]
        chol = cho_factor(k[:-width, :-width])
        bp = np.column_stack((b, p))
        update = dgemm(1., bp.T, cho_solve(chol, bp))
        k_end = k[-width:, -width:] - update[:width, :width]
        f_end = f[-width:] - update[:width, width:]
        work += update[width:, width:]
    work += dgemm(1., f_end.T, cho_solve(cho_factor(k_end), f_end))
    if not np.isfinite(work).all():
        raise ArithmeticError("nonfinite condensed response")
    np.testing.assert_allclose(work, work.T, atol=1e-11, rtol=0)
    np.linalg.cholesky(work[:6, :6])
    return work[:6, :6], work[:6, 6], work[:6, 7]


def advance(h, free, origin, previous):
    """Return a root of the unilateral and tangential equations."""
    a = h + np.diag(np.column_stack((1/KT, 1/KT, 1/KN)).ravel())
    rho = 1/np.diag(a).reshape(-1, 3)
    rho[:, :2] = rho[:, :2].min(axis=1)[:, None]  # scalar per friction disk

    def residual(f):
        reaction = f.reshape(-1, 3)
        delta = (a @ f + free).reshape(-1, 3)
        delta[:, :2] -= origin
        trial = reaction - rho*delta
        trial[:, 2] = np.maximum(trial[:, 2], 0.)
        radius = MU * trial[:, 2]
        size = np.linalg.norm(trial[:, :2], axis=1)
        scale = np.divide(radius, size, out=np.ones(len(MU)), where=size > radius)
        trial[:, :2] *= scale[:, None]
        return f - trial.ravel()

    result = root(residual, previous.ravel(), tol=1e-11)
    f = result.x
    error = np.linalg.norm(residual(f), np.inf)
    if not np.isfinite(error) or error > 1.e-10:
        raise ArithmeticError(f"no admissible root: {result.message}, {residual(f)}")
    reaction = f.reshape(-1, 3)
    motion = (h @ f + free).reshape(-1, 3)
    normal = reaction[:, 2]
    shear = reaction[:, :2]
    trial = -KT[:, None]*(motion[:, :2]-origin)
    length = np.linalg.norm(trial, axis=1)
    slip = motion[:, :2] - origin + shear/KT[:, None]
    limit = MU * np.maximum(normal, 0.)
    # Re-evaluate the physical laws with penalty stiffness, independently of rho.
    np.testing.assert_allclose(normal, KN*np.maximum(-motion[:, 2], 0.), atol=1.e-7, rtol=0.)
    np.testing.assert_allclose(shear, trial * np.divide(limit, length,
                               out=np.ones(len(MU)), where=length > limit)[:, None], atol=1.e-7, rtol=0.)
    if np.max(np.sum(shear*slip, axis=1)) > 1e-14:
        raise ArithmeticError("positive friction work")
    state = np.where(motion[:, 2] > 0., 'open', np.where(length > limit, 'slide', 'stick'))
    origin[state != 'stick'] += slip[state != 'stick']
    return reaction, motion, state


def replay(fields, count, local_tol_n=None, stats=None, reverse=False):
    """Independent memory per path. Return only the requested pressure grid.

    Adaptive trials always start from copies of the accepted state. Pick the
    two-half-step path only if its endpoint passes the local difference test.
    """
    h, g, p = fields
    origin = np.zeros((len(MU), 2))
    force = np.zeros((len(MU), 3))

    def trial(pressure, offset, old):
        if stats is not None:
            stats['solves'] += 1
        new = offset.copy()
        q, u, state = advance(h, g+p*pressure, new, old)
        return new, q, u, state

    def split(lo, hi, prior, old, full, depth=0):
        mid = (lo+hi)/2
        half = trial(mid, prior, old)
        fine = trial(hi, *half[:2])
        if np.max(np.abs(fine[1]-full[1]))*1000 <= local_tol_n and np.array_equal(fine[3], full[3]):
            return fine
        if depth == 14:
            raise ArithmeticError("contact refinement exhausted")
        left = split(lo, mid, prior, old, half, depth+1)
        return split(mid, hi, *left[:2], trial(hi, *left[:2]), depth+1)

    for step in range(4*count+1):
        pressure = .1 + 7.9*(1-abs(step % (2*count)-count)/count)
        if reverse:
            pressure = 8.1 - pressure
        current = trial(pressure, origin, force)
        if step and local_tol_n is not None:
            current = split(previous, pressure, origin, force, current)
        origin, force, motion, state = current
        yield pressure, force, motion, state
        previous = pressure


def study():
    ref, = [s for s in json.loads((ROOT/'ccx_cycle.json').read_text()) if s['elements'] == 4608]
    ref_n = np.array([s['contacts'][0]['normal'] for s in ref['steps']])
    ref_u = np.array([max(s['contacts'][1]['motion'][2], 0.) for s in ref['steps']])
    ref_states = np.array([[c['state'] for c in s['contacts']] for s in ref['steps']])
    summary = dict(mesh=[], steps=[], refinement=[])
    for n, level, sites in [(12, 0, ALL), (24, 0, ALL), (24, 4, ('clamp',)), (24, 4, ('N2',)),
                            (24, 4, ('N5',)), (24, 4, ALL), (48, 4, ALL)]:
        fields = condense(n, level, sites)
        steps = list(replay(fields, 16))
        elements = sum(1 for _ in mesh(n, level, sites))
        name = f"{n} uniform" if not level else f"{n} " + ("local" if sites == ALL else sites[0])
        np.testing.assert_allclose([s[0] for s in steps], [s['pressure_kpa']/1000 for s in ref['steps']],
                                   atol=1e-12, rtol=0.)
        n2 = np.array([s[1][0, 2] for s in steps])
        u5 = np.array([max(s[2][1, 2], 0.) for s in steps])
        state = np.array([s[3] for s in steps])
        summary['mesh'].append(dict(model=name, elements=elements, free_dofs=2*elements*117,
                                    n2_peak_pressure_kn=n2[16], max_n2_error_n=abs(n2-ref_n).max()*1000,
                                    max_n5_opening_error_um=abs(u5-ref_u).max()*1e6,
                                    state_mismatches=int((state != ref_states).sum()),
                                    compliance_um_kn=fields[0][2,2]*1e6, gravity_um=fields[1][2]*1e6))
        if n == 24 and level == 4 and sites == ALL:
            selected = fields
            summary['steps'] = [dict(step=i, pressure_mpa=s[0], n2_kn=n2[i], n5_opening_um=u5[i]*1e6,
                                     reference_n2_kn=ref_n[i], reference_n5_opening_um=ref_u[i]*1e6)
                                for i,s in enumerate(steps)]
    # Compare complete, independent histories at the 65 common samples.
    # The finest uniform history is itself a numerical reference.
    target_count = 4096
    target = list(replay(selected, target_count))[::target_count//16]
    summary['pressure_grid_reference'] = target_count
    def compare(samples):
        np.testing.assert_allclose([s[0] for s in samples], [s[0] for s in target], rtol=0., atol=1e-12)
        delta = np.array([a[1][0, 2]-b[1][0, 2] for a,b in zip(samples, target)])*1000
        i = int(np.argmax(abs(delta)))
        return dict(max_n2_error_n=abs(delta[i]), signed_n2_error_n=delta[i],
                    index_on_16_grid=i, pressure_mpa=samples[i][0])

    for count in [16, 32, 64, 128, 256, 512, 1024]:
        steps = list(replay(selected, count))
        transitions = [[a[0], b[0]] for a,b in zip(steps, steps[1:])
                       if (a[3][1] == 'open') != (b[3][1] == 'open')]
        first, second, third, fourth = transitions
        summary['refinement'].append(dict(increments=count, lift_mpa=first, reseat_mpa=second,
                                          second_lift_mpa=third, second_reseat_mpa=fourth,
                                          solves=len(steps), **compare(steps[::count//16])))
    summary['adaptive'] = []
    for tol in (1., .1, .01):
        stats = dict(solves=0)
        samples = list(replay(selected, 16, tol, stats))
        summary['adaptive'].append(dict(local_tol_n=tol, **stats, **compare(samples)))
    return summary


if __name__ == '__main__':
    print(json.dumps(study(), indent=2, allow_nan=False))

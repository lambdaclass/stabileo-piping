"""Two-seat sensitivity experiment, using m, kN and MPa for the unit pressure.

Rebuild ring responses with --solve (SciPy). Default replay uses only NumPy.
Every change of the model starts a fresh two-cycle Coulomb history.
"""
import argparse
import json
from pathlib import Path

import numpy as np

from opening_work import response
from pressure_bend import E, I, SEATS, WEIGHT, advance, flexibility, geometry
from pressure_rests import NU, BORE, A

ROOT = Path(__file__).parent
CASES = [(10, 24, r) for r in (.16, .2286, .35)] + [(12, 32, .2286)]
PARTS = 'PGCK'  # pressure, gravity, compliance, contact penalty


def rebuild():
    from solid_cycle import solve
    for n, sectors, radius in CASES:
        h, g, p, _ = solve(n, sectors, radius)
        yield dict(radius_m=radius, elements=6*n*sectors, compliance_m_kn=h.tolist(),
                   gravity_m=g.tolist(), pressure_m_mpa=p.tolist())


def shear_response(radius):
    """Add thin-ring transverse shear to the virtual work of the beam.

    For shear V, tangential stress 2 V cos(theta) / A has mean square
    2 (V/A)^2. Equating strain energies gives shear area A/2. Project the
    three unit loads at each downstream seat into the local cross section.
    """
    points, _, _ = geometry(8, radius)
    segments = np.diff(points, axis=0)
    lengths = np.linalg.norm(segments, axis=1)
    ga = E/(2*(1+NU)) * A/2
    h, g = np.zeros((6, 6)), np.zeros(6)
    for i, (segment, length) in enumerate(zip(segments, lengths)):
        tangent = segment/length
        loads = np.vstack((np.eye(3)*(i == 0), np.eye(3)))
        shear = length/ga*(np.eye(3)-np.outer(tangent, tangent))
        dead = np.array([0., 0., -WEIGHT*(length/2+lengths[i+1:].sum())])
        h += loads @ shear @ loads.T
        g += loads @ shear @ dead
    np.testing.assert_allclose(h[2, 2], .5/ga, atol=1e-16, rtol=0)
    np.testing.assert_allclose(h[0], 0., atol=1e-16)
    return h, g


def paths(case, count, combinations_to_run):
    radius = case['radius_m']
    rates = json.loads((ROOT/'elbow_opening.json').read_text())
    rate, = [v['micro_rad_per_mpa'] for v in rates
             if v['radius_m'] == radius and v['elements'] == 1536]
    c, g, twice, weight, kn, rotation = response(rate, radius)
    axial = (1-2*NU)*1000*BORE/(E*A)*SEATS.ravel()
    h = np.array(case['compliance_m_kn'])
    np.testing.assert_allclose(h, h.T, atol=1e-12, rtol=0)
    np.linalg.cholesky(h)
    gravity = np.array(case['gravity_m'])
    pressure = np.array(case['pressure_m_mpa'])
    solid_kn = 3e4*E*I/np.array([.5, 2.5+(np.pi-4)*radius])**3
    shear_h, shear_g = shear_response(radius)
    for use in combinations_to_run:
        offset = np.zeros((2, 3))
        rows = []
        # Empty mask = beam with imposed rotation. "axial" omits the
        # rotation as a control. Uppercase letters select Q2 inputs.
        free = axial if use == 'axial' else axial+rotation
        if 'P' in use:
            free = pressure
        for i in range(4*count+1):
            phase = i % (2*count)
            p = 100 + 7900*min(phase, 2*count-phase)/count
            dk = flexibility(p, radius)-1
            matrix = h if 'C' in use else c+dk*(twice-c)
            dead = gravity if 'G' in use else g+dk*(weight-g)
            if use == 'shear':
                matrix = matrix + shear_h
                dead = dead + shear_g
            # Free pressure motion is already present. Avoid a second axial strain.
            rows.append(advance(0., offset, matrix, dead + p/1000*free,
                                solid_kn if 'K' in use else kn))
        yield use, rows


def transitions(rows):
    lifted = [row[1]['state'] == 'open' for row in rows]
    return [i for i in range(1, len(rows)) if lifted[i] != lifted[i-1]]


def values(rows, key):
    return np.array([[c[key] for c in row] for row in rows])


def contrast(rows, reference):
    # Compare simultaneous (step, seat, component), never differences of envelopes.
    normal = values(rows, 'normal') - values(reference, 'normal')
    step, seat = np.unravel_index(abs(normal).argmax(), normal.shape)
    return dict(normal_kn=round(float(normal[step, seat]), 7), step=int(step), node=[2, 5][seat],
                shear_kn=round(float(abs(values(rows, 'shear')-values(reference, 'shear')).max()), 7),
                motion_um=round(float(abs(values(rows, 'motion')-values(reference, 'motion')).max()*1e6), 4),
                state_differences=int((values(rows, 'state') != values(reference, 'state')).sum()))


def study(cases, count):
    frozen = json.loads((ROOT/'solid_cycle.json').read_text())
    for case in cases:
        r, elements = case['radius_m'], case['elements']
        ref, = [c for c in frozen if c['radius_m'] == r and c['elements'] == elements and not c['breathing']]
        masks = ['axial', '', 'shear', 'P', 'G', 'C', 'K', 'GC', 'PGC', PARTS]
        histories = dict(paths(case, count, masks))
        target = histories[PARTS]
        control = ref['base' if count == 16 else 'refined']
        assert transitions(target) == control['transitions']
        np.testing.assert_allclose(target[count][1]['motion'][2]*1000, control['opening_mm'], atol=1e-8, rtol=0)
        if elements == 2304 and count == 16:
            beam = json.loads((ROOT/'opening_work.json').read_text())
            for result, samples in [(target, ref['steps']), (histories[''], beam)]:
                expected = [s['contacts'] for s in samples]
                for key in ('normal', 'motion', 'shear'):
                    np.testing.assert_allclose(values(result, key), values(expected, key), atol=1e-9, rtol=0)
                np.testing.assert_array_equal(values(result, 'state'), values(expected, 'state'))
        yield dict(radius_m=r, elements=elements, steps_per_leg=count,
                   cases={key or 'rotation': dict(transitions=transitions(rows), **contrast(rows, target))
                          for key, rows in histories.items()})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--solve', action='store_true', help='Print condensed Q2 inputs instead of the comparison.')
    parser.add_argument('--steps', type=int, choices=[16, 32], default=16)
    args = parser.parse_args()
    if args.solve:
        print(json.dumps(list(rebuild()), allow_nan=False, indent=2))
    else:
        data = json.loads((ROOT/'pressure_split.json').read_text())
        print(json.dumps(list(study(data, args.steps)), allow_nan=False, indent=2))

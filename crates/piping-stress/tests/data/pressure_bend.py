"""Independent force-method reference for pressure-bend.json. Units m, kN, kPa.

From this directory: python3 -B pressure_bend.py > pressure_bend.json
Requires NumPy. No results, element matrices or geometry from the solver.
"""
import json
import sys

import numpy as np

from pressure_rests import A, R, I, E, OD, WALL, WEIGHT, BORE, FACTORS
from pressure_3d import advance, influence, SEATS


def geometry(n, radius=R):
    # Two quarter turns, X to Z then Z to Y. Both sets of arc chords
    # belong to the incoming pipe, along with the preceding tangent.
    s = radius*np.sin(np.linspace(0, np.pi/2, n+1))
    c = s[::-1]
    lower = np.column_stack((1-radius+s, 0*s, radius-c))
    upper = np.column_stack((1+0*s, radius-c, 1.5-radius+s))
    points = np.vstack(([0., 0., 0.], SEATS[0], lower, upper, SEATS[1]))
    edges = np.repeat([1, 2, 3, 4], [1, n+1, n+1, 1])
    bend = np.ones(len(edges), dtype=bool)
    bend[[0, 1, n+2, -1]] = False
    return points, edges, bend


def flexibility(p, radius=R):
    r = (OD-WALL)/2
    return (1.65*r*r/(WALL*radius))/(1 + 6*p/E*(r/WALL)**(7/3)*(radius/r)**(1/3))


def history(n, count, start, end):
    points, edges, bends = geometry(n)
    length = np.linalg.norm(np.diff(points, axis=0), axis=1)
    kn = 3e4*E*I/np.array([length[0], length[1:].sum()])**3
    # Unit work is affine in bend flexibility. Integrate its two coefficients
    # once per geometry, including the weight on each trimmed tangent.
    c, g = influence(points)
    twice, weight = influence(points, 1.+bends)
    offset = np.zeros((2, 3))
    rows = []
    for i in range(4*count+1):
        phase = i % (2*count)
        p = start + (end-start)*min(phase, 2*count-phase)/count
        dk = flexibility(p) - 1
        matrix = c + dk*(twice-c)
        assert np.linalg.eigvalsh(matrix).min() > 0
        seats = advance(p, offset, matrix, g + dk*(weight-g), kn)
        rows.append(dict(pressure_kpa=p, contacts=seats))
    return rows


def wall(actions):
    """Two extreme fibres at each surface using full signed normal stresses.
    Columns are pressure, axial, torsion and the three global components of
    the bending gradient times I. For a range the columns are differences.
    """
    p, axial, twist = actions[:, :3].T
    bend = np.linalg.norm(actions[:, 3:], axis=1)
    peak = np.zeros(len(actions))
    thrust = p*BORE/A
    for r, radial in [(OD/2-WALL, -p), (OD/2, 0.)]:
        hoop = 2*thrust - radial
        shear = twist*r/(2*I)
        for sign in (-1, 1):
            normal = thrust + axial/A + sign*bend*r/I
            vm2 = ((normal-hoop)**2 + (hoop-radial)**2 + (radial-normal)**2)/2 + 3*shear**2
            peak = np.maximum(peak, np.sqrt(vm2)/1000)
    return peak


def stresses(rows, n):
    points, edges, _ = geometry(n)
    lengths = np.linalg.norm(np.diff(points, axis=0), axis=1)
    centroids = (points[1:]+points[:-1])/2
    pressure = np.array([row['pressure_kpa'] for row in rows])
    reactions = np.array([[s['shear']+[s['normal']] for s in row['contacts']] for row in rows])
    peak = np.zeros((len(rows), 4))
    ranges = np.zeros(4)
    a, b = np.triu_indices(len(rows), 1)
    for j, edge in enumerate(edges-1):
        t = (points[j+1]-points[j])/lengths[j]
        first = int(j > 0)
        for cut in (j, j+1):
            x = points[cut]
            # Equilibrium of the entire downstream piece in plant axes.
            force = reactions[:, first:].sum(axis=1)
            moment = np.cross(SEATS[first:]-x, reactions[:, first:]).sum(axis=1)
            force[:, 2] -= WEIGHT*lengths[cut:].sum()
            moment += np.cross(lengths[cut:] @ (centroids[cut:]-x), [0, 0, -WEIGHT])
            actions = np.column_stack((pressure, force @ t, moment @ t, np.cross(t, moment)))
            peak[:, edge] = np.maximum(peak[:, edge], wall(actions))
            ranges[edge] = max(ranges[edge], wall(actions[b]-actions[a]).max())
    return peak, ranges


def differences(rows, other):
    delta = np.zeros(3)
    assert len(rows) == len(other)
    for a, b in zip(rows, other):
        assert a['pressure_kpa'] == b['pressure_kpa']
        for x, y in zip(a['contacts'], b['contacts']):
            assert x['state'] == y['state']
            delta = np.maximum(delta, [np.linalg.norm(np.subtract(x[k], y[k]))
                                       for k in ('motion', 'shear', 'normal')])
    return delta.tolist()


if __name__ == '__main__':
    for p, (k, _) in FACTORS.items():
        assert abs(flexibility(p)-k) < 1e-13
    cases = []
    for start, end in [(100, 8000), (8000, 100)]:
        for count in (8, 16):
            rows = history(8, count, start, end)
            refined = history(16, count, start, end)
            peak, ranges = stresses(rows, 8)
            fine_peak, fine_ranges = stresses(refined, 16)
            mesh = differences(rows, refined) + [abs(peak-fine_peak).max(), abs(ranges-fine_ranges).max()]
            if count == 16:
                print(start, 'step', differences(rows[::2], coarse), 'mesh', mesh, file=sys.stderr)
                for chords in (32, 64):
                    finer = history(chords, count, start, end)
                    print(start, chords, differences(refined, finer), file=sys.stderr)
                    refined = finer
            coarse = rows
            for row, values in zip(rows, peak):
                row['peak'] = values.round(10).tolist()
            header = json.dumps(dict(steps_per_leg=count, ranges=ranges.tolist(), mesh=mesh),
                                allow_nan=False)[:-1]
            lines = ',\n'.join('    '+json.dumps(row, allow_nan=False) for row in rows)
            cases.append('  '+header+', "steps": [\n'+lines+'\n  ]}')
    print('[\n' + ',\n'.join(cases) + '\n]')

"""Independent mixed-restraint reference for docs/examples/rack-restraints.json.

Run with Python 3 and NumPy. Use only the assembled 3D frames from friction.py.
In each case test all 36 combinations of N2/N4 bearing and stop states. Solve
one saddle-point system per set, including the preloaded N3 spring in stiffness
and loading. All dimensions in m, rad, kN, kN·m. No Piping executable needed.
"""
import itertools
import json

import numpy as np

from friction import FREE, HERE, R, RACK_PORTS, model


def solve(m, f):
    # Difference rows map the full assembly to pipe motion relative to the
    # seat. The stop acts along +X in plant and the outlet guide along −X.
    contact = m['contact'].reshape(3, 3, -1)
    vertical = contact[[0, 2], 2]
    sides = np.array([R[:, 0] @ contact[0], -R[:, 0] @ contact[2]])
    gaps = np.array([0.001, 0.002])
    spring = contact[1, 2]
    k = m['K'] + 80 * np.outer(spring, spring)
    load = f + 0.7 * spring
    admissible = []
    for a, b, x, y in itertools.product([False, True], [False, True], [-1, 0, 1], [-1, 0, 1]):
        closed = np.array([a, b])
        faces = np.array([x, y])
        rows = np.vstack([m['anchor'], vertical[closed], sides[faces != 0]])[:, FREE]
        rhs = np.r_[np.zeros(6 + closed.sum()), (faces * gaps)[faces != 0]]
        system = np.block([[k[np.ix_(FREE, FREE)], rows.T],
                           [rows, np.zeros((len(rows), len(rows)))]])
        sol = np.linalg.solve(system, np.r_[load[FREE], rhs])
        if not np.isfinite(sol).all():
            raise ValueError("Non-finite assembled response")
        q = np.zeros(66)
        q[FREE] = sol[:len(FREE)]
        np.testing.assert_allclose(rows @ q[FREE], rhs, rtol=0, atol=1e-11)
        # Recover joint and rack actions directly, including the spring.
        force = (m['K'] @ q - f).reshape(-1, 6)
        np.testing.assert_allclose((k @ q - load)[FREE], -rows.T @ sol[len(FREE):],
                                   rtol=0, atol=1e-9)
        if not np.where(closed, force[[1, 3], 2] > 1e-6, vertical @ q > 1e-9).all():
            continue
        lateral = np.array([R[:, 0] @ force[1, :3], -R[:, 0] @ force[3, :3]])
        if not np.where(faces != 0, faces * lateral < -1e-6,
                        np.abs(sides @ q) + 1e-9 < gaps).all():
            continue
        np.testing.assert_allclose(force[2, 2], 0.7 - 80 * (spring @ q), atol=1e-9, rtol=0)

        def plant(v):
            return np.r_[R.T @ v[:3], R.T @ v[3:]]

        states = ['anchor', 'seated' if a else 'lifted', 'spring', 'seated' if b else 'lifted']
        admissible.append([
            dict(state=states[i], pipe=plant(q.reshape(-1, 6)[i]), rack=q.reshape(-1, 6)[j],
                 seat=plant(m['seat'][i] @ q), on_pipe=plant(force[i]), on_rack=force[j])
            for i, j in enumerate(RACK_PORTS)
        ])
    if len(admissible) != 1:
        raise ValueError(f'Expected exactly one contact set, found {len(admissible)}')
    return admissible[0]


if __name__ == '__main__':
    request = json.loads((HERE.parents[4] / 'docs/examples/rack-restraints.json').read_text())
    m = model(request)

    def vector(v):
        if not np.isfinite(v).all():
            raise ValueError("Non-finite reference vector")
        return [round(float(x), 12) if abs(x) > 1e-12 else 0 for x in v]

    rows = []
    for label in ['SUS', 'OPE']:
        ports = solve(m, m['f_' + label.lower()])
        body = ',\n'.join('    ' + json.dumps(p, default=vector, allow_nan=False) for p in ports)
        rows.append('  {"scale": 1, "label": "%s", "ports": [\n%s\n  ]}' % (label, body))
    (HERE / 'restraints.json').write_text('[\n' + ',\n'.join(rows) + '\n]\n')

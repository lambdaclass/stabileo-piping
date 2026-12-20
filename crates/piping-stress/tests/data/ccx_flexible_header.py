"""Additional solid checks on the inclined, unequal-arm and double tees. Run with CCX and an output folder."""
from pathlib import Path
import json
import sys

import numpy as np

from ccx_flexible_tee import mesh, make_deck, run, tables


def double_tee(source):
    # Pair two copies of the reference tee cut at x=1.5 m. The second is
    # rotated 180° about Z. Merge only the cut faces and discard both caps
    # that were beyond the cut. Retain both branches as load stations.
    pts, cells, clamp, rings, outer, bore = source
    vertices, join, bricks, caps, inner, seats = [], {}, [], [], [], []
    outer, bore = set(outer), set(bore)
    for side in (0, 1):
        index = {}
        for i, (x, y, z) in enumerate(pts, 1):
            if x > 1.5 + 1e-10:
                continue
            if side:
                x, y = 3.-x, -y
            if abs(x-1.5) < 1e-10:
                key = round(y, 10), round(z, 10)
                if side:
                    index[i] = join.pop(key)
                    continue
                join[key] = len(vertices)+1
            vertices.append([x, y, z])
            index[i] = len(vertices)
        if not side:
            fixed = [index[i] for i in clamp]
        seats.append([index[i] for i in rings[1]])
        for i, cell in enumerate(cells, 1):
            if all(v in index for v in cell):
                bricks.append([index[v] for v in cell])
                if i in outer:
                    caps.append(len(bricks))
                if i in bore:
                    inner.append(len(bricks))
    assert not join and len(caps)*3 == len(outer)*4
    return np.array(vertices), bricks, fixed, seats, caps, inner


def inclined(source):
    tilted = source[0].copy()
    tilted[:, 1] = .6*source[0][:, 1] - .8*source[0][:, 2]
    tilted[:, 2] = .8*source[0][:, 1] + .6*source[0][:, 2]
    return (tilted, *source[1:])


def unequal_arms(source):
    # Rotate about the inlet axis. Change spacing only outside the 200 mm
    # collars so both seams and the entire clamp remain conforming.
    pts = source[0].copy()
    pts[:, 0] += (.25/.8)*np.maximum(pts[:, 0]-1.2, 0.)
    pts[:, 1] -= (.25/.8)*np.maximum(pts[:, 1]-.2, 0.)
    pts[:, 1:] *= -1.
    assert np.allclose(pts[np.array(source[3][0])-1].mean(axis=0), [2.25, 0., 0.])
    assert np.allclose(pts[np.array(source[3][1])-1].mean(axis=0), [1., -.75, 0.])
    return (pts, *source[1:])


def fields(ccx, model):
    deck, _, cells, rings = make_deck(*model)
    data = tables(run(ccx, deck), "displacements")
    assert len(data) == 8 and all(set(row) == set(rings[0]+rings[1]) for row in data)
    cols = np.array([[np.mean([row[i] for i in ring], axis=0) for ring in rings]
                     for row in data]).reshape(8, 6).T
    h = cols[:, :6]
    assert np.isfinite(cols).all() and np.max(np.abs(h-h.T)) < 1e-9
    h = (h+h.T)/2
    np.linalg.cholesky(h)
    print(len(cells), 'bricks, 8 static cases', flush=True)
    return [h.tolist(), cols[:, 6].tolist(), cols[:, 7].tolist()]


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Enable assertions')
    out = Path(sys.argv[2])
    out.mkdir(exist_ok=True, parents=True)
    source = mesh(32, 48, 2)
    result = {}
    for name, model in [('inclined', inclined(source)), ('double', double_tee(source)),
                        ('offset', unequal_arms(source))]:
        result[name] = fields(str(Path(sys.argv[1]).resolve()), model)
    result['inclined_fine'] = fields(str(Path(sys.argv[1]).resolve()), inclined(mesh(40, 56, 2)))
    (out/'ccx_flexible_header.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n')

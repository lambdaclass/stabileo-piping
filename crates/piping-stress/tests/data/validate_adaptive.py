"""Compare exported WASM paths with a uniformly stepped SciPy replay on solid fields."""
import argparse
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import riser_contact as wall

DENSE = 4096


def reference(folder, name, mesh=16):
    reverse = name == 'mixed'
    if name in ('mixed', 'three'):
        path = 'new-fields.json' if reverse else 'three-fields.json'
        if name == 'three' and mesh != 16:
            path = f'three-{mesh}.json'
        fields = json.loads((folder/path).read_text())
    else:
        fields = json.loads((folder/f'solid-{name}.json').read_text())['fields']
    radius = wall.NOMINAL if name == 'three' else name
    span = 2.5 + (np.pi/2 - 2) * (.19 + .275 if reverse else 2*radius)
    if name == 'three':
        ids, lengths, mu = [2, 6, 5], [.5, span/2, span/2], [.30, .20, .25]
    else:
        ids, lengths, mu = [2, 5], [.5, span], [.18, .42] if reverse else [.30, .25]
    kn = np.clip(3e4*wall.E*wall.I/np.maximum(.25, lengths)**3, 1e4, 1e10)
    with patch.multiple(wall, MU=np.array(mu), KN=kn, KT=kn*mu):
        for n in (16, 32, DENSE):
            rows = wall.replay(tuple(map(np.array, fields)), n, reverse=reverse)
            yield ids, [r for i, r in enumerate(rows) if i % max(1, n//32) == 0]


def compare(rows, target, ids):
    assert len(rows) == len(target)
    df, du, states = [], [], 0
    for row, (mpa, force, motion, contact) in zip(rows, target):
        assert abs(row['pressurePa'] - mpa*1e6) < 1.e-6
        items = {c['nodeId']: c for c in row['contacts']}
        assert len(row['contacts']) == len(ids) and set(items) == set(ids)
        for j, node in enumerate(ids):
            c = items[node]
            df.append(np.abs(np.array([*c['frictionKn'][:2], c['normalKn']])-force[j])*1000)
            du.append(abs(c['openingM']-max(0., motion[j, 2]))*1.e6)
            states += int(c['state'] != contact[j])
    return dict(normal_n=float(np.max(np.array(df)[:, 2])), component_n=float(np.max(df)),
                opening_um=float(np.max(du)), state_changes=states, samples=len(df))


def run(folder, mesh):
    names = (.2286, .18, .31, 'mixed', 'three') if mesh == 16 else ('three',)
    for name in names:
        data = json.loads((folder/f'beam-{name}.json').read_text())
        (ids, coarse), (_, fine), (_, dense) = reference(folder, name, mesh)
        for n, same in ((16, coarse), (32, fine)):
            trial = data[str(n)]
            target = dense[::32//n]
            yield dict(model=name, axial=mesh, steps=n, solves=trial['solves'],
                       uniform_same=compare(trial['wall'], same, ids),
                       uniform_dense=compare(trial['wall'], target, ids),
                       adaptive_dense=compare(trial['adaptive'], target, ids))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError("This validation requires assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--mesh', type=int, choices=(16, 24, 32), default=16,
                        help="24 or 32 runs just the three-rest spatial refinement")
    args = parser.parse_args()
    ok = True
    for result in run(args.folder, args.mesh):
        print(json.dumps(result, allow_nan=False), flush=True)
        for k in ('uniform_same', 'adaptive_dense'):
            r = result[k]
            ok &= r['component_n'] <= 5 and r['opening_um'] <= .5 and not r['state_changes']
        ok &= result['adaptive_dense']['normal_n'] < 1
    raise SystemExit(0 if ok else 1)

"""Replay contact on independently computed three-arm solid responses."""
import argparse
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pressure_3d
import riser_contact as wall
from validate_adaptive import compare, DENSE


def replay(fields, kn, count, peak):
    """Use full active-set enumeration on the output grids. At dense resolution
    count each step where the projection solver needs enumeration instead.
    """
    h, g, p = fields
    origin = np.zeros((2, 2))
    force = np.zeros((2, 3))
    rows, fallback = [], 0
    for step in range(4*count + 1):
        phase = step % (2*count)
        mpa = .1 + (peak-.1)*min(phase, 2*count-phase)/count
        free = g + mpa*p
        enumerate_step = count != DENSE
        if not enumerate_step:
            try:
                force, motion, state = wall.advance(h, free, origin, force)
            except ArithmeticError as err:
                if not str(err).startswith('no admissible root'):
                    raise
                # Failed root checks precede mutation of the slip origins.
                fallback += 1
                enumerate_step = True
        if enumerate_step:
            offset = np.column_stack((origin, np.zeros(2)))
            result = pressure_3d.advance(0., offset, h, free, kn)
            origin = offset[:, :2].copy()
            force = np.array([[*r['shear'],r['normal']] for r in result])
            motion = np.array([r['motion'] for r in result])
            state = [r['state'] for r in result]
        if step % max(1, count//32) == 0:
            rows.append((mpa, force, motion, state))
    return rows, fallback


def validate(folder):
    frozen = json.loads(Path(__file__).with_name('ccx_branch.json').read_text())
    for name in ('tee', 'offset', 'inclined', 'lift', 'double'):
        data = json.loads((folder/f'wall-{name}.json').read_text())
        mesh = 'inclined' if name == 'lift' else name
        peak = 12. if name == 'lift' else 8.
        fields = tuple(map(np.array, json.loads((folder/f'{mesh}-32.json').read_text())))
        assert len(fields) == len(frozen[mesh]) == 3
        for field, expected in zip(fields, frozen[mesh]):
            np.testing.assert_allclose(field, expected, rtol=1e-5, atol=1e-10)
        ids = [4, 6] if name == 'double' else [3, 4]
        # N3 is closest to N4 on the unequal T. N4 is closest to the anchor.
        lengths = np.array([2., {'offset': 1.75, 'double': 3.}.get(name, 2.)])
        kn = 3.e4*wall.E*wall.I/lengths**3
        with patch.multiple(wall, KN=kn, KT=wall.MU*kn), patch.object(pressure_3d,'MU',wall.MU):
            dense, fallback = replay(fields, kn, DENSE, peak)
            for n in (16, 32):
                same, _ = replay(fields, kn, n, peak)
                w = data[str(n)]
                yield dict(case=name, steps=n, dense_enumerated=fallback,
                           uniform=compare(w['steps'], same, ids),
                           adaptive=compare(w['adaptive']['steps'], dense[::32//n], ids))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('The validation requires assertions')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    ok = True
    for result in validate(parser.parse_args().folder):
        print(json.dumps(result,allow_nan=False),flush=True)
        for model in ('uniform','adaptive'):
            r = result[model]
            ok &= r['component_n'] <= 5 and r['opening_um'] <= .5 and not r['state_changes']
        ok &= result['adaptive']['normal_n'] < 1
    raise SystemExit(0 if ok else 1)

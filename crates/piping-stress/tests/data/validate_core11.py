"""Cross-check independent wall models, pressure stepping and the WASM beam.

Run ccx_cycle.py first. See docs/CORE_11_VALIDATION.md. Never replace a fixture.
"""
import argparse
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np

import ccx_cycle as solid
import pressure_3d
import riser_contact as wall

HERE = Path(__file__).resolve().parent
RADII = (.2286, .180, .310)


def generate(ccx, output):
    for radius in RADII:
        # ccx_cycle's section coordinates and normal penalties both read R.
        with patch.object(solid, 'R', radius):
            fields = solid.solve(ccx, 16, 32, 2)
            rows = solid.history(*fields)
            payload = dict(radius_m=radius, elements=6144, steps=rows,
                           fields=[x.tolist() for x in fields])
            (output/f'solid-{radius}.json').write_text(json.dumps(payload, allow_nan=False))

    for n in (16, 24, 32):
        three = solid.solve(ccx, n, 32, 2, extra_rest=True)
        path = output/('three-fields.json' if n == 16 else f'three-{n}.json')
        path.write_text(json.dumps([x.tolist() for x in three], allow_nan=False))
    with patch.object(solid, 'R', .19):
        fields = solid.solve(ccx, 16, 32, 2, upper_radius=.275)
        (output/'new-fields.json').write_text(json.dumps([x.tolist() for x in fields], allow_nan=False))


def arrays(rows, n=16):
    assert len(rows) == 4*n+1
    np.testing.assert_array_equal([r['pressure_kpa'] for r in rows],
                                  [100+7900*(1-abs(i % (2*n)-n)/n) for i in range(4*n+1)])
    faces = [row['contacts'] for row in rows]
    f = np.array([[[*c['shear'], c['normal']] for c in row] for row in faces])
    u = np.array([[c['motion'] for c in row] for row in faces])
    s = np.array([[c['state'] for c in row] for row in faces])
    assert f.shape == u.shape == (4*n+1, 2, 3) and np.isfinite(f).all() and np.isfinite(u).all()
    return f, u, s


def history(rows):
    assert len(rows) == 65
    np.testing.assert_allclose([r[0] for r in rows],
                               [.1+7.9*(1-abs(i % 32-16)/16) for i in range(65)], rtol=0, atol=1e-12)
    return tuple(np.stack(a) for a in list(zip(*rows))[1:])


def compare(a, ref):
    f, u, s = a
    fr, ur, sr = ref
    d = np.abs(f-fr)*1e3
    opening = np.abs(np.maximum(0, u[:, :, 2])-np.maximum(0, ur[:, :, 2]))*1e6
    out = dict(force_n=d.max(), normal_n=d[:, :, 2].max(), motion_m=np.max(np.abs(u-ur)),
               opening_um=opening.max(), states=int(np.count_nonzero(s != sr)))
    out['meets_wall_target'] = bool(d.max() <= 5 and opening.max() <= .5 and not out['states'])
    return out


def check_grid(radius, ref):
    # Rebuild both penalty stiffnesses for each arc length. Do not scale radii
    # in a response computed on the original geometry.
    kn = 3e4*wall.E*wall.I/np.array([.5, 2.5+(np.pi-4)*radius])**3
    with patch.multiple(wall, NOMINAL=radius, KN=kn, KT=wall.MU*kn):
        fields = wall.condense(24, 4)
        target = history(list(wall.replay(fields, 4096))[::256])
        report = {}
        for n in (16, 32, 256):
            h = history(list(wall.replay(fields, n))[::n//16])
            report[str(n)] = compare(h, target)
            if n == 16:
                report['harmonic_vs_solid'] = compare(h, ref)
        stats = dict(solves=0)
        trial = history(list(wall.replay(fields, 16, .1, stats)))
        adaptive = dict(**stats, **compare(trial, target))
        adaptive['meets_step_target'] = bool(adaptive['normal_n'] < 1 and
                                             adaptive['solves'] < 1025 and not adaptive['states'])
        report['adaptive'] = adaptive
        return report


def check_beam(rows, ref, n=16, reverse=False):
    fr, ur, sr = ref
    assert len(rows) == 4*n+1
    for i, row in enumerate(rows):
        phase = 1-abs(i % (2*n)-n)/n
        assert row['pressurePa'] == 100000+7900000*(1-phase if reverse else phase)
        assert [c['nodeId'] for c in row['contacts']] == [2, 5]
        assert all(c['normal'] == [0, 0, 1] for c in row['contacts'])
    def values(k):
        return np.array([[c[k] for c in r['contacts']] for r in rows])
    errors = np.abs(values('normalKn')-fr[:, :, 2])
    peaks = fr[:, :, 2].max(axis=0)
    assert np.all(peaks > 0)
    pct = 100*errors.max(axis=0)/peaks
    opening = np.abs(values('openingM')-np.maximum(ur[:, :, 2], 0)).max(axis=0)*1e6
    changes = np.sum(values('state') != sr, axis=0)
    force = np.concatenate((values('frictionKn')[:, :, :2], values('normalKn')[:, :, None]), axis=2)
    np.testing.assert_array_equal(values('frictionKn')[:, :, 2], 0.)
    component_error = np.abs(force-fr).max()*1000
    return dict(force_error_n=component_error, normal_error_n=(errors.max(axis=0)*1000).tolist(),
                normal_error_pct=pct.tolist(), normal_worst_step=errors.argmax(axis=0).tolist(),
                opening_um=opening.tolist(), states=changes.tolist(),
                meets_beam_target=bool(pct.max() <= 5 and opening.max() <= 10 and not changes.any()))


def wall_result(beam, ref, fine, reverse=False):
    rows = [check_beam(beam[str(n)]['wall'], target, n, reverse)
            for n, target in [(16, ref), (32, fine)]]
    # The independent wall replay must satisfy BOTH the original pressure
    # targets and the tighter component-wise elastic wall limits.
    ok = all(r['meets_beam_target'] and r['force_error_n'] <= 5 and
             max(r['opening_um']) <= .5 for r in rows)
    return dict(elements=beam['16']['elements'], coarse=rows[0], fine=rows[1], ok=ok)


def mixed(folder):
    # Reserved case: unequal elbows, reversed pressure path and new friction.
    h, g, p = map(np.array, json.loads((folder/'new-fields.json').read_text()))
    span = 2.5 + (np.pi/2-2)*(.19+.275)
    kn = 3e4*solid.E*solid.I/np.array([.5, span])**3
    def replay(n):
        origin = np.zeros((2, 3))
        rows = []
        for i in range(4*n+1):
            mpa = 8-7.9*(1-abs(i % (2*n)-n)/n)
            rows.append(pressure_3d.advance(0., origin, h, g+mpa*p, kn))
        return (np.array([[[*c['shear'], c['normal']] for c in row] for row in rows]),
                np.array([[c['motion'] for c in row] for row in rows]),
                np.array([[c['state'] for c in row] for row in rows]))
    beam = json.loads((folder/'beam-mixed.json').read_text())
    with patch.object(pressure_3d, 'MU', np.array([.18, .42])):
        return wall_result(beam, replay(16), replay(32), True)


def validate(folder):
    stored = json.loads((HERE/'ccx_cycle.json').read_text())
    rerun = json.loads((folder/'rebuilt.json').read_text())
    assert [r['elements'] for r in rerun] == [1152, 2304, 4608, 0]
    rebuilt = {}
    assert len(stored) == len(rerun)
    for x, y in zip(stored, rerun):
        assert x['elements'] == y['elements']
        np.testing.assert_allclose(x['free_m_per_mpa'], y['free_m_per_mpa'], rtol=0, atol=1e-9)
        d = compare(arrays(x['steps']), arrays(y['steps']))
        d['reproduced'] = bool(d['force_n'] <= .001 and d['motion_m'] <= 1e-9 and not d['states'])
        rebuilt[str(x['elements'])] = d
    results = dict(rebuilt=rebuilt, geometries=[])
    for radius in RADII:
        data = json.loads((folder/f'solid-{radius}.json').read_text())
        assert data['radius_m'] == radius and data['elements'] == 6144
        ref = arrays(data['steps'])
        row = dict(radius_m=radius, **check_grid(radius, ref))
        beam = json.loads((folder/f'beam-{radius}.json').read_text())
        assert beam['radius_m'] == radius
        h, g, p = [np.array(field) for field in data['fields']]
        with patch.object(solid, 'R', radius):
            # Check that the saved fields really reproduce the initial comparison.
            assert solid.history(h, g, p) == data['steps']
            fine = arrays(solid.history(h, g, p, 32), 32)
        row['wall'] = wall_result(beam, ref, fine)
        row['base'] = check_beam(beam['16']['base'], ref)
        row['base32'] = check_beam(beam['32']['base'], fine, 32)
        if radius == RADII[0]:
            row['rotation'] = check_beam(beam['16']['rotation'], ref)
            row['rotation32'] = check_beam(beam['32']['rotation'], fine, 32)
            row['solid_mesh_change'] = compare(arrays(rerun[2]['steps']), ref)
        results['geometries'].append(row)
    rows = results['geometries']
    results['references_ok'] = (all(d['reproduced'] for d in rebuilt.values())
        and rows[0]['solid_mesh_change']['meets_wall_target']
        and all(r['harmonic_vs_solid']['meets_wall_target'] and
                r['adaptive']['meets_step_target'] for r in rows))
    results['production_ok'] = all(r[k]['meets_beam_target'] for r in rows for k in ('base', 'base32'))
    results['mixed'] = mixed(folder)
    results['wall_ok'] = all(r['wall']['ok'] for r in rows) and results['mixed']['ok']
    return results


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError("This validation requires assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--generate', type=Path, metavar='CCX')
    parser.add_argument('--require-beam', action='store_true',
                        help='exit 2 when the production beam misses a validation target')
    args = parser.parse_args()
    if args.generate:
        generate(str(args.generate.resolve()), args.folder)
    else:
        result = validate(args.folder)
        print(json.dumps(result, allow_nan=False, indent=2))
        if not result['references_ok']:
            raise SystemExit(1)
        if not result['wall_ok']:
            raise SystemExit(3)
        if args.require_beam and not result['production_ok']:
            raise SystemExit(2)

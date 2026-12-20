"""Compare flexible and rigid WASM tees with contact on a continuous solid intersection.

Use validate_branch.mjs first to export both wall models from the locked examples.
The default exit status checks reference convergence and flexible results. --require-rigid also
requires the rigid model to meet the physical-model comparison thresholds.
"""
import argparse
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np

import pressure_3d
import riser_contact as wall
from validate_branch import DENSE, compare, replay


def readings(rows):
    for mpa, forces, motions, states in rows:
        yield dict(pressurePa=mpa*1e6, contacts=[
            dict(nodeId=3+j, normalKn=float(f[2]), frictionKn=[*f[:2], 0.],
                 openingM=max(0., float(u[2])), state=state)
            for j, (f, u, state) in enumerate(zip(forces, motions, states))])


def check(steps, target, ids=(3, 4)):
    stats = compare(steps, target, ids)
    changes = []
    peak = None
    for i, (step, (mpa, force, _, state)) in enumerate(zip(steps, target)):
        for contact in step['contacts']:
            j = ids.index(contact['nodeId'])
            if state[j] != contact['state']:
                changes.append(dict(step=i, node=ids[j], first=contact['state'], second=state[j]))
            loads = [*contact['frictionKn'][:2], contact['normalKn']]
            for axis, a, b in zip('xyz', loads, force[j]):
                error = abs(a-b)*1000
                if peak is None or error > peak['error_n']:
                    peak = dict(step=i, node=ids[j], axis=axis, pressure_mpa=mpa,
                                first_n=1000*a, second_n=1000*b, error_n=error)
    assert len(changes) == stats['state_changes']
    assert abs(peak['error_n']-stats['component_n']) < 1.e-9
    return dict(**stats, peak=peak, changes=changes,
                ok=stats['component_n'] <= 5 and stats['opening_um'] <= .5 and not changes)


def checked_fields(filename, fields_path):
    frozen = json.loads(Path(__file__).with_name(filename).read_text())
    mesh = json.loads(fields_path.read_text()) if fields_path else frozen
    assert mesh.keys() == frozen.keys()
    for key, fields in mesh.items():
        assert len(fields) == 3
        for field, ref in zip(fields, frozen[key]):
            assert np.shape(field) == np.shape(ref) and np.isfinite(field).all()
            np.testing.assert_allclose(field, ref, rtol=1.e-5, atol=1.e-10)
    return mesh


def validate(folder, fields_path=None, header_path=None):
    data = json.loads((folder/'wall-tee.json').read_text())
    mesh = checked_fields('ccx_flexible_tee.json', fields_path)
    extra = checked_fields('ccx_flexible_header.json', header_path)
    for grid in ('16', '32'):
        assert data[grid]['rigidTeeNodes'] == [2]
    mu = np.array([.30, .25])
    # Same two 2 m distances to N1 via N2 as in the rigid tee study.
    kn = np.full(2, 3.e4*wall.E*wall.I/2**3)
    reference, comparison, fallback = {}, {}, {}
    flexible, sensitivity = {}, {}

    def score(name, target, count, ids, output):
        trial = json.loads((folder/f'solid-{name}.json').read_text())
        for grid in ((16, 32) if count == DENSE else (count,)):
            item = trial[str(grid)]
            assert item['flexibleTeeNodes'] == ([2, 3] if name == 'double' else [2])
            assert item['rigidTeeNodes'] == [] and item['solidMesh']['layers'] == 2
            if count == DENSE:
                r = check(item['adaptive']['steps'], target[::32//grid], ids)
                r['ok'] &= r['normal_n'] < 1.
                output[f'{name}-adaptive-{grid}'] = r
            else:
                output[f'{name}-uniform-{grid}'] = check(item['steps'], target, ids)

    with patch.multiple(wall, MU=mu, KN=kn, KT=kn*mu), patch.object(pressure_3d, "MU", mu):
        for n in (16, 32, DENSE):
            histories = {}
            for key in ('24', '24x3', '32'):
                fields = tuple(map(np.array, mesh[key]))
                histories[key], recovered = replay(fields, kn, n, 8.)
                if n == DENSE:
                    fallback[key] = recovered
            for a, b in [('24', '32'), ('24', '24x3')]:
                reference[f'{a}-{b}-{n}'] = check(list(readings(histories[a])), histories[b])
            score('tee', histories['32'], n, [3, 4], flexible)
            if n == DENSE:
                for grid in (16, 32):
                    result = check(data[str(grid)]['adaptive']['steps'], histories['32'][::32//grid])
                    result['ok'] &= result['normal_n'] < 1.
                    comparison[f'adaptive-{grid}'] = result
            else:
                comparison[f'uniform-{n}'] = check(data[str(n)]['steps'], histories['32'])
    for name in ('inclined', 'lift', 'double', 'offset'):
        double = name == 'double'
        fields = tuple(map(np.array, extra['inclined' if name == 'lift' else name]))
        kn = 3.e4*wall.E*wall.I/np.array([2., {'offset': 1.75, 'double': 3.}.get(name, 2.)])**3
        with patch.multiple(wall, MU=mu, KN=kn, KT=kn*mu), patch.object(pressure_3d, 'MU', mu):
            for n in (16, 32, DENSE):
                rows, recovered = replay(fields, kn, n, 12. if name == 'lift' else 8.)
                if n == DENSE:
                    fallback[name] = recovered
                score(name, rows, n, [4, 6] if double else [3, 4], flexible)
                if name in ('inclined', 'lift'):
                    # Extra refinement after locking the original comparison.
                    # Track any change of state even if forces are near identical.
                    fine = tuple(map(np.array, extra['inclined_fine']))
                    target, _ = replay(fine, kn, n, 12. if name == 'lift' else 8.)
                    score(name, target, n, [3, 4], sensitivity)
                    sensitivity[f'ccx-{name}-{n}'] = check(list(readings(rows)), target)
    return dict(mesh_comparisons=reference, rigid_vs_flexible=comparison,
                refined_comparisons=sensitivity, refined_ok=all(r['ok'] for r in sensitivity.values()),
                flexible=flexible, flexible_ok=all(r['ok'] for r in flexible.values()),
                dense_enumerated=fallback, references_ok=all(r['ok'] for r in reference.values()),
                rigid_ok=all(r['ok'] for r in comparison.values()))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('The validation requires assertions')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--fields', type=Path, help='Use freshly generated ccx_flexible_tee.json')
    parser.add_argument('--header-fields', type=Path, help='Use freshly generated ccx_flexible_header.json')
    parser.add_argument('--require-refined', action='store_true', help='Also require finer inclined mesh agreement')
    parser.add_argument('--require-rigid', action='store_true')
    args = parser.parse_args()
    result = validate(args.folder, args.fields, args.header_fields)
    print(json.dumps(result, indent=2, allow_nan=False))
    if not result['references_ok']:
        raise SystemExit(1)
    if not result['flexible_ok']:
        raise SystemExit(3)
    if args.require_refined and not result['refined_ok']:
        raise SystemExit(4)
    if args.require_rigid and not result['rigid_ok']:
        raise SystemExit(2)

"""Generate the demonstration fixture or CSV pair for the pressure-bend example."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import sys

from compare import INPUT, samples

DATA = Path(__file__).resolve().parents[2]/'crates/piping-stress/tests/data'
sys.path.insert(0, str(DATA))
from harmonic_riser import NOMINAL, replay, solve


def select(name, predicate):
    row, = [r for r in json.loads((DATA/name).read_text()) if predicate(r)]
    return row['steps']


def example_grid(raw):
    # Reject a different run even if it reuses the same IDs and end pressures.
    # The export contains no original geometry, so also check the two recorded
    # force/motion histories against the independent beam control.
    data = json.loads(raw)
    if (data.get('fromCondition'), data.get('toCondition'), data.get('cycles'),
            data.get('stepsPerLeg')) != ('LOW', 'HIGH', 2, 16):
        raise ValueError('expected LOW to HIGH, 16 increments and two cycles')
    grid = samples(raw)
    beam = select('pressure_bend.json', lambda r: r['steps_per_leg']==16 and r['steps'][0]['pressure_kpa']==100)
    if len(grid) != 2*len(beam):
        raise ValueError('use pressure-bend.json, LOW to HIGH, 16 increments and two cycles')
    for key, paths in grid.items():
        i, node, gap = map(int, (key[1], key[4], key[5]))
        c = paths['base']
        if (node, gap) not in [(2, 1), (5, 2)] or c['normal'] != [0,0,1] or i >= len(beam):
            raise ValueError('expected the two vertical seats N2 and N5')
        ref = beam[i]['contacts'][gap-1]
        if not (float(key[-1]) == 1000*beam[i]['pressure_kpa'] and c['state']==ref['state']
                and abs(c['normalKn']-ref['normal'])<1e-6 and len(c['relativeM'])==3
                and all(abs(a-b)<1e-9 for a,b in zip(c['relativeM'],ref['motion']))):
            raise ValueError('pressure history does not match the two-elbow reference run')
    return grid


def write(path, grid, steps):
    with path.open('x', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(INPUT)
        for key in grid:
            step = steps[int(key[1])]
            seat = step['contacts'][int(key[5])-1]
            writer.writerow([*key, step['pressure_kpa']*1000, seat['normal'],
                             max(0., seat['motion'][2])*1000])


def fixture(ccx, trial):
    network = json.loads((DATA.parents[3]/'docs/examples/pressure-bend.json').read_text())['network']
    # Neither numerical solver reads the example JSON. Prevent a regeneration
    # after a model edit from silently relabelling the same reference histories.
    canonical = json.dumps(network, sort_keys=True, separators=(',', ':')).encode()
    if hashlib.sha256(canonical).hexdigest() != '76832359f82e993114324c43816a74a804d4ac8447114db148570152b3260269':
        raise ValueError('reconcile the changed example with both numerical models before regenerating')
    # Rows are [pressure Pa, then N2 and N5 normal kN and opening mm] for
    # CalculiX followed by the trial. Keep the whole network for strict matching.
    rows = []
    if len(ccx) != 65 or len(trial) != len(ccx):
        raise ValueError('missing reference steps')
    for ref, alt in zip(ccx, trial):
        if ref['pressure_kpa'] != alt['pressure_kpa']:
            raise ValueError('grid mismatch')
        row = [ref['pressure_kpa']*1000]
        for step in [ref, alt]:
            for contact in step['contacts']:
                row.extend([round(contact['normal'], 9), round(max(0., contact['motion'][2])*1000, 9)])
        rows.append(row)
    print(json.dumps(dict(network=network, steps=rows), allow_nan=False, separators=(',', ':')))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot', type=Path, nargs='?')
    parser.add_argument('out', type=Path, nargs='?', help='new output directory')
    parser.add_argument('--fixture', action='store_true', help='emit the web example on stdout')
    args = parser.parse_args()
    if args.fixture:
        if args.snapshot or args.out:
            parser.error('--fixture does not accept file arguments')
    elif not args.snapshot or not args.out:
        parser.error('supply a pressure export and an output directory')
    else:
        grid = example_grid(args.snapshot.read_bytes())
    ccx = select('ccx_cycle.json', lambda r: r['elements']==4608)
    trial = list(replay(solve(24, 6), NOMINAL, 16))
    if args.fixture:
        fixture(ccx, trial)
    else:
        args.out.mkdir()
        write(args.out/'CalculiX-4608.csv', grid, ccx)
        write(args.out/'Fourier-m6-n24.csv', grid, trial)

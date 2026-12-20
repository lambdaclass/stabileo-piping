"""Compare sampled gauge pressures and contact readings with a pressure-cycle export.

Standard library only. A row represents one contact and one history index.
No interpolation, acceptance threshold, parameter fitting or design verdict.
"""
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import sys


KEY = ['snapshot', 'step', 'cycle', 'leg', 'node', 'gap', 'target_pa']
INPUT = KEY + ['observed_pa', 'normal_kn', 'opening_mm']


def number(value):
    if isinstance(value, bool):
        raise ValueError("expected a numeric reading")
    value = float(value)
    if not math.isfinite(value) or value < 0:
        raise ValueError("expected a finite, nonnegative reading")
    return value


def samples(raw):
    data = json.loads(raw)
    snapshot = hashlib.sha256(raw).hexdigest()
    n, cycles = data['stepsPerLeg'], data['cycles']
    paths = {'base': data['steps']}
    if 'bendOpeningStudy' in data:
        paths['rotation'] = data['bendOpeningStudy']['steps']
    if type(n) is not int or type(cycles) is not int or n < 2 or cycles < 1 or any(len(steps) != 2*n*cycles+1 for steps in paths.values()):
        raise ValueError('incomplete cycle')
    result = {}
    initial = None
    for i, base in enumerate(paths['base']):
        cycle = (i-1)//(2*n)+1 if i else 0
        leg = 'initial' if not i else 'outbound' if (i-1)%(2*n) < n else 'return'
        pa = number(base['pressurePa'])
        by_face = {}
        for name, steps in paths.items():
            step = steps[i]
            if step['pressurePa'] != pa:
                raise ValueError('different pressure grids')
            faces = {(c['nodeId'], c['gapId']): c for c in step['contacts']}
            if any(type(v) is not int or v < 0 for pair in faces for v in pair):
                raise ValueError('invalid contact IDs')
            if len(faces) != len(step['contacts']) or not faces:
                raise ValueError('duplicate or missing contacts')
            normals = {face: c['normal'] for face, c in faces.items()}
            if initial is None:
                initial = normals
            if normals != initial:
                raise ValueError('contact layout changed')
            by_face[name] = faces
        for node, gap in initial:
            key = tuple(map(str, (snapshot, i, cycle, leg, node, gap, pa)))
            result[key] = {name: faces[node, gap] for name, faces in by_face.items()}
    return result


def compare(expected, stream, tolerance):
    reader = csv.DictReader(stream)
    if reader.fieldnames != INPUT:
        raise ValueError('use the exact template header and units')
    seen = set()
    report = []
    for row in reader:
        # Browser CSV emits 100000 where Python emits 100000.0. Only the
        # numeric spelling may differ. The target still has to match exactly.
        key = (*[row[k] for k in KEY[:-1]], str(number(row['target_pa'])))
        if key not in expected or key in seen or None in row or None in row.values():
            raise ValueError(f'line {reader.line_num}: duplicate, malformed or unmatched sample')
        seen.add(key)
        if not any(row[k] for k in INPUT[len(KEY):]):
            continue  # An unfilled template row is not a zero reading.
        if not row['observed_pa'] or not (row['normal_kn'] or row['opening_mm']):
            raise ValueError(f'line {reader.line_num}: supply pressure and a contact reading')
        actual = number(row['observed_pa'])
        if abs(actual-float(key[-1])) > tolerance:
            raise ValueError(f'line {reader.line_num}: pressure outside pairing tolerance')
        for field, source, scale in [('normal_kn', 'normalKn', 1.), ('opening_mm', 'openingM', 1000.)]:
            if not row[field]:
                continue
            observed = number(row[field])
            for model, sample in expected[key].items():
                predicted = number(sample[source])*scale
                if not math.isfinite(predicted):
                    raise ValueError('non-finite prediction')
                report.append((*key, actual, model, field, observed, predicted, predicted-observed))
    if not report:
        raise ValueError('no observations to compare')
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot', type=Path, help='Export JSON from a pressure cycle')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--template', action='store_true')
    group.add_argument('--readings', type=Path)
    parser.add_argument('--pressure-tolerance-pa', type=number, default=0.)
    args = parser.parse_args()
    writer = csv.writer(sys.stdout, lineterminator='\n')
    try:
        expected = samples(args.snapshot.read_bytes())
        if args.template:
            writer.writerow(INPUT)
            writer.writerows((*key, '', '', '') for key in expected)
        else:
            with args.readings.open(encoding='utf-8-sig', newline='') as stream:
                rows = compare(expected, stream, args.pressure_tolerance_pa)
            writer.writerow(KEY + ['observed_pa', 'model', 'quantity', 'observed', 'predicted', 'predicted_minus_observed'])
            writer.writerows(rows)
            print(f'{len(rows)} comparisons across {len({r[:len(KEY)] for r in rows})} of {len(expected)} contact samples', file=sys.stderr)
    except (OSError, TypeError, KeyError, ValueError, OverflowError, csv.Error) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()

"""Random riser and guide layouts: engine history against the enumerated reference.

Seeds are 0..count-1, alternating at random between the two input files. Nothing is
filtered: layouts without a unique reference are listed with the engine's answer.

    cargo build --offline --locked -j 2 -p piping-api --bin piping-cli
    python3 -B experimental/support-validation/holdout.py --count 400
    python3 -B experimental/support-validation/holdout.py --show 41   # request JSON
"""
import argparse
import json
from functools import partial
import os
from math import isfinite
import random
import re
import subprocess
from collections import Counter

os.environ.setdefault('VECLIB_MAXIMUM_THREADS', '1')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
from multiprocessing import Pool  # noqa: E402

import reference as ref  # noqa: E402

CLI = os.environ.get('PIPING_CLI', ref.HERE.parents[1]/'target/debug/piping-cli')
FORCE_KN, MOTION_M = 1e-8, 1e-10
TIE_KN = 1e-7
FACES = {(2, (0, 0, 1))} | {
    (node, normal) for node in (4, 5)
    for normal in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0))
}


def layout(seed, high_friction=False):
    r = random.Random(seed)
    rest = r.choice([2, 2.5, 3, 3.5, 4, 5])
    corner = rest + r.choice([1, 1.5, 2, 3])
    low = r.choice([1.5, 2, 3])
    high = low + r.choice([1.5, 2, 3, 4])
    moving = r.random() < .5
    q = json.loads((ref.HERE/('moving-guides.json' if moving else 'pressure-guides.json')).read_text())
    nodes = {n['id']: n for n in q['network']['nodes']}
    for i, p in ((2, [rest, 0, 0]), (3, [corner, 0, 0]), (4, [corner, 0, low]), (5, [corner, 0, high])):
        nodes[i]['position'] = p
    for i in (4, 5):
        nodes[i]['support'].update(
            friction=r.choice([.5, .6, .7, .8, .9, 1.] if high_friction else [.2, .3, .4, .5]),
            clearance_m=r.choice([1e-3, 1.5e-3, 2e-3, 3e-3] if moving else [2e-4, 3e-4, 5e-4, 1e-3]))
        nodes[i]['imposedDisplacementM'] = [r.choice([-4, -2, -1, 1, 2, 4])*(1e-3 if moving else 2.5e-4),
                                            0, r.choice([1, 4, 8, 12])*1e-3]
    if not moving:
        nodes[3]['externalLoadKn'] = [0, 0, r.choice([0, 1.5, 2.5, 3.2]), 0, 0, 0]
    q.update(cycles=1, stepsPerLeg=8)
    return moving, q


def expected(moving, q):
    net = q['network']
    line = ref.Line(net)
    c = net['conditions']
    load = (ref.thermal_load(line, c[0]['temperatureC'] - net['installTemperatureC']) if moving
            else ref.pressure_load(line, c[0]['pressurePa']/1000, c[1]['pressurePa']/1000))
    return ref.history(line, load, q['stepsPerLeg'], q['cycles'])


def engine(q):
    out = subprocess.run([str(CLI)], input=json.dumps(q), capture_output=True, text=True).stdout
    r = json.loads(out)
    r = r.get('data') or r
    if 'steps' not in r:
        return None, r['message']
    return r['steps'], r.get('warnings', [])


def compare(moving, steps, target):
    """Wrong states, largest motion and force differences."""
    wrong, motion, force = 0, 0., 0.
    if len(steps) != len(target) or not target:
        raise ValueError("Incomplete contact history")
    for step, want in zip(steps, target):
        faces = {(g['nodeId'], tuple(g['normal'])) for g in step['contacts']}
        if faces != FACES or len(step['contacts']) != len(FACES):
            raise ValueError("Each step must include exactly the nine support faces")
        if not abs(step['factor'] - want['factor']) <= 1e-14:
            raise ValueError("Inconsistent load factor")
        for c in want['contacts']:
            total = [0., 0.]
            # Stick and slide are the same solution exactly at the friction limit.
            tie = c['slip_margin'] is not None and c['slip_margin'] < TIE_KN
            for g in (g for g in step['contacts'] if g['nodeId'] == c['node']):
                nx, ny, nz = g['normal']
                touch = ny == 0 and nx + nz == c['face']
                travel = nx*c['motion'][0] + nz*c['motion'][1]
                values = ([g['relativeM']] if moving else
                          [g['normalKn'], *g['frictionKn'], *g['relativeM']])
                if not all(isfinite(v) for v in values):
                    raise ValueError("Non-finite contact result")
                if moving:
                    wrong += g['closed'] != touch
                    wrong += not (tie and touch) and g['sliding'] != (touch and c['state'] == 'slide')
                    motion = max(motion, abs(g['relativeM'] - travel))
                else:
                    allowed = ('stick', 'slide') if tie and touch else (c['state'] if touch else 'open',)
                    wrong += g['state'] not in allowed
                    total[0] += g['normalKn']*nx + g['frictionKn'][0]
                    total[1] += g['normalKn']*nz + g['frictionKn'][2]
                    motion = max(motion, *(abs(g['relativeM'][a] - c['motion'][j])
                                           for j, a in ((0, 0), (1, 2))))
            if not moving:
                force = max(force, *(abs(a - b) for a, b in zip(total, c['force'])))
    return wrong, motion, force


def check(seed, high_friction=False):
    moving, q = layout(seed, high_friction)
    return check_request(seed, moving, q)


def sweep(n):
    q = json.loads((ref.HERE/'moving-guides.json').read_text())
    q['stepsPerLeg'] = n
    return check_request(n, True, q)


def verified_pair(message, forces):
    """Both reported vectors must be distinct enumerated forces at the named node."""
    pair = re.search(r'At N([245]) the support force on the pipe can be \(([^)]+)\) or \(([^)]+)\) kN', message)
    if not pair:
        return False
    offset = 2 * (2, 4, 5).index(int(pair[1]))
    try:
        a, b = (tuple(map(float, v.split(','))) for v in pair.groups()[1:])
    except ValueError:
        return False
    # The engine prints four decimal places in kN. The reference is planar.
    def matches(v, f):
        xyz = (f[offset], 0., f[offset+1])
        return len(v) == 3 and all(abs(x-y) <= 0.00005001 for x, y in zip(v, xyz))
    return a != b and any(i != j and matches(a, x) and matches(b, y)
                          for i, x in enumerate(forces) for j, y in enumerate(forces))


def check_request(seed, moving, q):
    kind = 'moving' if moving else 'pressure'
    steps, message = engine(q)
    try:
        target = expected(moving, q)
    except ref.NotUnique as e:
        count = f'{e.count} solutions'
        if e.count == 0:
            return seed, kind, 'no reference solution', count
        if steps is not None:
            return seed, kind, 'ambiguous result returned', count
        pattern = (r'Load path step (\d+), factor [^:]+: Bilinear review: (.*)' if moving
                   else r'Pressure step (\d+) at [^:]+: (.*)')
        step = re.match(pattern, message)
        if step:
            index = int(step[1])
            if index < e.step and step[2].startswith('contact did not converge'):
                return seed, kind, 'refused before ambiguity', message
            if index == e.step and step[2].startswith('More than one support equilibrium'):
                if verified_pair(message, e.forces):
                    return seed, kind, 'ambiguity detected', message
                return seed, kind, 'incorrect force pair', message
        return seed, kind, 'unexpected refusal', message
    if steps is None:
        return seed, kind, 'engine refused', message
    wrong, motion, force = compare(moving, steps, target)
    ok = not wrong and motion <= MOTION_M and force <= FORCE_KN
    return seed, kind, 'match' if ok else 'MISMATCH', (wrong, motion, force)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--count', type=int, default=400)
    p.add_argument('--jobs', type=int, default=4)
    p.add_argument('--show', type=int)
    p.add_argument('--high-friction', action='store_true', help='draw guide friction from 0.5 to 1.0')
    p.add_argument('--sweep', action='store_true', help='test moving guides at 1 to 32 steps per leg')
    a = p.parse_args()
    if a.high_friction and a.sweep:
        p.error('--high-friction applies to random layouts only')
    if a.show is not None:
        print(json.dumps(layout(a.show, a.high_friction)[1]))
        raise SystemExit
    if a.count < 1:
        p.error('--count must be positive')
    with Pool(a.jobs) as pool:
        trial = partial(check, high_friction=a.high_friction)
        rows = pool.map(sweep, range(1, 33)) if a.sweep else pool.map(trial, range(a.count), chunksize=4)
    for key, n in sorted(Counter(r[1:3] for r in rows).items()):
        print(*key, n)
    for kind in ('pressure', 'moving'):
        good = [r[3] for r in rows if r[1:3] == (kind, 'match')]
        if not good:
            continue
        force = f', force {max(g[2] for g in good):.3g} kN' if kind == 'pressure' else ''
        print(f'{kind} matches: largest difference in motion {max(g[1] for g in good):.3g} m{force}')
    for r in rows:
        if r[2] != 'match':
            print(*r)
    expected_outcomes = {'match'}
    if not a.sweep:
        expected_outcomes.add('ambiguity detected')
    if any(r[2] not in expected_outcomes for r in rows):
        raise SystemExit(1)

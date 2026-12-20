"""Fixed-seed holdout for two independent incremental Coulomb solvers.

Run with python3 -B test_contact_holdout.py --json /tmp/core11-contact-holdout.json
from this directory. The file is written even when the primary gate fails.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import unittest

import numpy as np

from pressure_3d import advance as enumerate_forces
from riser_contact import KN, advance as project_forces

# Predeclared before the first run. A cold retry only diagnoses failure.
SEED = 20261220
HISTORIES = 48
SAMPLES = 33
LIMITS = dict(force_kn=1.e-7, motion_m=1.e-10, memory_m=1.e-10)
KINDS = ('lower', 'upper', 'both')


def problems():
    """Coupled, passive 6x6 compliance matrices with two independent shear drives."""
    rng = np.random.Generator(np.random.PCG64(SEED))
    for i in range(HISTORIES):
        # A convex combination of I and a normalized Gram matrix is SPD.
        modes = rng.normal(size=(6, 6))
        modes /= np.linalg.norm(modes, axis=1)[:, None]
        mix = rng.uniform(.10, .45)
        diagonal = 1.e-6*np.r_[rng.uniform(8, 50, 3), rng.uniform(40, 300, 3)]
        h = np.sqrt(np.outer(diagonal, diagonal))*((1-mix)*np.eye(6)+mix*(modes @ modes.T))
        np.linalg.cholesky(h)
        preload = rng.uniform(.5, 1.25, 2)
        rise = rng.uniform(2., 3., 2)
        if i % 3 != 2:
            rise[1 - (i % 3)] = rng.uniform(-.4, .3)
        amplitude = rng.uniform(.1, .55, (2, 2))
        phase = rng.uniform(-np.pi, np.pi, (2, 2))
        loads = []
        for j in range(SAMPLES):
            angle = j*np.pi/8
            excursion = (1-np.cos(angle))/2
            # Free displacements in m. Amplitudes in equivalent diagonal kN.
            shear = amplitude*(np.sin(angle + phase) - np.sin(phase))
            vertical = -preload + rise*excursion
            loads.append(diagonal*np.column_stack((shear, vertical)).ravel())
        yield i, h, loads


def run_holdout():
    if not __debug__:
        raise RuntimeError("the reference enumerator requires Python assertions")
    stats = dict(seed=SEED, generator='PCG64', histories=HISTORIES, steps_per_history=SAMPLES,
                 planned_seat_states=2*HISTORIES*SAMPLES, limits=LIMITS, failures=[], mismatches=[],
                 compared_seat_states=0, completed_without_retry=0, completed_after_retry=0,
                 max_difference={k: 0. for k in LIMITS}, worst={}, histories_by_drive=Counter())
    coverage = [Counter() for _ in range(2)]
    stats['coverage'] = coverage
    for i, h, loads in problems():
        stats['histories_by_drive'][KINDS[i % 3]] += 1
        memory = np.zeros((2, 2))
        offset = np.zeros((2, 3))
        previous = np.zeros((2, 3))
        last = None
        clean = True
        for j, free in enumerate(loads):
            where = dict(history=i, step=j)
            try:
                # Input is already the full free displacement. No axial pressure term.
                expected = enumerate_forces(0., offset, h, free, KN)
            except (ArithmeticError, AssertionError, ValueError, np.linalg.LinAlgError) as error:
                stats['failures'].append(dict(**where, method='enumerator', reason=repr(error)))
                break
            trial = memory.copy()
            try:
                force, motion, state = project_forces(h, free, trial, previous)
            except (ArithmeticError, AssertionError, ValueError, np.linalg.LinAlgError) as error:
                clean = False
                item = dict(**where, method='projection', reason=repr(error),
                            previous_norm_kn=float(np.linalg.norm(previous.ravel(), np.inf)))
                stats['failures'].append(item)
                trial = memory.copy()
                try:
                    force, motion, state = project_forces(h, free, trial, np.zeros((2, 3)))
                    item['cold_retry'] = 'solved'
                except (ArithmeticError, AssertionError, ValueError, np.linalg.LinAlgError) as again:
                    item['cold_retry'] = repr(again)
                    break
            memory = trial
            previous = force
            stats['compared_seat_states'] += 2
            for seat, row in enumerate(expected):
                c = coverage[seat]
                c[row['state']] += 1
                if last is not None:
                    if last[seat] != 'open' and row['state'] == 'open':
                        c['lift'] += 1
                    if last[seat] == 'open' and row['state'] != 'open':
                        c['reseat'] += 1
                label = dict(**where, seat=seat)
                if row['state'] != state[seat]:
                    stats['mismatches'].append(dict(**label, expected=row['state'], actual=str(state[seat])))
                for key, delta in [
                    ('force_kn', force[seat]-np.array(row['shear']+[row['normal']])),
                    ('motion_m', motion[seat]-np.array(row['motion'])),
                    ('memory_m', memory[seat]-offset[seat, :2]),
                ]:
                    err = float(np.max(abs(delta)))
                    if not np.isfinite(err):
                        stats['failures'].append(dict(**label, method='comparison', reason=f'nonfinite {key}'))
                        continue
                    if err > stats['max_difference'][key]:
                        stats['max_difference'][key] = err
                        stats['worst'][key] = dict(**label, component=int(np.argmax(abs(delta))))
            last = [row['state'] for row in expected]
        else:
            stats['completed_without_retry' if clean else 'completed_after_retry'] += 1
    stats['primary_ok'] = (
        not stats['failures'] and not stats['mismatches']
        and stats['compared_seat_states'] == stats['planned_seat_states']
        and stats['completed_without_retry'] == HISTORIES
        and all(stats['max_difference'][k] <= v for k, v in LIMITS.items())
        and all(c[s] > 0 for c in coverage for s in ('stick', 'slide', 'open', 'lift', 'reseat'))
    )
    return stats


class ContactHoldout(unittest.TestCase):
    def test_fixed_seed(self):
        result = run_holdout()
        self.assertTrue(result['primary_ok'], result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--json', type=Path)
    args = parser.parse_args()
    summary = run_holdout()
    text = json.dumps(summary, indent=2, allow_nan=False) + '\n'
    if args.json:
        args.json.write_text(text)
    print(text, end='')
    raise SystemExit(0 if summary['primary_ok'] else 1)

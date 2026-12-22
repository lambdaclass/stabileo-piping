"""Checks of the reference alone: python3 -B experimental/support-validation/test_reference.py"""
import json
import unittest
from unittest.mock import patch

import numpy as np

import reference as ref


class Reference(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.net = ref.load_input('pressure-guides')
        cls.line = ref.Line(cls.net)

    def test_flexibility_matches_textbook_cantilever_formulas(self):
        line, (a, b, h, top) = self.line, (3., 4., 1.5, 5.5)
        ei, ea = line.e*line.inertia, line.e*line.area
        for got, want in (
                (line.c[1, 1], a**3/(3*ei)),                       # rest Z from force at the rest
                (line.c[1, 3], a**2*(3*b - a)/(6*ei)),             # rest Z from vertical force on the riser
                (line.c[3, 3], b**3/(3*ei) + h/ea),                # lower guide Z
                (line.c[3, 5], b**3/(3*ei) + h/ea),                # guides share the corner
                (line.c[2, 2], h**3/(3*ei) + h**2*b/ei + b/ea),    # lower guide X
                (line.c[4, 4], top**3/(3*ei) + top**2*b/ei + b/ea),
                (line.c[2, 3], -h*b**2/(2*ei))):
            self.assertAlmostEqual(got/want, 1, delta=1e-12)
        w, riser = line.weight, line.weight*top - line.lift
        want = -w*a**2*(6*b**2 - 4*b*a + a**2)/(24*ei) - riser*a**2*(3*b - a)/(6*ei)
        self.assertAlmostEqual(line.gravity[1]/want, 1, delta=1e-12)

    def test_every_increment_has_exactly_one_solution_and_the_file_is_current(self):
        # advance() raises when an increment has no solution or several.
        self.assertEqual((ref.HERE/'reference.json').read_text(), ref.dump(ref.build()))

    def test_anchor_balances_all_loads_and_supports(self):
        line = self.line
        for step in ref.history(line, ref.pressure_load(line, 100., 8000.), 8):
            f = np.array([c['force'] for c in step['contacts']])
            self.assertAlmostEqual(step['anchor'][0] + f[:, 0].sum(), 0, delta=1e-12)
            self.assertAlmostEqual(step['anchor'][1] + f[:, 1].sum() + line.lift,
                                   line.weight*9.5, delta=1e-12)

    def test_recovered_history_fixture_and_initial_forces(self):
        from holdout import expected, layout
        example = ref.HERE.parents[1]/'docs/examples/guide-friction-retry.json'
        moving, request = layout(1470)
        self.assertEqual(request, json.loads(example.read_text()))
        target = expected(moving, request)
        self.assertEqual(len(target), 17)
        guide = next(c for c in target[0]['contacts'] if c['node'] == 4)
        self.assertEqual(guide['state'], 'stick')
        np.testing.assert_allclose(guide['force'], [4.8799479511, 1.7121083455], atol=1e-9, rtol=0)

    def test_coulomb_friction_can_have_several_static_solutions(self):
        """Seed 283 of the holdout. A single answer there would be a choice, not a result."""
        from holdout import expected, layout
        example = ref.HERE.parents[1]/'docs/examples/guide-friction-ambiguity.json'
        self.assertEqual(layout(283)[1], json.loads(example.read_text()))
        with self.assertRaisesRegex(ref.NotUnique, '^3 solutions'):
            expected(*layout(283))


class HistoryChecks(unittest.TestCase):
    def test_ambiguity_requires_two_valid_forces_at_the_first_ambiguous_step(self):
        from holdout import check
        first, second = '(0.8066, 0.0000, 0.4033)', '(0.0000, 0.0000, 0.0000)'
        message = ('Pressure step 0 at 100000 Pa: More than one support equilibrium satisfies '
                   'these loads and friction history. At N4 the support force on the pipe '
                   f'can be {first} or {second} kN (X, Y, Z).')
        for answer, outcome in (
                ((None, message), 'ambiguity detected'),
                ((None, message.replace(first, second)), 'incorrect force pair'),
                ((None, message.replace('0.8066', '0.8666')), 'incorrect force pair'),
                ((None, message.replace('step 0', 'step 1')), 'unexpected refusal'),
                (([], ['Cannot establish uniqueness']), 'ambiguous result returned')):
            with self.subTest(answer=answer), patch('holdout.engine', return_value=answer):
                self.assertEqual(check(283)[2], outcome)

    def test_early_nonconvergence_does_not_count_as_detection(self):
        from holdout import check
        with patch('holdout.engine', return_value=(None, 'Pressure step 4 at 4050000 Pa: contact did not converge.')):
            self.assertEqual(check(827)[2], 'refused before ambiguity')
            self.assertEqual(check(283)[2], 'unexpected refusal')

    def test_missing_steps_repeated_faces_and_nonfinite_travel_are_rejected(self):
        from holdout import compare, FACES
        contacts = [dict(nodeId=node, normal=normal, relativeM=0., closed=False, sliding=False)
                    for node, normal in sorted(FACES)]
        step = dict(factor=0., contacts=contacts)
        target = [dict(factor=0., contacts=[
            dict(node=node, motion=[0., 0.], face=0, state='open', slip_margin=None)
            for node in (2, 4, 5)])]
        self.assertEqual(compare(True, [step], target), (0, 0., 0.))
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            compare(True, [], target)
        with self.assertRaisesRegex(ValueError, 'nine support faces'):
            compare(True, [dict(step, contacts=contacts[:-1] + contacts[:1])], target)
        contacts[0]['relativeM'] = float('nan')
        with self.assertRaisesRegex(ValueError, 'Non-finite'):
            compare(True, [step], target)


if __name__ == '__main__':
    unittest.main()

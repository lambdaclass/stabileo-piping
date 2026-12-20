"""Controls for the Core 11 two-seat wall and pressure grid experiment."""
import unittest

import numpy as np

from harmonic_riser import solve as banded, replay as enumerate_contacts, NOMINAL
from riser_contact import ALL, KN, KT, MU, advance, condense, mesh, replay, study


class RiserContact(unittest.TestCase):
    def test_projection_on_uncoupled_contacts(self):
        # Positive Z opens a seat. A positive imposed X displacement produces
        # negative X friction, bounded by mu times the positive normal force.
        h = 1.e-5*np.eye(6)  # m/kN
        offset = np.zeros((2, 2))
        free = np.array([1.e-4, 0., -2.e-5, 0., -1.e-6, -1.e-5])
        f, u, state = advance(h, free, offset, np.zeros((2, 3)))
        normal = -free[2::3]/(1.e-5 + 1/KN)
        np.testing.assert_allclose(f[:, 2], normal, rtol=0., atol=1.e-10)
        np.testing.assert_allclose(f[0, :2], [-MU[0]*normal[0], 0.], rtol=0., atol=1.e-10)
        self.assertAlmostEqual(f[1, 1], 1.e-6/(1.e-5+1/KT[1]), places=10)
        np.testing.assert_array_equal(state, ['slide', 'stick'])
        self.assertGreater(offset[0, 0], 0.)
        self.assertEqual(offset[1, 1], 0.)
        free[2::3] = 2.e-5
        f, u, state = advance(h, free, offset, f)
        np.testing.assert_allclose(f, 0., atol=1.e-10)
        np.testing.assert_allclose(offset, u[:, :2], atol=1.e-14)
        np.testing.assert_array_equal(state, ['open', 'open'])
        # No old shear reappears upon reseating at the same tangential position.
        free[2::3] = -2.e-5
        f, u, state = advance(h, free, offset, f)
        np.testing.assert_allclose(f[:, :2], 0., atol=1.e-10)
        np.testing.assert_array_equal(state, ['stick', 'stick'])

    def test_mesh_and_condensed_fields(self):
        elements = list(mesh(24, 4, ALL))
        self.assertEqual(len(elements), 160)
        points = [frames[2][0] for frames, n2, n5 in elements if n2 or n5]
        np.testing.assert_allclose(points, [[.5, 0., 0.], [1., .5, 1.5]], atol=1.e-15, rtol=0.)
        for (left, _, _), (right, _, _) in zip(elements, elements[1:]):
            np.testing.assert_allclose(left[2], right[0], atol=1.e-15, rtol=0.)
        for recursive, direct in zip(condense(24, 0), banded(24, 6)):
            np.testing.assert_allclose(recursive, direct, atol=1.e-10, rtol=0.)

    def test_independent_contact_path(self):
        fields = condense(24, 4)
        h, g, p = fields
        for count in [16, 32]:
            projected = list(replay(fields, count))
            reference = list(enumerate_contacts(fields, NOMINAL, count))
            self.assertEqual(len(projected), len(reference))
            for (pressure, force, u, state), step in zip(projected, reference):
                self.assertAlmostEqual(pressure*1000, step['pressure_kpa'], places=8)
                for j, seat in enumerate(step['contacts']):
                    self.assertEqual(state[j], seat['state'])
                    np.testing.assert_allclose(force[j], seat['shear']+[seat['normal']], atol=1.e-8, rtol=0.)
                    np.testing.assert_allclose(u[j], seat['motion'], atol=1.e-10, rtol=0.)
            # At 8 MPa N5 is free, so N2 follows the vertical balance at
            # the lower seat (tangential cross terms and pressure negligible).
            self.assertEqual(projected[count][3][1], 'open')
            self.assertLess(np.linalg.norm(h[2, :2]), 1.e-10)
            self.assertLess(abs(8*p[2]), 1.e-10)
            self.assertAlmostEqual(projected[count][1][0, 2], -g[2]/(h[2, 2]+1/KN[0]), places=5)

    def test_spatial_and_pressure_refinement(self):
        result = study()
        models = {row['model']: row for row in result['mesh']}
        self.assertTrue(all(not row['state_mismatches'] for row in models.values()))
        self.assertAlmostEqual(models['24 uniform']['max_n2_error_n'], 1.603, delta=.002)
        local = models['24 local']
        self.assertAlmostEqual(local['max_n2_error_n'], .356, delta=.002)
        self.assertAlmostEqual(local['max_n5_opening_error_um'], .084, delta=.002)
        self.assertLess(abs(local['n2_peak_pressure_kn']-models['48 local']['n2_peak_pressure_kn']), .00003)
        self.assertLess(models['24 N2']['max_n2_error_n'], .3)
        self.assertGreater(models['24 N5']['max_n2_error_n'], 1.5)
        self.assertEqual(result['pressure_grid_reference'], 4096)
        coarse = result['refinement'][0]
        self.assertEqual(coarse['index_on_16_grid'], 1)
        self.assertAlmostEqual(coarse['signed_n2_error_n'], -23.838, delta=.005)
        for row in result['refinement']:
            a, b = row['lift_mpa']
            self.assertAlmostEqual(b-a, 7.9/row['increments'])
            self.assertEqual([b, a], row['reseat_mpa'])
            self.assertEqual([a, b], row['second_lift_mpa'])
            self.assertEqual([b, a], row['second_reseat_mpa'])
        np.testing.assert_allclose(result['refinement'][-1]['lift_mpa'], [3.1087890625, 3.11650390625])
        middle = result['adaptive'][1]
        self.assertEqual(middle['local_tol_n'], .1)
        self.assertLess(middle['solves'], 1025)
        self.assertLess(middle['max_n2_error_n'], .6)
        self.assertGreater(middle['max_n2_error_n'], middle['local_tol_n'])


if __name__ == '__main__':
    unittest.main()

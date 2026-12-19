"""Small checks for the dense reference, independent of the Rust binary."""

import contextlib
import io
import unittest

import numpy as np

from reference import ANCHORS, analytical, beam, compare, differences, newmark


class ReferenceTests(unittest.TestCase):
    def test_beam_rigid_motion_and_line_mass(self):
        length, od, wall = 3.75, .1143, .00602
        delta = np.array([0., -length, 0.])
        stiffness, mass = beam(delta, od, wall)
        # A constant rotation plus its compatible tip translation has no strain.
        for axis in np.eye(3):
            rigid = np.r_[np.zeros(3), axis, np.cross(axis, delta), axis]
            np.testing.assert_allclose(stiffness @ rigid, 0., atol=1e-7)
            shift = np.tile(np.r_[axis, np.zeros(3)], 2)
            line_mass = np.pi*(7850*wall*(od-wall) + 998.2*(od/2 - wall)**2)
            self.assertAlmostEqual(shift @ mass @ shift, line_mass * length)

    def test_ramp_response_with_delayed_pulse(self):
        # Check both ramp histories and their combination across all slope breaks.
        omega = np.array([12., 12., 12.])
        participation = np.array([[1., 0.], [0., 1.], [1., -1.]])
        for steps in (1200, 2400):
            exact, p = analytical(omega, participation, steps)
            approx, p_num = newmark(omega, participation, steps)
            np.testing.assert_allclose(p, p_num, atol=1e-10, rtol=0)
            np.testing.assert_allclose(exact[2], exact[0] - exact[1], atol=1e-12, rtol=0)
            np.testing.assert_array_equal(exact[1, :steps//40], 0.)
            error = np.max(np.abs(exact - approx))
            if steps == 1200:
                coarse = error
            else:
                self.assertLess(error, .26 * coarse)
                self.assertLess(error, 1e-4 * np.max(np.abs(exact)))

    def test_difference_is_signed_and_local_to_anchor(self):
        high = np.zeros((2, 2, 3, 4))
        high[:, :, 1, 1] = 1.
        low = high.copy()
        low[0, 0, 1, 1] = -1.
        low[1, 1, 1, 1] = .96
        _, delta, t, flags = differences(low, high)
        np.testing.assert_allclose(delta, [[2., 0.], [0., .04]])
        self.assertAlmostEqual(t[0, 0], .45)
        np.testing.assert_array_equal(flags, [[True, False], [False, False]])

    def test_report_has_signed_vectors_at_each_governing_time(self):
        high = np.ones((len(ANCHORS), 2, 3, 4))
        low = high.copy()
        low[0, 0, 0, 1] = -1.
        low[0, 1, 2, 3] = -2.
        with contextlib.redirect_stdout(io.StringIO()):
            rows = compare("fixture", low, high)
        self.assertEqual([r["nodeId"] for r in rows], ANCHORS)
        self.assertEqual(rows[0]["forceKn"]["candidate"], [-1., 1., 1.])
        self.assertEqual(rows[0]["momentKnm"]["candidate"], [1., 1., -2.])
        self.assertEqual(rows[0]["momentKnm"]["reference"], [1., 1., 1.])


if __name__ == "__main__":
    unittest.main()

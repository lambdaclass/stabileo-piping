"""Checks for pressure-independent load enrichment and common-time sampling."""
import unittest

import numpy as np

from reference import basis
from residual import histories, summarize
from ritz import blocks, enrich, midpoint_substeps, simulate


class RitzTests(unittest.TestCase):
    def test_static_vectors_and_rank_guard(self):
        a = np.diag([4., 3., 2., 1.])
        low = np.eye(4)[:, :1]
        g = np.array([[1., 0.], [0., 1.], [2., 3.], [4., 5.]])
        q = blocks(a, g, low, 1)
        np.testing.assert_allclose(q @ (q.T @ g), g - low @ (low.T @ g), atol=1e-12)
        with self.assertRaises(ArithmeticError):
            blocks(a, np.column_stack((g[:, 0], g[:, 0])), low, 1)
        with self.assertRaises(ValueError):
            blocks(a, g, low, 2)

    def test_actual_midpoints(self):
        w, p = np.array([7.]), np.array([[1.]])
        def ramp(t):
            return t[None, :]
        q, f = midpoint_substeps(w, p, 12, ramp, 16)
        np.testing.assert_allclose(f[0], np.arange(12)*.1 + .05, atol=1e-14)
        with self.assertRaises(ValueError):
            midpoint_substeps(w, p, 12, ramp, 3)
        from reference import analytical
        exact, _ = analytical(w, p, 12, ramp, np.array([0., 1.2]))
        np.testing.assert_allclose(q, exact, atol=5e-6, rtol=0)

    def test_burst_requires_both_extra_shapes_and_time_resolution(self):
        _, t, f = list(histories())[-1]
        full = basis(8)
        reduced = enrich(8, 128, [64,128])
        expected = simulate(full,t,f,2400,"analytical")
        def worst(size, method):
            response = simulate(reduced[size],t,f,2400,method)
            return summarize(response,expected)["forceKn"]["maxPercent"]
        self.assertGreater(worst(256, "analytical"), 30.)
        self.assertLess(worst(384, "analytical"), 3.)
        self.assertGreater(worst(384, "newmark"), 100.)
        self.assertGreater(worst(384, 8), 5.)
        self.assertLess(worst(384, 16), 3.)


if __name__ == "__main__":
    unittest.main()

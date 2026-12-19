"""Controls for static recovery and counterexamples to dynamic acceptance."""

import unittest

import numpy as np

from reference import ANCHORS, basis, product, reactions
from residual import correct, evaluate, histories, residual


class ResidualTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frame, cls.static = basis(8, with_static=True)

    def test_static_transfer_equilibrates_both_unit_loads(self):
        # About the world origin, the +Z unit load at (25, 0, 4) gives
        # (0, -25, 0) and the +Y unit load at (45, -4.48, 4) gives (-4, 0, 45).
        points = np.array([[0., 0., 4.], [65., 0., 4.]] + [
            [5*i, (3.4 + .12*i)*(-1)**i, .25*(i % 5)] for i in range(1, 13)
        ])
        reactions_at_nodes = self.static.reshape(len(ANCHORS), 6, 2)
        forces, couples = reactions_at_nodes[:, :3], reactions_at_nodes[:, 3:]
        np.testing.assert_allclose(forces.sum(axis=0), [[0, 0], [0, -1], [-1, 0]],
                                   atol=1e-8, rtol=0)
        for j, expected in enumerate(([0, 25, 0], [4, 0, -45])):
            moments = couples[:, :, j] + np.cross(points, forces[:, :, j])
            np.testing.assert_allclose(moments.sum(axis=0), expected, atol=1e-8, rtol=0)

    def test_static_response_is_exact_at_any_cut_and_zero_load_changes_nothing(self):
        w, p, k, _ = self.frame
        loads = np.array([[2000., -1600., 0.], [-1200., -1000., 0.]])
        modal = product(p, loads)
        solution = modal / w[:, None]**2, modal
        expected = product(self.static, loads).reshape(len(ANCHORS), 2, 3, -1)/1000
        for n in (1, 64, 128, len(w)):
            approx = reactions(self.frame, solution, n)
            transfer = residual(w[:n], p[:n], k[:, :n], self.static)
            np.testing.assert_allclose(correct(approx, transfer, loads), expected,
                                       atol=1e-10, rtol=0)
            # After unloading, the retained response may be nonzero.
            dynamic = np.ones_like(approx)
            np.testing.assert_array_equal(correct(dynamic, transfer, loads)[..., 2], 1.)
        np.testing.assert_allclose(transfer, 0., atol=1e-7, rtol=0)

    def test_original_improves_but_adjacent_bases_still_disagree(self):
        _, knots, values = next(histories())
        for steps in (2400, 4800):
            results = evaluate(self.frame, self.static, knots, values, steps)
            for row in results:
                if row['modes'] != 128:
                    continue
                self.assertEqual(row["before"]["forceKn"]["flagged"], 6)
                self.assertEqual(row["after"]["forceKn"]["flagged"], 0)
                self.assertEqual(row["after"]["momentKnm"]["flagged"], 0)
                self.assertGreater(row["corrected64vs128"]["forceKn"]["flagged"], 0)
                worst = row["after"]["forceKn"]
                self.assertEqual(worst["nodeId"], 26)
                self.assertTrue(4.1 < worst["maxPercent"] < 4.3)
                for entry in worst["anchors"]:
                    delta = np.subtract(entry["candidate"], entry["reference"])
                    self.assertAlmostEqual(np.linalg.norm(delta), entry["difference"])

    def test_a_burst_breaks_static_recovery(self):
        _, knots, values = list(histories())[-1]
        results = evaluate(self.frame, self.static, knots, values, 2400)
        for row in results:
            if row["modes"] == 64:
                self.assertGreater(row["after"]["forceKn"]["maxPercent"],
                                   row["before"]["forceKn"]["maxPercent"] + 10.)
            if row["modes"] == 128:
                for key in ("forceKn", "momentKnm"):
                    self.assertEqual(row["after"][key]["flagged"], len(ANCHORS))
                    self.assertGreater(row["after"][key]["maxPercent"], 80.)


if __name__ == "__main__":
    unittest.main()

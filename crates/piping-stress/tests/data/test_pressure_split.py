"""Numerical controls for Core 10. Run from this directory with NumPy."""
import json
import unittest

from pressure_split import ROOT, CASES, study


class ResponseSplit(unittest.TestCase):
    def test_transfer_and_counterexamples(self):
        data = json.loads((ROOT/'pressure_split.json').read_text())
        self.assertEqual([(d['radius_m'], d['elements']) for d in data],
                         [(r, 6*n*s) for n, s, r in CASES])
        for steps in (16, 32):
            for row in study(data, steps):
                v = row['cases']
                self.assertEqual(v['rotation']['transitions'], v['PGCK']['transitions'])
                self.assertEqual(v['rotation']['state_differences'], 0)
                self.assertEqual(v['rotation']['node'], 2)
                self.assertGreater(v['rotation']['normal_kn'], .20)
                self.assertLess(abs(v['GC']['normal_kn']), .018)
                self.assertGreater(v['P']['normal_kn'], .20)
                self.assertLess(abs(v['PGC']['normal_kn']), 1e-6)
                self.assertLess(abs(v['shear']['normal_kn']), .08)
                if steps == 32:
                    self.assertGreater(v['shear']['state_differences'], 0)
                if row['elements'] == 2304 and steps == 16:
                    self.assertEqual(v['axial']['transitions'], [13, 20, 45, 52])
                    self.assertEqual(v['rotation']['transitions'], [7, 26, 39, 58])
                    self.assertAlmostEqual(v['rotation']['normal_kn'], .2194024, places=6)
                    self.assertAlmostEqual(v['GC']['normal_kn'], -.0128614, places=6)
                    self.assertGreater(v['shear']['motion_um'], v['rotation']['motion_um'])


if __name__ == '__main__':
    unittest.main()

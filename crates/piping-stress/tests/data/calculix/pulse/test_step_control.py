"""Run python3 -B -m unittest -v test_step_control.
For the public tests set PULSE, CCX_RUN and PIPING_LOG as in test_sampling.
"""
import math
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import step_control as control


class AlgebraTests(unittest.TestCase):
    def test_signed_projection_with_transverse_and_opposing_shifts(self):
        # D = (3,4,0); A-M is transverse, B-A opposes D.
        row = control.at_original([3,4,1], [0,0,1], [4,-3,1], [1,-3,5], 10)
        self.assertEqual(row["original"], [3,4,0])
        self.assertEqual(row["sampling"], dict(vector=[4,-3,0], projectedPoints=0))
        self.assertEqual(row["ccxStep"], dict(vector=[-3,0,4], projectedPoints=-18))
        self.assertEqual(row["remaining"], dict(vector=[2,7,-4], projectedPoints=68))

    def test_zero_gap_has_no_projection_direction(self):
        row = control.at_original([0,0,1], [0,0,1], [1,0,0], [2,0,0], 1)
        for key in ("sampling", "ccxStep", "remaining"):
            self.assertIsNone(row[key]["projectedPoints"])

    def test_impulse_sums_signed_components_and_keeps_first_worst_endpoint(self):
        v = [[4,-2,6], [-8,4,-12], [4,-2,6]]
        a = control.impulses(v, .5)
        self.assertEqual(a, [[2,-1,3], [-2,1,-3], [0,0,0]])
        gap = control.impulse_gap(a, [[0,0,0]]*3, [.5,1,1.5])
        self.assertEqual(gap["endS"], .5)
        self.assertEqual(gap["vector"], [2,-1,3])
        self.assertEqual(gap["final"], [0,0,0])


@unittest.skipUnless(all(os.getenv(k) for k in ("PULSE","CCX_RUN","PIPING_LOG")),
                     "Set PULSE, CCX_RUN and PIPING_LOG for raw-file checks")
class PublicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pulse, cls.folder, trace = (Path(os.environ[k]) for k in ("PULSE","CCX_RUN","PIPING_LOG"))
        with patch("subprocess.run", side_effect=AssertionError("Never solve")):
            inputs = control.read_inputs(cls.pulse, cls.folder, trace)
            cls.s, cls.dt, cls.ref, cls.histories, cls.runs = inputs
            cls.report = control.analyze(*inputs)

    def test_only_the_step_differs(self):
        old = (self.folder / "reference.inp").read_bytes()
        new = (self.folder / "larger.inp").read_bytes()
        self.assertNotEqual(old, new)
        self.assertEqual(old.replace(b"0.000625,1.2", b"0.00125,1.2", 1), new)

    def test_both_means_and_impulses_from_independent_dat_frd_readers(self):
        # test_sampling has a separate reader, including explicit r x F
        # on the two end faces. Every larger-step sample is an even tick.
        sys.path.insert(0, str(self.pulse))
        try:
            import test_sampling as raw
        finally:
            sys.path.pop(0)
        for name, slot, field in [("reference",1,"fineMeanFinal"), ("larger",2,"largerMeanFinal")]:
            for parse, ext, keys in [(raw.read_even_forces,"dat",self.s.CHANNELS[:3]),
                                     (raw.read_even_couples,"frd",self.s.CHANNELS[3:])]:
                rows = list(parse(self.folder / (name+"."+ext)))
                self.assertEqual(len(rows), 960)
                previous = [[0.]*3]*len(keys)
                for i,(time,values) in enumerate(rows):
                    self.assertAlmostEqual(time, self.ref["endS"][i], places=14)
                    for k, left, right in zip(keys,previous,values):
                        expected = [(x+y)/2000 for x,y in zip(left,right)]
                        self.assertLess(math.dist(self.histories[k][slot][i],expected), 1e-15)
                    previous = values
                for j,k in enumerate(keys):
                    # Trapezoid identity with zero initial reaction.
                    total = [self.dt/1000 * (math.fsum(v[j][axis] for _,v in rows[:-1])
                             + rows[-1][1][j][axis]/2) for axis in range(3)]
                    actual = self.report["channels"][k]["impulses"][field]
                    self.assertLess(math.dist(total, actual), 1e-15)

    def test_original_clock_signed_closure_and_moving_maxima(self):
        n, moved = 0, 0
        self.assertIsNone(self.report["verdict"])
        self.assertEqual(self.report["subdivision"], 1)
        for key, series in self.report["channels"].items():
            m,a,b = self.histories[key]
            for modes, item in series["byModes"].items():
                metric = self.runs[modes][1][key]
                p = metric["samples"]
                original = item["atOriginalWorst"]
                self.assertEqual(original["timeS"], metric["timeS"])
                i = self.ref["midpointS"].index(original["timeS"])
                self.assertEqual(original["piping"], p[i])
                self.assertEqual(original["fineMean"], a[i])
                self.assertEqual(original["largerMean"], b[i])
                parts = [original[k] for k in ("sampling","ccxStep","remaining")]
                xyz = [math.fsum(part["vector"][j] for part in parts) for j in range(3)]
                self.assertLess(math.dist(xyz, original["original"]), 1e-15)
                projected = math.fsum(part["projectedPoints"] for part in parts)
                self.assertAlmostEqual(projected, 100*metric["relativeToReferencePeak"], places=11)
                for field, values in [("vsMidpoint",m), ("vsFineMean",a), ("vsLargerMean",b)]:
                    gaps = [math.sqrt(sum((x-y)**2 for x,y in zip(v,w))) for v,w in zip(p,values)]
                    j = gaps.index(max(gaps))
                    self.assertEqual(item[field]["timeS"], self.ref["midpointS"][j])
                    self.assertAlmostEqual(item[field]["maxDifference"],gaps[j],places=14)
                    moved += j != i
                for field, values in [("vsFineMean",a), ("vsLargerMean",b)]:
                    final = [self.dt*math.fsum(x[j]-y[j] for x,y in zip(p,values)) for j in range(3)]
                    self.assertLess(math.dist(final, item["impulses"][field]["final"]), 1e-15)
                n += 1
        self.assertEqual(n, 20)
        self.assertGreater(moved, 0)

    def test_wrong_original_peak_is_refused(self):
        m,a,b = self.histories["N8_forceKn"]
        metric = self.runs[32][1]["N8_forceKn"]
        bad = dict(metric, timeS=self.ref["endS"][0])
        with self.assertRaisesRegex(ValueError, "Rust midpoint"):
            control.run(self.s,bad,m,a,b,self.ref,self.dt,None,None)


if __name__ == "__main__":
    unittest.main()

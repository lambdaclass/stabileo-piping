"""Run with the public pulse folder on PYTHONPATH. Optional PIPING_LOG and STEP_JSON."""
import json
import math
import os
import unittest
from pathlib import Path

import n8_windows as n


class SignedWindows(unittest.TestCase):
    def test_first_tie_axis_separation_and_full_reference_scale(self):
        p = [[10,0,0], [-3,4,0], [0,0,-5]]
        m = [[10,0,0], [0,0,0], [0,0,0]]
        w = n.window(p, m, [.25,.75,1.25], range(1,3), 10)
        self.assertEqual(w["timeS"], .75)
        self.assertEqual(w["atWorstN"]["difference"], [-3000,4000,0])
        self.assertEqual(w["transverseAtWorstN"], 4000)
        self.assertEqual(w["maxAbsXN"], 3000)
        self.assertEqual(w["maxYZNormN"], 5000)
        self.assertEqual((w["rmsN"], w["pctOfFullPeak"]), (5000,50))

    def test_earliest_midpoint_is_a_half_step_estimate(self):
        ip = [[2,-3,4], [0,0,0]]
        im = [[-1,1,4], [0,0,0]]
        for i in (0,1):
            b = n.bracket(ip, im, i)
            self.assertEqual(b["halfStepEstimateNs"]["difference"], [1500,-2000,0])
        self.assertEqual(n.bracket(ip, im, 0)["startNs"]["difference"], [0,0,0])
        self.assertEqual(n.bracket(ip, im, 1)["endNs"]["difference"], [0,0,0])


@unittest.skipUnless(os.getenv("PIPING_LOG") and os.getenv("STEP_JSON"), "Set PIPING_LOG and STEP_JSON")
class PublicRun(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = json.loads(Path(n.s.__file__).with_name("three-axis-long.json").read_text())
        cls.step = json.loads(Path(os.environ["STEP_JSON"]).read_text())
        with Path(os.environ["PIPING_LOG"]).open() as log:
            cls.runs = n.s.traces(log, cls.ref)

    def test_phases_and_signed_impulses_independently(self):
        out = n.analyze(self.ref, self.runs, self.step)
        self.assertIsNone(out["verdict"])
        self.assertEqual(out["focus32"], dict(startS=.07625, midpointS=.076875, endS=.0775))
        m = self.ref["series"][n.KEY]
        for modes, row in out["byModes"].items():
            p = self.runs[modes][1][n.KEY]["samples"]
            for key, indices in [("forced",range(176)), ("free",range(176,960))]:
                self.assertEqual(row[key]["samples"], len(indices))
                i = max(indices, key=lambda i: math.dist(p[i],m[i]))
                self.assertEqual(row[key]["timeS"], self.ref["midpointS"][i])
            for name, indices in [("throughUnloadNs",range(176)), ("freeOnlyNs",range(176,960)),
                                  ("finalNs",range(960))]:
                for axis in range(3):
                    # Check the reported digits by a direct sum of signed differences.
                    value = 1.25 * math.fsum(p[i][axis]-m[i][axis] for i in indices)
                    self.assertEqual(round(row[name]["difference"][axis],9), round(value,9))

    def test_wrong_side_clock_and_stale_result_are_refused(self):
        for bad in [dict(self.step, side="onStructure"), dict(self.step, subdivision=9)]:
            with self.assertRaisesRegex(ValueError, "step control"):
                n.analyze(self.ref, self.runs, bad)
        with self.assertRaisesRegex(ValueError, "pulse clock"):
            n.analyze(dict(self.ref, midpointS=self.ref["endS"]), self.runs, self.step)
        bad = json.loads(json.dumps(self.step))
        bad["channels"][n.KEY]["byModes"]["32"]["impulses"]["pipingFinal"][0] *= -1
        with self.assertRaisesRegex(ValueError, "trace differs"):
            n.analyze(self.ref, self.runs, bad)


if __name__ == "__main__":
    unittest.main()

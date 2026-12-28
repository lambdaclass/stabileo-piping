"""python3 -B -m unittest -v test_sampling
For the additional raw-file checks set PULSE, CCX_RUN and PIPING_LOG.
No executable solver, third-party packages or engine build required.
"""
import json
import math
import os
import unittest
from pathlib import Path
from unittest.mock import patch

import sampling as s


class SamplingTests(unittest.TestCase):
    def test_zero_origin_reversal_and_last_endpoint(self):
        series = [[4, -2, 6], [-4, 2, -6], [10, 2, 4]]
        self.assertEqual(s.endpoint_means(series, 3),
                         [[2, -1, 3], [0, 0, 0], [3, 2, -1]])
        for bad in (series[:-1], [[0, 1]], [[0, 1, float("nan")]], [[False, 0, 0]]):
            with self.assertRaises(ValueError):
                s.endpoint_means(bad, 3 if len(bad) == 2 else 1)

    def test_same_vector_trace_changed_peak_and_denominator(self):
        mid = [[0, 3, 4], [0, 0, -1]]
        mean = [[0, 0, 2], [0, 0, -3]]
        run = [[0, 0, 0], [0, 0, 1]]
        metric = dict(samples=run, reference=mid[0], computed=run[0], timeS=.5,
                      referencePeak=5, maxDifference=5, relativeToReferencePeak=1)
        r = s.compare(metric, mid, mean, [.5, 1.5])
        self.assertEqual(r["endpointMean"]["timeS"], 1.5)
        self.assertEqual(r["endpointMean"]["pctOfMidpointPeak"], 80)
        self.assertEqual(r["endpointMean"]["pctOfOwnReferencePeak"], 400/3)
        self.assertEqual(r["changePoints"], -20)
        with self.assertRaises(ValueError):
            s.compare(dict(metric, timeS=1.5), mid, mean, [.5, 1.5])

    def test_no_substep_substitution_or_mixed_clocks(self):
        ref = dict(midpointS=[.5], endS=[1], series={"force": []})
        def row(modes, **kw):
            r = dict(format="piping-three-axis-long/1", modes=modes, retained=modes,
                     subdivision=1, verdict=None, supportCheck="review", midpointS=[.5], endS=[1],
                     metrics=[dict(quantity="force")])
            return json.dumps({**r, **kw})
        first = [row(m) for m in (12, 32, 64)]
        extra = [row(80, subdivision=sub) for sub in (9, 25)]
        self.assertEqual(set(s.traces(first+extra+[row(80)], ref)), set(s.MODES))
        for bad in (extra, [row(80), row(80)], [row(80, supportCheck="pass")], [row(80, midpointS=[.6])],
                    [row(80, endS=[2])], [row(80, metrics=[])], [row(80, retained=79)]):
            with self.assertRaises(ValueError):
                s.traces(first+bad, ref)


def read_even_forces(path):
    # Directly parse force rows 1, 110 (fixed ground, not 45), 105.
    with path.open() as data:
        for line in data:
            if not line.startswith(" forces "):
                continue
            time = float(line.split()[-1])
            next(data)
            rf = {}
            for _ in range(9):
                node, *xyz = next(data).split()
                rf[int(node)] = list(map(float, xyz))
            if round(1600*time) % 2 == 0:
                yield time, (rf[1], rf[110], rf[105])


def read_even_couples(path):
    # Both anchor faces are normal to X. r=(0,y,z) measured from the
    # respective pipe centre, so use (y Fz - z Fy, z Fx, -y Fx).
    with path.open() as data:
        centres = [(0., 0., 0.), (15., 6., 5.)]
        faces = [{}, {}]
        for line in data:
            if line.startswith("    2C"):
                for _ in range(int(line.split()[1])):
                    raw = next(data)
                    x, y, z = map(float, (raw[13:25], raw[25:37], raw[37:49]))
                    for face, (xc,yc,zc) in zip(faces, centres):
                        if x == xc:
                            face[int(raw[3:13])] = (y-yc, z-zc)
                if list(map(len, faces)) != [8, 8]:
                    raise ValueError("Wrong cap geometry")
            if line.startswith("  100CL"):
                time = float(line[12:24])
            if line.startswith(" -4  FORC") and round(1600*time) % 2 == 0:
                totals = [[0., 0., 0.], [0., 0., 0.]]
                seen = set()
                for raw in data:
                    if raw.startswith(" -3"):
                        break
                    if not raw.startswith(" -1"):
                        continue
                    node = int(raw[3:13])
                    for face, m in zip(faces, totals):
                        if node in face:
                            seen.add(node)
                            y, z = face[node]
                            fx, fy, fz = map(float, (raw[13:25], raw[25:37], raw[37:49]))
                            m[0] += y*fz - z*fy
                            m[1] += z*fx
                            m[2] -= y*fx
                if len(seen) != 16:
                    raise ValueError("Missing face data")
                yield time, totals


@unittest.skipUnless(all(os.getenv(k) for k in ("PULSE","CCX_RUN","PIPING_LOG")),
                     "Set PULSE, CCX_RUN and PIPING_LOG for the public raw-file checks")
class PublicRunTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = Path(os.environ["CCX_RUN"])
        with patch("subprocess.run", side_effect=AssertionError("Read-only test")):
            cls.ref, cls.means = s.reference(Path(os.environ["PULSE"]), cls.path)

    def test_independent_all_xyz_and_clocks(self):
        for reader, name, keys in [(read_even_forces, "reference.dat", s.CHANNELS[:3]),
                                   (read_even_couples, "reference.frd", s.CHANNELS[3:])]:
            prev = [[0.]*3 for _ in keys]
            rows = list(reader(self.path / name))
            self.assertEqual(len(rows), 960)
            for i, (time, vectors) in enumerate(rows):
                self.assertAlmostEqual(time, self.ref["endS"][i], places=14)
                for k, left, right in zip(keys, prev, vectors):
                    expected = [(a+b)/2000 for a,b in zip(left, right)]
                    self.assertLess(math.dist(expected, self.means[k][i]), 1e-15)
                prev = vectors

    def test_twenty_paired_comparisons_and_bound(self):
        with Path(os.environ["PIPING_LOG"]).open() as stream:
            runs = s.traces(stream, self.ref)
        count = 0
        for _, metrics in runs.values():
            for key, avg in self.means.items():
                mid = self.ref["series"][key]
                row = s.compare(metrics[key], mid, avg, self.ref["midpointS"])
                # Reverse triangle inequality for maximum vector differences
                # with the same denominator, even when the worst time moves.
                bound = max(math.dist(a,b) for a,b in zip(mid, avg))
                self.assertLessEqual(abs(row["changePoints"]), 100*bound/row["midpoint"]["referencePeak"])
                count += 1
        self.assertEqual(count, 20)

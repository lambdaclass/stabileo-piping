"""Expected solve is an independent input. A complete old CSV set can agree with itself."""
import hashlib
import io
import struct
import json
import unittest

from check_loads import inspect
from test_check_loads import TRACE, device, sample, timeline


def sample_digest(time=.2, reversed_reduced=False):
    """Independent numeric receipt for the two N5 rows of sample()."""
    x, delta = (-19, 39) if reversed_reduced else (19, 1)
    return hashlib.sha256(b"".join(struct.pack("<14d", 5, q, time, x, 0, 0, 20, 0, 0,
                                               delta, 20, 19, reversed_reduced, 0)
                                   for q in (0, 1))).hexdigest()


def record(**changes):
    data = dict(TRACE, format="piping-load-review/v1", stress_verified=True, network_peak_stress_ratio=1,
                load_rows={"supports": 2, "dampers": 0}, timeline_samples=3,
                hydraulics=dict(warnings=0, violations=0, column_separation=False,
                                separation_time_s=None, **{"pass": True}))
    data.update(changes)
    if "resolved" in data and data["load_rows"].get("supports") == 2:
        data.setdefault("support_differences_sha256", sample_digest())
    return io.StringIO(json.dumps(data))


def hydraulic_record(**changes):
    flags = json.load(record())["hydraulics"]
    return record(hydraulics={**flags, **changes})


class ExpectedRunTest(unittest.TestCase):
    def test_agreeing_exports_and_optional_timeline(self):
        report = inspect([sample()], expected_run=record())
        self.assertTrue(report["expected_run_matched"])
        self.assertTrue(report["review_required"])
        self.assertEqual(report["modal_mass_check"], "unknown")
        self.assertNotIn("expected_run_matched", inspect([sample()]))
        report = inspect([device(), sample()], timeline(), record(load_rows={"supports": 2, "dampers": 2}))
        self.assertEqual(report["timeline"]["samples"], 3)
        self.assertTrue(report["review_required"])
        self.assertEqual(report["modal_mass_check"], "unknown")

    def test_another_solve_of_the_same_network(self):
        with self.assertRaisesRegex(ValueError, "run_id"):
            inspect([sample(run_id="b" * 32), device(run_id="b" * 32)],
                    expected_run=record(load_rows={"supports": 2, "dampers": 2}))

    def test_incomplete_package_or_relabelled_run(self):
        for key, value in dict(network_sha256="0" * 64, event="valveClosure", condition_id="stale",
                               stress_verified=1, event_edge_id=8, stress_issues="modeSensitive",
                               network_peak_stress_ratio=True, timeline_samples=4, format="unknown",
                               load_rows={"supports": 2, "dampers": 2}).items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                inspect([sample()], timeline(), record(**{key: value}))

    def test_hydraulics_can_require_review_on_their_own(self):
        for flag in ({"warnings": 1}, {"pass": False}, {"violations": 1},
                     {"column_separation": True, "separation_time_s": 0}):
            with self.subTest(flag=flag):
                result = inspect([sample()], expected_run=hydraulic_record(**flag))
                self.assertTrue(result["review_required"])
                self.assertTrue(result["stress_verified"])
                self.assertEqual(result["comparisons"]["supports"], "withinThreshold")

    def test_ambiguous_or_invalid_record(self):
        duplicate = record().read().replace('"warnings": 0', '"warnings": 1, "warnings": 0')
        for invalid in (io.StringIO(duplicate), io.StringIO("null"), hydraulic_record(warnings=True),
                        hydraulic_record(violations=-1), hydraulic_record(column_separation=True),
                        hydraulic_record(separation_time_s=0.1), hydraulic_record(**{"pass": "false"})):
            with self.assertRaises(ValueError):
                inspect([sample()], expected_run=invalid)

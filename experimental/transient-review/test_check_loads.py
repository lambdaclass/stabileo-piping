"""Small CSVs isolate the stress, overload and modal decisions from each other."""
import csv
import io
import unittest

from check_loads import inspect


def sample(**changes):
    force = dict(run_id="c" * 32, network_sha256="e" * 64, condition_id="OPE",
                 event="pumpTrip", event_edge_id=7, stress_verified="true", stress_issues="",
                 network_peak_stress_ratio=1, load_mode_check="withinThreshold", export_rows=2,
                 node_id=5, quantity="Force", unit="kN", reduced_modes=2, full_modes=4,
                 time_s=0.2, reduced_x=19, reduced_y=0, reduced_z=0, full_x=20, full_y=0, full_z=0,
                 difference_norm=1, full_peak_norm=20, reduced_peak_norm=19,
                 vector_review="false", peak_review="false")
    force.update(changes)
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=force.keys())
    writer.writeheader()
    writer.writerow(force)
    writer.writerow(dict(force, quantity="Moment", unit="kN·m"))
    stream.seek(0)
    return stream


class LoadTest(unittest.TestCase):
    def test_at_both_thresholds(self):
        result = inspect([sample()])
        self.assertIs(result["stress_verified"], True)
        self.assertFalse(result["review_required"])
        self.assertNotIn("passed", result)

    def test_stress_review_even_when_modes_agree(self):
        for change in [dict(network_peak_stress_ratio=1.001),
                       dict(stress_verified="false", stress_issues="spanMeshLimit")]:
            report = inspect([sample(**change)])
            self.assertTrue(report["review_required"])
            self.assertNotEqual(report["over_limit"], not report["stress_verified"])

    def test_reversal_can_have_equal_peaks(self):
        report = inspect([sample(reduced_x=-20, reduced_peak_norm=20, difference_norm=40,
                                 vector_review="true", load_mode_check="review")])
        self.assertTrue(report["review_required"])
        self.assertTrue(report["stress_verified"])

    def test_contradictory_or_incomplete_evidence(self):
        for change in [dict(stress_issues="spanMeshLimit"), dict(stress_verified=""),
                       dict(network_peak_stress_ratio="nan"), dict(vector_review=""),
                       dict(load_mode_check="review"), dict(peak_review="true", reduced_peak_norm=20),
                       dict(load_mode_check="unknown"), dict(network_sha256="")]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                inspect([sample(**change)])


if __name__ == "__main__":
    unittest.main()

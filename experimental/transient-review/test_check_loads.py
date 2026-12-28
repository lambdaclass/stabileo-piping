"""Small CSVs isolate the stress, overload and modal decisions from each other."""
import csv
import io
import unittest

from check_loads import inspect


TRACE = dict(run_id="c" * 32, network_sha256="e" * 64, condition_id="OPE",
             event="pumpTrip", event_edge_id=7, stress_verified="true", stress_issues="")


def export(*rows):
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    stream.seek(0)
    return stream


def sample(**changes):
    force = dict(TRACE,
                 network_peak_stress_ratio=1, load_mode_check="withinThreshold", export_rows=2,
                 node_id=5, quantity="Force", unit="kN", reduced_modes=2, full_modes=4,
                 time_s=0.2, reduced_x=19, reduced_y=0, reduced_z=0, full_x=20, full_y=0, full_z=0,
                 difference_norm=1, full_peak_norm=20, reduced_peak_norm=19,
                 vector_review="false", peak_review="false")
    force.update(changes)
    return export(force, dict(force, quantity="Moment", unit="kN·m"))


def device(full=4, reduced=2, **changes):
    row = dict(TRACE, export_rows=2, network_peak_stress_ratio=1, load_mode_check="withinThreshold",
               device=1, node_id=7, axis_x=0, axis_y=0, axis_z=1, damping_Ns_m=1000, deadband_m_s=0,
               basis="full", modes=full, peak_force_on_pipe_N=-20, peak_time_s=0.5, dissipated_energy_J=1,
               difference_time_s=0.2, reduced_N=-11, full_N=-10, difference_N=1,
               same_time_review="false", peak_review="false", mode_check="Within threshold")
    row.update(changes)
    if reduced is None:
        return export(dict(row, export_rows=1, load_mode_check="notCompared", mode_check="Not compared",
                           difference_time_s="", reduced_N="", full_N="", difference_N="",
                           same_time_review="", peak_review=""))
    return export(row, dict(row, basis="reduced", modes=reduced))


def timeline(**middle):
    row = dict(TRACE, time_s=0, probe_node_id=7, head_recorded="true", head_m=0,
               network_max_displacement_m=0, network_governing_ratio=0.7)
    # Irregular final interval and an unsaved head at the governing structural time.
    peak = dict(row, time_s=0.4, head_recorded="false", head_m="", network_governing_ratio=1)
    return export(row, dict(peak, **middle), dict(row, time_s=0.6))


class LoadTest(unittest.TestCase):
    def test_at_both_thresholds(self):
        result = inspect([sample()])
        self.assertIs(result["stress_verified"], True)
        self.assertTrue(result["review_required"])
        self.assertEqual(result["modal_mass_check"], "unknown")
        self.assertFalse(result["over_limit"])
        self.assertEqual(result["comparisons"]["supports"], "withinThreshold")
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

    def test_mixed_modal_counts_or_missing_comparison(self):
        for modes in [(8, 2), (4, 1), (4, None)]:
            with self.subTest(modes=modes), self.assertRaisesRegex(ValueError, "mixed modal bases"):
                inspect([sample(), device(*modes)])
        with self.assertRaisesRegex(ValueError, "modal stress comparison"):
            inspect([device(full=1, reduced=None)], timeline())
        hold = dict(stress_verified="false", stress_issues="modeNotCompared")
        with self.assertRaisesRegex(ValueError, "modal stress comparison"):
            inspect([sample(**hold)])
        single = inspect([device(full=1, reduced=None, **hold)])
        self.assertFalse(single["stress_verified"])
        self.assertEqual(single["comparisons"], {"dampers": "notCompared"})
        self.assertTrue(single["review_required"])
        with self.assertRaisesRegex(ValueError, "without reduced basis"):
            inspect([device(reduced=None, stress_verified="false", stress_issues="modeSensitive")])

    def test_independent_modal_warnings_on_shared_bases(self):
        changed = device(reduced_N=11, full_N=-10, difference_N=21, same_time_review="true",
                         load_mode_check="review", mode_check="Review")
        result = inspect([sample(), changed], timeline())
        self.assertEqual(result["comparisons"], {"supports": "withinThreshold", "dampers": "review"})
        self.assertTrue(result["review_required"])
        self.assertTrue(result["stress_verified"])

    def test_impossible_peak_and_simultaneous_signals(self):
        for stream in [device(reduced_N=-21, full_N=-20), device(reduced_N=-20, full_N=-21),
                       device(peak_time_s=0.2, full_N=20, reduced_N=19),
                       sample(full_peak_norm=21, peak_review="true", load_mode_check="review")]:
            with self.subTest(csv=stream.getvalue()), self.assertRaises(ValueError):
                inspect([stream])

    def test_missing_or_malformed_issue_codes(self):
        for issues in ["unverified", "unknownIssue", " ", "spanMeshLimit|", "spanMeshLimit|spanMeshLimit"]:
            with self.subTest(issues=issues), self.assertRaisesRegex(ValueError, "stress evidence"):
                inspect([device(stress_verified="false", stress_issues=issues)])

    def test_structural_clock_and_stress_peak(self):
        result = inspect([device(), sample()], timeline())
        self.assertTrue(result["review_required"])
        self.assertEqual(result["modal_mass_check"], "unknown")
        self.assertEqual(result["timeline"], {"samples": 3, "probe_node_id": 7})
        for change in [dict(time_s=0), dict(time_s=0.3), dict(probe_node_id=1),
                       dict(network_governing_ratio=1.0001), dict(run_id="b" * 32),
                       dict(network_sha256="f" * 64), dict(event_edge_id=8), dict(condition_id="SUS"),
                       dict(stress_verified="false", stress_issues="spanMeshLimit")]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                inspect([sample(), device()], timeline(**change))
        for stream in [sample(time_s=0.4), device(peak_time_s=0.4), device(difference_time_s=0.4)]:
            with self.subTest(csv=stream.getvalue()), self.assertRaisesRegex(ValueError, "midpoints"):
                inspect([stream], timeline())

    def test_mesh_limit_persists_across_families(self):
        warning = dict(stress_verified="false", stress_issues="spanMeshLimit|coarseTimeStep")
        result = inspect([sample(**warning), device(**warning)])
        self.assertTrue(result["review_required"])
        self.assertFalse(result["over_limit"])
        self.assertEqual(result["stress_issues"], warning["stress_issues"])
        with self.assertRaisesRegex(ValueError, "stress evidence"):
            inspect([sample(**warning), device()])


if __name__ == "__main__":
    unittest.main()

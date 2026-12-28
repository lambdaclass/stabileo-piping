"""The axis projection is distinct from both event response and basis sensitivity."""
import csv
import io
import json
import unittest

from check_loads import check_request, inspect
from compare_measurements import compare
from test_check_loads import export, device as legacy_device
from test_check_support_history import check
from test_expected_run import record
from test_modal_mass import GRID, OBSERVED, TERMS
from test_run_settings import device, recordings, request, sample


DEVICE = dict(nodeId=7, axis=[0, 0, 1], dampingNsM=1000, deadbandMS=0)
BOTH = dict(nodeId=7, modalMotion=True, reducedModalMotion=True)
FULL = dict(BOTH, reducedModalMotion=False)
NEITHER = dict(FULL, modalMotion=False)
MISSING = object()


def configure(run, motion, reduced=2):
    run["settings"]["stress"]["dampers"] = [DEVICE]
    run["load_rows"]["dampers"] = 2 if reduced else 1
    run["resolved"].update(reducedModes=reduced, reducedPeakRatio=1 if reduced else None,
                           damperModeCheck="withinThreshold" if reduced else "notCompared")
    if not reduced:
        run.update(stress_verified=False, stress_issues="modeNotCompared")
    if motion is not MISSING:
        run["resolved"]["damperMotion"] = motion
    return run


def receipt(motion, reduced=2):
    run = json.load(record(**request([])))
    run["load_rows"]["supports"] = 0
    del run["support_differences_sha256"]
    run["resolved"].update(reactingSupports=0, supportModeCheck="noSupports")
    return configure(run, motion, reduced)


def silent(reduced=2):
    options = {} if reduced else dict(stress_verified="false", stress_issues="modeNotCompared")
    stream = device(reduced=reduced, peak_time_s=.4+(.8-.4)/2, dissipated_energy_J="0e-4",
                    peak_force_on_pipe_N="-0.0", reduced_N=0, full_N=0, difference_N=0, **options)
    return list(csv.DictReader(stream))


def loads(run, rows):
    return inspect([export(*rows)], expected_run=io.StringIO(json.dumps(run)))


class DamperMotionTest(unittest.TestCase):
    def test_same_zero_response_different_modal_evidence(self):
        for motion, expected in (([BOTH], "projected"), ([FULL], "unprojected"),
                                 ([NEITHER], "unprojected"), (MISSING, "unknown")):
            run, rows = recordings()
            configure(run, motion)
            data = receipt(motion)
            for report in (check(run, rows), loads(data, silent()),
                           compare(GRID, OBSERVED, TERMS, json.dumps(data))[0]):
                with self.subTest(expected=expected):
                    self.assertEqual(report["damper_motion_check"], expected)
                    self.assertEqual(report["damper_motion"], None if motion is MISSING else motion)
                    self.assertIs(report["review_required"], expected != "projected")
                    self.assertTrue(report["stress_verified"])
                    self.assertEqual(report["modal_mass_check"], "meetsTarget")
            self.assertEqual(loads(data, silent())["comparisons"], {"dampers": "withinThreshold"})

    def test_no_dampers_do_not_require_motion_evidence(self):
        report = inspect([sample()], expected_run=record(**request([])))
        self.assertEqual(report["damper_motion_check"], "noDampers")
        self.assertEqual(report["damper_mode_check"], "noDampers")
        self.assertFalse(report["review_required"])
        self.assertEqual(inspect([device()])["damper_motion_check"], "unknown")
        old = record(load_rows=dict(supports=0, dampers=2))
        self.assertEqual(inspect([legacy_device()], expected_run=old)["damper_motion_check"], "unknown")
        run = receipt(MISSING)
        del run["resolved"]["damperModeCheck"]
        del run["resolved"]["reducedModes"], run["resolved"]["reducedPeakRatio"]
        del run["resolved"]["reactingSupports"], run["resolved"]["supportModeCheck"]
        self.assertTrue(loads(run, silent())["review_required"])

    def test_only_existing_bases_are_checked(self):
        for full in (True, False):
            item = dict(BOTH, modalMotion=full, reducedModalMotion=None)
            run = receipt([item], reduced=0)
            rows = silent(reduced=None)
            result = loads(run, rows)
            self.assertEqual(result["damper_motion_check"], "projected" if full else "unprojected")
            self.assertTrue(result["review_required"])  # No comparison is still a separate hold.
            self.assertEqual(result["comparisons"]["dampers"], "notCompared")
            self.assertEqual(result["damper_mode_check"], "notCompared")
            rows[0]["dissipated_energy_J"] = "1e-20"
            if not full:
                with self.assertRaisesRegex(ValueError, "without modal motion"):
                    loads(run, rows)
        for item in (FULL, BOTH, NEITHER):
            with self.assertRaises(ValueError):
                check_request(receipt([item], reduced=0))

    def test_force_sensitivity_survives_without_device_csv(self):
        for mode in ("withinThreshold", "review", "unknown"):
            run, rows = recordings()
            configure(run, [BOTH])
            data = receipt([BOTH])
            for r in (run, data):
                if mode == "unknown":  # Older record with motion but no force comparison.
                    del r["resolved"]["damperModeCheck"]
                else:
                    r["resolved"]["damperModeCheck"] = mode
            for report in (check(run, rows), compare(GRID, OBSERVED, TERMS, json.dumps(data))[0]):
                with self.subTest(mode=mode):
                    self.assertEqual(report["damper_motion_check"], "projected")
                    self.assertEqual(report["damper_mode_check"], mode)
                    self.assertTrue(report["stress_verified"])
                    self.assertIs(report["review_required"], mode != "withinThreshold")
            if mode == "unknown":
                self.assertTrue(loads(data, silent())["review_required"])

    def test_device_csv_must_agree_with_run_even_for_a_signed_reversal(self):
        # Identical peak magnitudes. Only the signed simultaneous force changes.
        rows = list(csv.DictReader(device(peak_time_s=.4+(.8-.4)/2, reduced_N=11, full_N=-10,
                                          difference_N=21, same_time_review="true",
                                          load_mode_check="review", mode_check="Review")))
        run = receipt([BOTH])
        with self.assertRaisesRegex(ValueError, "damper comparison mismatch"):
            loads(run, rows)
        run["resolved"]["damperModeCheck"] = "review"
        self.assertTrue(loads(run, rows)["review_required"])
        with self.assertRaisesRegex(ValueError, "damper comparison mismatch"):
            loads(run, silent())
        rows[-1]["load_mode_check"] = "withinThreshold"
        with self.assertRaisesRegex(ValueError, "aggregate check"):
            loads(run, rows)

    def test_invalid_mode_check_is_not_a_legacy_omission(self):
        for value in (None, False, 1, {}, [], "", "unknown", "notCompared", "noDampers"):
            run, rows = recordings()
            configure(run, [BOTH])["resolved"]["damperModeCheck"] = value
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "damper mode check"):
                check(run, rows)
        single = receipt([dict(BOTH, reducedModalMotion=None)], reduced=0)
        empty = recordings()[0]
        empty["resolved"].update(reducedModes=2, reducedPeakRatio=1)
        for run in (single, empty):
            run["resolved"]["damperModeCheck"] = "withinThreshold"
            with self.assertRaisesRegex(ValueError, "damper mode check"):
                check_request(run)

    def test_invalid_motion_rejected_even_without_device_csv(self):
        for motion in (None, [], {}, [None], [BOTH, BOTH], [dict(BOTH, extra=True)],
                       [dict(nodeId=7, modalMotion=True)], [dict(BOTH, nodeId=8)], [dict(BOTH, nodeId=7.)],
                       [dict(BOTH, modalMotion=1)], [dict(BOTH, modalMotion=None)],
                       [dict(BOTH, reducedModalMotion=0)], [dict(BOTH, reducedModalMotion="true")],
                       [dict(BOTH, reducedModalMotion=None)], [dict(BOTH, modalMotion=False)]):
            with self.subTest(motion=motion):
                with self.assertRaises(ValueError):
                    compare(GRID, OBSERVED, TERMS, json.dumps(receipt(motion)))
                run, rows = recordings()
                with self.assertRaises(ValueError):
                    check(configure(run, motion), rows)
        run = receipt([BOTH])
        for count in (1, 3, True, 2.):
            run["load_rows"]["dampers"] = count
            with self.assertRaises(ValueError):
                check_request(run)
        run = receipt([BOTH])
        del run["resolved"]["reducedModes"], run["resolved"]["reducedPeakRatio"]
        del run["resolved"]["reactingSupports"], run["resolved"]["supportModeCheck"]
        with self.assertRaises(ValueError):
            check_request(run)

    def test_unprojected_response_must_be_exactly_zero_on_its_basis(self):
        for basis, item in (("full", NEITHER), ("reduced", FULL)):
            for field in ("peak_force_on_pipe_N", "dissipated_energy_J", basis+"_N", "difference_N"):
                if basis == "reduced" and field == "difference_N":
                    continue
                rows = silent()
                for row in rows:
                    if row["basis"] == basis or field in ("full_N", "reduced_N", "difference_N"):
                        row[field] = "1e-15"
                with self.subTest(field=field, basis=basis), self.assertRaisesRegex(ValueError, "without modal motion"):
                    loads(receipt([item]), rows)
        rows = silent()
        rows[1]["dissipated_energy_J"] = "1e-9999"
        with self.assertRaisesRegex(ValueError, "without modal motion"):
            loads(receipt([FULL]), rows)

    def test_full_basis_can_respond_when_reduced_axis_is_missing(self):
        rows = silent()
        for row in rows:
            row.update(full_N="-.0004", difference_N=".0004")
        rows[0].update(peak_force_on_pipe_N="-.0004", dissipated_energy_J="0.000001")
        report = loads(receipt([FULL]), rows)
        self.assertEqual(report["comparisons"]["dampers"], "withinThreshold")
        self.assertTrue(report["review_required"])

    def test_device_order_not_node_or_csv_row_order_selects_the_axis(self):
        run = receipt([NEITHER, BOTH])
        run["settings"]["stress"]["dampers"].append(dict(DEVICE, axis=[1, 0, 0]))
        run["load_rows"]["dampers"] = 4
        active = device(device=2, axis_x=1, axis_z=0, peak_time_s=.4+(.8-.4)/2)
        rows = list(csv.DictReader(active)) + silent()
        for row in rows:
            row["export_rows"] = 4
        self.assertEqual(loads(run, rows)["damper_motion_check"], "unprojected")
        run["resolved"]["damperMotion"].reverse()
        with self.assertRaisesRegex(ValueError, "without modal motion"):
            loads(run, rows)


if __name__ == "__main__":
    unittest.main()

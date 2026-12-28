"""Keep the full reaction comparison independent of the selected history probes."""
import io
import json
import unittest

from check_loads import check_request, inspect
from test_check_loads import sample
from test_check_support_history import check
from test_expected_run import record, sample_digest
from test_modal_mass import field, MASS
from test_run_settings import request, recordings


class SupportVerdictTest(unittest.TestCase):
    def test_signed_difference_cannot_be_cleared_by_rewriting_only_the_csv(self):
        # The reduced and full peaks are unchanged. Reversing one vector
        # changes the simultaneous difference from 39 to 1 (threshold tie).
        def changed():
            return sample(reduced_x=-19, difference_norm=39, vector_review="true", load_mode_check="review")

        meta = request([])
        meta["resolved"]["supportModeCheck"] = "review"
        meta["support_differences_sha256"] = sample_digest(reversed_reduced=True)
        result = inspect([changed()], expected_run=record(**meta))
        self.assertTrue(result["review_required"])
        self.assertEqual(result["support_mode_check"], "review")
        self.assertEqual(result["reacting_supports"], 1)
        with self.assertRaisesRegex(ValueError, "support comparison mismatch"):
            inspect([sample()], expected_run=record(**meta))
        with self.assertRaisesRegex(ValueError, "support comparison mismatch"):
            inspect([changed()], expected_run=record(**request([])))

    def test_signed_values_and_valid_midpoints_are_bound_even_if_the_check_is_unchanged(self):
        def read(**changes):
            return inspect([sample(**changes)], expected_run=record(**request([])))

        exact = read(full_z="-0", reduced_y="0e1", reduced_x="1.9e1")
        self.assertFalse(exact["review_required"])
        self.assertEqual(exact["support_differences_check"], "matched")
        for change in (dict(reduced_x=-19, full_x=-20), dict(time_s=(.4+.8)/2),
                       dict(full_x=0, full_y=20, reduced_x=0, reduced_y=19),
                       dict(node_id=6), dict(full_peak_norm=21, reduced_peak_norm=20)):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "differences digest mismatch"):
                read(**change)

    def test_missing_digest_requires_review_and_malformed_is_invalid(self):
        run = json.load(record(**request([])))
        del run["support_differences_sha256"]
        for saved in (None, io.StringIO(json.dumps(run))):
            result = inspect([sample()], expected_run=saved)
            self.assertTrue(result["review_required"])
            self.assertEqual(result["support_differences_check"], "unknown")
        for bad in (False, None, "0"*63, "A"*64):
            with self.assertRaisesRegex(ValueError, "invalid support differences digest"):
                check_request(dict(run, support_differences_sha256=bad))

    def test_probe_agreement_cannot_clear_a_reaction_review(self):
        for verdict in ("review", "withinThreshold"):
            result = field(modalMass=MASS, supportModeCheck=verdict)
            self.assertEqual(result["support_mode_check"], verdict)
            self.assertIs(result["review_required"], verdict == "review")

    def test_count_basis_and_receipts_must_agree(self):
        run, rows = recordings()
        self.assertFalse(check(run, rows)["review_required"])
        for changes in (dict(reactingSupports=True), dict(reactingSupports=0), dict(reactingSupports=2),
                        dict(reactingSupports=None), dict(supportModeCheck="unknown"),
                        dict(supportModeCheck="noSupports"), dict(supportModeCheck="notCompared"),
                        dict(supportModeCheck="review"), dict(supportModeCheck=None)):
            run, rows = recordings()
            run["resolved"].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                check(run, rows)
        for key in ("reactingSupports", "supportModeCheck", "reducedModes"):
            run, rows = recordings()
            del run["resolved"][key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                check(run, rows)

    def test_without_reduced_basis_reactions_have_no_comparison_rows(self):
        run = json.load(record(**request([])))
        run["resolved"].update(reducedModes=0, reducedPeakRatio=None, supportModeCheck="notCompared")
        run.update(stress_verified=False, stress_issues="modeNotCompared")
        with self.assertRaisesRegex(ValueError, "reacting support count"):
            check_request(run)
        run["load_rows"]["supports"] = 0
        del run["support_differences_sha256"]
        check_request(run)
        run["resolved"]["supportModeCheck"] = "noSupports"
        with self.assertRaisesRegex(ValueError, "support comparison"):
            check_request(run)
        run["resolved"]["reactingSupports"] = 0
        check_request(run)

    def test_legacy_record_remains_readable_and_requires_review(self):
        for recorded in (True, False):
            run, rows = recordings() if recorded else (json.load(record(**request([]))), [])
            del run["resolved"]["supportModeCheck"], run["resolved"]["reactingSupports"]
            result = check(run, rows) if recorded else inspect([sample()], expected_run=record(**run))
            self.assertEqual(result["support_mode_check"], "unknown")
            self.assertIsNone(result["reacting_supports"])
            self.assertTrue(result["review_required"])

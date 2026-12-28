"""A clear mass check and verified stresses do not clear missing modal diagnostics."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from check_loads import inspect
from compare_measurements import compare
from test_check_loads import device, export, sample, timeline
from test_check_support_history import check
from test_expected_run import record
from test_modal_mass import GRID, LEGACY_GRID, MASS, OBSERVED, TERMS, field, history, loads
from test_run_settings import CLEAR, annotated_grid, diagnostic_fields, recordings, request


WARNING = dict(code="eig_1", severity="warning")
ERROR = dict(WARNING, severity="error")


def paired(value):
    meta = request([])
    meta["resolved"]["modalDiagnostics"] = value
    yield inspect([sample(**diagnostic_fields(value))], expected_run=record(**meta))
    run, rows = recordings()
    run["resolved"]["modalDiagnostics"] = value
    yield check(run, [dict(row, **diagnostic_fields(value)) for row in rows])
    grid = annotated_grid(io.StringIO(GRID), value)
    yield compare(grid.getvalue(), OBSERVED, TERMS, record(**meta).getvalue())[0]


class ModalDiagnosticsTest(unittest.TestCase):
    def test_shared_evidence_is_independent_of_other_review_flags(self):
        for value, review in ((CLEAR, False), (dict(CLEAR, finiteSpectrumReported=True), False),
                              (dict(CLEAR, solver=[WARNING]), False), (dict(CLEAR, nullModeCount=1), True),
                              (dict(CLEAR, nullModeCount=2**53-1), True),
                              (dict(CLEAR, solver=[WARNING, ERROR]), True), (None, True)):
            for result in paired(value):
                with self.subTest(diagnostics=value):
                    self.assertEqual(result["modal_diagnostics"], value)
                    self.assertEqual(result["modal_diagnostics_source"], "runAndCsv" if value else "unknown")
                    self.assertIs(result["modal_diagnostics_review_required"], review)
                    self.assertIs(result["review_required"], review)
                    self.assertTrue(result["stress_verified"])
        result = history(modalMass=dict(MASS, z=0), modalDiagnostics=CLEAR)
        self.assertFalse(result["modal_diagnostics_review_required"])
        self.assertTrue(result["review_required"])
        self.assertFalse(result["transfer_authorized"])

    def test_missing_block_old_run_and_no_record_are_unknown(self):
        meta = request([])
        del meta["modal_diagnostics_columns"], meta["resolved"]["modalDiagnostics"]
        for result in (inspect([sample()], expected_run=record(**meta)), check(),
                       inspect([sample()]), compare(LEGACY_GRID, OBSERVED, TERMS)[0]):
            self.assertIsNone(result["modal_diagnostics"])
            self.assertTrue(result["modal_diagnostics_review_required"])
            self.assertTrue(result["review_required"])

    def test_run_alone_cannot_clear_or_reorder_modal_evidence(self):
        for original, edited in [(dict(CLEAR, nullModeCount=2), CLEAR), (dict(CLEAR, solver=[ERROR]), CLEAR),
                                 (dict(CLEAR, finiteSpectrumReported=True), CLEAR), (CLEAR, None), (None, CLEAR),
                                 (dict(CLEAR, solver=[WARNING, ERROR]), dict(CLEAR, solver=[ERROR, WARNING]))]:
            meta = request([])
            meta["resolved"]["modalDiagnostics"] = edited
            with self.assertRaisesRegex(ValueError, "modal diagnostics differ"):
                inspect([sample(**diagnostic_fields(original))], expected_run=record(**meta))
            with self.assertRaisesRegex(ValueError, "modal diagnostics differ"):
                grid = annotated_grid(io.StringIO(GRID), original)
                compare(grid.getvalue(), OBSERVED, TERMS, record(**meta).getvalue())
            run, rows = recordings()
            run["resolved"]["modalDiagnostics"] = edited
            with self.assertRaisesRegex(ValueError, "modal diagnostics differ"):
                check(run, [dict(row, **diagnostic_fields(original)) for row in rows])

    def test_legacy_run_with_clean_diagnostics_still_needs_review(self):
        meta = request([])
        run, rows = recordings()
        del meta["modal_diagnostics_columns"], run["modal_diagnostics_columns"]
        # The previous export carried modal mass, but no solver diagnostics.
        run["modal_mass_columns"] = True
        for row in rows:
            for key in diagnostic_fields():
                del row[key]
            row.update({"modal_mass_" + key: value for key, value in MASS.items()})
        for result in (inspect([sample()], expected_run=record(**meta)), check(run, rows),
                       compare(LEGACY_GRID, OBSERVED, TERMS, record(**meta).getvalue())[0]):
            self.assertEqual(result["modal_diagnostics"], CLEAR)
            self.assertEqual(result["modal_diagnostics_source"], "legacyRun")
            self.assertTrue(result["review_required"])
            self.assertTrue(result["modal_diagnostics_review_required"])
            self.assertFalse(result.get("transfer_authorized", False))

    def test_csv_without_run_is_checked_but_cannot_clear_review(self):
        for value in (CLEAR, None, dict(CLEAR, solver=[WARNING, ERROR]), dict(CLEAR, nullModeCount=1)):
            fields = diagnostic_fields(value)
            grid = annotated_grid(io.StringIO(GRID), value)
            for result in (inspect([sample(**fields), device(**fields)], annotated_grid(timeline(), value)),
                           compare(grid.getvalue(), OBSERVED, TERMS)[0]):
                self.assertEqual(result["modal_diagnostics"], value)
                self.assertEqual(result["modal_diagnostics_source"], "csvOnly" if value else "unknown")
                self.assertTrue(result["review_required"])
                self.assertTrue(result["modal_diagnostics_review_required"])
        for other in (device(), device(**diagnostic_fields(None)),
                      device(**diagnostic_fields(dict(CLEAR, nullModeCount=1)))):
            with self.assertRaisesRegex(ValueError, "modal diagnostics"):
                inspect([sample(**diagnostic_fields()), other])
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            inspect([sample(**diagnostic_fields())], annotated_grid(timeline(), None))

    def test_strict_cells_and_complete_suffix_even_for_an_empty_solver_list(self):
        text = sample(**diagnostic_fields()).getvalue()
        self.assertTrue(text.endswith(",0,false,\r\n"))
        with self.assertRaisesRegex(ValueError, "ragged"):
            inspect([io.StringIO(text[:-3] + "\r\n")])
        for cell, bad in (("modal_null_mode_count", ("", " 0", "00", "-0", 2**53, "0.0")),
                          ("modal_finite_spectrum_reported", ("", "False", "1", "true ")),
                          ("modal_solver_diagnostics", ("bad", "x:warning|", "x:error|x:error", "x:fatal",
                                                        "_x:warning", "X:error ", "x:error:y"))):
            for value in bad:
                with self.subTest(cell=cell, value=value), self.assertRaisesRegex(ValueError, "modal"):
                    inspect([sample(**{**diagnostic_fields(), cell: value})])
        with self.assertRaisesRegex(ValueError, "incomplete modal"):
            inspect([sample(modal_null_mode_count=0)])
        with self.assertRaisesRegex(ValueError, "column order"):
            inspect([sample(**dict(reversed(list(diagnostic_fields().items()))))])
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            inspect([io.StringIO(text[:-len("0,false,\r\n")] + "1,false,\r\n")])

    def test_marker_and_support_sample_must_match_the_history(self):
        for marker in (False, None, 1, "true"):
            with self.assertRaisesRegex(ValueError, "modal diagnostics"):
                inspect([sample(**diagnostic_fields())],
                        expected_run=record(**dict(request([]), modal_diagnostics_columns=marker)))
        meta = request([])
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            inspect([sample()], expected_run=record(**meta))
        del meta["resolved"]["modalDiagnostics"]
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            inspect([sample(**diagnostic_fields(None))], expected_run=record(**meta))
        del meta["modal_diagnostics_columns"]
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            inspect([sample(**diagnostic_fields(None))], expected_run=record(**meta))
        run, rows = recordings()
        current = dict(rows[-1], export_rows=1)
        self.assertTrue(check(run, rows, sample=export(current))["sample_matched"])
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            check(run, rows, sample=export(dict(current, modal_null_mode_count=1)))
        rows[-1]["modal_finite_spectrum_reported"] = "true"
        with self.assertRaisesRegex(ValueError, "modal diagnostics"):
            check(run, rows)

    def test_malformed_block_or_solver_entries_invalidate_the_record(self):
        invalid = [False, [], {}, dict(CLEAR, extra=True), dict(CLEAR, solver=None), dict(CLEAR, solver={}),
                   dict(CLEAR, finiteSpectrumReported=1), dict(CLEAR, finiteSpectrumReported=None),
                   dict(CLEAR, solver=[ERROR, WARNING, ERROR])]
        invalid.extend({k: v for k, v in CLEAR.items() if k != key} for key in CLEAR)
        invalid.extend(dict(CLEAR, nullModeCount=n) for n in (-1, 2**53, 1.0, True, "0", None))
        bad_rows = [None, [], {}, dict(code="a"), dict(severity="error"), dict(WARNING, extra=0),
                    dict(WARNING, severity="info"), dict(WARNING, severity=False)]
        bad_rows.extend(dict(WARNING, code=code) for code in (None, 1, "", "_A", "9a", "a-b", "a\n", "é"))
        invalid.extend(dict(CLEAR, solver=[ERROR, row]) for row in bad_rows)
        for value in invalid:
            for reader in (loads, history, field):
                with self.subTest(reader=reader.__name__, diagnostics=value), self.assertRaises(ValueError):
                    reader(modalMass=MASS, modalDiagnostics=value)

    def test_load_cli_distinguishes_clean_review_and_invalid(self):
        with tempfile.TemporaryDirectory() as folder:
            csv, run = Path(folder, "loads.csv"), Path(folder, "run.json")
            command = [sys.executable, "-B", str(Path(__file__).with_name("check_loads.py")), str(csv)]
            for value, expected in ((CLEAR, 0), (dict(CLEAR, solver=[WARNING]), 0),
                                    (dict(CLEAR, nullModeCount=1), 1), (dict(CLEAR, solver=[ERROR]), 1),
                                    (None, 1), (dict(CLEAR, solver=[WARNING, WARNING]), 2)):
                csv.write_text(sample(**diagnostic_fields(value)).getvalue(), encoding="utf-8")
                meta = request([])
                meta["resolved"]["modalDiagnostics"] = value
                run.write_text(record(**meta).getvalue(), encoding="utf-8")
                result = subprocess.run(command + ["--expect-run", str(run)], capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                if expected != 2:
                    self.assertEqual(json.loads(result.stdout)["modal_diagnostics"], value)
            meta = request([])
            run.write_text(record(**meta).getvalue(), encoding="utf-8")
            csv.write_text(sample(**diagnostic_fields(dict(CLEAR, solver=[ERROR]))).getvalue(), encoding="utf-8")
            result = subprocess.run(command + ["--expect-run", str(run)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2, result.stderr)
            del meta["modal_diagnostics_columns"]
            run.write_text(record(**meta).getvalue(), encoding="utf-8")
            csv.write_text(sample().getvalue(), encoding="utf-8")
            result = subprocess.run(command + ["--expect-run", str(run)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1, result.stderr)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertTrue(json.loads(result.stdout)["modal_diagnostics_review_required"])


if __name__ == "__main__":
    unittest.main()

"""A clear mass check and verified stresses do not clear missing modal diagnostics."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from check_loads import inspect
from compare_measurements import compare
from test_check_loads import sample
from test_check_support_history import check
from test_expected_run import record
from test_modal_mass import GRID, MASS, OBSERVED, TERMS, field, history, loads
from test_run_settings import request


CLEAR = dict(nullModeCount=0, finiteSpectrumReported=False, solver=[])
WARNING = dict(code="eig_1", severity="warning")
ERROR = dict(WARNING, severity="error")


class ModalDiagnosticsTest(unittest.TestCase):
    def test_shared_evidence_is_independent_of_other_review_flags(self):
        for value, review in ((CLEAR, False), (dict(CLEAR, finiteSpectrumReported=True), False),
                              (dict(CLEAR, solver=[WARNING]), False), (dict(CLEAR, nullModeCount=1), True),
                              (dict(CLEAR, nullModeCount=2**53-1), True),
                              (dict(CLEAR, solver=[WARNING, ERROR]), True), (None, True)):
            for reader in (loads, history, field):
                with self.subTest(reader=reader.__name__, diagnostics=value):
                    result = reader(modalMass=MASS, modalDiagnostics=value)
                    self.assertEqual(result["modal_diagnostics"], value)
                    self.assertIs(result["modal_diagnostics_review_required"], review)
                    self.assertIs(result["review_required"], review)
                    self.assertTrue(result["stress_verified"])
        result = history(modalMass=dict(MASS, z=0), modalDiagnostics=CLEAR)
        self.assertFalse(result["modal_diagnostics_review_required"])
        self.assertTrue(result["review_required"])
        self.assertFalse(result["transfer_authorized"])

    def test_missing_block_old_run_and_no_record_are_unknown(self):
        meta = request([])
        del meta["resolved"]["modalDiagnostics"]
        for result in (inspect([sample()], expected_run=record(**meta)), check(),
                       inspect([sample()]), compare(GRID, OBSERVED, TERMS)[0]):
            self.assertIsNone(result["modal_diagnostics"])
            self.assertTrue(result["modal_diagnostics_review_required"])
            self.assertTrue(result["review_required"])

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
            csv.write_text(sample().getvalue(), encoding="utf-8")
            command = [sys.executable, "-B", str(Path(__file__).with_name("check_loads.py")), str(csv)]
            for value, expected in ((CLEAR, 0), (dict(CLEAR, solver=[WARNING]), 0),
                                    (dict(CLEAR, nullModeCount=1), 1), (dict(CLEAR, solver=[ERROR]), 1),
                                    (None, 1), (dict(CLEAR, solver=[WARNING, WARNING]), 2)):
                meta = request([])
                meta["resolved"]["modalDiagnostics"] = value
                run.write_text(record(**meta).getvalue(), encoding="utf-8")
                result = subprocess.run(command + ["--expect-run", str(run)], capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                if expected != 2:
                    self.assertEqual(json.loads(result.stdout)["modal_diagnostics"], value)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertTrue(json.loads(result.stdout)["modal_diagnostics_review_required"])


if __name__ == "__main__":
    unittest.main()

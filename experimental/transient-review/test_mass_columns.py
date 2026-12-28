"""Independent run JSON vs repeated modal participation in the downloaded tables."""
import csv
import io
import json
import unittest

from check_loads import inspect
from compare_measurements import compare
from test_check_loads import export
from test_check_support_history import check
from test_modal_mass import MASS, GRID, OBSERVED, TERMS, load_run
from test_run_settings import device, recordings, sample, timeline


def columns(mass=MASS):
    return {"modal_mass_" + key: "" if mass is None else mass[key] for key in ("x", "y", "z", "target")}


def annotated(stream, mass=MASS, **last):
    rows = [dict(r, **columns(mass)) for r in csv.DictReader(stream)]
    rows[-1].update(last)
    return export(*ordered(rows))


def ordered(rows):
    # The current export appends diagnostics after mass.
    for row in rows:
        for key in ("modal_null_mode_count", "modal_finite_spectrum_reported", "modal_solver_diagnostics"):
            row[key] = row.pop(key)
    return rows


def receipt(mass=MASS, marker=True):
    return io.StringIO(json.dumps(dict(json.load(load_run(modalMass=mass)), modal_mass_columns=marker)))


class MassColumnTest(unittest.TestCase):
    def test_each_row_of_load_and_field_exports_against_saved_run(self):
        def field(mass, retained, **changes):
            grid = annotated(io.StringIO(GRID), mass, **changes)
            return compare(grid.getvalue(), OBSERVED, TERMS, receipt(retained).getvalue())[0]

        def load(mass, retained, **changes):
            return inspect([annotated(sample(), mass, **changes)], expected_run=receipt(retained))

        for reader in (load, field):
            for mass, axes in ((MASS, []), (dict(MASS, z=0, x=.8999999999999999), ["X", "Z"])):
                report = reader(mass, mass, modal_mass_target="9e-1")
                self.assertEqual(report["modal_mass_source"], "runAndCsv")
                self.assertEqual(report["low_mass_axes"], axes)
                self.assertEqual(report["review_required"], bool(axes))
            self.assertTrue(reader(None, None)["review_required"])
            for different in (None, dict(MASS, x=.8999999999999999), dict(MASS, x=.5)):
                with self.assertRaisesRegex(ValueError, "modal mass"):
                    reader(MASS, different)
                with self.assertRaisesRegex(ValueError, "modal mass"):
                    reader(different, MASS)
            for cell in ("", " ", "NaN", "1e400", "1e-400", ".8", "-0.1", "0.9000000000000001"):
                with self.subTest(reader=reader.__name__, cell=cell), self.assertRaisesRegex(ValueError, "modal mass"):
                    reader(MASS, MASS, modal_mass_x=cell)
            with self.assertRaisesRegex(ValueError, "modal mass"):
                reader(dict(MASS, y=0), dict(MASS, y=0), modal_mass_y="1e-400")
            with self.assertRaisesRegex(ValueError, "modal mass"):
                reader(dict(MASS, target=.8), dict(MASS, target=.8))

    def test_sample_and_complete_history_have_the_same_evidence(self):
        run, rows = recordings()
        run["modal_mass_columns"] = True
        for row in rows:
            row.update(columns())
        ordered(rows)
        current = dict(rows[-1], export_rows=1)
        result = check(run, rows, sample=export(current))
        self.assertTrue(result["sample_matched"])
        self.assertEqual(result["modal_mass_source"], "runAndCsv")
        with self.assertRaisesRegex(ValueError, "modal mass"):
            check(run, rows, sample=export(dict(current, modal_mass_x=.5)))
        rows[-1]["modal_mass_y"] = .5
        with self.assertRaisesRegex(ValueError, "modal mass"):
            check(run, rows)
        run["resolved"]["modalMass"]["y"] = .5
        with self.assertRaisesRegex(ValueError, "modal mass"):
            check(run, rows)

    def test_families_and_timeline_without_record_must_agree_and_still_need_review(self):
        for mass in (None, MASS, dict(MASS, x=.1)):
            result = inspect([annotated(sample(), mass), annotated(device(), mass)], annotated(timeline(), mass))
            self.assertEqual(result["modal_mass"], mass)
            self.assertEqual(result["modal_mass_source"], "csvOnly" if mass else "unknown")
            self.assertTrue(result["review_required"])
        for other in (annotated(device(), None), annotated(device(), dict(MASS, z=0)), device()):
            with self.assertRaisesRegex(ValueError, "modal mass"):
                inspect([annotated(sample()), other])
        with self.assertRaisesRegex(ValueError, "modal mass"):
            inspect([annotated(sample())], annotated(timeline(), modal_mass_y=.6))

    def test_schema_and_legacy_pairing(self):
        result = inspect([sample()], expected_run=load_run(modalMass=MASS))
        self.assertEqual(result["modal_mass_source"], "legacyRun")
        for rows, run in ((sample(), receipt()), (annotated(sample()), load_run(modalMass=MASS)),
                          (sample(modal_mass_x=0, modal_mass_y=0, modal_mass_z=0), None)):
            with self.assertRaisesRegex(ValueError, "modal mass"):
                inspect([rows], expected_run=run)
        for marker in (False, 1, None, "true"):
            with self.assertRaisesRegex(ValueError, "modal mass"):
                inspect([annotated(sample())], expected_run=receipt(marker=marker))

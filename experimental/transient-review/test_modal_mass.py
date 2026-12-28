"""Modal participation is a separate check from the two-basis comparisons."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from check_loads import inspect
from check_support_history import main as history_main
from compare_measurements import compare, main as field_main
from test_check_loads import TRACE, export, timeline as legacy_timeline
from test_check_support_history import check
from test_compare_measurements import contract, measurement
from test_expected_run import record
from test_run_settings import recordings, request, sample, timeline


MASS = dict(x=.9, y=.95, z=1, target=.9)
LEGACY_GRID = legacy_timeline().getvalue().replace(",0.6,", ",0.8,")
GRID = timeline().getvalue().replace(",0.6,", ",0.8,")
OBSERVED = measurement([(0, .1), (.8, -.2)])
TERMS = contract(run_id=TRACE["run_id"], network_sha256=TRACE["network_sha256"], probe_node_id=7, samples=2)


def load_run(**mass):
    meta = request([])
    meta["resolved"].pop("modalMass")
    meta["resolved"].update(mass)
    return record(**meta)


def loads(**mass):
    return inspect([sample()], expected_run=load_run(**mass))


def history(**mass):
    run, rows = recordings()
    run["resolved"].pop("modalMass")
    run["resolved"].update(mass)
    return check(run, rows)


def field(**mass):
    return compare(GRID, OBSERVED, TERMS, load_run(**mass).getvalue())[0]


class ModalMassTest(unittest.TestCase):
    def test_separate_unrounded_check_even_with_verified_stress(self):
        for reader in (loads, history, field):
            for mass, axes in ((MASS, []), (dict(MASS, x=.8999999999999999, z=0), ["X", "Z"]),
                               (dict(MASS, y=.8), ["Y"])):
                with self.subTest(reader=reader.__name__, mass=mass):
                    report = reader(modalMass=mass)
                    self.assertTrue(report["stress_verified"])
                    self.assertEqual(report["modal_mass"], mass)
                    self.assertEqual(report["low_mass_axes"], axes)
                    self.assertEqual(report["modal_mass_check"], "belowTarget" if axes else "meetsTarget")
                    self.assertIs(report["review_required"], bool(axes))
                    if reader is history:
                        self.assertEqual(report["load_mode_check"], "withinThreshold")
                        self.assertFalse(report["transfer_authorized"])
                    if reader is field:
                        self.assertTrue(report["expected_run_matched"])
                        self.assertFalse(report["industrial_validation"])

    def test_missing_or_null_is_not_zero_and_never_clears_review(self):
        for reader in (loads, history, field):
            for kwargs in ({}, {"modalMass": None}):
                with self.subTest(reader=reader.__name__, kwargs=kwargs):
                    report = reader(**kwargs)
                    self.assertIsNone(report["modal_mass"])
                    self.assertEqual(report["modal_mass_check"], "unknown")
                    self.assertTrue(report["review_required"])
        # Older records without settings remain readable on the new CLI path.
        result, points = compare(LEGACY_GRID, OBSERVED, TERMS, record().getvalue())
        self.assertEqual(points, compare(GRID, OBSERVED, TERMS)[1])
        self.assertTrue(result["review_required"])

    def test_malformed_evidence_is_an_error_in_all_three_readers(self):
        for mass in [False, [], {}, dict(x=.9, y=1, target=.9), dict(MASS, extra=.9),
                     dict(MASS, x=None), dict(MASS, y="0.9"), dict(MASS, z=True),
                     dict(MASS, x=-1e-14), dict(MASS, y=1.0000000000000002),
                     dict(MASS, z=float("nan")), dict(MASS, x=float("inf")),
                     dict(MASS, target=.8), dict(MASS, target=.91), dict(MASS, target=True)]:
            for reader in (loads, history, field):
                with self.subTest(reader=reader.__name__, mass=mass), self.assertRaisesRegex(ValueError, "modal mass"):
                    reader(modalMass=mass)

    def test_mass_never_cancels_another_review_flag(self):
        run, rows = recordings()
        run["hydraulics"]["warnings"] = 1
        self.assertTrue(check(run, rows)["review_required"])
        run = json.load(load_run(modalMass=MASS))
        run["hydraulics"]["warnings"] = 1
        self.assertTrue(inspect([sample()], expected_run=io.StringIO(json.dumps(run)))["review_required"])
        partial = GRID.replace(",false,,", ",true,0,")
        self.assertTrue(compare(partial, OBSERVED, TERMS, load_run(modalMass=MASS).getvalue())[0]["review_required"])

    def test_verified_mass_does_not_override_stress_or_load_sensitivity(self):
        run, rows = recordings()
        run["support_histories"][0]["load_mode_check"] = "review"
        run["resolved"]["supportModeCheck"] = "review"
        self.assertTrue(check(run, [dict(row, load_mode_check="review") for row in rows])["review_required"])
        for changes in (dict(network_peak_stress_ratio=1.1), dict(stress_verified=False, stress_issues="coarseTimeStep")):
            run, rows = recordings()
            run.update(changes)
            csv_flags = {} if run["stress_verified"] else dict(stress_verified="false", stress_issues="coarseTimeStep")
            self.assertTrue(check(run, [dict(row, **csv_flags) for row in rows])["review_required"])
            data = sample(**(csv_flags or changes))
            self.assertTrue(inspect([data], expected_run=record(**request([]), **changes))["review_required"])
        grid = GRID.replace(",true,,", ",false,coarseTimeStep,")
        run = record(**request([]), stress_verified=False, stress_issues="coarseTimeStep")
        self.assertTrue(compare(grid, OBSERVED, TERMS, run.getvalue())[0]["review_required"])

    def stress_readers(self):
        def history(issues, nodes):
            run, rows = recordings()
            run.update(stress_verified=not issues, stress_issues=issues)
            run["resolved"].update(nodes)
            return check(run, [dict(r, stress_verified=str(not issues).lower(), stress_issues=issues) for r in rows])

        def loads(issues, nodes):
            meta = request([])
            meta["resolved"].update(nodes)
            saved = record(**meta, stress_verified=not issues, stress_issues=issues)
            return inspect([sample(stress_verified=str(not issues).lower(), stress_issues=issues)], expected_run=saved)

        def field(issues, nodes):
            meta = request([])
            meta["resolved"].update(nodes)
            saved = record(**meta, stress_verified=not issues, stress_issues=issues)
            grid = GRID.replace(",true,,", ",false," + issues + ",") if issues else GRID
            return compare(grid, OBSERVED, TERMS, saved.getvalue())[0]

        return history, loads, field

    def test_mesh_refinement_limits_and_legacy_codes(self):
        clear = dict(limitedEdgeIds=[], targetHz=10_000, highestHz=10_000)
        edges = dict(clear, limitedEdgeIds=[0, 17, 700, 2**53-1], highestHz=9.5)
        high = dict(clear, highestHz=10_000.000000000002)
        for reader in self.stress_readers():
            for issues, mesh in (("", clear), ("spanMeshLimit", edges), ("spanMeshLimit", high),
                                 ("spanMeshLimit|coarseTimeStep", dict(high, limitedEdgeIds=[1]))):
                result = reader(issues, dict(meshRefinement=mesh))
                self.assertEqual(result["mesh_refinement"], mesh)
                self.assertIs(result["review_required"], bool(issues))
                legacy = reader(issues, {})
                self.assertNotIn("mesh_refinement", legacy)
                self.assertIs(legacy["review_required"], bool(issues))
            for issues, mesh in (("spanMeshLimit", clear), ("", edges), ("coarseTimeStep", high)):
                with self.assertRaisesRegex(ValueError, "inconsistent mesh refinement"):
                    reader(issues, dict(meshRefinement=mesh))

    def test_incomplete_or_invalid_mesh_refinement(self):
        clear = dict(limitedEdgeIds=[], targetHz=10, highestHz=2)
        bad = [None, False, [], {}, dict(clear, extra=0), dict(clear, targetHz=10_000.000000000002)]
        bad.extend({k: v for k, v in clear.items() if k != key} for key in clear)
        bad.extend(dict(clear, limitedEdgeIds=ids) for ids in
                   (None, {}, [False], ["1"], [1.5], [-1], [2**53], [2, 2], [3, 2]))
        bad.extend(dict(clear, **{key: v}) for key in ("targetHz", "highestHz")
                   for v in (None, False, "1", 0, -1, float("nan"), float("inf")))
        for reader in self.stress_readers():
            for mesh in bad:
                with self.subTest(reader=reader.__name__, mesh=mesh), self.assertRaisesRegex(ValueError, "invalid mesh"):
                    reader("", dict(meshRefinement=mesh))

    def test_ignored_bends_and_junction_factors_remain_independent_of_mass_and_loads(self):
        # A corner need not be a recorded support, and one junction can have both issues.
        history, loads, field = self.stress_readers()
        for reader in (history, loads, field):
            clear = reader("", {})
            self.assertFalse(clear["review_required"])
            self.assertNotIn("ignored_bend_nodes", clear)
            for issues in ("ignoredBend", "unverifiedSif|ignoredBend"):
                nodes = dict(ignoredBendNodes=[0, 2, 3, 12])
                if "unverifiedSif" in issues:
                    nodes["unverifiedSifNodes"] = [3, 10]
                result = reader(issues, nodes)
                self.assertTrue(result["review_required"])
                self.assertEqual(result["modal_mass_check"], "meetsTarget")
                self.assertFalse(result["stress_verified"])
                self.assertEqual(result["stress_issues"], issues.split("|") if reader is field else issues)
                self.assertEqual(result["ignored_bend_nodes"], nodes["ignoredBendNodes"])
                self.assertEqual(result.get("unverified_sif_nodes"), nodes.get("unverifiedSifNodes"))
            for value in (None, [], {}, [False], ["2"], [1.5], [-1], [2**53], [2, 2], [3, 2]):
                with self.subTest(reader=reader.__name__, value=value), self.assertRaisesRegex(ValueError, "ignored bend"):
                    reader("ignoredBend", dict(ignoredBendNodes=value))
            for issues, nodes in (("ignoredBend", {}), ("", dict(ignoredBendNodes=[2])),
                                  ("ignoredBend|ignoredBend", dict(ignoredBendNodes=[2])),
                                  ("unverifiedSif|ignoredBend", dict(unverifiedSifNodes=[3])),
                                  ("unverifiedSif|ignoredBend", dict(ignoredBendNodes=[2]))):
                with self.subTest(reader=reader.__name__, issues=issues, nodes=nodes), self.assertRaises(ValueError):
                    reader(issues, nodes)

    def test_ignored_bend_csv_cannot_supply_or_replace_the_recorded_nodes(self):
        csv = dict(stress_verified="false", stress_issues="ignoredBend")
        result = inspect([sample(**csv)])
        self.assertTrue(result["review_required"])
        self.assertNotIn("ignored_bend_nodes", result)
        run, rows = recordings()
        run.update(stress_verified=False, stress_issues="ignoredBend")
        run["resolved"]["ignoredBendNodes"] = [2]
        rows = [dict(r, **csv) for r in rows]
        rows[-1]["stress_issues"] = "unverifiedSif"
        with self.assertRaisesRegex(ValueError, "stress_issues"):
            check(run, rows)

    def test_field_receipt_must_belong_to_this_timeline(self):
        run = json.load(load_run(modalMass=MASS))
        for key, value in dict(run_id="b"*32, network_sha256="a"*64, condition_id="W2", event="valveClosure",
                               event_edge_id=8, stress_verified=1, stress_issues="modeSensitive",
                               network_peak_stress_ratio=1.01, timeline_samples=4, format="other").items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                compare(GRID, OBSERVED, TERMS, json.dumps({**run, key: value}))
        with self.assertRaisesRegex(ValueError, "timeline settings"):
            compare(timeline().getvalue(), OBSERVED, TERMS, json.dumps(run))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            compare(GRID, OBSERVED, TERMS, json.dumps(run).replace('"x": 0.9', '"x": 0.9, "x": 0.9'))
        run["settings"]["options"]["historyNodes"] = [5]
        with self.assertRaisesRegex(ValueError, "probe"):
            compare(GRID, OBSERVED, TERMS, json.dumps(run))

    def test_cli_status_and_evidence_digest(self):
        with tempfile.TemporaryDirectory() as folder:
            def invoke(main, **files):
                args = []
                for key, text in files.items():
                    path = Path(folder) / key
                    path.write_bytes(text.encode())
                    args.extend(["--" + key.replace("_", "-"), str(path)])
                if main is history_main:
                    args.extend(["--side", "onPipe", "--node", "5"])
                out = io.StringIO()
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                    status = main(args)
                return status, json.loads(out.getvalue() or "{}")

            for code, mass in ((0, MASS), (1, dict(MASS, y=.89)), (2, dict(MASS, z=False))):
                receipt = load_run(modalMass=mass).getvalue()
                status, summary = invoke(field_main, timeline=GRID, contract=TERMS,
                                         measurement=OBSERVED, expect_run=receipt)
                self.assertEqual(status, code)
                if code != 2:
                    self.assertEqual(summary["inputs"]["expect_run_sha256"], hashlib.sha256(receipt.encode()).hexdigest())
                run, rows = recordings()
                run["resolved"]["modalMass"] = mass
                status, summary = invoke(history_main, expect_run=json.dumps(run), history=export(*rows).getvalue())
                self.assertEqual(status, code)
                self.assertFalse(summary["transfer_authorized"])


if __name__ == "__main__":
    unittest.main()

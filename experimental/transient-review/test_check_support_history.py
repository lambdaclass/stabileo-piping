"""Synthetic irregular midpoints, simultaneous loads and a separately fixed digest."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import unittest
from unittest.mock import patch

from check_support_history import inspect, main
from test_check_loads import export

# SHA-256 of the two consecutive little-endian binary64 records in pipe sense.
DIGEST = "9e8b7b1803574df4b0434c41b122ae6133c9d3e340ba2b01c70f37646562305b"
TRACE = dict(run_id="a" * 32, network_sha256="b" * 64, condition_id="private, case",
             event="pumpTrip", event_edge_id=7)


def record(**changes):
    data = dict(TRACE, format="piping-load-review/v1", timeline_samples=3,
                stress_verified=True, stress_issues="", network_peak_stress_ratio=1,
                load_rows=dict(supports=2, dampers=0),
                hydraulics={"pass": True, "column_separation": False, "separation_time_s": None,
                            "warnings": 0, "violations": 0},
                support_histories=[dict(node_id=5, rows=2, full_modes=8, load_mode_check="withinThreshold",
                                        on_pipe_sha256=DIGEST)])
    return {**data, **changes}


def history(side="onPipe", **changes):
    def row(i, t, fx, fy, fz, mx, my, mz):
        sign = 1 if side == "onPipe" else -1
        data = dict(node_id=5, sample=i, time_s=t, fx_kn=sign*fx, fy_kn=sign*fy, fz_kn=sign*fz,
                    mx_knm=sign*mx, my_knm=sign*my, mz_knm=sign*mz, load_side=side, axes="plantXYZ",
                    scope="dynamicOnly", clock="midpoint", full_modes=8, history_rows=2, export_rows=2,
                    hydraulic_pass="true", column_separation="false", separation_time_s="",
                    stress_verified="true", stress_issues="", load_mode_check="withinThreshold",
                    review_only="true", **TRACE)
        return {**data, **changes}
    return [row(1, .1, 1, -2.5, -0.0, -4, 5, 6), row(2, .27, 0, -8, 9, 10, -11, -0.0)]


def check(run=None, rows=None, side="onPipe", node=5, sample=None):
    return inspect(io.StringIO(json.dumps(run or record())), export(*(rows or history())), side, node, sample)


class HistoryTest(unittest.TestCase):
    def test_both_sides_with_signed_zeros_and_single_row(self):
        for side in ("onPipe", "onStructure"):
            rows = history(side)
            result = check(rows=rows, side=side, sample=export(dict(rows[1], export_rows=1)))
            self.assertTrue(result["sample_matched"])
            self.assertTrue(result["review_required"])
            self.assertEqual(result["modal_mass_check"], "unknown")
            self.assertFalse(result["transfer_authorized"])
            self.assertEqual(result["history_rows"], 2)
            self.assertNotIn("private", json.dumps(result))

    def test_retained_identity_is_independent_of_export(self):
        for change in (dict(side="onStructure"), dict(node=4), dict(rows=history(load_side="onStructure"),
                        side="onStructure"), dict(rows=history(run_id="0" * 32)), dict(rows=history(event_edge_id=8)),
                        dict(rows=history(network_sha256="c" * 64)), dict(rows=history(condition_id="new"))):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check(**change)

    def test_midpoint_and_every_component_bound_even_at_one_bit(self):
        for key, value in dict(time_s=.2700000000000001, fx_kn=.01, fy_kn=8, fz_kn=-9, mx_knm=-10,
                               my_knm=11, mz_knm=1e-12).items():
            rows = history()
            rows[1][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "clock or load"):
                check(rows=rows)

    def test_rows_static_evidence_and_nonfinite_cells(self):
        for key, value in dict(axes="local", scope="total", clock="end", sample=1, node_id=6, full_modes=4,
                               export_rows=1, history_rows=3, review_only="false", stress_issues="modeSensitive",
                               stress_verified="false", load_mode_check="review", hydraulic_pass="false",
                               column_separation="true", separation_time_s=0, time_s=.1, fx_kn="NaN",
                               fy_kn="1e309", fz_kn="-inf", mx_knm="", mz_knm="1e-999").items():
            rows = history()
            rows[1][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                check(rows=rows)
        rows = history()
        for invalid in (rows[:1], rows[::-1], rows + rows[:1]):
            with self.assertRaises(ValueError):
                check(rows=invalid)
        csv = export(*rows).getvalue()
        for invalid in (csv.replace("fx_kn", "fx_N"), csv.replace("fx_kn", "fy_kn"), csv + "extra\n"):
            with self.assertRaises(ValueError):
                inspect(io.StringIO(json.dumps(record())), io.StringIO(invalid), "onPipe", 5)

    def test_sample_only_as_exact_subset(self):
        row = dict(history()[1], export_rows=1)
        for single in (export(row, row), export(history()[1]), export(dict(row, sample=1)),
                       export(dict(row, time_s="0.270")), export(dict(row, mx_knm=-10)),
                       export(dict(row, load_side="onStructure")), export(dict(row, run_id="c" * 32))):
            with self.assertRaises(ValueError):
                check(sample=single)

    def test_invalid_or_missing_retained_evidence(self):
        h = record()["support_histories"][0]
        for change in (dict(timeline_samples=4), dict(support_histories=[]), dict(support_histories=[h, h]),
                       dict(support_history_error=True), dict(stress_verified=1), dict(stress_verified=False),
                       dict(network_peak_stress_ratio=True), dict(event_edge_id=True)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check(record(**change))
        for key, value in dict(node_id=True, rows=1, full_modes=4, load_mode_check="unknown",
                               on_pipe_sha256="a" * 64).items():
            with self.assertRaises(ValueError):
                check(record(support_histories=[{**h, key: value}]))

    def test_review_flags_are_independent(self):
        for ratio in (1.01, None):
            self.assertTrue(check(record(network_peak_stress_ratio=ratio))["review_required"])
        for issue in ("coarseTimeStep", "unverified", "unknownIssue"):
            result = check(record(stress_verified=False, stress_issues=issue),
                           history(stress_verified="false", stress_issues=issue))
            self.assertTrue(result["review_required"])
        for mode in ("unknown", "review", "notCompared"):
            r = record()
            r["support_histories"][0]["load_mode_check"] = mode
            rows = history(load_mode_check=mode)
            if mode == "notCompared":
                r["load_rows"]["supports"] = 0
                with self.assertRaisesRegex(ValueError, "modal stress hold"):
                    check(r, rows)
                r.update(stress_verified=False, stress_issues="modeNotCompared")
                rows = history(load_mode_check=mode, stress_verified="false", stress_issues="modeNotCompared")
            self.assertTrue(check(r, rows)["review_required"])
        for flag in ({"warnings": 1}, {"violations": 1}, {"pass": False},
                     {"column_separation": True, "separation_time_s": 0}):
            r = record()
            r["hydraulics"].update(flag)
            rows = history(hydraulic_pass=str(r["hydraulics"]["pass"]).lower(),
                           column_separation=str(r["hydraulics"]["column_separation"]).lower(),
                           separation_time_s=flag.get("separation_time_s", ""))
            self.assertTrue(check(r, rows)["review_required"])

    def test_cli_is_redacted_on_all_exits(self):
        argv = ["--expect-run", "private.json", "--history", "private.csv", "--side", "onPipe", "--node", "5"]
        raw = json.dumps(record())
        for status, data, extra in ((1, raw, []), (1, json.dumps(record(network_peak_stress_ratio=2)), []),
                                    (2, raw.replace('"warnings": 0', '"warnings": 1, "warnings": 0'), []),
                                    (2, raw, ["--node", "5"]), (2, raw, ["--private"]), (2, "null", [])):
            output, errors = io.StringIO(), io.StringIO()
            with patch("builtins.open", side_effect=[io.StringIO(data), export(*history())]), \
                    redirect_stdout(output), redirect_stderr(errors):
                self.assertEqual(main(argv + extra), status)
            self.assertFalse(json.loads(output.getvalue())["transfer_authorized"])
            self.assertNotIn("private", output.getvalue() + errors.getvalue())


if __name__ == "__main__":
    unittest.main()

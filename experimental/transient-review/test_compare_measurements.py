"""Every history here is synthetic. None of it is evidence about a real line."""
import contextlib
import io
import json
import math
import os
import tempfile
import unittest

from compare_measurements import compare, main, overlay

RUN, REVISION = "ab" * 16, "cd" * 32
HEADER = ("time_s,probe_node_id,head_m,head_recorded,network_max_displacement_m,"
          "network_governing_ratio,stress_verified,stress_issues")
MOTION = ",probe_point,probe_ux_m,probe_uy_m,probe_uz_m,probe_displacement_m"
TRACE = ",run_id,network_sha256,condition_id,event,event_edge_id"
# Structural step 0.1 s. Heads are saved on every other step.
HEADS = {0: 250.0, 2: 262.5, 4: 241.0, 6: 255.5}
UX = [0.0, 0.001, -0.002, 0.003, 0.0005, -0.001, 0.002]


def timeline(motion=True, trace=True, issues="", edit=None):
    rows = [HEADER + (MOTION if motion else "") + (TRACE if trace else "")]
    for i, ux in enumerate(UX):
        row = [repr(i / 10), "13", repr(HEADS[i]) if i in HEADS else "", str(i in HEADS).lower(),
               "0.004", "0.5", str(not issues).lower(), issues]
        if motion:
            row += ["node", repr(ux), "0.0", "0.0", repr(abs(ux))]
        if trace:
            row += [RUN, REVISION, "W1", "valveClosure", "2"]
        rows.append(",".join(edit(i, row) if edit else row))
    return "\r\n".join(rows) + "\r\n"


def contract(**changes):
    data = {"format": "piping-field-history/v1", "run_id": RUN, "network_sha256": REVISION,
            "probe_node_id": 13, "probe_point": "node", "channel": "head_m", "unit": "m",
            "reference": "totalHeadModelDatum", "time_origin": "solveStart",
            "source": "synthetic", "samples": 4}
    data.update(changes)
    return json.dumps({k: v for k, v in data.items() if v is not None})


def measurement(pairs):
    return "time_s,value\n" + "".join(f"{t},{v}\n" for t, v in pairs)


HEAD = [("0.0", "250.5"), ("0.2", "261.5"), ("0.4", "243.0"), ("0.6", "255.5")]
MOTION_CONTRACT = dict(channel="probe_ux_m", reference="plantAxesFromSolveStart", samples=7)


class CompareTest(unittest.TestCase):
    def rejects(self, pattern, *args):
        with self.assertRaisesRegex((ValueError, KeyError), pattern):
            compare(*args)

    def test_signed_residual_rms_and_peaks(self):
        report, samples = compare(timeline(), measurement(HEAD), contract())
        residual = report["residual"]
        self.assertEqual(residual["definition"], "measured - predicted")
        self.assertEqual(residual["max"], {"value": 2.0, "time_s": 0.4})
        self.assertEqual(residual["min"], {"value": -1.0, "time_s": 0.2})
        self.assertEqual(residual["peak_abs"], {"value": 2.0, "time_s": 0.4})
        self.assertAlmostEqual(residual["mean"], 0.375)
        self.assertAlmostEqual(residual["rms"], math.sqrt((0.25 + 1 + 4) / 4))
        self.assertEqual(report["measured_peaks"]["max"], {"value": 261.5, "time_s": 0.2})
        self.assertEqual(report["predicted_peaks_matched"]["min"], {"value": 241.0, "time_s": 0.4})
        self.assertEqual(samples[1], [0.2, 261.5, 262.5])
        cover = report["coverage"]
        # Decimated heads: only the four recorded steps are comparable.
        self.assertEqual((cover["predicted_samples"], cover["matched_samples"], cover["fraction"]), (4, 4, 1.0))
        self.assertEqual((cover["uncovered_runs"], cover["largest_gap_s"]), (0, 0.0))
        self.assertEqual(report["timeline_samples"], 7)
        self.assertTrue(report["review_required"])
        self.assertEqual(report["modal_mass_check"], "unknown")

    def test_never_claims_validation(self):
        for source in ("synthetic", "field"):
            report, _ = compare(timeline(), measurement(HEAD), contract(source=source))
            self.assertIs(report["industrial_validation"], False)
            self.assertIn("Not a validation", report["scope"])
            self.assertEqual(report.get("evidence"), "syntheticOnly" if source == "synthetic" else None)
            self.assertFalse({"pass", "valid", "validated", "approved", "accepted"} & set(report))
        self.rejects("source", timeline(), measurement(HEAD), contract(source="test"))

    def test_gaps_are_reported_and_not_filled(self):
        report, samples = compare(timeline(), measurement([HEAD[0], HEAD[3]]), contract(samples=2))
        cover = report["coverage"]
        self.assertEqual((cover["matched_samples"], cover["fraction"], cover["uncovered_runs"]), (2, 0.5, 1))
        self.assertEqual((cover["largest_gap_start_s"], cover["largest_gap_end_s"]), (0.0, 0.6))
        self.assertEqual(len(samples), 2)
        self.assertTrue(report["review_required"])
        # The predicted extreme fell in the gap and is flagged as unmeasured.
        self.assertEqual(report["predicted_peaks_export"]["max"],
                         {"value": 262.5, "time_s": 0.2, "measured": False})
        tail, _ = compare(timeline(), measurement(HEAD[:2]), contract(samples=2))
        self.assertEqual((tail["coverage"]["largest_gap_start_s"], tail["coverage"]["largest_gap_end_s"]), (0.2, 0.6))

    def test_times_must_coincide_exactly(self):
        for t in ("0.1", "0.2000001", "0.7"):
            pairs = [HEAD[0], (t, "260"), HEAD[2], HEAD[3]] if t < "0.4" else HEAD[:3] + [(t, "260")]
            self.rejects("absent from the export", timeline(), measurement(pairs), contract())
        self.rejects("increase", timeline(), measurement([HEAD[1], HEAD[0], HEAD[2], HEAD[3]]), contract())
        self.rejects("increase", timeline(), measurement([HEAD[0], HEAD[0], HEAD[2], HEAD[3]]), contract())
        self.rejects("increase", timeline(), measurement([("-0.2", "1")] + HEAD[1:]), contract())

    def test_displacement_channel_uses_every_structural_step(self):
        pairs = [(repr(i / 10), repr(u + 0.0005)) for i, u in enumerate(UX)]
        report, samples = compare(timeline(), measurement(pairs), contract(**MOTION_CONTRACT))
        self.assertEqual(report["coverage"]["predicted_samples"], 7)
        self.assertAlmostEqual(report["residual"]["mean"], 0.0005)
        self.assertEqual(report["reference"], "plantAxesFromSolveStart")
        self.assertEqual(overlay(report, samples)["channel"], "probe_ux_m")
        self.rejects("no motion", timeline(motion=False), measurement(pairs), contract(**MOTION_CONTRACT))
        self.rejects("probe_point differs", timeline(), measurement(pairs),
                     contract(probe_point="bendMidpoint", **MOTION_CONTRACT))

    def test_first_signed_extreme_in_a_tie(self):
        pairs = [(0, 248), (0.2, 264.5)]
        report, _ = compare(timeline(), measurement(pairs), contract(samples=2))
        self.assertEqual(report["residual"]["peak_abs"], {"time_s": 0, "value": -2})

    def test_unusable_event_and_numeric_overflow(self):
        self.rejects("event or condition", timeline().replace("valveClosure", ""), measurement(HEAD), contract())
        self.rejects("numeric range", timeline(), measurement([(0, 1e308), (0.2, 260)]), contract(samples=2))

    def test_wrong_combinations(self):
        good = measurement(HEAD)
        for pattern, changes in (
            ("run_id differs", dict(run_id="ef" * 16)),
            ("network_sha256 differs", dict(network_sha256="ef" * 32)),
            ("probe differs", dict(probe_node_id=14)),
            ("reference", dict(reference="plantAxesFromSolveStart")),
            ("reference", dict(channel="probe_ux_m")),
            ("hydraulic node", dict(probe_point="bendMidpoint")),
            ("unit must be m", dict(unit="kPa")),
            ("unit must be m", dict(unit="mm")),
            ("time_origin", dict(time_origin="valveStart")),
            ("not comparable", dict(channel="network_governing_ratio")),
            ("not comparable", dict(channel="probe_displacement_m")),
            ("unknown channel", dict(channel="pressure_kPa")),
            ("row count", dict(samples=5)),
            ("two or more", dict(samples=1)),
            ("probe_node_id", dict(probe_node_id=True)),
            ("probe_node_id", dict(probe_node_id="13")),
            ("unsupported contract", dict(format="piping-field-history/v2")),
            ("unknown contract field", dict(offset_s=0.1)),
        ):
            self.rejects(pattern, timeline(), good, contract(**changes))
        for key in ("unit", "probe_node_id", "probe_point", "time_origin", "reference", "network_sha256",
                    "run_id", "source", "samples", "channel"):
            self.rejects("contract lacks " + key, timeline(), good, contract(**{key: None}))
        self.rejects("duplicate", timeline(), good, contract()[:-1] + ',"unit":"m"}')

    def test_ambiguous_or_incomplete_files(self):
        good, terms = measurement(HEAD), contract()
        self.rejects("untraced", timeline(trace=False), good, terms)
        self.rejects("header", timeline(), good.replace("value", "head_m"), terms)
        self.rejects("header", timeline(), good.replace("time_s,value", "time_s,value,value"), terms)
        self.rejects("invalid number", timeline(), good.replace("261.5", ""), terms)
        self.rejects("invalid number", timeline(), good.replace("261.5", "nan"), terms)
        self.rejects("invalid number", timeline(), good.replace("261.5", "inf"), terms)
        self.rejects("invalid number", timeline(), good.replace("261.5", "2_6"), terms)
        self.rejects("ragged", timeline(), good.replace("261.5", "261.5,1"), terms)
        other = lambda column, value: lambda i, row: row[:column] + [value] + row[column + 1:] if i == 3 else row
        self.rejects("mixed", timeline(edit=other(-5, "ef" * 16)), good, terms)
        self.rejects("mixed", timeline(edit=other(1, "14")), good, terms)
        self.rejects("clock", timeline(edit=other(0, "0.2")), good, terms)
        self.rejects("head_recorded", timeline(edit=other(3, "true")), good, terms)
        self.rejects("stress evidence", timeline(edit=lambda i, row: row[:6] + ["true", "coarseTimeStep"] + row[8:]),
                     good, terms)

    def test_unverified_export_needs_review(self):
        report, _ = compare(timeline(issues="coarseTimeStep|modeSensitive"), measurement(HEAD), contract())
        self.assertEqual(report["stress_issues"], ["coarseTimeStep", "modeSensitive"])
        self.assertFalse(report["stress_verified"])
        self.assertTrue(report["review_required"])


class CliTest(unittest.TestCase):
    def run_cli(self, folder, *extra, pairs=HEAD, terms=None):
        paths = {}
        for name, text in (("timeline", timeline()), ("measurement", measurement(pairs)),
                           ("contract", terms or contract(samples=len(pairs)))):
            paths[name] = os.path.join(folder, name)
            with open(paths[name], "w", encoding="utf-8", newline="") as stream:
                stream.write(text)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main([arg for name, path in paths.items() for arg in ("--" + name, path)] + list(extra))
        return code, out.getvalue(), err.getvalue()

    def test_overlay_is_exclusive_and_stdout_has_no_samples(self):
        with tempfile.TemporaryDirectory() as folder:
            target = os.path.join(folder, "overlay.json")
            code, out, _ = self.run_cli(folder, "--overlay", target)
            self.assertEqual(code, 1)
            report = json.loads(out)
            self.assertEqual(set(report["inputs"]), {"timeline_sha256", "measurement_sha256", "contract_sha256"})
            # Aggregates may equal a sample, but no sample list is printed.
            self.assertNotIn("samples", [k for k in report if k != "timeline_samples"])
            self.assertFalse(any(isinstance(v, list) and v and isinstance(v[0], list) for v in report.values()))
            with open(target, encoding="utf-8") as stream:
                saved = json.load(stream)
            self.assertEqual(saved, {
                "format": "piping-measurements/v1", "run_id": RUN, "network_sha256": REVISION,
                "probe_node_id": 13, "probe_point": "node", "channel": "head_m", "synthetic": True,
                "samples": [[0.0, 250.5, 250.0], [0.2, 261.5, 262.5], [0.4, 243.0, 241.0], [0.6, 255.5, 255.5]]})
            before = os.path.getmtime(target)
            code, out, err = self.run_cli(folder, "--overlay", target)
            self.assertEqual((code, out), (2, ""))
            self.assertIn("Invalid field comparison", err)
            self.assertEqual(os.path.getmtime(target), before)

    def test_exit_codes_and_no_overlay_on_rejection(self):
        with tempfile.TemporaryDirectory() as folder:
            target = os.path.join(folder, "overlay.json")
            self.assertEqual(self.run_cli(folder, pairs=HEAD[:2])[0], 1)
            code, out, err = self.run_cli(folder, "--overlay", target, terms=contract(unit="bar"))
            self.assertEqual((code, out), (2, ""))
            self.assertNotIn("261.5", err)
            self.assertFalse(os.path.exists(target))
            field = os.path.join(folder, "field.json")
            self.assertEqual(self.run_cli(folder, "--overlay", field, terms=contract(source="field"))[0], 1)
            with open(field, encoding="utf-8") as stream:
                self.assertIs(json.load(stream)["synthetic"], False)
            with self.assertRaises(SystemExit) as stop, contextlib.redirect_stderr(io.StringIO()):
                main(["--timeline", "a", "--timeline", "b", "--measurement", "c", "--contract", "d"])
            self.assertEqual(stop.exception.code, 2)


if __name__ == "__main__":
    unittest.main()

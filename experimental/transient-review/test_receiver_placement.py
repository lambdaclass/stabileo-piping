"""Independent small placement examples, using the fixed history digest."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import math
import unittest
from unittest.mock import patch

from receiver_placement import check_metrics, check_peaks, inspect, main, mapped_samples, newmark
from test_check_loads import export
from test_check_support_history import history, record

ARM = [.03, -.02, .04]
# Hand calculation about the receiver for +90 degrees. The second
# force (-8,0,-9) adds (+.18,-.05,-.16) kN·m to the rotated moment.
SAMPLES = [[.1, -2.5, -1, 0, 5.04, 3.9, -6.08],
           [.27, -8, 0, -9, -10.82, -10.05, -.16]]


def metrics(samples, receiver):
    def peak(series, index):
        def value(row):
            return [math.hypot(*row[1:4]), math.hypot(*row[4:]), *row[1:]][index]
        chosen = max(series, key=lambda row: abs(value(row)))
        return dict(timeS=chosen[0], value=value(chosen), components=chosen[1:])

    result = []
    for i, label in enumerate(["|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz"]):
        p, q = peak(samples, i), peak(receiver, i)
        loss = 100*(1-abs(q["value"]/p["value"])) if p["value"] else None
        result.append(dict(label=label, unit="kN·m" if "M" in label else "kN", source=p, receiver=q,
                           lossPercent=loss, oppositePeakSign=p["value"]*q["value"] < 0))
    return result


def review():
    r = record()
    # At 0.17 s the receiver is 7/17 into the bracket. At 0.34 s it holds.
    fraction = (.17-.1)/(.27-.1)
    mid = [(1-fraction)*x + fraction*y for x, y in zip(SAMPLES[0][1:], SAMPLES[1][1:])]
    received = [[0]*7, [.17, *mid], [.34, *SAMPLES[1][1:]]]
    return dict(format="piping-receiver-placement/v1", reviewOnly=True, transferApproved=False,
                trace=dict(run=r["run_id"], revision=r["network_sha256"], condition=r["condition_id"],
                           event=r["event"], edge=r["event_edge_id"]),
                support=r["support_histories"][0], loadSide="onStructure", axes="receiverXYZ", scope="dynamicOnly",
                components=["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
                checks=dict(hydraulicPass=True, columnSeparation=False, separationTimeS=None, stressVerified=True,
                            stressIssues=[], modeCheck="withinThreshold"),
                assumptions=dict(start="zeroRamp", between="linear", end="holdLast", receiver="Newmark",
                                 staticLoadsIncluded=False, receiverMappingVerified=False, responseCalculated=False),
                steps=2, stepS=.17, durationS=.34, firstMidpointS=.1, lastMidpointS=.27,
                placement=dict(nodeId=8, rotationZDeg=90, receiverToSupportM=ARM.copy()),
                samples=[v.copy() for v in SAMPLES], metrics=metrics(SAMPLES, received))


def check(data=None, run=None, csv=None, **overrides):
    options = dict(support=5, node=8, angle=90, arm=ARM, steps=2)
    return inspect(io.StringIO(json.dumps(data or review())), export(*(csv or history("onStructure"))),
                   io.StringIO(json.dumps(run or record())), **{**options, **overrides})


class PlacementTest(unittest.TestCase):
    def test_irregular_clock_and_mapping(self):
        result = check()
        self.assertEqual((result["history_rows"], result["metrics"]), (2, 8))
        self.assertFalse(result["transfer_authorized"])
        self.assertTrue(result["review_required"])
        self.assertEqual(result["modal_mass_check"], "unknown")
        self.assertGreater(result["duration_tolerance_s"], 0)
        with self.assertRaisesRegex(ValueError, "duration"):
            check(dict(review(), durationS=.36, stepS=.18))
        for angle, expected in [(0, [-1, 2.5, 0, 4, -5, -6]), (90, [-2.5, -1, 0, 5, 4, -6]),
                                (-90, [2.5, 1, 0, -5, -4, -6]), (180, [1, -2.5, 0, -4, 5, -6]),
                                (-180, [1, -2.5, 0, -4, 5, -6])]:
            mapped_samples(export(history("onStructure")[0]), [[.1, *expected]], angle, [0]*3, .2)
        f = math.sqrt(.5)
        mapped_samples(export(history("onStructure")[0]),
                       [[.1, -3.5*f, 1.5*f, 0, 9*f, -f, -6]], 45, [0]*3, .2)

    def test_independent_expected_inputs_and_retained_run(self):
        for change in (dict(node=9), dict(node=2147483648), dict(steps=200001), dict(steps=1),
                       dict(angle=-90), dict(angle=270), dict(arm=[-.03, .02, -.04]), dict(arm=[30, -20, 40]),
                       dict(csv=history("onPipe")), dict(csv=history("onStructure", my_knm=7)),
                       dict(run=record(run_id="0"*32))):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check(**change)
        run = record(load_rows=dict(supports=4, dampers=0))
        run["support_histories"].append(dict(run["support_histories"][0], node_id=7))
        check(run=run)
        with self.assertRaises(ValueError):
            check(run=run, support=7)

    def test_warning_evidence_and_spreadsheet_protection(self):
        data = review()
        data["trace"]["condition"] = " =op"
        data["support"]["load_mode_check"] = "review"
        data["checks"].update(hydraulicPass=False, columnSeparation=True, separationTimeS=.1,
                              stressVerified=False, stressIssues=["modeSensitive"], modeCheck="review")
        run = record(stress_verified=False, stress_issues="modeSensitive", condition_id="' =op")
        run["support_histories"][0]["load_mode_check"] = "review"
        run["hydraulics"].update({"pass": False, "warnings": 2, "violations": 1, "column_separation": True,
                                  "separation_time_s": .1})
        csv = history("onStructure", condition_id="' =op", stress_verified="false", stress_issues="modeSensitive",
                      hydraulic_pass="false", column_separation="true", separation_time_s=.1, load_mode_check="review")
        result = check(data, run, csv)
        self.assertTrue(result["review_required"])
        self.assertEqual((result["warnings"], result["violations"]), (2, 1))
        for key, value in review()["checks"].items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                check(dict(data, checks={**data["checks"], key: value}), run, csv)

    def test_every_component_metadata_and_assumption(self):
        for j in range(7):
            data = review()
            data["samples"][0][j] += 1e-10
            with self.assertRaises(ValueError):
                check(data)
        for k in ("trace", "support", "checks", "assumptions", "placement"):
            for field in review()[k]:
                data = review()
                del data[k][field]
                with self.subTest(key=k, field=field), self.assertRaises(ValueError):
                    check(data)
        for k, v in dict(transferApproved=0, reviewOnly=1, axes="plantXYZ", loadSide="onPipe", scope="total",
                         format="piping-receiver-clock/v1", components=[], samples=SAMPLES[::-1], steps=True,
                         firstMidpointS=.11, lastMidpointS=.28, stepS=.18, approved=True, metrics=[]).items():
            with self.subTest(key=k), self.assertRaises(ValueError):
                check({**review(), k: v})

    def test_metrics_must_have_signed_simultaneous_vectors(self):
        for i in range(8):
            for side in ("source", "receiver"):
                for field, value in dict(timeS=.123, value=-100, components=[0]*6).items():
                    data = review()
                    data["metrics"][i][side][field] = value
                    with self.subTest(i=i, side=side, field=field), self.assertRaises(ValueError):
                        check(data)
            for key, value in dict(lossPercent=101, label="F", unit="N", oppositePeakSign=True).items():
                data = review()
                data["metrics"][i][key] = value
                with self.assertRaises(ValueError):
                    check(data)

    def test_peak_sign_loss_zero_and_earliest_tie(self):
        rows = [[.1, 2, 0, 0, 0, 0, 0], [.27, -1, 0, 0, 0, 0, 0]]
        m = metrics(rows, [[0]*7, [.34, *rows[1][1:]]])
        args = ([.1, .27], [row[1:] for row in rows], 1, .34)
        self.assertEqual(check_metrics(m, *args), 1)
        m[2]["oppositePeakSign"] = False
        with self.assertRaises(ValueError):
            check_metrics(m, *args)
        m[2]["oppositePeakSign"] = True
        m[3]["lossPercent"] = 0
        with self.assertRaises(ValueError):
            check_metrics(m, *args)
        m[3]["lossPercent"] = None
        m[3]["receiver"].update(timeS=.34, components=rows[1][1:])
        with self.assertRaises(ValueError):
            check_metrics(m, *args)
        self.assertEqual(list(newmark([.1], [[2]*6], 3, .05))[1], (.05, [1]*6))

    def test_norm_roundoff_can_move_a_tied_peak_but_not_its_components(self):
        samples = [[.1, 1, 0, 0, 2, 3, 4], [.27, 0, 1.0000000000000002, 0, 4, 5, 6]]
        m = metrics(samples, samples)
        # A browser can round a norm differently. The instant must still
        # exist and supply the exact simultaneous vector.
        m[0]["source"] = dict(timeS=.1, value=1, components=samples[0][1:])
        series = [(row[0], row[1:]) for row in samples]
        check_peaks(series, m, "source")
        m[0]["source"]["components"] = samples[1][1:]
        with self.assertRaises(ValueError):
            check_peaks(series, m, "source")
        m[0]["source"]["components"] = samples[0][1:]
        series[1][1][1] = 1.00000001
        with self.assertRaisesRegex(ValueError, "instant"):
            check_peaks(series, m, "source")

    def test_cli_only_reports_aggregates(self):
        argv = ("--review private.json --history private.csv --run run.json --support 5 "
                "--node 8 --angle-deg 90 --offset-m 0.03 -0.02 0.04 --steps 2").split()
        raw = json.dumps(review())
        for status, text, arguments in ((0, raw, argv), (2, raw, argv + ["--node", "8"]),
                                        (2, raw, argv[:6]+argv[8:]), (2, raw, argv[:-1]+["1,000"]),
                                        (2, raw.replace("5.04", "NaN"), argv),
                                        (2, raw.replace("5.04", "1e999"), argv),
                                        (2, raw.replace("5.04", "true"), argv),
                                        (2, raw.replace('"steps": 2', '"steps": 2, "steps": 2'), argv)):
            output, errors = io.StringIO(), io.StringIO()
            streams = [io.StringIO(text), export(*history("onStructure")), io.StringIO(json.dumps(record()))]
            with patch("builtins.open", side_effect=streams), redirect_stdout(output), redirect_stderr(errors):
                self.assertEqual(main(arguments), status)
            self.assertFalse(json.loads(output.getvalue())["transfer_authorized"])
            for sensitive in ("private", "node_id", record()["run_id"]):
                self.assertNotIn(sensitive, output.getvalue()+errors.getvalue())


if __name__ == "__main__":
    unittest.main()

"""Three synthetic supports and hand-calculated simultaneous resultants."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import io
import json
import math
import unittest
from unittest.mock import patch

from support_group import inspect, main
from test_check_loads import export
from test_check_support_history import DIGEST, history, record

ORIGIN = [1, -2, 3]
POSITIONS = {5: [3, -2, 3], 7: [1, -1, 5], 9: ORIGIN}
DIGESTS = {5: DIGEST, 7: "b65a8942831724e59739a141834ed5c8e9caf2f979c0295c835f93b7b9496cd9",
           9: "98e8b1243a766ebb36cdd724d8c1e42320a978499a6e48c4738fe6e0c1f4615f"}
LOADS = {7: [[1, -2.5, 0, -25, 5, 6], [4, -7, 3, 1, -1, 5]],
         9: [[0, 0, 0, 1, -3, -2], [0, -2, 6, -8, -36, -17]]}


def peaks(samples):
    result = []
    for i, label in enumerate(["|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz"]):
        def value(row):
            return [math.hypot(*row[1:4]), math.hypot(*row[4:]), *row[1:]][i]
        row = max(samples, key=lambda r: abs(value(r)))
        result.append(dict(label=label, unit="kN" if "F" in label else "kN·m",
                           timeS=row[0], value=value(row), components=row[1:]))
    return result


class Example:
    def __init__(self, three=False):
        self.supports = [5, 7, 9] if three else [5, 7]
        self.network = dict(conditions=[dict(id=" =case")], edges=[dict(id=7, kind=dict(kind="pump"))],
                            nodes=[dict(id=i, position=p.copy(), support=dict(kind="rest"))
                                   for i, p in POSITIONS.items()])
        receipts = [dict(node_id=i, rows=2, full_modes=8, load_mode_check="review", on_pipe_sha256=DIGESTS[i])
                    for i in POSITIONS]
        self.run = record(condition_id="' =case", support_histories=receipts[::-1],
                          load_rows=dict(supports=6, dampers=0), stress_verified=False, stress_issues="modeSensitive",
                          network_peak_stress_ratio=1.2, hydraulics={"pass": False, "column_separation": True,
                          "separation_time_s": .05, "warnings": 2, "violations": 1})
        self.rows = {}
        for n in POSITIONS:
            rows = history("onStructure", node_id=n, condition_id="' =case", stress_verified="false",
                           stress_issues="modeSensitive", load_mode_check="review", hydraulic_pass="false",
                           column_separation="true", separation_time_s=.05)
            if n in LOADS:
                for row, load in zip(rows, LOADS[n]):
                    row.update(zip(("fx_kn", "fy_kn", "fz_kn", "mx_knm", "my_knm", "mz_knm"), load))
            self.rows[n] = rows

        # At 0.1 s the two forces cancel, but their separation adds a
        # couple (5, 2, 4) to the two moments (-21, 0, 0). N9 is at O.
        samples = [[.1, 0, 0, 0, -16, 2, 4], [.27, 4, 1, -6, 8, 36, 17]]
        if three:
            samples = [[.1, 0, 0, 0, -15, -1, 2], [.27, 4, -1, 0, 0, 0, 0]]
        self.review = dict(
            format="piping-support-group/v1", reviewOnly=True, transferApproved=False,
            trace=dict(run=self.run["run_id"], condition=" =case", event="pumpTrip", edge=7),
            loadSide="onStructure", axes="plantXYZ", scope="dynamicOnly", clock="midpoint",
            components=["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
            checks=dict(hydraulicPass=False, columnSeparation=True, separationTimeS=.05,
                        stressVerified=False, stressIssues=["modeSensitive"], modeCheck="review"),
            assumptions=dict(staticLoadsIncluded=False, responseCalculated=False, simultaneous=True),
            supports=[dict(r, positionM=POSITIONS[r["node_id"]].copy()) for r in receipts[:len(self.supports)]],
            originM=ORIGIN.copy(), samples=samples, peaks=peaks(samples))
        self.retain_network()

    def retain_network(self):
        self.snapshot = json.dumps(self.network, separators=(",", ":")).encode()
        digest = hashlib.sha256(self.snapshot).hexdigest()
        self.run["network_sha256"] = self.review["trace"]["revision"] = digest
        for rows in self.rows.values():
            for row in rows:
                row["network_sha256"] = digest

    def check(self, order=None, supports=None, origin=None):
        return inspect(io.StringIO(json.dumps(self.review)), [export(*self.rows[n]) for n in order or self.supports],
                       io.StringIO(json.dumps(self.run)), io.BytesIO(self.snapshot),
                       supports or self.supports, origin or ORIGIN)


class GroupTest(unittest.TestCase):
    def test_dynamic_snubber_on_an_otherwise_free_node(self):
        ex = Example()
        ex.network["nodes"][0]["support"]["kind"] = "free"
        ex.network["stressData"] = {"snubbers": {"5": [{"direction": [0, 0, 1]}]}}
        ex.retain_network()
        self.assertTrue(ex.check()["review_required"])
        ex.network["stressData"]["snubbers"]["5"][0]["direction"] = [0, 0, 0]
        ex.retain_network()
        with self.assertRaises(ValueError):
            ex.check()

    def test_unordered_histories_subset_cancellation_and_warning_counts(self):
        for three in (False, True):
            ex = Example(three)
            result = ex.check(order=ex.supports[::-1])
            self.assertEqual(result, ex.check(supports=ex.supports[::-1]))
            self.assertEqual(result["selected_supports"], len(ex.supports))
            self.assertEqual((result["history_rows"], result["recorded_supports"], result["peaks"]), (2, 3, 8))
            self.assertEqual((result["warnings"], result["violations"]), (2, 1))
            self.assertTrue(result["review_required"] and result["over_limit"])
            self.assertFalse(result["transfer_authorized"])

    def test_legacy_without_modal_mass_still_requires_review(self):
        ex = Example()
        ex.run.update(stress_verified=True, stress_issues="", network_peak_stress_ratio=.8,
                      hydraulics={"pass": True, "column_separation": False, "separation_time_s": None,
                                  "warnings": 0, "violations": 0})
        for receipt in ex.run["support_histories"] + ex.review["supports"]:
            receipt["load_mode_check"] = "withinThreshold"
        for rows in ex.rows.values():
            for row in rows:
                row.update(hydraulic_pass="true", column_separation="false", separation_time_s="",
                           stress_verified="true", stress_issues="", load_mode_check="withinThreshold")
        ex.review["checks"].update(hydraulicPass=True, columnSeparation=False, separationTimeS=None,
                                    stressVerified=True, stressIssues=[], modeCheck="withinThreshold")
        result = ex.check()
        self.assertTrue(result["review_required"])
        self.assertEqual(result["modal_mass_check"], "unknown")
        self.assertTrue(result["review_only"])
        self.assertFalse(result["transfer_authorized"])

    def test_selection_needs_exact_distinct_histories(self):
        for order, selected in [([5], [5]), ([5], [5, 7]), ([5, 7], [5, 9]), ([5, 7, 9], [5, 7]),
                                ([7, 7], [5, 7]), ([5, 5], [5, 5]), ([5, 7, 9, 7], [5, 7, 9, 7])]:
            with self.subTest(order=order, selected=selected), self.assertRaises(ValueError):
                Example().check(order, selected)
        with self.assertRaises(ValueError):
            Example().check(order=[7, 9], supports=[7, 9])

    def test_network_snapshot_and_origin_are_independent(self):
        for suffix in (b"\n", b" "):
            ex = Example()
            ex.snapshot += suffix
            with self.assertRaisesRegex(ValueError, "fingerprint"):
                ex.check()
        with self.assertRaises(ValueError):
            Example().check(origin=[0, 0, 0])
        ex = Example()
        ex.review["supports"][0]["positionM"][0] += 1
        with self.assertRaises(ValueError):
            ex.check()
        for change in (lambda n: n["nodes"].append(n["nodes"][0]),
                       lambda n: n["nodes"][1].update(position=[1, -1, 6]),
                       lambda n: n["nodes"][1].update(support=dict(kind="free")),
                       lambda n: n["edges"][0].update(kind=dict(kind="valve")),
                       lambda n: n.update(conditions=[dict(id="' =case")])):
            ex = Example()
            change(ex.network)
            ex.retain_network()
            with self.assertRaises(ValueError):
                ex.check()

    def test_every_history_needs_valid_digest_trace_and_structure_side(self):
        for key, value in dict(fx_kn=1.0000000000000002, mz_knm=-6, time_s=.11, run_id="0"*32,
                               load_side="onPipe", sample=2, hydraulic_pass="true", my_knm="NaN").items():
            ex = Example()
            ex.rows[7][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                ex.check()
        # Even two individually valid receipts cannot authorize interpolation.
        ex = Example()
        ex.rows[7][0]["time_s"] = .11
        digest = "ae0cee15a42c62ca41f670201b78e7e250d39d484c4e622851d7287d07c481f3"
        ex.run["support_histories"][1]["on_pipe_sha256"] = ex.review["supports"][1]["on_pipe_sha256"] = digest
        with self.assertRaisesRegex(ValueError, "clock"):
            ex.check()

    def test_review_contract_and_warnings(self):
        for key in ("checks", "trace", "assumptions"):
            for field in Example().review[key]:
                ex = Example()
                del ex.review[key][field]
                with self.subTest(key=key, field=field), self.assertRaises(ValueError):
                    ex.check()
        for key, value in dict(transferApproved=0, reviewOnly=1, scope="total", axes="receiverXYZ",
                               components=[], loadSide="onPipe", clock="end", originM=[0]*3, approved=True,
                               supports=Example().review["supports"][::-1], samples=[], peaks=[]).items():
            ex = Example()
            ex.review[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                ex.check()
        ex = Example()
        ex.review["trace"]["condition"] = "' =case"
        with self.assertRaises(ValueError):
            ex.check()

    def test_simultaneous_signed_values_and_earliest_ties(self):
        for component in range(7):
            ex = Example()
            ex.review["samples"][0][component] += .01
            ex.review["peaks"] = peaks(ex.review["samples"])
            with self.assertRaises(ValueError):
                ex.check()
        for i in range(8):
            for key, bad in dict(value=999, timeS=.2, unit="N", label="F", components=[0]*6).items():
                ex = Example()
                ex.review["peaks"][i][key] = bad
                with self.assertRaises(ValueError):
                    ex.check()
        ex = Example(three=True)
        ex.review["peaks"][4].update(timeS=.27, components=ex.review["samples"][1][1:])
        with self.assertRaisesRegex(ValueError, "instant"):
            ex.check()

    def test_cli_redaction_invalid_input_and_repeated_flags(self):
        args = ("--network private-network --review private-review --run private-run --origin-m 1 -2 3 "
                "--history private-seven --history private-five --support 5 --support 7").split()
        ex = Example()
        raw = json.dumps(ex.review)
        for status, text, options in ((0, raw, args), (2, raw, args[:-2]), (2, raw, args+["--run", "private"]),
                                      (2, raw.replace("36", "NaN"), args),
                                      (2, raw.replace('"peaks":', '"peaks": [], "peaks":'), args)):
            streams = [io.BytesIO(ex.snapshot), io.StringIO(text), export(*ex.rows[7]), export(*ex.rows[5]),
                       io.StringIO(json.dumps(ex.run))]
            out, err = io.StringIO(), io.StringIO()
            with patch("builtins.open", side_effect=streams), redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(main(options), status)
            self.assertFalse(json.loads(out.getvalue())["transfer_authorized"])
            for secret in ("private", "node_id", "=case", ex.run["run_id"], ex.run["network_sha256"]):
                self.assertNotIn(secret, out.getvalue()+err.getvalue())


if __name__ == "__main__":
    unittest.main()

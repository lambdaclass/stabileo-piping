"""Synthetic request/response consistency checks, with and without recorded reactions."""
import csv
import hashlib
import io
import json
import struct
import unittest

from check_loads import check_request, inspect
import test_check_loads as legacy
from test_check_support_history import check, history, record
from test_expected_run import record as load_record, sample_digest


CLEAR = dict(nullModeCount=0, finiteSpectrumReported=False, solver=[])


def diagnostic_fields(value=CLEAR):
    return dict(modal_null_mode_count="" if value is None else value["nullModeCount"],
                modal_finite_spectrum_reported="" if value is None else str(value["finiteSpectrumReported"]).lower(),
                modal_solver_diagnostics="" if value is None else "|".join(
                    e["code"] + ":" + e["severity"] for e in value["solver"]))


def annotated_grid(stream, value=CLEAR):
    return legacy.export(*(dict(row, **diagnostic_fields(value)) for row in csv.DictReader(stream)))


def sample(**changes):
    return legacy.sample(**dict(diagnostic_fields(), **changes))


def device(**changes):
    return legacy.device(**dict(diagnostic_fields(), **changes))


def timeline(**changes):
    return annotated_grid(legacy.timeline(**changes))


def request(supports):
    stress = dict(timeHistory=True, recordProbeMotion=True, modes=8, damping=.03, dampers=[])
    if supports:
        stress["recordSupportHistory"] = True
    return dict(modal_diagnostics_columns=True,
                settings=dict(event=dict(kind="pumpTrip", edgeId=7), options=dict(historyNodes=[5, 7], durationS=.75),
                              stress=stress), requested_supports=supports,
                resolved=dict(retainedModes=4, reducedModes=2, reducedPeakRatio=0,
                              supportModeCheck="withinThreshold", reactingSupports=1, timeStepS=.4, steps=2, durationS=.75, lastSampleS=.8,
                              modalMass=dict(x=.9, y=.95, z=1, target=.9),
                              modalDiagnostics=dict(nullModeCount=0, finiteSpectrumReported=False, solver=[])))


def recordings():
    rows = history(**diagnostic_fields())
    rows[0]["time_s"], rows[1]["time_s"] = .2, (.4+.8)/2
    values = [[.2, 1, -2.5, 0, -4, 5, 6], [(.4+.8)/2, 0, -8, 9, 10, -11, 0]]
    run = record(**request([5]))
    run["resolved"]["retainedModes"] = 8
    run["support_histories"][0]["on_pipe_sha256"] = hashlib.sha256(
        b"".join(struct.pack("<7d", *v) for v in values)).hexdigest()
    return run, rows


class SettingsTest(unittest.TestCase):
    def test_legacy_and_new_records_with_independent_probe_selection(self):
        self.assertTrue(check()["valid"])
        run, rows = recordings()
        self.assertTrue(check(run, rows)["valid"])
        self.assertFalse(inspect([sample()], expected_run=load_record(**request([])))["review_required"])
        run["requested_supports"].append(7)
        run["resolved"]["reactingSupports"] = 2
        run["load_rows"]["supports"] = 4
        run["support_histories"].insert(0, dict(run["support_histories"][0], node_id=7))
        self.assertTrue(check(run, rows)["valid"])

    def test_recording_receipts_and_omissions(self):
        run, rows = recordings()
        free = dict(nodeId=7, quantity="supportHistory", reason="noReaction")
        motion = dict(nodeId=7, quantity="probeMotion", reason="stationUnavailable")
        grid = run["resolved"]
        grid["recordingOmissions"] = [free]
        result = check(run, rows)
        self.assertFalse(result["review_required"])
        self.assertEqual(result["recording_omissions"], [free])
        for omissions in ([free, motion], [dict(free, reason="incompleteHistory")],
                          [free, dict(motion, nodeId=5, reason="nonFiniteMotion")]):
            grid["recordingOmissions"] = omissions
            self.assertTrue(check(run, rows)["review_required"])
        for invalid in (None, [], free, [None], [free, free], [motion], [motion, free, motion],
                        [free, dict(free, nodeId=5)], [dict(free, nodeId=5)], [dict(free, nodeId=True)],
                        [dict(free, nodeId=8)], [dict(free, nodeId="7")], [dict(free, extra=True)],
                        [dict(free, quantity="unknown")], [dict(free, reason="sampleLimit")],
                        [free, dict(motion, reason="sampleLimit")], [free, dict(motion, reason="noReaction")]):
            grid["recordingOmissions"] = invalid
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                check(run, rows)
        grid["recordingOmissions"] = [free, motion]
        run["settings"]["stress"]["recordProbeMotion"] = False
        with self.assertRaises(ValueError):
            check(run, rows)

    def test_free_probe_cannot_supply_peak_reactions(self):
        run, _ = recordings()
        run["support_histories"][0]["full_modes"] = 4
        meta = request([5])
        meta["resolved"]["reactingSupports"] = 2
        meta["resolved"]["recordingOmissions"] = [dict(nodeId=7, quantity="supportHistory", reason="noReaction")]
        saved = load_record(**meta, support_histories=run["support_histories"], load_rows=dict(supports=4, dampers=0))
        combined = sample(export_rows=4).getvalue() + "".join(sample(node_id=7, export_rows=4).readlines()[1:])
        with self.assertRaisesRegex(ValueError, "omitted reaction"):
            inspect([io.StringIO(combined)], expected_run=saved)

    def test_recording_limit_counts_motion_endpoints_separately(self):
        run, _ = recordings()
        grid = run["resolved"]
        options = run["settings"]["options"]

        def clock(n):
            options["durationS"] = n
            grid.update(timeStepS=1, steps=n, lastSampleS=n, durationS=n)
            run["timeline_samples"] = n+1
            run["support_histories"][0]["rows"] = n

        clock(125_000)
        free = dict(nodeId=7, quantity="supportHistory", reason="noReaction")
        omitted = [dict(nodeId=n, quantity="probeMotion", reason="sampleLimit") for n in [5, 7]]
        grid["recordingOmissions"] = [free, *omitted]
        self.assertEqual(check_request(run), 1)
        grid["recordingOmissions"] = [free, omitted[0]]
        with self.assertRaisesRegex(ValueError, "incomplete motion"):
            check_request(run)
        clock(124_999)
        with self.assertRaisesRegex(ValueError, "motion omission"):
            check_request(run)
        clock(125_001)
        del grid["recordingOmissions"]
        with self.assertRaisesRegex(ValueError, "recording limit"):
            check_request(run)

    def test_automatic_event_probes_and_head_only_timeline(self):
        meta = request([])
        motion = dict(nodeId=7, quantity="probeMotion", reason="stationUnavailable")
        grid = meta["resolved"]
        grid["recordingOmissions"] = [motion]
        meta["settings"]["options"]["historyNodes"] = []
        clock = timeline().getvalue().replace(",0.6,", ",0.8,")

        def read():
            return inspect([sample()], io.StringIO(clock), load_record(**meta))

        self.assertTrue(read()["review_required"])
        grid["recordingOmissions"] = [dict(motion, nodeId=5)]
        with self.assertRaisesRegex(ValueError, "timeline motion"):
            read()
        grid["recordingOmissions"] = [dict(motion, quantity="supportHistory", reason="noReaction")]
        with self.assertRaisesRegex(ValueError, "support omission"):
            read()

    def test_sample_window_distinguishes_interval_midpoints_and_endpoints(self):
        midpoint = (.4+.8)/2
        # 0.6 is one binary64 step below this generated midpoint.
        for duration, endpoints, loads in ((.6, 2, 1), (midpoint, 2, 2), (.75, 2, 2), (.8, 3, 2)):
            run, rows = recordings()
            run["settings"]["options"]["durationS"] = run["resolved"]["durationS"] = duration
            before = check(run, rows)
            self.assertFalse(before["review_required"])
            window = dict(lastMidpointS=midpoint, timelineSamples=endpoints, supportMidpoints=loads)
            run["resolved"]["sampleWindow"] = window
            with self.subTest(duration=duration):
                self.assertEqual(check(run, rows), before)
                window["supportMidpoints"] = 3-loads
                with self.assertRaisesRegex(ValueError, "sample window"):
                    check(run, rows)

    def test_sample_window_is_grid_evidence_even_without_saved_supports(self):
        meta = request([])
        options, grid = meta["settings"]["options"], meta["resolved"]
        options.update(historyNodes=[], maxHistoryPoints=1)
        del options["durationS"]  # Automatic duration still has a resolved window.
        grid.update(timeStepS=2, steps=1, durationS=.5, lastSampleS=2)
        window = dict(lastMidpointS=1, timelineSamples=1, supportMidpoints=0)

        def read(value):
            grid["sampleWindow"] = value
            saved = load_record(**meta, timeline_samples=2, support_differences_sha256=sample_digest(time=1))
            return inspect([sample(time_s=1)], expected_run=saved)

        self.assertFalse(read(window)["review_required"])
        for invalid in (None, [], {}, dict(window, extra=1), dict(lastMidpointS=1, timelineSamples=1),
                        dict(window, lastMidpointS=True), dict(window, lastMidpointS=.5),
                        dict(window, lastMidpointS=float("nan")), dict(window, timelineSamples=True),
                        dict(window, timelineSamples=1.0), dict(window, timelineSamples=2),
                        dict(window, supportMidpoints=False), dict(window, supportMidpoints=1)):
            with self.subTest(window=invalid), self.assertRaisesRegex(ValueError, "sample window"):
                read(invalid)

    def test_sample_window_does_not_enumerate_a_large_declared_grid(self):
        steps = 10**12
        run = json.load(load_record(**request([]), timeline_samples=steps+1))
        run["settings"]["options"]["durationS"] = steps-.75
        run["resolved"].update(timeStepS=1, steps=steps, lastSampleS=steps, durationS=steps-.75,
                               sampleWindow=dict(lastMidpointS=steps-.5, timelineSamples=steps,
                                                 supportMidpoints=steps-1))
        self.assertEqual(check_request(run), 1)

    def test_reduced_stress_basis_when_supplied(self):
        for changes in (dict(reducedModes=1), dict(reducedPeakRatio=0), dict(reducedModes=True, reducedPeakRatio=0),
                        dict(reducedModes=2, reducedPeakRatio=None), dict(reducedModes=0, reducedPeakRatio=None),
                        dict(reducedModes=4, reducedPeakRatio=1), dict(reducedModes=1, reducedPeakRatio=0)):
            meta = request([])
            del meta["resolved"]["reducedModes"], meta["resolved"]["reducedPeakRatio"]
            meta["resolved"].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                inspect([sample()], expected_run=load_record(**meta))
        meta["resolved"].update(reducedModes=2, reducedPeakRatio=0)
        self.assertFalse(inspect([sample()], expected_run=load_record(**meta))["review_required"])

    def test_missing_unrequested_and_duplicate_histories(self):
        for ids in ([5, 7], [5, 5], [7], [True], [], [5, 9]):
            run, rows = recordings()
            run["load_rows"]["supports"] = 4
            run["requested_supports"] = ids
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                check(run, rows)
        run, rows = recordings()
        run["support_histories"].append(dict(run["support_histories"][0], node_id=7))
        run["load_rows"]["supports"] = 4
        with self.assertRaises(ValueError):
            check(run, rows)
        for missing in ("settings", "requested_supports", "resolved"):
            run, rows = recordings()
            del run[missing]
            with self.assertRaises(ValueError):
                check(run, rows)
        with self.assertRaises(ValueError):
            inspect([sample()], expected_run=load_record(**request([5]), support_history_error=True,
                                                        support_histories=[]))

    def test_settings_and_response_cannot_contradict_each_other(self):
        for section, field, value in (
            ("event", "kind", "valveClosure"), ("event", "edgeId", 9), ("options", "historyNodes", [7]),
            ("options", "historyNodes", [5, 5]), ("options", "durationS", .8), ("stress", "modes", 1),
            ("stress", "damping", float("nan")), ("stress", "timeHistory", 1),
            ("stress", "recordSupportHistory", False), ("stress", "recordSupportHistory", 1),
        ):
            run, rows = recordings()
            run["settings"][section][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                check(run, rows)
        for field, value in dict(timeStepS=.41, steps=True, retainedModes=7, durationS=.4, lastSampleS=.75).items():
            run, rows = recordings()
            run["resolved"][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                check(run, rows)
        run, rows = recordings()
        run["resolved"].update(timeStepS=.5, lastSampleS=1)
        with self.assertRaisesRegex(ValueError, "midpoint"):
            check(run, rows)

    def test_timeline_and_device_linkage(self):
        meta = request([])
        damper = dict(nodeId=7, axis=[0, 0, 1], dampingNsM=1000, deadbandMS=0)
        meta["settings"]["stress"]["dampers"].append(damper)
        meta["resolved"].update(reducedModes=2, reducedPeakRatio=1, damperModeCheck="withinThreshold",
                                damperMotion=[dict(nodeId=7, modalMotion=True, reducedModalMotion=True)])

        def compare(clock):
            return inspect([sample(), device(peak_time_s=.4+(.8-.4)/2)], clock, load_record(**meta, load_rows=dict(supports=2, dampers=2)))

        def grid():
            return io.StringIO(timeline().getvalue().replace(",0.6,", ",0.8,"))

        self.assertFalse(compare(grid())["review_required"])
        with self.assertRaises(ValueError):
            compare(timeline())
        meta["settings"]["options"]["historyNodes"] = [5]
        with self.assertRaises(ValueError):
            compare(grid())
        meta["settings"]["options"]["historyNodes"] = []
        for field, value in dict(axis=[0, 0, -1], nodeId=8, dampingNsM=999, deadbandMS=.01).items():
            meta["settings"]["stress"]["dampers"] = [{**damper, field: value}]
            with self.subTest(field=field), self.assertRaises(ValueError):
                compare(grid())
        with self.assertRaisesRegex(ValueError, "damper count"):
            inspect([sample(), device(peak_time_s=.4+(.8-.4)/2)],
                    expected_run=load_record(**request([]), load_rows=dict(supports=2, dampers=2)))

    def test_load_csv_and_retained_supports_must_agree(self):
        run, _ = recordings()
        receipt = run["support_histories"][0]
        receipt["full_modes"] = 4

        def compare(**changes):
            return inspect([sample(**changes)], expected_run=load_record(**request([5]), support_histories=[receipt]))

        self.assertFalse(compare()["review_required"])
        for change in (dict(node_id=7), dict(full_modes=3), dict(time_s=.21)):
            with self.assertRaises(ValueError):
                compare(**change)
        receipt["load_mode_check"] = "review"
        with self.assertRaises(ValueError):
            compare()


if __name__ == "__main__":
    unittest.main()

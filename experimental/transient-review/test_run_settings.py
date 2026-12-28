"""Synthetic request/response consistency checks, with and without recorded reactions."""
import hashlib
import io
import struct
import unittest

from check_loads import inspect
from test_check_loads import device, sample, timeline
from test_check_support_history import check, history, record
from test_expected_run import record as load_record


def request(supports):
    stress = dict(timeHistory=True, recordProbeMotion=True, modes=8, damping=.03, dampers=[])
    if supports:
        stress["recordSupportHistory"] = True
    return dict(settings=dict(event=dict(kind="pumpTrip", edgeId=7), options=dict(historyNodes=[5, 7], durationS=.75),
                              stress=stress), requested_supports=supports,
                resolved=dict(retainedModes=4, timeStepS=.4, steps=2, durationS=.75, lastSampleS=.8))


def recordings():
    rows = history()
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
        run["load_rows"]["supports"] = 4
        run["support_histories"].insert(0, dict(run["support_histories"][0], node_id=7))
        self.assertTrue(check(run, rows)["valid"])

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

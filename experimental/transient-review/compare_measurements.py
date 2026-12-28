"""Contrast one measured physical channel with a Water Hammer timeline export.

Exit 0 = computed with full coverage and no review flags, 1 = computed but needs review, 2 = rejected.
No exit code validates the model, accepts a measurement or authorizes anything.
Standard library only. Samples are never printed. See docs/CORE_FIELD_HISTORY.md.
"""
import argparse
import csv
import hashlib
import io
import json
import math
import re
import sys

import check_loads

CONTRACT = "piping-field-history/v1"
REPORT = "piping-field-comparison/v1"
OVERLAY = "piping-measurements/v1"
TRACE = ("run_id", "network_sha256", "condition_id", "event", "event_edge_id")
CONSTANT = TRACE + ("probe_node_id", "stress_verified", "stress_issues")
# Channel -> the only reference frame in which the export states it.
CHANNELS = {
    "head_m": "totalHeadModelDatum",
    "probe_ux_m": "plantAxesFromSolveStart",
    "probe_uy_m": "plantAxesFromSolveStart",
    "probe_uz_m": "plantAxesFromSolveStart",
}
# Present in the export but not a measurable point quantity.
NOT_COMPARABLE = {
    "network_max_displacement_m": "network-wide maximum, not a point",
    "network_governing_ratio": "network-wide stress ratio, not a point",
    "probe_displacement_m": "unsigned norm, a signed residual is undefined",
}
FIELDS = {"format", "run_id", "network_sha256", "probe_node_id", "probe_point", "channel",
          "unit", "reference", "time_origin", "source", "samples"}
DECIMAL = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?")
SCOPE = ("Numerical contrast of one channel with one solve. Not a validation, "
         "acceptance or industrial qualification of the model or the measurement.")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(text, what):
    require(isinstance(text, str) and DECIMAL.fullmatch(text), "invalid number in " + what)
    value = float(text)
    require(math.isfinite(value), "non-finite number in " + what)
    return value


def table(text, what):
    reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
    keys = reader.fieldnames
    require(keys and len(set(keys)) == len(keys), "missing or repeated headers in " + what)
    return reader, keys


def unique_keys(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "duplicate contract field")
    return data


def read_contract(text):
    def reject(token):
        raise ValueError("non-finite number in contract")

    data = json.loads(text, object_pairs_hook=unique_keys, parse_constant=reject)
    require(isinstance(data, dict) and data.get("format") == CONTRACT, "unsupported contract format")
    missing, extra = FIELDS - set(data), set(data) - FIELDS
    require(not missing, "contract lacks " + ", ".join(sorted(missing)))
    require(not extra, "unknown contract field " + ", ".join(sorted(extra)))
    for key in FIELDS - {"probe_node_id", "samples"}:
        require(type(data[key]) is str, "contract field " + key + " must be text")
    require(re.fullmatch("[0-9a-f]{32}", data["run_id"]), "invalid contract run_id")
    require(re.fullmatch("[0-9a-f]{64}", data["network_sha256"]), "invalid contract network_sha256")
    require(type(data["probe_node_id"]) is int and data["probe_node_id"] >= 0, "invalid contract probe_node_id")
    require(type(data["samples"]) is int and data["samples"] >= 2, "contract needs two or more samples")
    channel = data["channel"]
    require(channel not in NOT_COMPARABLE,
            "channel is not comparable: " + NOT_COMPARABLE.get(channel, ""))
    require(channel in CHANNELS, "unknown channel")
    # Pressure, strain or acceleration cannot be converted here: the export
    # carries no density, elevation or section data.
    require(data["unit"] == "m", "unit must be m; convert before supplying, the export has no conversion data")
    require(data["reference"] == CHANNELS[channel], "reference does not belong to this channel")
    require(data["time_origin"] == "solveStart", "time_origin must be solveStart; the reader never shifts time")
    require(data["source"] in ("field", "synthetic"), "source must be field or synthetic")
    require(data["probe_point"] in ("node", "bendMidpoint"), "invalid probe_point")
    require(channel != "head_m" or data["probe_point"] == "node", "head belongs to the hydraulic node")
    return data


def read_timeline(text, contract, record=None):
    """Return the export identity, every time and the samples that state the channel."""
    channel = contract["channel"]
    reader, keys = table(text, "timeline")
    needed = ("time_s", "head_m", "head_recorded") + CONSTANT
    if record is not None:
        needed += ("network_governing_ratio",)
    absent = [k for k in needed if k not in keys]
    require(not absent, "timeline lacks " + ", ".join(absent) + "; an untraced export cannot be matched")
    motion = "probe_point" in keys
    if channel != "head_m":
        require(motion and channel in keys, "timeline has no motion for this probe")
    mass = check_loads.ModalColumns(record)
    identity, times, predicted, previous = None, [], [], None
    peak = 0.0
    for row in reader:
        require(None not in row and None not in row.values(), "ragged timeline")
        mass.check(row)
        current = {k: row[k] for k in CONSTANT + (("probe_point",) if motion else ())}
        identity = identity or current
        require(current == identity, "mixed runs, revisions, probes or stress evidence in timeline")
        t = number(row["time_s"], "timeline time")
        require(t == 0 if previous is None else t > previous, "invalid timeline origin or clock")
        previous = t
        times.append(t)
        if record is not None:
            ratio = number(row["network_governing_ratio"], "timeline stress ratio")
            require(ratio >= 0, "negative timeline stress ratio")
            peak = max(peak, ratio)
        recorded = row["head_recorded"]
        require(recorded in ("true", "false") and (recorded == "true") == bool(row["head_m"]),
                "contradictory head_recorded")
        if channel != "head_m" or recorded == "true":
            predicted.append((t, number(row[channel], "timeline " + channel)))
    require(len(times) >= 2 and identity, "missing timeline")
    require(re.fullmatch("[0-9a-f]{32}", identity["run_id"]) and
            re.fullmatch("[0-9a-f]{64}", identity["network_sha256"]), "missing timeline run identity")
    require(re.fullmatch(r"\d+", identity["probe_node_id"]), "invalid timeline probe")
    require(identity["condition_id"].strip() and identity["event"] in ("valveClosure", "pumpTrip")
            and re.fullmatch(r"[0-9]+", identity["event_edge_id"]), "invalid timeline event or condition")
    verified = identity["stress_verified"]
    codes = identity["stress_issues"].split("|") if identity["stress_issues"] else []
    require(verified in ("true", "false") and (verified == "true") == (not codes)
            and check_loads.valid_history_issues(codes), "missing or contradictory stress evidence")
    if record is not None:
        # Attribute the mass only after matching the saved run to the CSV.
        check_loads.match_identity(record, dict(identity, stress_verified=verified == "true",
                                                 event_edge_id=int(identity["event_edge_id"]),
                                                 network_peak_stress_ratio=peak))
        require(type(record["timeline_samples"]) is int and record["timeline_samples"] == len(times),
                "incomplete timeline for this run")
        dt = check_loads.check_request(record)
        if dt is not None:
            check_loads.check_timeline_motion(record, int(identity["probe_node_id"]), keys)
            probes = record["settings"]["options"]["historyNodes"]
            require(not probes or int(identity["probe_node_id"]) in probes, "unexpected timeline probe")
            require(all(t == i*dt for i, t in enumerate(times)), "timeline settings mismatch")
    return identity, times, predicted, mass


def read_measurement(text, contract):
    reader, keys = table(text, "measurement")
    require(keys == ["time_s", "value"], "measurement header must be exactly time_s,value")
    rows, previous = [], None
    for row in reader:
        require(None not in row and None not in row.values(), "ragged measurement")
        t = number(row["time_s"], "measurement time")
        require(t >= 0 and (previous is None or t > previous), "measurement times must increase from solve start")
        previous = t
        rows.append((t, number(row["value"], "measurement value")))
    require(len(rows) == contract["samples"], "measurement row count differs from the contract")
    return rows


def extreme(pairs, pick):
    """First occurrence of the extreme, as {value, time_s}."""
    t, v = pick(pairs, key=lambda p: p[1])
    return {"value": v, "time_s": t}


def coverage(predicted, matched_times):
    runs, largest, start = 0, None, None
    last_matched = predicted[0][0]
    for i, (t, _) in enumerate(predicted):
        if t in matched_times:
            if start is not None:
                span = (last_matched, t)
                if largest is None or span[1] - span[0] > largest[1] - largest[0]:
                    largest = span
                start = None
            last_matched = t
        elif start is None:
            runs, start = runs + 1, i
    if start is not None:
        span = (last_matched, predicted[-1][0])
        if largest is None or span[1] - span[0] > largest[1] - largest[0]:
            largest = span
    ordered = sorted(matched_times)
    return {
        "predicted_samples": len(predicted),
        "matched_samples": len(ordered),
        "fraction": len(ordered) / len(predicted),
        "first_matched_time_s": ordered[0],
        "last_matched_time_s": ordered[-1],
        "uncovered_runs": runs,
        "largest_gap_s": largest[1] - largest[0] if largest else 0.0,
        "largest_gap_start_s": largest[0] if largest else None,
        "largest_gap_end_s": largest[1] if largest else None,
    }


def compare(timeline_text, measurement_text, contract_text, expected_run_text=None):
    """Return (aggregate report, validated [time, measured, predicted] samples)."""
    contract = read_contract(contract_text)
    record = None
    if expected_run_text is not None:
        record = json.loads(expected_run_text, object_pairs_hook=check_loads.unique_keys)
        require(isinstance(record, dict) and record.get("format") == "piping-load-review/v1",
                "unsupported run record")
    identity, times, predicted, mass = read_timeline(timeline_text, contract, record)
    evidence, modal_review = check_loads.modal_evidence(record, mass)
    for key in ("run_id", "network_sha256"):
        require(contract[key] == identity[key], "contract " + key + " differs from the export")
    require(contract["probe_node_id"] == int(identity["probe_node_id"]), "contract probe differs from the export")
    if contract["channel"] != "head_m":
        require(contract["probe_point"] == identity["probe_point"], "contract probe_point differs from the export")
    measured = read_measurement(measurement_text, contract)
    require(len(predicted) >= 2, "export states fewer than two samples of this channel")
    lookup = dict(predicted)
    samples = []
    for t, value in measured:
        # Exact equality only. A near time is a different instant.
        require(t in lookup, "measured time absent from the export for this channel; no interpolation")
        samples.append([t, value, lookup[t]])
    residual = [(t, m - p) for t, m, p in samples]
    values = [r for _, r in residual]
    high, low = extreme(residual, max), extreme(residual, min)
    require(all(math.isfinite(v * v) for v in values), "residual exceeds numeric range")
    # The cursor and CLI both visit the earliest maximum in an absolute tie.
    peak = max((high, low), key=lambda row: (abs(row["value"]), -row["time_s"]))
    cover = coverage(predicted, {t for t, _, _ in samples})
    whole = {"max": extreme(predicted, max), "min": extreme(predicted, min)}
    matched = {t for t, _, _ in samples}
    require(identity["condition_id"].strip() and identity["event"] in ("valveClosure", "pumpTrip")
            and re.fullmatch(r"[0-9]+", identity["event_edge_id"]), "invalid timeline event or condition")
    verified = identity["stress_verified"] == "true"
    complete = cover["matched_samples"] == cover["predicted_samples"]
    report = {
        "format": REPORT,
        **{k: identity[k] for k in TRACE},
        "event_edge_id": int(identity["event_edge_id"]),
        "probe_node_id": contract["probe_node_id"],
        "probe_point": contract["probe_point"],
        "channel": contract["channel"],
        "unit": contract["unit"],
        "reference": contract["reference"],
        "time_origin": contract["time_origin"],
        "source": contract["source"],
        "timeline_samples": len(times),
        "coverage": cover,
        "residual": {
            "definition": "measured - predicted",
            "mean": math.fsum(values) / len(values),
            "rms": math.sqrt(math.fsum(v * v for v in values) / len(values)),
            "max": high,
            "min": low,
            "peak_abs": {"value": peak["value"], "time_s": peak["time_s"]},
        },
        "measured_peaks": {"max": extreme([(t, m) for t, m, _ in samples], max),
                           "min": extreme([(t, m) for t, m, _ in samples], min)},
        "predicted_peaks_matched": {"max": extreme([(t, p) for t, _, p in samples], max),
                                    "min": extreme([(t, p) for t, _, p in samples], min)},
        "predicted_peaks_export": {k: dict(v, measured=v["time_s"] in matched) for k, v in whole.items()},
        "stress_verified": verified,
        "stress_issues": identity["stress_issues"].split("|") if identity["stress_issues"] else [],
        **evidence,
        "review_required": not (complete and verified) or modal_review,
        "industrial_validation": False,
        "scope": SCOPE,
    }
    if record is not None:
        report["expected_run_matched"] = True
    if contract["source"] == "synthetic":
        report["evidence"] = "syntheticOnly"
    return report, samples


def overlay(report, samples):
    return {"format": OVERLAY, **{k: report[k] for k in ("run_id", "network_sha256", "probe_node_id",
                                                         "probe_point", "channel")},
            "synthetic": report["source"] == "synthetic", "samples": samples}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("--timeline", "--measurement", "--contract"):
        parser.add_argument(flag, action="append", required=True)
    parser.add_argument("--expect-run", action="append",
                        help="match a retained run JSON for modal mass evidence; missing evidence requires review")
    parser.add_argument("--overlay", action="append",
                        help="write the validated pairs to a new JSON file; never overwrites")
    args = parser.parse_args(argv)
    for name in ("timeline", "measurement", "contract", "overlay", "expect_run"):
        if len(getattr(args, name) or []) > 1:
            parser.error("supply only one --" + name.replace("_", "-"))
    try:
        texts, hashes = [], {}
        for name in ("timeline", "measurement", "contract", "expect_run"):
            if not getattr(args, name):
                continue
            with open(getattr(args, name)[0], "rb") as stream:
                raw = stream.read()
            hashes[name + "_sha256"] = hashlib.sha256(raw).hexdigest()
            texts.append(raw.decode("utf-8-sig"))
        report, samples = compare(*texts)
        report["inputs"] = hashes
        summary = json.dumps(report, indent=2, allow_nan=False)
        if args.overlay:
            # Mode x fails on an existing file, including a dangling link.
            with open(args.overlay[0], "x", encoding="utf-8") as stream:
                json.dump(overlay(report, samples), stream, separators=(",", ":"), allow_nan=False)
    except (KeyError, ValueError, TypeError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(f"Invalid field comparison: {error}", file=sys.stderr)
        return 2
    print(summary)
    return int(report["review_required"])


if __name__ == "__main__":
    sys.exit(main())

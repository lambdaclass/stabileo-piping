"""Read complete workbench load CSVs. Exit 0 = no flags, 1 = review, 2 = invalid.
No exit code authorizes load transfer or verifies support or device capacity.
"""
import argparse
import csv
import json
import math
import re
import sys

TRACE = ("run_id", "network_sha256", "condition_id", "event", "event_edge_id",
         "stress_verified", "stress_issues")
RUN = TRACE + ("network_peak_stress_ratio",)
# VerificationIssue in piping-stress/src/dynamics/transient.rs. A placeholder
# such as "unverified" signals that the export lacks the solver's evidence.
ISSUES = {"bilinearInitialStiffness", "sustainedContactFallback", "spanMeshLimit",
          "modeSensitive", "coarseTimeStep"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(value, signed=False):
    n = float(value)
    require(math.isfinite(n) and (signed or n >= 0), "invalid physical value")
    return n


def consistent(a, b):
    require(math.isclose(a, b, rel_tol=1e-10, abs_tol=1e-12), "inconsistent difference")


def bounded(value, maximum, message):
    require(value <= maximum * (1 + 1e-10) + 1e-12, message)


def check_peaks(low, high, delta):
    # The peak change cannot exceed the maximum simultaneous difference.
    # Compare at the scale of the peaks to allow for rounding of their norms.
    bounded(max(low, high), min(low, high) + delta, "peak change exceeds maximum difference")


def flagged(value, peak, floor, flag):
    limit = max(peak * 0.05, floor)
    # At the rounding boundary, retain the engine's strict comparison.
    require(flag in ("true", "false"), "missing comparison flag")
    if not math.isclose(limit, value, rel_tol=1e-12):
        require((value > limit) == (flag == "true"), "inconsistent threshold flag")
    return flag == "true"


def supports(rows):
    pairs = set()
    review = False
    modes = {(int(r["reduced_modes"]), int(r["full_modes"])) for r in rows}
    require(len(modes) == 1, "mixed modal bases")
    reduced, full = modes.pop()
    require(0 < reduced < full, "invalid mode counts")
    for r in rows:
        key = (int(r["node_id"]), r["quantity"])
        require(key[0] >= 0 and key not in pairs, "invalid or duplicate support")
        pairs.add(key)
        require((key[1], r["unit"]) in (("Force", "kN"), ("Moment", "kN·m")), "invalid units")
        number(r["time_s"])
        low, high = ([number(r[b + "_" + d], True) for d in "xyz"] for b in ("reduced", "full"))
        delta = number(r["difference_norm"])
        consistent(math.dist(low, high), delta)
        peak, previous = number(r["full_peak_norm"]), number(r["reduced_peak_norm"])
        for vector, maximum in ((low, previous), (high, peak)):
            bounded(math.hypot(*vector), maximum, "vector exceeds peak")
        check_peaks(previous, peak, delta)
        review |= flagged(delta, peak, 1e-6, r["vector_review"])
        review |= flagged(abs(previous - peak), peak, 1e-6, r["peak_review"])
    require(len(pairs) == 2 * len({node for node, _ in pairs}), "missing force or moment")
    return ("review" if review else "withinThreshold"), (reduced, full)


def dampers(rows):
    devices = {}
    fields = ("node_id", "axis_x", "axis_y", "axis_z", "damping_Ns_m", "deadband_m_s",
              "difference_time_s", "reduced_N", "full_N", "difference_N", "same_time_review",
              "peak_review", "mode_check")
    bases = {}
    for r in rows:
        device, basis, count = int(r["device"]), r["basis"], int(r["modes"])
        pair = devices.setdefault(device, {})
        require(device > 0 and basis in ("full", "reduced") and basis not in pair, "duplicate or invalid device basis")
        require(count > 0 and bases.setdefault(basis, count) == count, "mixed mode counts")
        require(int(r["node_id"]) >= 0 and number(r["damping_Ns_m"]) > 0, "invalid device")
        number(r["deadband_m_s"])
        require(math.hypot(*(number(r["axis_" + a], True) for a in "xyz")) > 0, "empty axis")
        number(r["peak_time_s"])
        number(r["dissipated_energy_J"])
        number(r["peak_force_on_pipe_N"], True)
        pair[basis] = r
    review = False
    # Repeated eigenfrequencies can eliminate the entire smaller basis.
    for pair in devices.values():
        require("full" in pair, "missing full basis")
        r = pair["full"]
        if "reduced" not in bases:
            require(len(pair) == 1 and r["mode_check"] == "Not compared" and
                    all(not r[k] for k in fields[6:-1]), "unexpected comparison without reduced basis")
            continue
        require("reduced" in pair and bases["reduced"] < bases["full"], "missing or invalid reduced basis")
        require(all(r[k] == pair["reduced"][k] for k in fields), "inconsistent device pair")
        time = number(r["difference_time_s"])
        delta = number(r["difference_N"])
        low, high = number(r["reduced_N"], True), number(r["full_N"], True)
        consistent(abs(high - low), delta)
        previous, peak = (number(pair[b]["peak_force_on_pipe_N"], True) for b in ("reduced", "full"))
        for basis, force, maximum in (("reduced", low, previous), ("full", high, peak)):
            row = pair[basis]
            bounded(abs(force), abs(maximum), "damper force exceeds peak")
            if time == number(row["peak_time_s"]):
                require(force == maximum, "wrong signed damper force at peak time")
        previous, peak = abs(previous), abs(peak)
        check_peaks(previous, peak, delta)
        changed = flagged(delta, peak, 0.001, r["same_time_review"])
        changed |= flagged(abs(previous - peak), peak, 0.001, r["peak_review"])
        require(r["mode_check"] == ("Review" if changed else "Within threshold"), "inconsistent device status")
        review |= changed
    if "reduced" not in bases:
        return "notCompared", (None, bases["full"])
    return ("review" if review else "withinThreshold"), (bases["reduced"], bases["full"])


def table(stream):
    reader = csv.DictReader(stream, strict=True)
    keys = reader.fieldnames
    require(keys and len(set(keys)) == len(keys), "missing or repeated headers")
    return reader


def timeline_check(stream, identity, support_times, device_times, dt=None):
    """Stream the structural grid. Store only the instants cited in the load CSVs."""
    previous, probe, peak, count = None, None, 0.0, 0
    for row in table(stream):
        require(None not in row and None not in row.values(), "ragged timeline")
        require(all(row[k] == identity[k] for k in TRACE), "mixed timeline run, revision or stress evidence")
        node = int(row["probe_node_id"])
        t = number(row["time_s"])
        if previous is None:
            require(t == 0 and node >= 0, "invalid timeline origin or probe")
            probe = node
        else:
            require(t > previous and node == probe, "invalid timeline clock or mixed probes")
            # Match the two midpoint expressions in transient.rs exactly.
            support_times.discard((previous + t) / 2)
            device_times.discard(previous + (t - previous) / 2)
        previous = t
        require(dt is None or t == count*dt, "timeline settings mismatch")
        peak = max(peak, number(row["network_governing_ratio"]))
        count += 1
    require(count >= 2, "missing structural timeline")
    require(peak == number(identity["network_peak_stress_ratio"]), "inconsistent timeline peak stress ratio")
    require(not support_times and not device_times, "load time outside structural midpoints")
    return {"probe_node_id": probe, "samples": count}


def unique_keys(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "duplicate run record field")
    return data


def finite(x):
    return type(x) in (int, float) and math.isfinite(x)


def check_liquid(record, settings, options):
    """Compare the declared source with the actual liquid used for surge and thrust."""
    require(isinstance(options, dict), "invalid surge options")
    freeze = options.get("freezeLiquid", False)
    require(type(freeze) is bool, "invalid freezeLiquid switch")
    if not freeze and "liquid_basis" not in record and "frozen_liquid" not in record:
        return  # Run settings predate liquid evidence.

    basis = record.get("liquid_basis")
    source = "uniformOperatingState" if freeze else "projectConstants"
    require(isinstance(basis, dict) and basis.get("source") == source
            and ("frozen_liquid" in record) == freeze, "inconsistent liquid source")
    fields = ("densityKgM3", "dynamicViscosityPaS", "vaporPressurePa")
    require(all(finite(basis.get(k)) for k in fields) and basis["densityKgM3"] > 0
            and basis["dynamicViscosityPaS"] > 0 and basis["vaporPressurePa"] >= 0,
            "invalid liquid basis")
    if not freeze:
        return

    hydraulics, state = settings.get("hydraulicOptions"), record["frozen_liquid"]
    require(isinstance(hydraulics, dict) and hydraulics.get("useFluidProperties") is True,
            "frozen liquid requires hydraulic property evaluation")
    require(isinstance(state, dict) and finite(state.get("temperatureC"))
            and finite(state.get("pressureAbsPa")) and state["pressureAbsPa"] > 0,
            "invalid frozen liquid state")
    for k in ("temperatureC", "pressureAbsPa"):
        if hydraulics.get(k) is not None:
            require(finite(hydraulics[k]) and hydraulics[k] == state[k], "inconsistent frozen liquid state")
    props = state.get("properties")
    require(isinstance(props, dict) and all(finite(props.get(k)) and props[k] == basis[k] for k in fields),
            "frozen liquid differs from hydraulic basis")


def check_request(record):
    """Legacy records lack run settings and liquid evidence."""
    require("support_history_error" not in record, "incomplete support histories")
    fields = {"settings", "requested_supports", "resolved"}
    if fields.isdisjoint(record) and "liquid_basis" not in record and "frozen_liquid" not in record:
        return None
    require(fields <= record.keys(), "incomplete run settings")

    def integer(x, minimum=0):
        return type(x) is int and minimum <= x < 2**53

    settings = record["settings"]
    event, options, stress = (settings[k] for k in ("event", "options", "stress"))
    check_liquid(record, settings, options)
    require(event["kind"] == record["event"] and integer(event["edgeId"])
            and event["edgeId"] == record["event_edge_id"], "event settings mismatch")
    if event["kind"] == "valveClosure":
        require(finite(event["closureTimeS"]) and event["closureTimeS"] >= 0, "invalid valve settings")
    probes, requested = options["historyNodes"], record["requested_supports"]
    for ids in (probes, requested):
        require(type(ids) is list and all(integer(n) for n in ids) and len(ids) == len(set(ids)),
                "invalid or duplicate requested nodes")
    require(set(requested) <= set(probes) and stress["timeHistory"] is True
            and stress.get("recordSupportHistory", False) is bool(requested),
            "contradictory support request")
    require(integer(stress["modes"], 1) and finite(stress["damping"]) and 0 <= stress["damping"] < 1,
            "invalid modal settings")
    grid = record["resolved"]
    retained = grid["retainedModes"]
    require(integer(retained, 1) and retained <= stress["modes"], "invalid retained mode count")
    dt, steps, duration, end = (grid[k] for k in ("timeStepS", "steps", "durationS", "lastSampleS"))
    # Structural history records every step. The last boundary can exceed
    # the requested duration, unlike a grid compressed to fit the request.
    require(integer(steps, 1) and steps + 1 == record["timeline_samples"]
            and all(finite(x) and x > 0 for x in (dt, duration, end))
            and steps == max(1, math.ceil(duration/dt)) and end == steps*dt
            and finite(options.get("durationS", duration)) and options.get("durationS", duration) == duration,
            "inconsistent resolved clock")
    onset = record["hydraulics"]["separation_time_s"]
    require(onset is None or onset <= end, "separation after final sample")
    receipts = record.get("support_histories", [])
    require(type(receipts) is list and bool(requested) == ("support_histories" in record)
            and len(receipts) == len(requested), "incomplete support histories")
    seen = set()
    for h in receipts:
        n = h["node_id"]
        require(integer(n) and n in requested and n not in seen and integer(h["rows"], 1)
                and h["rows"] == steps and re.fullmatch("[0-9a-f]{64}", h["on_pipe_sha256"]),
                "unexpected or incomplete support receipt")
        require(integer(h["full_modes"], 1) and h["full_modes"] == retained
                and h["load_mode_check"] in ("withinThreshold", "review", "notCompared", "unknown")
                and all(h[k] == receipts[0][k] for k in ("full_modes", "load_mode_check")),
                "inconsistent modal receipt")
        seen.add(n)
    devices = stress["dampers"]
    require(type(devices) is list and record["load_rows"]["dampers"] in (len(devices), 2*len(devices)),
            "inconsistent damper count")
    for d in devices:
        axis = d["axis"]
        require(integer(d["nodeId"]) and type(axis) is list and len(axis) == 3
                and all(finite(x) for x in axis) and any(axis) and finite(d["dampingNsM"])
                and d["dampingNsM"] > 0 and finite(d["deadbandMS"]) and d["deadbandMS"] >= 0,
                "invalid damper settings")
    return dt


def match_record(record, identity, counts, families, modes, checks):
    """Check an independently retained run record, including the expected load families."""
    for key in RUN:
        value = record[key]
        # JSON has one numeric type. Never let true compare equal to 1.
        expected = identity[key]
        valid_type = type(value) is type(expected) or (type(expected) is float and type(value) is int)
        require(valid_type and value == expected, "run record mismatch for " + key)
    rows = record["load_rows"]
    require(isinstance(rows, dict) and all(type(n) is int for n in rows.values()) and rows == counts,
            "missing or unexpected load rows for this run")
    samples = record["timeline_samples"]
    require(type(samples) is int and samples >= 2, "invalid run sample count")
    if "timeline" in identity:
        require(samples == identity["timeline"]["samples"], "incomplete timeline for this run")
    flags = record["hydraulics"]
    require(isinstance(flags, dict) and type(flags["pass"]) is bool and type(flags["column_separation"]) is bool
            and all(type(flags[k]) is int and flags[k] >= 0 for k in ("warnings", "violations")),
            "invalid hydraulic flags")
    time = flags["separation_time_s"]
    require((flags["column_separation"] and type(time) in (int, float) and math.isfinite(time) and time >= 0)
            or (not flags["column_separation"] and time is None), "invalid separation time")
    if "settings" in record:
        settings = record["settings"]
        probes = settings["options"]["historyNodes"]
        if "timeline" in identity and probes:
            require(identity["timeline"]["probe_node_id"] in probes, "unexpected timeline probe")
        require(modes[1] == record["resolved"]["retainedModes"], "unexpected modal count")
        nodes = {int(row["node_id"]) for row in families.get("supports", [])}
        for receipt in record.get("support_histories", []):
            require(receipt["full_modes"] == modes[1] and receipt["load_mode_check"] ==
                    checks.get("supports", "notCompared") and (not nodes or receipt["node_id"] in nodes),
                    "support comparison mismatch")
        devices = settings["stress"]["dampers"]
        full = {int(r["device"]): r for r in families.get("dampers", []) if r["basis"] == "full"}
        require(set(full) == set(range(1, len(devices)+1)), "missing or unexpected damper")
        for i, d in enumerate(devices, 1):
            row = full[i]
            require(int(row["node_id"]) == d["nodeId"] and float(row["damping_Ns_m"]) == d["dampingNsM"]
                    and float(row["deadband_m_s"]) == d["deadbandMS"]
                    and [float(row["axis_"+a]) for a in "xyz"] == d["axis"], "damper settings mismatch")
    return {k: flags[k] for k in ("pass", "warnings", "violations", "column_separation", "separation_time_s")}


def inspect(files, timeline=None, expected_run=None):
    identity, checks, modes = None, {}, None
    families, dt = {}, None
    if expected_run is not None:
        record = json.load(expected_run, object_pairs_hook=unique_keys)
        require(isinstance(record, dict) and record.get("format") == "piping-load-review/v1",
                "unsupported run record")
        dt = check_request(record)
    counts = {"supports": 0, "dampers": 0}
    support_times, device_times = set(), set()
    for stream in files:
        reader = table(stream)
        rows = list(reader)
        require(rows and all(None not in r and None not in r.values() for r in rows), "empty or ragged export")
        family = "dampers" if "device" in reader.fieldnames else "supports"
        require(family not in checks, "duplicate load family")
        counts[family] = len(rows)
        families[family] = rows
        for row in rows:
            current = {key: row[key] for key in RUN}
            identity = identity or current
            require(current == identity, "mixed runs, revisions or stress evidence")
            require(int(row["export_rows"]) == len(rows), "incomplete export")
        status, bases = (dampers if family == "dampers" else supports)(rows)
        require(modes is None or modes == bases, "mixed modal bases across load families")
        modes = bases
        if timeline is not None or dt is not None:
            if family == "supports":
                support_times.update(number(r["time_s"]) for r in rows)
            else:
                device_times.update(number(r["peak_time_s"]) for r in rows)
                device_times.update(number(r["difference_time_s"]) for r in rows if r["difference_time_s"])
        require(all(r["load_mode_check"] == status for r in rows), "missing or contradictory aggregate check")
        checks[family] = status
    require(identity and re.fullmatch("[0-9a-f]{32}", identity["run_id"]) and
            re.fullmatch("[0-9a-f]{64}", identity["network_sha256"]), "missing run identity")
    require(identity["condition_id"].strip() and identity["event"] in ("valveClosure", "pumpTrip")
            and int(identity["event_edge_id"]) >= 0, "invalid event or case")
    verified = identity["stress_verified"]
    issues = identity["stress_issues"].split("|") if identity["stress_issues"] else []
    require(verified in ("true", "false") and (verified == "true") == (not issues) and
            set(issues) <= ISSUES and len(issues) == len(set(issues)),
            "missing or contradictory stress evidence")
    require("modeSensitive" not in issues or modes[0] is not None, "mode sensitivity without reduced basis")
    if timeline is not None:
        identity["timeline"] = timeline_check(timeline, identity, support_times, device_times, dt)
    elif dt is not None:
        # Validate cited midpoints directly when no full timeline was supplied.
        for times in (support_times, device_times):
            for t in times:
                i = math.floor(t/dt)
                a, b = i*dt, (i+1)*dt
                midpoint = (a+b)/2 if times is support_times else a+(b-a)/2
                require(i < record["resolved"]["steps"] and t == midpoint, "load outside resolved midpoints")
    # Downstream JSON readers must never treat the non-empty string "false" as true.
    identity["stress_verified"] = verified == "true"
    identity["event_edge_id"] = int(identity["event_edge_id"])
    identity["network_peak_stress_ratio"] = number(identity["network_peak_stress_ratio"])
    over = identity["network_peak_stress_ratio"] > 1
    review = not identity["stress_verified"] or over or any(s != "withinThreshold" for s in checks.values())
    if expected_run is not None:
        flags = match_record(record, identity, counts, families, modes, checks)
        identity["expected_run_matched"] = True
        identity["hydraulics"] = flags
        review |= not flags["pass"] or bool(flags["warnings"] or flags["violations"] or flags["column_separation"])
    return {**identity, "over_limit": over, "comparisons": checks, "review_required": review,
            "scope": "Export consistency only. No load transfer or capacity approval."}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=argparse.FileType("r", encoding="utf-8-sig"))
    parser.add_argument("--timeline", type=argparse.FileType("r", encoding="utf-8-sig"), action="append",
                        help="cross-check a structural timeline from the same run")
    parser.add_argument("--expect-run", type=argparse.FileType("r", encoding="utf-8-sig"), action="append",
                        help="check all load CSVs against a separately retained workbench run record JSON")
    try:
        args = parser.parse_args()
        if args.timeline and len(args.timeline) > 1:
            parser.error("supply only one structural timeline")
        if args.expect_run and len(args.expect_run) > 1:
            parser.error("supply only one expected run")
        result = inspect(args.files, args.timeline[0] if args.timeline else None,
                         args.expect_run[0] if args.expect_run else None)
    except (KeyError, ValueError, TypeError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(f"Invalid load export: {error}", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(result, indent=2))
    sys.exit(int(result["review_required"]))

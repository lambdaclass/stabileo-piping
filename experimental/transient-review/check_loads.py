"""Read complete workbench load CSVs. Exit 0 = no flags, 1 = review, 2 = invalid.
No exit code authorizes load transfer or verifies support or device capacity.
"""
import argparse
import csv
import json
import math
import re
import sys

RUN = ("run_id", "network_sha256", "condition_id", "event", "event_edge_id",
       "network_peak_stress_ratio", "stress_verified", "stress_issues")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(value, signed=False):
    n = float(value)
    require(math.isfinite(n) and (signed or n >= 0), "invalid physical value")
    return n


def consistent(a, b):
    require(math.isclose(a, b, rel_tol=1e-10, abs_tol=1e-12), "inconsistent difference")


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
            require(math.hypot(*vector) <= maximum * (1 + 1e-10) + 1e-12, "vector exceeds peak")
        review |= flagged(delta, peak, 1e-6, r["vector_review"])
        review |= flagged(abs(previous - peak), peak, 1e-6, r["peak_review"])
    require(len(pairs) == 2 * len({node for node, _ in pairs}), "missing force or moment")
    return "review" if review else "withinThreshold"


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
        number(r["difference_time_s"])
        delta = number(r["difference_N"])
        consistent(abs(number(r["full_N"], True) - number(r["reduced_N"], True)), delta)
        peak, previous = (abs(number(pair[b]["peak_force_on_pipe_N"], True)) for b in ("full", "reduced"))
        changed = flagged(delta, peak, 0.001, r["same_time_review"])
        changed |= flagged(abs(previous - peak), peak, 0.001, r["peak_review"])
        require(r["mode_check"] == ("Review" if changed else "Within threshold"), "inconsistent device status")
        review |= changed
    if "reduced" not in bases:
        return "notCompared"
    return "review" if review else "withinThreshold"


def inspect(files):
    identity, checks = None, {}
    for stream in files:
        reader = csv.DictReader(stream, strict=True)
        keys = reader.fieldnames
        require(keys and len(set(keys)) == len(keys), "missing or repeated headers")
        rows = list(reader)
        require(rows and all(None not in r and None not in r.values() for r in rows), "empty or ragged export")
        family = "dampers" if "device" in keys else "supports"
        require(family not in checks, "duplicate load family")
        for row in rows:
            current = {key: row[key] for key in RUN}
            identity = identity or current
            require(current == identity, "mixed runs, revisions or stress evidence")
            require(int(row["export_rows"]) == len(rows), "incomplete export")
        status = (dampers if family == "dampers" else supports)(rows)
        require(all(r["load_mode_check"] == status for r in rows), "missing or contradictory aggregate check")
        checks[family] = status
    require(identity and re.fullmatch("[0-9a-f]{32}", identity["run_id"]) and
            re.fullmatch("[0-9a-f]{64}", identity["network_sha256"]), "missing run identity")
    require(identity["condition_id"].strip() and identity["event"] in ("valveClosure", "pumpTrip")
            and int(identity["event_edge_id"]) >= 0, "invalid event or case")
    verified = identity["stress_verified"]
    require(verified in ("true", "false") and (verified == "true") == (not identity["stress_issues"]),
            "missing or contradictory stress evidence")
    # Downstream JSON readers must never treat the non-empty string "false" as true.
    identity["stress_verified"] = verified == "true"
    identity["event_edge_id"] = int(identity["event_edge_id"])
    identity["network_peak_stress_ratio"] = number(identity["network_peak_stress_ratio"])
    over = identity["network_peak_stress_ratio"] > 1
    review = not identity["stress_verified"] or over or any(s != "withinThreshold" for s in checks.values())
    return {**identity, "over_limit": over, "comparisons": checks, "review_required": review,
            "scope": "Export consistency only. No load transfer or capacity approval."}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=argparse.FileType("r", encoding="utf-8-sig"))
    try:
        result = inspect(parser.parse_args().files)
    except (KeyError, ValueError, csv.Error, OSError, OverflowError) as error:
        print(f"Invalid load export: {error}", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(result, indent=2))
    sys.exit(int(result["review_required"]))

"""Compare one placement review to onStructure CSV, retained run and expected mapping.
Exit 0 = consistent files, 2 = invalid. This never approves a transfer or a design.
"""
from bisect import bisect_left
import csv
import io
import json
import math
import re
import sys

from check_loads import unique_keys
from check_support_history import (HEADER, Invalid, Parser, count, decimal, inspect as inspect_history,
                                   require, rows)

LABELS = ("|F|", "|M|", "Fx", "Fy", "Fz", "Mx", "My", "Mz")
CARDINAL = {0: (1, 0), 90: (0, 1), -90: (0, -1), 180: (-1, 0), -180: (-1, 0)}
SCOPE = "Dynamic input consistency only. No mapping, response or transfer approval."


def read_json(stream):
    return json.load(stream, object_pairs_hook=unique_keys, parse_float=decimal, parse_constant=decimal)


def number(x):
    require(type(x) in (int, float) and math.isfinite(x), "expected finite number")
    return float(x)


def vector(v, n):
    require(type(v) is list and len(v) == n, "invalid vector")
    return [number(x) for x in v]


def same(actual, expected):
    # Python normally considers False == 0 and True == 1.
    if type(expected) is float:
        return number(actual) == expected
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(same(actual[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(same(x, y) for x, y in zip(actual, expected))
    return actual == expected


def metadata(review, run, receipt, node, angle, arm, steps):
    # The retained condition and CSV are spreadsheet-escaped. The review is raw.
    require(isinstance(review["trace"], dict) and isinstance(review["trace"].get("condition"), str),
            "invalid condition")
    condition = review["trace"]["condition"]
    guarded = "'" + condition if re.match(r"[\s\ufeff]*[=+\-@＝＋－＠\t\r]", condition) else condition
    require(guarded == run["condition_id"], "condition mismatch")
    issues = run["stress_issues"]
    codes = issues.split("|") if issues else []
    if issues == "unverified":
        codes = None if review["checks"]["stressIssues"] is None else []
    h = run["hydraulics"]
    expected = dict(
        format="piping-receiver-placement/v1", reviewOnly=True, transferApproved=False,
        trace=dict(run=run["run_id"], revision=run["network_sha256"], condition=condition,
                   event=run["event"], edge=run["event_edge_id"]),
        loadSide="onStructure", axes="receiverXYZ", scope="dynamicOnly", support=receipt,
        components=["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
        checks=dict(hydraulicPass=h["pass"], columnSeparation=h["column_separation"],
                    separationTimeS=h["separation_time_s"], stressVerified=run["stress_verified"],
                    stressIssues=codes, modeCheck=receipt["load_mode_check"]),
        assumptions=dict(start="zeroRamp", between="linear", end="holdLast", receiver="Newmark",
                         staticLoadsIncluded=False, receiverMappingVerified=False, responseCalculated=False),
        placement=dict(nodeId=node, rotationZDeg=angle, receiverToSupportM=arm), steps=steps)
    computed = {"samples", "metrics", "durationS", "stepS", "firstMidpointS", "lastMidpointS"}
    require(set(review) == set(expected) | computed, "incorrect placement schema")
    for key, value in expected.items():
        require(same(review[key], value), "placement mismatch for " + key)


def mapped_samples(history, samples, angle, arm, duration):
    theta = angle * math.pi / 180
    c, s = CARDINAL.get(angle, (math.cos(theta), math.sin(theta)))
    a, b, d = arm
    times, loads = [], []
    end = tolerance = previous = 0.
    for row, sample in zip(rows(history), samples):
        t = decimal(row["time_s"])
        require(t - previous >= 1e-15, "unresolved midpoint")
        # m_i = (end_(i-1) + end_i)/2. Allow for rounding the midpoint
        # and subtracting the preceding boundary at each recurrence.
        end = 2*t - end
        tolerance += 2*math.ulp(t)
        require(math.isfinite(end) and end + tolerance > t, "invalid interval")
        previous = t
        time, *actual = vector(sample, 7)
        require(time == t, "mapped midpoint mismatch")
        x, y, z, u, v, w = (decimal(row[k]) for k in HEADER[3:9])
        fx, fy = c*x - s*y, s*x + c*y
        # Already onStructure. Rotate both triplets, then add r cross F
        # about the receiving node, with r in receiver axes in metres.
        expected = [fx, fy, z, c*u - s*v + b*z - d*fy, s*u + c*v + d*fx - a*z, w + a*fy - b*fx]
        # Only oblique rotations can differ across libm implementations.
        f = max(abs(x), abs(y))
        m = max(abs(u), abs(v), abs(d)*f)
        scales = (f, f, 0, m, m, max(abs(a), abs(b))*f)
        for got, want, scale in zip(actual, expected, scales):
            tol = 16*math.ulp(scale) if angle not in CARDINAL and scale else 0
            require(math.isfinite(want) and math.isfinite(tol) and abs(got-want) <= tol, "mapped load mismatch")
        times.append(t)
        # Resample the checked binary64 rows, keeping the exact browser
        # inputs in case trig rounding changes which tied peak is first.
        loads.append(actual)
    require(duration > times[-1] and abs(end-duration) <= tolerance, "duration mismatch")
    return times, loads, tolerance


def newmark(times, loads, steps, step):
    for k in range(steps + 1):
        t = k*step
        right = bisect_left(times, t)
        if right == len(times):
            yield t, loads[-1]
            continue
        left = times[right-1] if right else 0
        before = loads[right-1] if right else [0.]*6
        fraction = (t-left)/(times[right]-left)
        yield t, [(1-fraction)*a + fraction*b for a, b in zip(before, loads[right])]


def check_peaks(series, metrics, side):
    claims = [metric[side] for metric in metrics]
    instants = [number(p["timeS"]) for p in claims]
    best = [None]*8
    selected = [None]*8
    for t, row in series:
        values = [math.hypot(*row[:3]), math.hypot(*row[3:]), *row]
        for i, value in enumerate(values):
            if best[i] is None or abs(value) > abs(best[i][0]):
                best[i] = (value, t, row)
            if t == instants[i]:
                selected[i] = (value, row)
    for i, claim in enumerate(claims):
        require(set(claim) == {"timeS", "value", "components"} and selected[i], "invalid peak time or schema")
        value, row = selected[i]
        high, t, first = best[i]
        # Only hypot may round differently. Exact repeated vectors and
        # all component ties must retain their first occurrence.
        tol = 8*math.ulp(high) if i < 2 and high else 0
        axes = slice(3*i, 3*i+3)
        near_tie = (i < 2 and abs(high-value) <= tol and
                    list(map(abs, first[axes])) != list(map(abs, row[axes])))
        require(math.isfinite(high) and (instants[i] == t or near_tie), "wrong peak instant")
        require(vector(claim["components"], 6) == row and abs(number(claim["value"])-value) <= tol,
                "peak value or simultaneous vector mismatch")


def check_metrics(metrics, times, loads, steps, step):
    require(type(metrics) is list and len(metrics) == len(LABELS), "missing metrics")
    check_peaks(zip(times, loads), metrics, "source")
    check_peaks(newmark(times, loads, steps, step), metrics, "receiver")
    changes = 0
    for i, (label, metric) in enumerate(zip(LABELS, metrics)):
        unit = "kN·m" if i == 1 or i > 4 else "kN"
        require(set(metric) == {"label", "unit", "source", "receiver", "lossPercent", "oppositePeakSign"}
                and metric["label"] == label and metric["unit"] == unit, "metric schema mismatch")
        p, q = number(metric["source"]["value"]), number(metric["receiver"]["value"])
        opposite = i >= 2 and (p < 0 < q or q < 0 < p)
        require(metric["oppositePeakSign"] is opposite, "peak sign warning mismatch")
        changes += opposite
        loss = metric["lossPercent"]
        require(loss is None if p == 0 else number(loss) == 100*(1-abs(q)/abs(p)), "peak loss mismatch")
    return changes


def inspect(review_stream, history_stream, run_stream, support, node, angle, arm, steps):
    require(count(node, 1) and node <= 2147483647 and count(steps, 1) and steps <= 200000,
            "invalid receiver node or steps")
    angle, arm = number(angle), vector(arm, 3)
    require(abs(angle) <= 180, "invalid rotation")
    review = read_json(review_stream)
    # Both passes inspect the same snapshot, even if a file is replaced.
    history = io.StringIO(history_stream.read(), newline="")
    record = io.StringIO(run_stream.read())
    result = inspect_history(record, history, "onStructure", support)
    record.seek(0)
    run = read_json(record)
    receipt = next(h for h in run["support_histories"] if h["node_id"] == support)
    require(set(receipt) == {"node_id", "rows", "full_modes", "load_mode_check", "on_pipe_sha256"},
            "invalid support receipt")
    metadata(review, run, receipt, node, angle, arm, steps)
    samples = review["samples"]
    require(type(samples) is list and len(samples) == receipt["rows"], "incomplete mapped history")
    duration = number(review["durationS"])
    history.seek(0)
    times, loads, tolerance = mapped_samples(history, samples, angle, arm, duration)
    step = duration/steps
    require(step > 0 and number(review["stepS"]) == step and number(review["firstMidpointS"]) == times[0]
            and number(review["lastMidpointS"]) == times[-1], "clock mismatch")
    changes = check_metrics(review["metrics"], times, loads, steps, step)
    for key in ("node_id", "sample_matched"):
        del result[key]
    result["review_required"] |= bool(changes)
    return dict(result, scope=SCOPE, receiver_steps=steps, metrics=len(LABELS), opposite_peak_signs=changes,
                duration_check="midpoint recurrence", duration_tolerance_s=tolerance, review_only=True)


def main(argv=None):
    parser = Parser(description=__doc__, allow_abbrev=False)
    for flag in ("--review", "--history", "--run", "--support", "--node", "--angle-deg", "--steps"):
        parser.add_argument(flag, required=True, action="append")
    parser.add_argument("--offset-m", required=True, action="append", nargs=3, metavar=("X", "Y", "Z"))
    try:
        args = parser.parse_args(argv)
        require(all(len(v) == 1 for v in vars(args).values()), "duplicate argument")
        require(all(re.fullmatch("[0-9]+", v[0]) for v in (args.support, args.node, args.steps)), "invalid integer")

        def read(path):
            return open(path[0], encoding="utf-8-sig", newline="")

        with read(args.review) as review, read(args.history) as history, read(args.run) as run:
            result = inspect(review, history, run, int(args.support[0]), int(args.node[0]),
                             decimal(args.angle_deg[0]), [decimal(x) for x in args.offset_m[0]], int(args.steps[0]))
    except (KeyError, TypeError, ValueError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(json.dumps(dict(valid=False, review_only=True, transfer_authorized=False, scope=SCOPE,
                              error=str(error) if isinstance(error, Invalid) else "invalid input")))
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

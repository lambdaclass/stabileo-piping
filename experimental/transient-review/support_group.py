"""Compare a group review to independent run, network and onStructure histories.
Supply --support and --history once per selected support, in any order.
--network requires the exact captured bytes. --origin-m is the expected
common origin in plant XYZ metres.
Exit 0 = consistent files, 2 = invalid. No transfer or design approval.
"""
from contextlib import ExitStack
import csv
import hashlib
import io
import json
import re
import sys

from check_support_history import (HEADER, Invalid, Parser, count, decimal, inspect as inspect_history,
                                   require, rows)
from receiver_placement import LABELS, check_peaks, read_json, same, vector

SCOPE = "Simultaneous dynamic increments at selected supports only. No response or transfer approval."


def plant(snapshot, run, selected):
    # The retained hash covers the exact UTF-8 bytes of snapshotNetwork.
    require(hashlib.sha256(snapshot).hexdigest() == run["network_sha256"], "network fingerprint mismatch")
    network = read_json(io.StringIO(snapshot.decode("utf-8")))
    conditions = network["conditions"]
    require(type(conditions) is list, "invalid conditions")
    condition = conditions[0]["id"] if conditions else "DEFAULT"
    guarded = "'" + condition if re.match(r"[\s\ufeff]*[=+\-@＝＋－＠\t\r]", condition) else condition
    require(guarded == run["condition_id"], "network condition mismatch")

    edges = [e for e in network["edges"] if e["id"] == run["event_edge_id"]]
    require(len(edges) == 1 and count(edges[0]["id"]), "missing or ambiguous event edge")
    kind = edges[0]["kind"]
    require((run["event"] == "valveClosure" and kind["kind"] == "valve" and kind.get("open", True) is True)
            or (run["event"] == "pumpTrip" and kind["kind"] == "pump"), "network event mismatch")

    positions = {}
    for node in network["nodes"]:
        n = node["id"]
        if n in selected:
            require(count(n) and n not in positions, "invalid or duplicate support position")
            kind = node["support"]["kind"]
            if kind == "free":
                data = network.get("stressData", {})
                require(type(data) is dict and type(data.get("snubbers", {})) is dict, "invalid snubbers")
                snubbers = data.get("snubbers", {}).get(str(n), [])
                require(type(snubbers) is list and any(any(vector(s["direction"], 3)) for s in snubbers),
                        "expected a supported node")
            else:
                require(kind in ("anchor", "rest", "guide", "lineStop", "spring", "flexible"),
                        "expected a supported node")
            positions[n] = vector(node["position"], 3)
    require(set(positions) == set(selected), "missing support position")
    return condition, positions


def histories(streams, record, selected):
    sources = {}
    for stream in streams:
        # Discover identity from the CSV, then check every cell and hash
        # against the same retained run before using any load in a sum.
        history = io.StringIO(stream.read(), newline="")
        first = next(rows(history), None)
        require(first and re.fullmatch("[0-9]+", first["node_id"]), "missing history identity")
        node = int(first["node_id"])
        require(node in selected and node not in sources, "unexpected or duplicate history")
        history.seek(0)
        result = inspect_history(io.StringIO(record), history, "onStructure", node)
        history.seek(0)
        sources[node] = [[decimal(row[key]) for key in HEADER[2:9]] for row in rows(history)]
    require(set(sources) == set(selected), "missing selected history")
    return sources, result


def metadata(review, run, selected, positions, condition, origin):
    receipts = {h["node_id"]: h for h in run["support_histories"]}
    supports = []
    for n in selected:
        receipt = receipts[n]
        require(set(receipt) == {"node_id", "rows", "full_modes", "load_mode_check", "on_pipe_sha256"},
                "invalid support receipt")
        supports.append(dict(receipt, positionM=positions[n]))
    flags = run["hydraulics"]
    issues = run["stress_issues"]
    codes = issues.split("|") if issues else []
    if issues == "unverified":
        codes = None if review["checks"]["stressIssues"] is None else []
    expected = dict(
        format="piping-support-group/v1", reviewOnly=True, transferApproved=False,
        trace=dict(run=run["run_id"], revision=run["network_sha256"], condition=condition,
                   event=run["event"], edge=run["event_edge_id"]),
        loadSide="onStructure", axes="plantXYZ", scope="dynamicOnly", clock="midpoint",
        components=["Fx_kN", "Fy_kN", "Fz_kN", "Mx_kNm", "My_kNm", "Mz_kNm"],
        originM=origin, supports=supports,
        checks=dict(hydraulicPass=flags["pass"], columnSeparation=flags["column_separation"],
                    separationTimeS=flags["separation_time_s"], stressVerified=run["stress_verified"],
                    stressIssues=codes, modeCheck=supports[0]["load_mode_check"]),
        assumptions=dict(staticLoadsIncluded=False, responseCalculated=False, simultaneous=True))
    require(set(review) == set(expected) | {"samples", "peaks"}, "invalid group schema")
    for key, value in expected.items():
        require(same(review[key], value), "group mismatch for " + key)


def resultant(sources, selected, positions, origin, samples):
    require(type(samples) is list and len(samples) == len(sources[selected[0]]), "incomplete group history")
    arms = {n: [p-o for p, o in zip(positions[n], origin)] for n in selected}
    for i, sample in enumerate(samples):
        t, *actual = vector(sample, 7)
        total = [0.]*6
        for n in selected:
            time, fx, fy, fz, mx, my, mz = sources[n][i]
            require(t == time, "midpoint clock mismatch")
            x, y, z = arms[n]
            # The CSV already acts on the structure. Transport each moment
            # to the common origin before summing that same midpoint.
            load = [fx, fy, fz, mx + y*fz - z*fy, my + z*fx - x*fz, mz + x*fy - y*fx]
            total = [a+b for a, b in zip(total, load)]
        require(total == actual, "simultaneous resultant mismatch")
        yield t, total


def inspect(review_stream, history_streams, run_stream, network_stream, supports, origin):
    require(len(supports) in (2, 3) and all(count(n) for n in supports)
            and len(set(supports)) == len(supports), "expected two or three distinct supports")
    require(len(history_streams) == len(supports), "expected one CSV per support")
    selected = sorted(supports)
    origin = vector(origin, 3)
    record = run_stream.read()
    run = read_json(io.StringIO(record))
    sources, result = histories(history_streams, record, selected)
    condition, positions = plant(network_stream.read(), run, selected)
    review = read_json(review_stream)
    metadata(review, run, selected, positions, condition, origin)

    peaks = review["peaks"]
    require(type(peaks) is list and len(peaks) == len(LABELS), "missing group peaks")
    metrics = []
    for peak, label in zip(peaks, LABELS):
        unit = "kN·m" if "M" in label else "kN"
        require(set(peak) == {"label", "unit", "timeS", "value", "components"}
                and peak["label"] == label and peak["unit"] == unit, "invalid group peak schema")
        metrics.append(dict(source={k: peak[k] for k in ("timeS", "value", "components")}))
    check_peaks(resultant(sources, selected, positions, origin, review["samples"]), metrics, "source")

    # All histories carry identical run-level evidence. Count warnings once.
    del result["node_id"], result["sample_matched"]
    return dict(result, scope=SCOPE, review_only=True, network_matched=True, peaks=len(peaks),
                selected_supports=len(selected), recorded_supports=len(run["support_histories"]))


def main(argv=None):
    parser = Parser(description=__doc__, allow_abbrev=False)
    for flag in ("--review", "--history", "--run", "--network", "--support"):
        parser.add_argument(flag, action="append", required=True)
    parser.add_argument("--origin-m", nargs=3, action="append", required=True, metavar=("X", "Y", "Z"))
    try:
        args = parser.parse_args(argv)
        require(all(len(v) == 1 for v in (args.review, args.run, args.network, args.origin_m)), "duplicate argument")
        require(all(re.fullmatch("[0-9]+", s) for s in args.support), "invalid support")
        require(len(args.support) == len(args.history) in (2, 3), "expected two or three support histories")
        with ExitStack() as stack:
            def read(path):
                return stack.enter_context(open(path, encoding="utf-8-sig", newline=""))

            network = stack.enter_context(open(args.network[0], "rb"))
            result = inspect(read(args.review[0]), [read(path) for path in args.history], read(args.run[0]),
                             network, [int(s) for s in args.support], [decimal(x) for x in args.origin_m[0]])
    except (KeyError, TypeError, ValueError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(json.dumps(dict(valid=False, review_only=True, transfer_authorized=False, scope=SCOPE,
                              error=str(error) if isinstance(error, Invalid) else "invalid input")))
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

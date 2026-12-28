"""Check one complete dynamic support history against a separately retained run.
Exit 0 = no flags, 1 = review, 2 = invalid. No code authorizes load transfer.
"""
import argparse
from contextlib import ExitStack
import csv
import hashlib
import json
import math
import re
import struct
import sys

from check_loads import (DIAGNOSTIC_COLUMNS, MASS_COLUMNS, ModalColumns, check_request,
                         modal_evidence, unique_keys, valid_history_issues)

HEADER = ("node_id sample time_s fx_kn fy_kn fz_kn mx_knm my_knm mz_knm load_side axes scope "
          "clock full_modes history_rows export_rows hydraulic_pass column_separation separation_time_s "
          "stress_verified stress_issues load_mode_check review_only run_id network_sha256 condition_id "
          "event event_edge_id").split()
SIDES = ("onPipe", "onStructure")
MODAL = ("withinThreshold", "review", "notCompared", "unknown")
SCOPE = "Dynamic increments only. No load transfer or capacity approval."


class Invalid(ValueError):
    """Only fixed diagnostics may reach the report."""


def require(ok, diagnostic):
    if not ok:
        raise Invalid(diagnostic)


def count(value, minimum=0):
    return type(value) is int and minimum <= value < 2 ** 53


def physical(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def decimal(cell):
    require(re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?", cell), "invalid numeric cell")
    value = float(cell)
    require(math.isfinite(value) and (value or not re.search("[1-9]", cell.lower().split("e")[0])),
            "numeric cell out of range")
    return value


def retained(stream, node):
    r = json.load(stream, object_pairs_hook=unique_keys)
    require(isinstance(r, dict) and r.get("format") == "piping-load-review/v1"
            and "support_history_error" not in r, "unsupported or incomplete record")
    require(re.fullmatch("[0-9a-f]{32}", r["run_id"]) and re.fullmatch("[0-9a-f]{64}", r["network_sha256"])
            and isinstance(r["condition_id"], str) and r["condition_id"].strip()
            and r["event"] in ("valveClosure", "pumpTrip") and count(r["event_edge_id"]), "invalid run identity")
    samples, loads = r["timeline_samples"], r["load_rows"]
    require(count(samples, 2) and isinstance(loads, dict) and set(loads) == {"supports", "dampers"}
            and all(count(n) for n in loads.values()) and loads["supports"] % 2 == 0, "invalid run counts")
    flags = r["hydraulics"]
    require(type(flags["pass"]) is bool and type(flags["column_separation"]) is bool
            and count(flags["warnings"]) and count(flags["violations"]), "invalid hydraulic evidence")
    onset = flags["separation_time_s"]
    require(physical(onset) if flags["column_separation"] else onset is None, "invalid separation time")
    ratio = r["network_peak_stress_ratio"]
    require(ratio is None or physical(ratio), "invalid stress ratio")
    issues = r["stress_issues"]
    require(isinstance(issues, str) and r["stress_verified"] is (not issues), "inconsistent stress evidence")
    codes = issues.split("|") if issues else []
    require(valid_history_issues(codes), "invalid stress evidence")

    check_request(r)
    histories = r["support_histories"]
    require(isinstance(histories, list) and histories, "missing retained support histories")
    by_node = {}
    for h in histories:
        n = h["node_id"]
        require(count(n) and n not in by_node and count(h["rows"], 1) and h["rows"] == samples - 1
                and re.fullmatch("[0-9a-f]{64}", h["on_pipe_sha256"]), "invalid support record")
        require(count(h["full_modes"], 1) and h["load_mode_check"] in MODAL and
                all(h[k] == histories[0][k] for k in ("full_modes", "load_mode_check")), "invalid modal evidence")
        by_node[n] = h
    require(node in by_node, "expected support absent")
    h = by_node[node]
    if h["full_modes"] == 1 or h["load_mode_check"] == "notCompared":
        require("modeNotCompared" in codes, "missing modal stress hold")
    if "modeNotCompared" in codes:
        require(not loads["supports"] and "modeSensitive" not in codes and
                h["load_mode_check"] in ("notCompared", "unknown"), "unexpected modal comparison")
    elif h["load_mode_check"] != "unknown":
        require(h["full_modes"] > 1 and loads["supports"] >= 2 * len(histories), "missing modal comparison")
    return r, h


def rows(stream):
    reader = csv.reader(stream, strict=True)
    header = next(reader, None)
    require(header in (HEADER, HEADER + MASS_COLUMNS, HEADER + DIAGNOSTIC_COLUMNS,
                       HEADER + MASS_COLUMNS + DIAGNOSTIC_COLUMNS), "invalid history schema or units")
    for cells in reader:
        require(len(cells) == len(header), "ragged history")
        yield dict(zip(header, cells))


def inspect(expected_run, history, side, node, sample=None):
    require(side in SIDES and count(node), "invalid expected side or node")
    r, h = retained(expected_run, node)
    mass = ModalColumns(r)
    flags, total = r["hydraulics"], h["rows"]
    expected = dict(node_id=str(node), load_side=side, axes="plantXYZ", scope="dynamicOnly", clock="midpoint",
                    full_modes=str(h["full_modes"]), history_rows=str(total), export_rows=str(total),
                    hydraulic_pass=str(flags["pass"]).lower(), column_separation=str(flags["column_separation"]).lower(),
                    stress_verified=str(r["stress_verified"]).lower(), stress_issues=r["stress_issues"],
                    load_mode_check=h["load_mode_check"], review_only="true", event_edge_id=str(r["event_edge_id"]))
    for k in ("run_id", "network_sha256", "condition_id", "event"):
        expected[k] = r[k]
    selected = None
    if sample is not None:
        single = rows(sample)
        selected = next(single, None)
        require(selected and next(single, None) is None and selected["export_rows"] == "1", "expected one sample")
        mass.check(selected)
        selected["export_rows"] = str(total)

    digest = hashlib.sha256()
    sign = 1 if side == "onPipe" else -1
    dt = r["resolved"]["timeStepS"] if "resolved" in r else None
    previous, index = 0.0, 0
    for index, row in enumerate(rows(history), 1):
        mass.check(row)
        if index == 1:
            onset = row["separation_time_s"]
            require((decimal(onset) if onset else None) == flags["separation_time_s"], "separation time mismatch")
            expected["separation_time_s"] = onset
        require(index <= total and row["sample"] == str(index), "incomplete or unordered history")
        for key, value in expected.items():
            require(row[key] == value, "history mismatch for " + key)
        t = decimal(row["time_s"])
        require(t > previous, "invalid midpoint clock")
        if dt is not None:
            require(t == ((index-1)*dt + index*dt)/2, "resolved midpoint mismatch")
        previous = t
        # Match the browser's binary64 samples in pipe direction, including
        # both signed triplets. Both representations of zero map to +0.
        vector = [sign * decimal(row[k]) or 0.0 for k in HEADER[3:9]]
        require(all(math.isfinite(sum(x*x for x in v)) for v in (vector[:3], vector[3:])), "invalid vector norm")
        digest.update(struct.pack("<7d", t, *vector))
        if selected == row:
            selected = None
    require(index == total, "incomplete history")
    require(digest.hexdigest() == h["on_pipe_sha256"], "history clock or load mismatch")
    require(selected is None, "sample does not match history")

    ratio = r["network_peak_stress_ratio"]
    over = None if ratio is None else ratio > 1
    evidence, modal_review = modal_evidence(r, mass)
    review = (modal_review
              or over is not False or not r["stress_verified"] or h["load_mode_check"] != "withinThreshold"
              or not flags["pass"] or flags["column_separation"] or bool(flags["warnings"] or flags["violations"]))
    return dict(valid=True, expected_run_matched=True, node_id=node, load_side=side, history_rows=index,
                sample_matched=True if sample is not None else None, full_modes=h["full_modes"],
                load_mode_check=h["load_mode_check"], stress_verified=r["stress_verified"],
                stress_issues=r["stress_issues"], over_limit=over,
                hydraulic_pass=flags["pass"], column_separation=flags["column_separation"],
                warnings=flags["warnings"], violations=flags["violations"], review_required=review,
                transfer_authorized=False, scope=SCOPE, **evidence)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Invalid("invalid arguments")


def main(argv=None):
    parser = Parser(description=__doc__, allow_abbrev=False)
    for option in ("--expect-run", "--history", "--sample", "--node", "--side"):
        parser.add_argument(option, action="append", required=option != "--sample")
    try:
        args = parser.parse_args(argv)
        require(all(len(v or []) <= 1 for v in vars(args).values()), "duplicate argument")
        require(re.fullmatch("[0-9]+", args.node[0]), "invalid expected node")
        with ExitStack() as stack:
            def read(paths):
                return stack.enter_context(open(paths[0], encoding="utf-8-sig", newline="")) if paths else None
            report = inspect(read(args.expect_run), read(args.history), args.side[0], int(args.node[0]), read(args.sample))
    except (KeyError, ValueError, TypeError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(json.dumps(dict(valid=False, review_required=True, transfer_authorized=False, scope=SCOPE,
                              error=str(error) if isinstance(error, Invalid) else "invalid input")))
        return 2
    print(json.dumps(report, indent=2))
    return int(report["review_required"])


if __name__ == "__main__":
    sys.exit(main())

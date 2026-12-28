#!/usr/bin/env python3
"""Bounded timing of import and structural solve for imported plant models.

Standard library only. Drives an existing `piping-cli` binary, one process per
step, one model at a time. Every step has a wall-clock limit and an optional
memory limit; a step that exceeds either is killed and reported as incomplete.

    python3 experimental/plant-solve/plant_solve.py inventory --cli <piping-cli> --corpus <dir>
    python3 experimental/plant-solve/plant_solve.py run --cli <piping-cli> --corpus <dir>

The report carries sizes, times, memory and outcome classes. It never carries
file names, paths, geometry, node identifiers or solver messages unless
`--show-private` is given, and it makes no statement about code compliance.
"""

import argparse
import filecmp
import hashlib
import json
import math
import statistics
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import time

SCHEMA = "plant-solve/1"

IMPORT_COMMANDS = {".cii": "importCii", ".pcf": "importPcf"}

# Outcome of one model. The order is the order of the summary table.
OUTCOMES = (
    "completed",
    "unverified",
    "not-converged",
    "timeout",
    "memory-limit",
    "solve-error",
    "crashed",
    "import-timeout",
    "import-memory-limit",
    "import-error",
    "import-crashed",
    "skipped-budget",
    "import-only",
)

OUTCOME_CLASS = {
    "completed": "completed",
    "unverified": "unverified",
    "not-converged": "incomplete",
    "timeout": "incomplete",
    "memory-limit": "incomplete",
    "solve-error": "failed",
    "crashed": "failed",
    "import-timeout": "incomplete",
    "import-memory-limit": "incomplete",
    "import-error": "failed",
    "import-crashed": "failed",
    "skipped-budget": "not-run",
    "import-only": "not-run",
}

OUTCOME_MEANING = {
    "completed": "solve finished, reported convergence, carries the solver's floating-point "
    "certificate and no error-level solver diagnostic",
    "unverified": "solve finished and reported convergence, but without the floating-point "
    "certificate or with an error-level solver diagnostic",
    "not-converged": "solve finished and reported that it did not converge",
    "timeout": "solve killed at the time limit; no result",
    "memory-limit": "solve killed at the memory limit; no result",
    "solve-error": "the CLI answered with an error instead of a result",
    "crashed": "the solve process ended abnormally or printed no usable answer",
    "import-timeout": "import killed at the time limit",
    "import-memory-limit": "import killed at the memory limit",
    "import-error": "the CLI rejected the file",
    "import-crashed": "the import process ended abnormally or printed no usable answer",
    "skipped-budget": "not started: the remaining total budget could not cover its limits",
    "import-only": "imported; solve not requested",
}

DISCLAIMER = (
    "Timing and outcome classes only. 'completed' means the solver finished, reported "
    "convergence and bounded its own floating-point error. It is not a comparison with "
    "another program and not a statement of compliance with any code."
)


def maxrss_bytes(rusage):
    """ru_maxrss is bytes on macOS and kilobytes on Linux."""
    return rusage.ru_maxrss if sys.platform == "darwin" else rusage.ru_maxrss * 1024


def current_rss_bytes(pid):
    """Resident size of a live process, or None when it cannot be read."""
    try:
        with open(f"/proc/{pid}/statm") as handle:
            return int(handle.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError):
        pass
    try:
        out = subprocess.run(
            ["ps", "-o", "rss=", "-p", str(pid)],
            capture_output=True, text=True, timeout=5,
        ).stdout.strip()
        return int(out) * 1024 if out else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def can_pin_cpus():
    return hasattr(os, "sched_setaffinity")


def pin_to(cpus):
    """Restrict this process, and so the child it becomes, to its first `cpus` processors."""
    allowed = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, set(allowed[:cpus]))


def run_bounded(argv, stdout_path, timeout_s, max_memory_bytes=None, env=None, poll_s=0.02,
                cpus=None):
    """Run one process with a wall-clock limit and an optional resident-memory limit.

    Returns wall time, CPU time, peak resident memory as the kernel accounted it, and
    how the process ended: "exited", "timeout" or "memory-limit". The memory limit is
    sampled, so a short spike between samples can exceed it before the kill.
    """
    with open(stdout_path, "wb") as out:
        start = time.monotonic()
        proc = subprocess.Popen(
            argv, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.DEVNULL,
            env=env, start_new_session=True,
            preexec_fn=(lambda: pin_to(cpus)) if cpus and can_pin_cpus() else None,
        )
    ended = "exited"
    next_memory_check = start
    status = None
    rusage = None
    while True:
        pid, status, rusage = os.wait4(proc.pid, os.WNOHANG)
        if pid != 0:
            break
        now = time.monotonic()
        if ended == "exited":
            if now - start >= timeout_s:
                ended = "timeout"
            elif max_memory_bytes is not None and now >= next_memory_check:
                next_memory_check = now + 0.25
                rss = current_rss_bytes(proc.pid)
                if rss is not None and rss > max_memory_bytes:
                    ended = "memory-limit"
            if ended != "exited":
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    pass
        time.sleep(poll_s)
    wall = time.monotonic() - start
    proc.returncode = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (
        os.WEXITSTATUS(status) if os.WIFEXITED(status) else -os.WTERMSIG(status)
    )
    return {
        "ended": ended,
        "exitCode": proc.returncode,
        "wallS": wall,
        "cpuS": rusage.ru_utime + rusage.ru_stime,
        "peakRssBytes": maxrss_bytes(rusage),
    }


def read_answer(path):
    """The CLI answer as (status, data, message); status is None when it is not usable JSON."""
    try:
        with open(path, "rb") as handle:
            answer = json.loads(handle.read().decode("utf-8", errors="replace"))
    except (OSError, ValueError):
        return None, None, None
    if not isinstance(answer, dict) or answer.get("status") not in ("ok", "error"):
        return None, None, None
    data = answer.get("data")
    message = answer.get("message")
    return (answer["status"], data if isinstance(data, dict) else {},
            message if isinstance(message, str) else None)


def discover(corpus):
    """Importable files under the given files or directories, without duplicates.

    Labels are assigned by ascending size and then content hash, so they stay stable
    for a given corpus wherever it is mounted.
    """
    paths = []
    for root in corpus:
        if os.path.isfile(root):
            paths.append(root)
            continue
        for directory, _, names in os.walk(root):
            paths.extend(os.path.join(directory, name) for name in names)
    seen = {}
    for path in paths:
        extension = os.path.splitext(path)[1].lower()
        if extension not in IMPORT_COMMANDS:
            continue
        with open(path, "rb") as handle:
            digest = hashlib.sha256(handle.read()).hexdigest()
        if digest not in seen:
            seen[digest] = {
                "path": path,
                "sha256": digest,
                "bytes": os.path.getsize(path),
                "command": IMPORT_COMMANDS[extension],
                "format": extension[1:],
            }
    cases = sorted(seen.values(), key=lambda case: (case["bytes"], case["sha256"]))
    for index, case in enumerate(cases, start=1):
        case["label"] = f"case-{index:02d}"
    return cases


def step_report(step):
    return {
        "wallS": round(step["wallS"], 3),
        "cpuS": round(step["cpuS"], 3),
        # Above 1 the process ran on more than one processor at once.
        "cpuOverWall": round(step["cpuS"] / step["wallS"], 2) if step["wallS"] > 0 else None,
        "peakRssMiB": round(step["peakRssBytes"] / 2**20, 1),
    }


def count_by(items, key):
    counts = {}
    for item in items:
        value = item.get(key) if isinstance(item, dict) else None
        name = value if isinstance(value, str) else "unknown"
        counts[name] = counts.get(name, 0) + 1
    return dict(sorted(counts.items()))


def classify_solve(step, status, data):
    """Outcome of a solve step. See OUTCOME_MEANING."""
    if step["ended"] == "timeout":
        return "timeout"
    if step["ended"] == "memory-limit":
        return "memory-limit"
    if status is None or step["exitCode"] != 0 and status != "error":
        return "crashed"
    if status == "error":
        return "solve-error"
    if data.get("converged") is not True:
        return "not-converged"
    certificate = data.get("certificate")
    certified = isinstance(certificate, dict) and certificate.get("linearCertified") is True
    diagnostics = data.get("solverDiagnostics")
    diagnostics = diagnostics if isinstance(diagnostics, list) else []
    has_error = any(isinstance(d, dict) and d.get("severity") == "error" for d in diagnostics)
    return "completed" if certified and not has_error else "unverified"


def measure_case(case, cli, workdir, args, env, deadline):
    """Import and, unless import-only, solve one model. Returns its report row."""
    row = {"label": case["label"], "sha256Prefix": case["sha256"][:8], "format": case["format"],
           "fileBytes": case["bytes"]}
    if args.show_private:
        row["name"] = os.path.basename(case["path"])
    memory_limit = args.max_memory_mb * 2**20 if args.max_memory_mb else None

    needed = args.import_timeout + (0 if args.import_only else args.solve_timeout)
    if deadline is not None and time.monotonic() + needed > deadline:
        row["outcome"] = "skipped-budget"
        return row

    request = os.path.join(workdir, "request.json")
    answer = os.path.join(workdir, "answer.json")
    with open(case["path"], "rb") as handle:
        content = handle.read().decode("utf-8", errors="replace")
    with open(request, "w", encoding="utf-8") as handle:
        json.dump({"command": case["command"], "content": content}, handle)
    del content

    step = run_bounded([cli, "--input", request], answer, args.import_timeout, memory_limit, env,
                       cpus=args.cpus)
    row["import"] = step_report(step)
    status, data, message = read_answer(answer)
    if step["ended"] != "exited":
        row["outcome"] = "import-" + step["ended"]
        return row
    if status is None:
        row["outcome"] = "import-crashed"
        return row
    network = data.get("network")
    if status == "error" or not isinstance(network, dict):
        row["outcome"] = "import-error"
        if args.show_private and message:
            row["message"] = message
        return row

    edges = network.get("edges")
    nodes = network.get("nodes")
    conditions = network.get("conditions")
    warnings = data.get("warnings")
    row["model"] = {
        "nodes": len(nodes) if isinstance(nodes, list) else None,
        "edges": len(edges) if isinstance(edges, list) else None,
        "conditions": len(conditions) if isinstance(conditions, list) else None,
        "importWarnings": len(warnings) if isinstance(warnings, list) else None,
    }
    if args.import_only:
        row["outcome"] = "import-only"
        return row

    with open(request, "w", encoding="utf-8") as handle:
        json.dump({"command": "solveStress", "network": network}, handle)
    row["model"]["solveRequestBytes"] = os.path.getsize(request)
    del network, data

    def solve_summary(data):
        # Free large response objects after each run. Only aggregate counts survive.
        diagnostics = data.get("solverDiagnostics")
        diagnostics = diagnostics if isinstance(diagnostics, list) else []
        certificate = data.get("certificate")
        return {
            "converged": data.get("converged") is True,
            "floatingPointCertificate": isinstance(certificate, dict)
            and certificate.get("linearCertified") is True,
            "usedContact": data.get("usedNonlinearContact") is True,
            "answerBytes": os.path.getsize(answer),
            "warnings": len(data.get("warnings") or []),
            "solverDiagnosticsBySeverity": count_by(diagnostics, "severity"),
            "solverDiagnosticsByCode": count_by(diagnostics, "code"),
            "nodesWithUnverifiedSif": len(data.get("unverifiedSifNodes") or []),
        }

    runs = []
    for _ in range(args.repeat):
        if runs and deadline is not None and time.monotonic() + args.solve_timeout > deadline:
            break
        step = run_bounded([cli, "--input", request], answer, args.solve_timeout, memory_limit, env,
                           cpus=args.cpus)
        status, data, message = read_answer(answer)
        outcome = classify_solve(step, status, data)
        result = solve_summary(data) if status == "ok" else None
        del data
        digest = None
        if result and args.repeat > 1:
            fingerprint = hashlib.sha256()
            with open(answer, "rb") as response:
                for chunk in iter(lambda: response.read(1024 * 1024), b""):
                    fingerprint.update(chunk)
            digest = fingerprint.digest()
        runs.append((step, outcome, result, message, digest))
        if outcome != runs[0][1] or outcome in ("timeout", "memory-limit", "crashed"):
            break

    outcomes = sorted({run[1] for run in runs})
    outcome = max(outcomes, key=OUTCOMES.index)
    step, _, result, message, _ = min((r for r in runs if r[1] == outcome), key=lambda r: r[0]["wallS"])
    row["solve"] = step_report(step)
    row["solve"]["runs"] = len(runs)
    row["solve"]["wallSAll"] = [round(run[0]["wallS"], 3) for run in runs]
    row["solve"]["peakRssMiB"] = round(max(run[0]["peakRssBytes"] for run in runs) / 2**20, 1)
    if len(outcomes) > 1:
        row["solve"]["outcomesDiffer"] = outcomes
    if len(runs) > 1 and all(r[4] for r in runs):
        row["solve"]["identicalResponses"] = len({r[4] for r in runs}) == 1
    row["outcome"] = outcome
    if outcome == "solve-error" and args.show_private and message:
        row["message"] = message
    if outcome in ("completed", "unverified", "not-converged"):
        row["solve"]["result"] = result
    return row


def measure_pair(case, cli, workdir, args, env, deadline):
    """Compare the actual solve inputs and complete responses without retaining either."""
    row = measure_case(case, cli, workdir, args, env, deadline)
    with tempfile.TemporaryDirectory(dir=workdir) as other:
        base = measure_case(case, args.baseline, other, args, env, deadline)
        pair = {"outcome": base["outcome"], "solve": base.get("solve"),
                "identicalRequest": None, "identicalResponse": None}
        # Import errors, budget skips and killed processes can leave stale or
        # partial files, even two empty ones. Only compare complete exchanges.
        complete = ("completed", "unverified", "not-converged", "solve-error")
        if row["outcome"] in complete and base["outcome"] in complete:
            for name in ("request", "answer"):
                key = "identicalRequest" if name == "request" else "identicalResponse"
                pair[key] = filecmp.cmp(os.path.join(workdir, name + ".json"),
                                       os.path.join(other, name + ".json"), shallow=False)
        row["baseline"] = pair
    return row


def summarize(rows):
    outcomes = {name: 0 for name in OUTCOMES}
    classes = {}
    for row in rows:
        outcomes[row["outcome"]] += 1
        group = OUTCOME_CLASS[row["outcome"]]
        classes[group] = classes.get(group, 0) + 1
    finished = [row for row in rows if row["outcome"] in ("completed", "unverified", "not-converged")]
    solve_walls = sorted(row["solve"]["wallS"] for row in finished)
    return {
        "models": len(rows),
        "byClass": dict(sorted(classes.items())),
        "byOutcome": {name: count for name, count in outcomes.items() if count},
        "finishedSolves": len(finished),
        "finishedSolveWallS": {
            "min": solve_walls[0],
            "median": statistics.median(solve_walls),
            "max": solve_walls[-1],
        } if solve_walls else None,
        "peakRssMiBMax": max(
            [row[step]["peakRssMiB"] for row in rows for step in ("import", "solve") if step in row],
            default=None,
        ),
    }


def binary_identity(cli):
    with open(cli, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    return {
        "sha256Prefix": digest[:12],
        "bytes": os.path.getsize(cli),
        "modified": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(os.path.getmtime(cli))),
    }


def render_table(report):
    limits = report["limits"]
    lines = [
        f"binary {report['binary']['sha256Prefix']} modified {report['binary']['modified']}",
        f"limits: import {limits['importTimeoutS']} s, solve {limits['solveTimeoutS']} s, "
        f"memory {limits['maxMemoryMiB'] or 'none'} MiB, total budget {limits['budgetS'] or 'none'} s, "
        f"cpus {limits['cpus']} ({'pinned' if limits['cpuLimitEnforced'] else 'requested, not enforced'})",
        "",
        f"{'case':<8} {'kB':>6} {'edges':>6} {'cond':>4} {'imp s':>7} {'solve s':>8} "
        f"{'cpu s':>7} {'cpu/wall':>8} {'peak MiB':>8} {'contact':>7}  outcome",
    ]
    if "baseline" in report:
        lines.insert(1, f"baseline {report['baseline']['sha256Prefix']} (runs second)")
    for row in report["cases"]:
        model = row.get("model", {})
        solve = row.get("solve", {})
        result = solve.get("result", {})

        def cell(value, width, digits=None):
            if value is None:
                return f"{'-':>{width}}"
            return f"{value:>{width}.{digits}f}" if digits is not None else f"{value:>{width}}"

        peak = max([row[s]["peakRssMiB"] for s in ("import", "solve") if s in row], default=None)
        contact = {True: "yes", False: "no"}.get(result.get("usedContact"), "-")
        name = f"  {row['name']}" if "name" in row else ""
        lines.append(
            f"{row['label']:<8} {row['fileBytes'] / 1000:>6.0f} {cell(model.get('edges'), 6)} "
            f"{cell(model.get('conditions'), 4)} {cell(row.get('import', {}).get('wallS'), 7, 2)} "
            f"{cell(solve.get('wallS'), 8, 2)} {cell(solve.get('cpuS'), 7, 2)} {cell(solve.get('cpuOverWall'), 8, 2)} "
            f"{cell(peak, 8, 0)} "
            f"{contact:>7}  {row['outcome']}{name}"
        )
        if solve.get("identicalResponses") is False:
            lines.append("          review: repeated CLI responses differ")
        if "baseline" in row:
            pair = row["baseline"]
            ref = pair["solve"] or {}
            lines.append(
                f"          baseline {pair['outcome']}, {ref.get('wallS', '-')} s, "
                f"{ref.get('peakRssMiB', '-')} MiB, identical request {pair['identicalRequest']}, "
                f"identical response {pair['identicalResponse']}"
            )
    summary = report["summary"]
    lines += ["", "by class: " + ", ".join(f"{k} {v}" for k, v in summary["byClass"].items())]
    lines.append("by outcome: " + ", ".join(f"{k} {v}" for k, v in summary["byOutcome"].items()))
    walls = summary["finishedSolveWallS"]
    if walls:
        lines.append(
            f"finished solves: {summary['finishedSolves']}, wall min {walls['min']:.2f} s, "
            f"median {walls['median']:.2f} s, max {walls['max']:.2f} s"
        )
    lines.append(f"total wall {report['totalWallS']:.1f} s")
    lines += ["", DISCLAIMER]
    return "\n".join(lines)


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("mode", choices=("inventory", "run"),
                        help="inventory imports only; run imports and solves")
    parser.add_argument("--cli", required=True, help="path to an existing piping-cli binary")
    parser.add_argument("--baseline", help="run a second binary after each model and compare bytes")
    parser.add_argument("--corpus", required=True, nargs="+",
                        help="files or directories with .cii or .pcf models")
    parser.add_argument("--only", default="",
                        help="comma-separated labels from a previous inventory, e.g. case-03,case-20")
    parser.add_argument("--import-timeout", type=float, default=30.0, metavar="S")
    parser.add_argument("--solve-timeout", type=float, default=60.0, metavar="S")
    parser.add_argument("--max-memory-mb", type=float, default=0.0, metavar="MiB",
                        help="kill a step whose resident memory passes this value (0 = no limit)")
    parser.add_argument("--budget", type=float, default=420.0, metavar="S",
                        help="total wall budget; a model whose limits do not fit is skipped (0 = none)")
    parser.add_argument("--repeat", type=int, default=1, metavar="N",
                        help="solve each model N times and report the fastest")
    parser.add_argument("--cpus", type=int, default=1,
                        help="processors each step may use; pinned on Linux, elsewhere only "
                             "exported as RAYON_NUM_THREADS and OMP_NUM_THREADS")
    parser.add_argument("--json", default="", metavar="FILE", help="also write the report as JSON")
    parser.add_argument("--show-private", action="store_true",
                        help="include file names and CLI error messages; off by default so a "
                             "report can be shared")
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    if not all(map(math.isfinite, [args.import_timeout, args.solve_timeout, args.budget, args.max_memory_mb])):
        raise SystemExit("step and resource limits must be finite")
    for name in ("import_timeout", "solve_timeout"):
        if getattr(args, name) <= 0:
            raise SystemExit(f"--{name.replace('_', '-')} must be positive")
    if args.repeat < 1 or args.cpus < 1 or args.budget < 0 or args.max_memory_mb < 0:
        raise SystemExit("--repeat and --cpus must be at least 1; limits cannot be negative")
    args.import_only = args.mode == "inventory"

    cli = os.path.abspath(args.cli)
    if not (os.path.isfile(cli) and os.access(cli, os.X_OK)):
        raise SystemExit("--cli is not an executable file")
    if args.baseline is not None:
        if args.import_only or args.repeat != 1:
            raise SystemExit("--baseline requires run with --repeat 1")
        args.baseline = os.path.abspath(args.baseline)
        if not os.path.isfile(args.baseline) or not os.access(args.baseline, os.X_OK):
            raise SystemExit("--baseline is not an executable file")
    for root in args.corpus:
        if not os.path.exists(root):
            raise SystemExit("a --corpus entry does not exist")

    cases = discover(args.corpus)
    discovered = len(cases)
    if args.only:
        wanted = {label.strip() for label in args.only.split(",") if label.strip()}
        unknown = wanted - {case["label"] for case in cases}
        if unknown:
            raise SystemExit("unknown labels in --only: " + ", ".join(sorted(unknown)))
        cases = [case for case in cases if case["label"] in wanted]
    if not cases:
        raise SystemExit("no .cii or .pcf file found")

    env = dict(os.environ)
    for variable in ("RAYON_NUM_THREADS", "OMP_NUM_THREADS"):
        env[variable] = str(args.cpus)

    start = time.monotonic()
    deadline = start + args.budget if args.budget else None
    # Requests and answers hold the model. They live in a private directory and are removed.
    workdir = tempfile.mkdtemp(prefix="plant-solve-")
    rows = []
    measure = measure_pair if args.baseline else measure_case
    try:
        for case in cases:
            rows.append(measure(case, cli, workdir, args, env, deadline))
            print(f"{rows[-1]['label']}: {rows[-1]['outcome']}", file=sys.stderr, flush=True)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)

    report = {
        "schema": SCHEMA,
        "mode": args.mode,
        "disclaimer": DISCLAIMER,
        "outcomeMeaning": OUTCOME_MEANING,
        "binary": binary_identity(cli),
        "host": {"system": platform.system(), "machine": platform.machine(),
                 "logicalCpus": os.cpu_count()},
        "limits": {
            "importTimeoutS": args.import_timeout,
            "solveTimeoutS": args.solve_timeout,
            "maxMemoryMiB": args.max_memory_mb or None,
            "budgetS": args.budget or None,
            "cpus": args.cpus,
            "cpuLimitEnforced": can_pin_cpus(),
            "repeat": args.repeat,
        },
        "modelsDiscovered": discovered,
        "totalWallS": round(time.monotonic() - start, 1),
        "summary": summarize(rows),
        "cases": rows,
    }
    if args.baseline:
        report["baseline"] = binary_identity(args.baseline)
    print(render_table(report))
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2)
            handle.write("\n")
    not_ok = sum(1 for row in rows if OUTCOME_CLASS[row["outcome"]] in ("failed", "incomplete"))
    if args.baseline and any(
        r["baseline"]["identicalRequest"] is not True
        or r["baseline"]["identicalResponse"] is not True
        or r["baseline"]["outcome"] != r["outcome"] for r in rows
    ):
        return 1
    return 1 if not_ok or any(r.get("solve", {}).get("identicalResponses") is False for r in rows) else 0


if __name__ == "__main__":
    sys.exit(main())

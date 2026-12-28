"""Read-only control on the public --long pulse (Python 3.9+, no solver).

python3 -B sampling.py --pulse /path/to/pulse /path/to/existing/ccx-run sweep.log > sampling.json
sweep.log is the --nocapture output of flexible_support_after_unloading
with PIPING_LONG_TRACE=1. Only subdivision 1 has the same averaging span.

All vectors are signed (on pipe), in kN and kN m. All clocks are seconds.
Compare two sampling rules on the SAME fine CCX run against unchanged
Piping samples. The endpoint mean is not a time integral. No peak alignment,
change of mesh or time step, or pass/fail criterion is involved.
"""
import argparse
import json
import math
import sys
from pathlib import Path

MODES = (12, 32, 64, 80)
CHANNELS = ("N1_forceKn", "N4_forceKn", "N8_forceKn", "N1_momentKnm", "N8_momentKnm")


def require(ok, description):
    if not ok:
        raise ValueError(description)


def vectors(rows, n):
    require(len(rows) == n and all(len(v) == 3 and all(
        type(x) in (int, float) and math.isfinite(x) for x in v
    ) for v in rows), "Expected finite XYZ samples on the exact clock")
    return rows


def endpoint_means(even, n):
    # Even CCX increments correspond to t=DT,...,960*DT. Zero at t=0 is
    # specific to this initially unloaded, stationary, unstrained fixture.
    vectors(even, n)
    return [[(a+b)/2 for a,b in zip(left, right)]
            for left, right in zip([[0., 0., 0.]] + even[:-1], even)]


def reference(pulse, folder):
    # Keep the existing deck, log, ground RF, FRD cap, energy and clock checks.
    # Do not call three_axis.main() (it would write generated fixtures).
    require(__debug__, "Run without -O, the public reader uses assertions")
    argv = sys.argv
    sys.argv = ["three_axis.py", "--read-existing", "--long"]
    sys.path.insert(0, str(pulse))
    try:
        import three_axis as reader
        require(all(Path(mod.__file__).resolve().parent == pulse.resolve()
                    for mod in (reader, reader.base)), "Unexpected pulse reader")
        require(reader.LONG and reader.COUNT == 960 and reader.DT == .00125, "Wrong pulse")
        fine, checks = reader.case(str(folder / "reference"), 2, reader.DT / 2)
    finally:
        sys.path.pop(0)
        sys.argv = argv
    published = json.loads((pulse / "three-axis-long.json").read_text())
    control = json.loads((pulse / "three-axis-long-checks.json").read_text())
    n, dt = reader.COUNT, reader.DT
    require(checks == control["reference"], "Different fine-run diagnostics")
    require(published["midpointS"] == [(i*dt+(i+1)*dt)/2 for i in range(n)]
            and published["endS"] == [(i+1)*dt for i in range(n)], "Unexpected clock")
    require(reader.series(fine, 2) == published["series"], "Different public histories")
    # The published support vectors are increments 1,3,...,1919. Read the
    # actual 2,4,...,1920 increments, never averages of adjacent midpoints.
    even = reader.series(fine[1::2], 1)
    means = {key: endpoint_means(even[key], n) for key in CHANNELS}
    return published, means


def traces(lines, ref):
    selected = {}
    for line in lines:
        if not line.lstrip().startswith("{"):
            continue
        row = json.loads(line)
        require(row["format"] == "piping-three-axis-long/1", "Wrong trace format")
        sub = row["subdivision"]
        require(type(sub) is int and sub in (1, 9, 25), "Unexpected subdivision")
        if sub != 1:
            # Only a central subinterval was retained. Its averaging span
            # is DT/sub and cannot be recovered from the available CCX data.
            continue
        modes = row["modes"]
        require(type(modes) is int and modes in MODES and modes not in selected
                and row["retained"] == modes and row["verdict"] is None, "Wrong or duplicate run")
        require(row.get("supportCheck") in ("review", "notCompared", "withinThreshold"),
                "Unknown support comparison status")
        require(all(row[k] == ref[k] for k in ("midpointS", "endS")), "Different Piping clock")
        metrics = {m["quantity"]: m for m in row["metrics"]}
        require(len(metrics) == len(row["metrics"]) and metrics.keys() == ref["series"].keys(),
                "Missing or duplicate trace channel")
        selected[modes] = row, metrics
    require(set(selected) == set(MODES), "Need four complete long traces with subdivision 1")
    return selected


def difference(actual, ref, clock, common_peak):
    vectors(actual, len(clock))
    vectors(ref, len(clock))
    gaps = [math.dist(a,b) for a,b in zip(actual,ref)]
    i = max(range(len(gaps)), key=gaps.__getitem__)
    peak = max(math.hypot(*v) for v in ref)
    return dict(maxDifference=gaps[i], timeS=clock[i], computed=actual[i], reference=ref[i],
                referencePeak=peak, pctOfMidpointPeak=100*gaps[i]/common_peak,
                pctOfOwnReferencePeak=100*gaps[i]/peak)


def compare(metric, midpoint, mean, clock):
    p = metric["samples"]
    peak = max(math.hypot(*v) for v in midpoint)
    a = difference(p, midpoint, clock, peak)
    b = difference(p, mean, clock, peak)
    # Cross-check the published Rust metric first. Allow only arithmetic
    # roundoff between Rust's nested hypot and Python's vector norm.
    require(all(a[k] == metric[k] for k in ("timeS", "computed", "reference"))
            and all(math.isclose(a[k], metric[k], rel_tol=1e-14)
                    for k in ("maxDifference", "referencePeak"))
            and math.isclose(a["pctOfMidpointPeak"]/100, metric["relativeToReferencePeak"],
                             rel_tol=1e-14), "Could not reproduce Rust midpoint metric")
    return dict(midpoint=a, endpointMean=b,
                changePoints=b["pctOfMidpointPeak"]-a["pctOfMidpointPeak"])


def analyze(pulse, folder, trace):
    ref, means = reference(pulse, folder)
    clock = ref["midpointS"]
    with trace.open() as lines:
        rows = traces(lines, ref)
    channels = {}
    for key, mean in means.items():
        mid = ref["series"][key]
        peak = max(math.hypot(*v) for v in mid)
        channels[key] = dict(
            endpointMeans=mean,
            ccxMeanMinusMidpoint=difference(mean, mid, clock, peak),
            byModes={m: compare(rows[m][1][key], mid, mean, clock) for m in MODES},
        )
    return dict(format="pulse-sampling/1", subdivision=1, stepS=.00125, samples=len(clock),
                supportCheck={m: rows[m][0]["supportCheck"] for m in MODES},
                channels=channels, verdict=None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Existing reference.inp/.log/.dat/.frd")
    parser.add_argument("trace", type=Path, help="PIPING_LONG_TRACE=1 test output")
    parser.add_argument("--pulse", type=Path, default=Path(__file__).resolve().parent,
                        help="Public data/calculix/pulse source directory")
    args = parser.parse_args()
    print(json.dumps(analyze(args.pulse, args.folder, args.trace), indent=2, allow_nan=False))

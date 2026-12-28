"""Same-clock CCX step control for the public three-axis --long pulse.

python3 -B step_control.py --pulse /path/to/pulse /path/to/ccx-run sweep.log > step.json
Requires existing reference.* and larger.* and PIPING_LONG_TRACE=1 output.
This reader never calls the solver or the generator's writing entry point.

M = instantaneous CCX midpoint at dt/2 integration step.
A = mean of the two interval endpoints from the same dt/2 integration.
B = mean of the same endpoints on the same mesh with dt integration.
P = Piping reaction for that full interval (subdivision 1 only).

All global percentages and projected points use the peak norm of M for
their channel. A signed projection is additive along P-M, unlike a change
of maxima. P-B is the remaining difference, with no causal attribution.
Impulses here are discrete sums of signed values times dt. M uses midpoint
quadrature; A and B use the trapezoid at the common endpoints, skipping
the fine run's interior samples. These are not exact time integrals.
"""
import argparse
import json
import math
import sys
from pathlib import Path


def read_inputs(pulse, folder, trace):
    if not __debug__:
        raise ValueError("Run without -O to keep public reader checks")
    argv = sys.argv
    sys.argv = ["three_axis.py", "--read-existing", "--long"]
    sys.path.insert(0, str(pulse))
    try:
        import three_axis as ccx
        import sampling as s
        s.require(all(Path(m.__file__).resolve().parent == pulse.resolve()
                      for m in (ccx, ccx.base, s)), "Unexpected reader")
        dt, n = ccx.DT, ccx.COUNT
        s.require(ccx.LONG and dt == .00125 and n == 960, "Expected long pulse")
        # case() requires the actual input decks to equal their generated
        # counterparts, the finished logs and all 1920 or 960 DAT/FRD clocks.
        fine, fine_checks = ccx.case(str(folder / "reference"), 2, dt/2)
        larger, larger_checks = ccx.case(str(folder / "larger"), 2, dt)
    finally:
        sys.argv = argv
        sys.path.pop(0)
    ref = json.loads((pulse / "three-axis-long.json").read_text())
    checks = json.loads((pulse / "three-axis-long-checks.json").read_text())
    s.require(checks["reference"] == fine_checks and checks["largerStep"] == larger_checks,
              "Wrong fine or larger-step controls")
    s.require(ref["midpointS"] == [(i*dt+(i+1)*dt)/2 for i in range(n)]
              and ref["endS"] == [(i+1)*dt for i in range(n)], "Wrong clock")
    s.require(ccx.series(fine, 2) == ref["series"], "Different reference")
    f, b = ccx.series(fine[1::2], 1), ccx.series(larger, 1)
    s.require(ccx.changes(b, f) == checks["stepChangeAtEndpoints"], "Wrong endpoint control")
    channels = {k: (ref["series"][k], s.endpoint_means(f[k], n), s.endpoint_means(b[k], n))
                for k in s.CHANNELS}
    with trace.open() as stream:
        runs = s.traces(stream, ref)
    return s, dt, ref, channels, runs


def sub(x, y):
    return [a-b for a,b in zip(x,y)]


def at_original(p, m, a, b, peak):
    """Pointwise telescoping identity, projected along the original gap."""
    original = sub(p, m)
    gap = math.hypot(*original)
    out = dict(piping=p, midpoint=m, fineMean=a, largerMean=b, original=original)
    for key, v in [("sampling", sub(a,m)), ("ccxStep", sub(b,a)), ("remaining", sub(p,b))]:
        points = None if not gap else 100*math.fsum(x*y for x,y in zip(v,original))/gap/peak
        out[key] = dict(vector=v, projectedPoints=points)
    return out


def impulses(values, dt):
    """Cumulative signed XYZ at each common endpoint, starting from zero."""
    total, correction, series = [0.]*3, [0.]*3, []
    for v in values:
        for j in range(3):
            increment = dt*v[j] - correction[j]
            new = total[j] + increment
            correction[j] = (new - total[j]) - increment
            total[j] = new
        series.append(total.copy())
    return series


def impulse_gap(actual, reference, end):
    gaps = [math.dist(p,x) for p,x in zip(actual,reference)]
    i = max(range(len(end)), key=gaps.__getitem__)
    return dict(maxNorm=gaps[i], endS=end[i], vector=sub(actual[i],reference[i]),
                final=sub(actual[-1],reference[-1]))


def run(s, metric, m, a, b, ref, dt, ia, ib):
    clock, end = ref["midpointS"], ref["endS"]
    p = metric["samples"]
    existing = s.compare(metric, m, a, clock)  # checks the original Rust metric
    i = clock.index(existing["midpoint"]["timeS"])
    peak = existing["midpoint"]["referencePeak"]
    alt = s.difference(p, b, clock, peak)
    ip = impulses(p, dt)
    return dict(
        vsMidpoint=existing["midpoint"], vsFineMean=existing["endpointMean"], vsLargerMean=alt,
        samplingChangePoints=existing["changePoints"],
        stepChangePoints=alt["pctOfMidpointPeak"]-existing["endpointMean"]["pctOfMidpointPeak"],
        atOriginalWorst=dict(timeS=clock[i], **at_original(p[i], m[i], a[i], b[i], peak)),
        impulses=dict(pipingFinal=ip[-1], vsFineMean=impulse_gap(ip, ia, end),
                      vsLargerMean=impulse_gap(ip, ib, end)))


def analyze(s, dt, ref, channels, runs):
    clock, end = ref["midpointS"], ref["endS"]
    results = {}
    for key, (m,a,b) in channels.items():
        k = max(math.hypot(*v) for v in m)
        im, ia, ib = (impulses(v, dt) for v in (m,a,b))
        unit = "kN" if key.endswith("forceKn") else "kN m"
        results[key] = dict(
            unit=unit, impulseUnit=unit+" s", midpointPeak=k, largerMeans=b,
            fineMeanMinusMidpoint=s.difference(a,m,clock,k),
            largerMinusFineMean=s.difference(b,a,clock,k),
            impulses=dict(midpointFinal=im[-1], fineMeanFinal=ia[-1], largerMeanFinal=ib[-1],
                          fineMeanMinusMidpoint=impulse_gap(ia,im,end),
                          largerMinusFineMean=impulse_gap(ib,ia,end)),
            byModes={n: run(s,runs[n][1][key],m,a,b,ref,dt,ia,ib) for n in s.MODES})
    return dict(format="pulse-step-control/1", subdivision=1, samples=len(clock), side="onPipe",
                stepS=dt, referenceStepS=dt/2, largerStepS=dt,
                supportCheck={n:runs[n][0]["supportCheck"] for n in s.MODES},
                channels=results, verdict=None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Existing CCX --long folder")
    parser.add_argument("trace", type=Path, help="Long Piping trace")
    parser.add_argument("--pulse", type=Path, default=Path(__file__).resolve().parent,
                        help="Public data/calculix/pulse directory")
    opts = parser.parse_args()
    result = analyze(*read_inputs(opts.pulse, opts.folder, opts.trace))
    print(json.dumps(result, indent=2, allow_nan=False))

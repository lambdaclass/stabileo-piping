"""N8 force during and after the public XYZ pulse. No solver or web runtime.
Put sampling.py and step_control.py on PYTHONPATH. Run
python3 -B n8_windows.py long.log step.json > n8.json

X runs from N7 (11,6,5) to N8 (15,6,5) m. The final applied pulse ends at
0.220 s. Signed XYZ is on pipe. Piping minus CCX instantaneous midpoint,
subdivision 1 only. Report N, N s and seconds. For all impulse estimates,
treat each sample as constant over its full 1.25 ms interval. Only the
half-step estimate uses half of the current interval. The underlying force
history inside that interval is unavailable. No transfer verdict.
"""
import argparse
import json
import math
from pathlib import Path

import sampling as s
from step_control import impulse_gap, impulses, sub

DT, N, KEY = .00125, 960, "N8_forceKn"


def xyz(v):
    return [1000*x for x in v]


def pair(p, m):
    return dict(piping=xyz(p), ccx=xyz(m), difference=xyz(sub(p, m)))


def window(p, m, clock, indices, peak):
    # One common full-history reference maximum, even in free response.
    delta = [sub(p[i], m[i]) for i in indices]
    norms = [math.hypot(*v) for v in delta]
    k = max(range(len(norms)), key=norms.__getitem__)
    i = indices[k]
    return dict(samples=len(indices), timeS=clock[i], atWorstN=pair(p[i], m[i]),
                worstN=1000*norms[k], pctOfFullPeak=100*norms[k]/peak,
                transverseAtWorstN=1000*math.hypot(*delta[k][1:]),
                maxAbsXN=1000*max(abs(v[0]) for v in delta),
                maxYZNormN=1000*max(math.hypot(*v[1:]) for v in delta),
                rmsN=1000*math.sqrt(math.fsum(x*x for x in norms)/len(norms)))


def bracket(ip, im, i):
    def previous(series):
        return series[i-1] if i else [0., 0., 0.]

    def halfway(series):
        return [(a+b)/2 for a,b in zip(previous(series), series[i])]

    return dict(startNs=pair(previous(ip), previous(im)),
                halfStepEstimateNs=pair(halfway(ip), halfway(im)),
                endNs=pair(ip[i], im[i]))


def analyze(ref, runs, step):
    clock, end = ref["midpointS"], ref["endS"]
    s.require(clock == [(i*DT+(i+1)*DT)/2 for i in range(N)]
              and end == [(i+1)*DT for i in range(N)], "Wrong pulse clock")
    checks = {str(n): runs[n][0]["supportCheck"] for n in s.MODES}
    s.require(step["format"] == "pulse-step-control/1" and step["verdict"] is None
              and step["side"] == "onPipe" and step["samples"] == N
              and type(step["subdivision"]) is int and step["subdivision"] == 1
              and step["stepS"] == step["largerStepS"] == DT and step["referenceStepS"] == DT/2
              and step["supportCheck"] == checks, "Mismatched step control")
    m = s.vectors(ref["series"][KEY], N)
    peak = max(math.hypot(*v) for v in m)
    im = impulses(m, DT)
    ch = step["channels"][KEY]
    s.require(ch["unit"] == "kN" and ch["impulseUnit"] == "kN s"
              and ch["midpointPeak"] == peak and ch["impulses"]["midpointFinal"] == im[-1]
              and ch["byModes"].keys() == checks.keys(), "Wrong N8 reference")
    larger = s.vectors(ch["largerMeans"], N)
    ib = impulses(larger, DT)
    # The comparison sample is fixed across all bases. Each window also
    # keeps its own earliest vector maximum, which need not coincide.
    focus = clock.index(runs[32][1][KEY]["timeS"])
    cut = end.index(.220) + 1
    rows = {}
    for n in s.MODES:
        metric = runs[n][1][KEY]
        control = ch["byModes"][str(n)]
        comparison = s.compare(metric, m, larger, clock)
        p = metric["samples"]
        ip = impulses(p, DT)
        s.require(comparison["midpoint"] == control["vsMidpoint"]
                  and comparison["endpointMean"] == control["vsLargerMean"]
                  and ip[-1] == control["impulses"]["pipingFinal"]
                  and impulse_gap(ip, ib, end) == control["impulses"]["vsLargerMean"],
                  "N8 trace differs from step control")
        rows[n] = dict(
            forceAtFocusN=pair(p[focus], m[focus]),
            cumulativeAtFocus=bracket(ip, im, focus),
            forced=window(p, m, clock, range(cut), peak),
            free=window(p, m, clock, range(cut, N), peak),
            throughUnloadNs=pair(ip[cut-1], im[cut-1]),
            freeOnlyNs=pair(sub(ip[-1], ip[cut-1]), sub(im[-1], im[cut-1])),
            finalNs=pair(ip[-1], im[-1]),
        )
    return dict(format="pulse-n8-windows/1", side="onPipe", difference="Piping - CCX midpoint",
                stepS=DT, subdivision=1, samples=N, fullPeakN=1000*peak, axial="X",
                focus32=dict(startS=focus*DT, midpointS=clock[focus], endS=end[focus]),
                unloadS=end[cut-1], finalS=end[-1], supportCheck=checks, byModes=rows,
                verdict=None)


def read(trace, step, reference):
    ref = json.loads(reference.read_text())
    with trace.open() as stream:
        runs = s.traces(stream, ref)
    return analyze(ref, runs, json.loads(step.read_text()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path)
    parser.add_argument("step", type=Path)
    parser.add_argument("--reference", type=Path, default=Path(s.__file__).with_name("three-axis-long.json"))
    args = parser.parse_args()
    print(json.dumps(read(args.trace, args.step, args.reference), indent=2, allow_nan=False))

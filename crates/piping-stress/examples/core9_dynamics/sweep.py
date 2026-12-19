"""Compare physical stations and runs across independent transient solves."""

import argparse
import json
import math
import os
import re
import statistics
import subprocess
import sys

STUDIES = {
    "modes": [(8, m, 1200) for m in (12, 24, 48, 96)],
    "mesh": [(d, 48, 1200) for d in (4, 8, 16, 32)],
    "time": [(8, 96, n) for n in (600, 1200, 2400, 4800)],
}


def measure(binary, case):
    # Fresh process per configuration, so the RSS high-water mark starts over.
    if sys.platform == "darwin":
        args, unit = ["-l"], 1
    elif sys.platform.startswith("linux"):
        args, unit = ["-f", "%M maximum resident set size"], 1024
    else:
        raise RuntimeError("RSS measurement requires Darwin or GNU time on Linux")
    proc = subprocess.run(
        ["/usr/bin/time", *args, binary, *map(str, case)],
        capture_output=True, text=True, env={**os.environ, "LC_ALL": "C"},
    )
    rss = re.search(r"(\d+)\s+maximum resident set size", proc.stderr)
    if proc.returncode or not rss:
        raise RuntimeError(f"Cannot measure {case}: {proc.stderr}")
    result = json.loads(proc.stdout)
    result["peakMiB"] = int(rss[1]) * unit / 2**20
    return result


def summarize(result):
    d = result["divisions"]
    h = result["history"]
    anchors = {1, 14, *range(16, 39, 2)}
    for key in ("supportPeaks", "supportMomentPeaks", "supportSensitivity"):
        if sorted(p["nodeId"] for p in h[key]) != sorted(anchors):
            raise ValueError(f"Missing or duplicate anchor in {key}")
    if sorted(p["edgeId"] for p in h["edgePeaks"]) != list(range(1, 37*d+1)):
        raise ValueError("Missing or duplicate edge")
    peaks = {}
    for key, vector in (("supportPeaks", "forceKn"), ("supportMomentPeaks", "momentKnm")):
        peaks[vector] = {p["nodeId"]: (math.hypot(*p[vector]), p["timeS"]) for p in h[key]}
    # Combined peak, not the occasional contribution at an unrelated station.
    runs = {}
    for p in h["edgePeaks"]:
        run = 1 + (p["edgeId"] - 1) // d
        point = (p["totalStressMpa"], p["timeS"])
        if run not in runs or point[0] > runs[run][0]:
            runs[run] = point
    peaks["totalStressMpa"] = runs
    return peaks


def strongest(rows):
    site, (value, t) = max(rows.items(), key=lambda item: item[1][0])
    return f"{value:.6f}@{site}/{1000*t:g}"


def report(data):
    print("Edges Modes Steps f_max(Hz) F(kN)@N/ms M(kNm)@N/ms S(MPa)@run/ms Ratio StressIssues Supports Median(s) MaxRSS(MiB)")
    peaks = {}
    for case, samples in data.items():
        row = samples[0]
        h = row["history"]
        peaks[case] = summarize(row)
        if any(sample["history"] != h for sample in samples[1:]):
            print(f"Warning: histories differ between repeats of {case}. "
                  "Showing the first history.", file=sys.stderr)
        print(row["inputEdges"], row["modes"], row["steps"], f"{h['frequenciesHz'][-1]:.4f}",
              *(strongest(sites) for sites in peaks[case].values()),
              f"{max(h['governingRatio']):.6f}", ",".join(h["verificationIssues"]) or "-",
              h["supportModeCheck"], f"{statistics.median(s['solveSeconds'] for s in samples):.3f}",
              f"{max(s['peakMiB'] for s in samples):.1f}")
    print("\nLargest absolute change of peak magnitude at a fixed site, with signed peak time shift")
    print("Study From To F(kN)@N/ms M(kNm)@N/ms S(MPa)@run/ms")
    for name, cases in STUDIES.items():
        for prev, curr in zip(cases, cases[1:]):
            changes = []
            for key, sites in peaks[curr].items():
                old = peaks[prev][key]
                changes.append(strongest({i: (abs(v - old[i][0]), t - old[i][1])
                                          for i, (v, t) in sites.items()}))
            (changed,) = [(a, b) for a, b in zip(prev, curr) if a != b]
            print(name, *changed, *changes)
    print("\nLargest vector differences at common midpoints within each modal solve")
    print("Reduced Full F(kN)@N/ms M(kNm)@N/ms")
    for case in STUDIES["modes"]:
        h = data[case][0]["history"]
        print(h["reducedModes"], case[1], *(strongest({
            p["nodeId"]: (p[k]["magnitude"], p[k]["timeS"]) for p in h["supportSensitivity"]
        }) for k in ("forceDifference", "momentDifference")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--raw", help="Write every full result and measurement as JSON lines")
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("Expected at least one repeat")
    data = {case: [] for cases in STUDIES.values() for case in cases}
    for _ in range(args.repeats):
        for case, samples in data.items():
            samples.append(measure(args.binary, case))
    if args.raw:
        with open(args.raw, "w", encoding="utf-8") as f:
            for samples in data.values():
                for row in samples:
                    print(json.dumps(row), file=f)
    report(data)


if __name__ == "__main__":
    main()

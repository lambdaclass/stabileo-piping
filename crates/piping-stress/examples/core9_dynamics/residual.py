"""Core 9.2 experiment: recover omitted static flexibility at the 14 anchors."""

import argparse
import json

import numpy as np

from reference import (
    ANCHORS, KNOTS, analytical, anchor_records, basis, differences, forcing, newmark,
    product, reactions,
)


MODES = (48, 64, 96, 128, 256, 512, 1024)


def histories():
    """All breakpoints lie on both grids. Load coordinates are N6 Z and N31 Y."""
    for scale, name in ((1., "original"), (4., "slow"), (.1, "fast")):
        yield name, np.r_[KNOTS[:-1]*scale, 1.2], forcing(KNOTS)
    # A separate N31-only triangular burst. Its fundamental lies just above
    # the cutoff of the 128-mode reference. Retain the unloaded ring-down.
    t = np.r_[np.arange(41)*.003, 1.2]
    y = 1200*np.r_[np.tile([0., 1., 0., -1.], 10), 0., 0.]
    yield "burst", t, np.stack((np.zeros_like(y), y))


def residual(omega, participation, stiffness_rows, static):
    """Static reaction per unit force still missing from the retained basis."""
    return static - product(stiffness_rows, participation / omega[:, None]**2)


def correct(reduced, transfer, loads):
    """Input loads in N. Return incremental reactions in kN and kN m."""
    return reduced + product(transfer, loads).reshape(reduced.shape) / 1000


def summarize(candidate, reference):
    """Worst ratios and signed vectors are evaluated independently per anchor."""
    peak, delta, times, flags = differences(candidate, reference)
    records = anchor_records(candidate, reference, peak, delta, times, flags)
    result = {}
    for i, key in enumerate(("forceKn", "momentKnm")):
        error = 100 * delta[:, i] / peak[:, i]
        rows = [dict(nodeId=row["nodeId"], percent=value, **row[key])
                for row, value in zip(records, error)]
        result[key] = dict(flagged=int(flags[:, i].sum()), maxPercent=error.max(),
                           nodeId=ANCHORS[error.argmax()], maxDifference=delta[:, i].max(),
                           anchors=rows)
    return result


def evaluate(frame, static, knots, values, steps):
    """Use analytical full-basis midpoints as truth for this discrete frame."""
    def load(t):
        return np.stack([np.interp(t, knots, row) for row in values])

    dt = 1.2/steps
    np.testing.assert_allclose(knots/dt, np.round(knots/dt), atol=1e-10, rtol=0)
    samples = load((np.arange(steps) + .5)*dt)
    w, p, k, _ = frame
    exact = analytical(w, p, steps, load, knots)
    full = reactions(frame, exact, len(w))
    np.testing.assert_allclose(residual(w, p, k, static), 0., atol=1e-7, rtol=0)
    nm = newmark(w[:128], p[:128], steps, load)
    comparisons = []
    for method, solution, counts in (
        ("analytical", exact, MODES),
        ("newmark", nm, (64, 128)),
    ):
        for n in counts:
            reduced = reactions(frame, solution, n)
            transfer = residual(w[:n], p[:n], k[:, :n], static)
            corrected = correct(reduced, transfer, samples)
            before = summarize(reduced, full)
            after = summarize(corrected, full)
            record = dict(method=method, modes=n, cutoffHz=w[n-1]/(2*np.pi),
                          before=before, after=after)
            if n == 64:
                half = corrected
            if n == 128:
                # Would comparing two corrected bases catch every error?
                record["corrected64vs128"] = summarize(half, corrected)
            comparisons.append(record)
    return comparisons


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", help="Write worst per-anchor vectors and error summaries")
    args = parser.parse_args()
    frame, static = basis(8, with_static=True)
    data = {"fullModes": len(frame[0]), "cases": []}
    print("History, step, method, modes | force flagged and worst % | moment flagged and worst %")
    for name, knots, values in histories():
        for steps in (2400, 4800):
            comparisons = evaluate(frame, static, knots, values, steps)
            case = dict(history=name, dtMs=1200/steps, timeS=knots.tolist(),
                        loadsN=values.tolist(), comparisons=comparisons)
            data["cases"].append(case)
            for row in comparisons:
                print(f"{name} {case['dtMs']} {row['method']} {row['modes']}", end="")
                for key in ("forceKn", "momentKnm"):
                    a, b = row["before"][key], row["after"][key]
                    print(f" | {a['flagged']} ({a['maxPercent']:.3f}%)"
                          f" -> {b['flagged']} ({b['maxPercent']:.3f}%)", end="")
                print(flush=True)
    if args.raw:
        with open(args.raw, "w", encoding="utf-8") as f:
            json.dump(data, f, allow_nan=False)


if __name__ == "__main__":
    main()

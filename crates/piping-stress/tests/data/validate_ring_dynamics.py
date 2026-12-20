"""Independent complete modal reference for the Dynamics 11 ring, ladder and fork.

Consumes only physical operators and forces for the numerical calculation.
Rust eigenfrequencies and signed reactions are used after reconstruction for scoring.
Run with the two files from docs/CORE_11_DYNAMICS.md, then a summary path.
"""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path

import numpy as np
from scipy.linalg import eigh, expm, solve


def product(a, b):
    # Use direct contraction for both the stacked dynamics and dense products.
    return np.einsum("...ij,...jk->...ik", a, b)


def independent(data):
    # Column arrays use kN, m and t. Recover stiffness from static unit responses.
    op = data["operators"]
    flex, reaction, mass, coupling, channels = (
        np.asarray(op[key]).T
        for key in ("flexibility", "reaction", "mass", "coupling", "channels")
    )
    k = solve(flex, np.eye(len(flex)))
    krf = product(reaction, k)
    squared, modes = eigh((k + k.T) / 2, mass, driver="gvd")
    if not (squared > 0).all():
        raise ValueError("Nonpositive eigenvalue")
    omega = np.sqrt(squared)
    steps, damping = data["steps"], data["damping"]
    dt = data["durationS"] / steps
    edges = np.arange(steps + 1) * dt
    force = []
    for run in data["histories"]:
        loads = []
        for channel in run["loads"]:
            tick = np.asarray(channel["knotsS"]) / dt
            np.testing.assert_allclose(tick, np.round(tick), rtol=0, atol=1e-8)
            loads.append(np.interp(edges, channel["knotsS"], channel["forceN"]) / 1000)
        force.append(loads)
    force = np.transpose(force, (2, 1, 0))
    project = product(modes.T, channels)

    # For each oscillator use a unit interval in local time. State is
    # [omega² q, omega qdot, p, delta p], with constant slope delta p.
    # Advancing by exp(A/2) twice integrates a complete linear ramp.
    a = np.zeros((len(omega), 4, 4))
    a[:, 0, 1] = a[:, 1, 2] = omega * dt
    a[:, 1, 0] = -omega * dt
    a[:, 1, 1] = -2 * damping * omega * dt
    a[:, 2, 3] = 1
    half = np.array([expm(m / 2) for m in a])
    state = np.zeros((len(omega), 4, len(force[0, 0])))
    elastic = (product(krf, modes)) / squared
    inertia = product(coupling, modes)
    result = []
    for start, end in zip(force[:-1], force[1:]):
        state[:, 2, :] = product(project, start)
        state[:, 3, :] = product(project, (end - start))
        mid = product(half, state)
        # Include modal damping in the effective acceleration for reaction recovery.
        result.append(product(elastic, mid[:, 0, :]) + product(inertia, (mid[:, 2, :] - mid[:, 0, :])))
        state = product(half, mid)

    nodes = sorted(set(node for node, _ in op["rows"]))
    if nodes != [7, 8, 9]:
        raise ValueError("Expected anchors N7, N8 and N9")
    values = np.zeros((len(data["histories"]), steps, 3, 6))
    for vector, (node, axis) in zip(np.transpose(result, (1, 2, 0)), op["rows"]):
        values[:, :, nodes.index(node), axis] += vector
    return omega, nodes, values


def load_names(case):
    prefix = {"ring": "r", "ladder": "h", "fork": "h"}[case]
    return [f"{prefix}{i:02}" for i in range(1, 13)]


def reference_score(data, case="ring"):
    # Older ring exports predate the case tag. The new geometries require it.
    if data.get("case", "ring") != case:
        raise ValueError("Operator export belongs to a different case")
    if (data["steps"], data["durationS"], data["damping"]) != (2400, 1.2, 0.035):
        raise ValueError("Unexpected integration parameters")
    if [h["name"] for h in data["histories"]] != load_names(case):
        raise ValueError("Expected all twelve prescribed histories")
    omega, nodes, values = independent(data)
    if any(h["nodes"] != nodes for h in data["histories"]):
        raise ValueError("Mismatched anchors")
    target = np.array([h["values"] for h in data["histories"]]).reshape(values.shape)
    if not all(np.isfinite(x).all() for x in (target, values, omega, data["omega"])):
        raise ValueError("Non-finite reference result")
    error = np.abs(values - target)
    freq_error = np.max(np.abs(np.array(data["omega"]) / omega - 1))
    normalized = np.max(error / (1e-6 + 1e-6 * np.abs(target)))
    return values, {
        "modes": len(omega), "samples": values.size,
        "frequencyRelativeError": float(freq_error),
        "maxForceErrorKn": float(error[..., :3].max()),
        "maxMomentErrorKnm": float(error[..., 3:].max()),
        "maxToleranceFraction": float(normalized),
        "passed": bool(freq_error <= 1e-6 and normalized <= 1),
    }


def review_signals(history, node, component, field):
    """Rebuild the library decision from its raw, reference-free measurements."""
    def at(report):
        matches = [a for a in report["anchors"] if a["nodeId"] == node]
        if len(matches) != 1:
            raise ValueError("Ambiguous review support")
        return matches[0]

    def exceeds(comparison, factor=1.):
        row = at(comparison)[field]
        delta = np.linalg.norm(np.subtract(row["candidate"], row["reference"]))
        np.testing.assert_allclose(delta, row["difference"], rtol=1e-12, atol=1e-12)
        if not np.isfinite(delta) or not np.isfinite(row["peak"]) or row["peak"] <= 0:
            raise ValueError("Invalid comparison difference or peak")
        limit = max(0.05 * row["peak"], 1.e-6)
        if row["sensitive"] != (delta > limit):
            raise ValueError("Incorrect raw sensitivity flag")
        return bool(factor * delta > limit)

    e = at(history["estimate"])[field]
    for key in ("residual", "nextBlock", "time", "peak", "unresolved"):
        if not np.isfinite(e[key]) or e[key] < 0:
            raise ValueError("Invalid error estimate")
    estimate = max(e["residual"], e["nextBlock"]) + e["time"]
    limit = max(0.05 * e["peak"], 1.e-6)
    old = history["oldGuard"]
    time = old["time"]
    if (time is None) != (history["integration"]["kind"] == "analytical"):
        raise ValueError("Time refinement must be present only for Newmark")
    basis_sensitive = exceeds(old["basis"])
    time_sensitive = time is not None and exceeds(time)
    signals = dict(
        estimate=1.5 * estimate > limit or e["unresolved"] > limit,
        nested=basis_sensitive or time_sensitive,
        forward=exceeds(history["forward"], 1.5),
    )
    signals["review"] = any(signals.values())
    if e["flagged"] != signals["estimate"] or signals != at(history)[component]:
        raise ValueError(f"Unexpected review decision at N{node} {component}")
    return signals


def check_pairs(d, values):
    # Relate the two exports by checking the complete peak and reference vector
    # behind each reported worst difference. Candidate sampling remains in Rust.
    flags, decisions = {}, {}
    for config in d["configs"]:
        for h in config["histories"]:
            if h["refinedBlocks"] != config["blocks"] + (config["blocks"] + 3) // 4:
                raise ValueError("Incorrect forward block count")
            any_review = False
            run = int(h["history"][1:]) - 1
            method = h["integration"]["kind"]
            if method == "newmark":
                method += "/" + str(h["integration"]["substeps"])
            for anchor in h["truth"]["anchors"]:
                node = anchor["nodeId"]
                for kind, field, start in [("force", "forceKn", 0), ("moment", "momentKnm", 3)]:
                    v = anchor[field]
                    sample = round(v["timeS"] * 2000 - 0.5)
                    response = values[run, :, node - 7, start:start+3]
                    peak = np.linalg.norm(response, axis=1).max()
                    np.testing.assert_allclose(v["peak"], peak, rtol=1e-6, atol=1e-6)
                    np.testing.assert_allclose(v["reference"], response[sample], rtol=1e-6, atol=1e-6)
                    diff = np.linalg.norm(response[sample] - v["candidate"])
                    key = (config["blocks"], h["history"], method, node, kind)
                    if key in flags:
                        raise ValueError(f"Duplicate component {key}")
                    flags[key] = diff > max(0.05 * peak, 1e-6)
                    decisions[key] = review_signals(h, node, kind, field)
                    any_review |= decisions[key]["review"]
            if h["check"] != ("review" if any_review else "withinThreshold"):
                raise ValueError("History check disagrees with support decisions")
    return flags, decisions


def diagnostic_score(d, values, case="ring"):
    if [d[k] for k in ("case", "retained", "divisions", "steps", "substeps")] != [
        case, 24, 6, 2400, 8
    ]:
        raise ValueError("Unexpected diagnostic configuration")
    flags, decisions = check_pairs(d, values)
    records = d["records"]
    expected = {
        (b, name, method, n, component)
        for b in (8, 16, 32) for name in load_names(case)
        for method in ("analytical", "newmark/8")
        for n in (7, 8, 9) for component in ("force", "moment")
    }
    for r in records:
        key = tuple(r[k] for k in ("blocks", "history", "integration", "node", "component"))
        expected.remove(key)
        if (decisions[key] != dict(estimate=r["estimateFlag"], nested=r["nestedFlag"],
                                  forward=r["forward"]["flag"], review=r["reviewFlag"])
                or r["forward"]["blocks"] != key[0] + (key[0] + 3) // 4):
            raise ValueError(f"Flat record disagrees with detailed diagnosis at {key}")
        if flags[key] != r["trueFlag"]:
            raise ValueError(f"Independent reference changes classification at {key}")
    if expected or len(flags) != len(records):
        raise ValueError("Incomplete diagnostics")
    out = {}
    for label, rule in {
        "review": lambda r: r["reviewFlag"],
        "estimate": lambda r: r["estimateFlag"],
        "either": lambda r: r["estimateFlag"] or r["nestedFlag"],
        "forwardOnly": lambda r: r["forward"]["flag"],
        "forward": lambda r: r["estimateFlag"] or r["forward"]["flag"],
        "threeWay": lambda r: r["estimateFlag"] or r["nestedFlag"] or r["forward"]["flag"],
    }.items():
        histories = defaultdict(list)
        for r in records:
            histories[r["blocks"], r["history"], r["integration"]].append(r)
        scores = {}
        for level, groups in (("support", [[r] for r in records]), ("history", histories.values())):
            c = Counter((any(r["trueFlag"] for r in group), any(rule(r) for r in group))
                        for group in groups)
            stats = dict(caught=c[True, True], missed=c[True, False],
                         falseAlarms=c[False, True], quiet=c[False, False])
            reported = next(s for s in d["summary"]
                            if s["level"] == level and s["detector"] == label and s["subset"] == "all")
            if any(reported[k] != v for k, v in stats.items()):
                raise ValueError("Python and Rust counts differ")
            scores[level] = stats
        out[label] = scores
    misses = [r for r in records if r["trueFlag"] and not (
        r["estimateFlag"] or r["nestedFlag"] or r["forward"]["flag"]
    )]
    return out, misses, [r for r in records if r["trueFlag"] and not r["estimateFlag"]]


def main(operators, diagnostics, summary, case="ring"):
    values, ref = reference_score(json.loads(Path(operators).read_text()), case)
    report = json.loads(Path(diagnostics).read_text())
    scores, misses, old_misses = diagnostic_score(report, values, case)
    result = dict(seed=11235813 if case == "ring" else None, case=report["case"], reference=ref, scores=scores,
                  threeWayMisses=misses, estimateMisses=old_misses)
    text = json.dumps(result, indent=2, allow_nan=False)
    Path(summary).write_text(text + "\n")
    print(text)
    if not ref["passed"]:
        raise SystemExit("Independent reference failed the locked tolerance")
    if any(group["missed"] for group in scores["review"].values()):
        raise SystemExit(f"The default diagnostic missed an exceedance on the locked {case}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operators")
    parser.add_argument("diagnostics")
    parser.add_argument("summary")
    parser.add_argument("--case", choices=["ring", "ladder", "fork"], default="ring")
    main(**vars(parser.parse_args()))

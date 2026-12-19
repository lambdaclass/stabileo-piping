"""Independent dense frame and analytical transient for the Core 9 header."""

import argparse
import json

import numpy as np

from sweep import measure, summarize


ANCHORS = [1, 14, *range(16, 39, 2)]
ZETA = 0.035
GAUSS = np.polynomial.legendre.leggauss(4)
KNOTS = np.array([0., .02, .03, .05, .08, .11, .12, .15, 1.2])


def product(a, b):
    # Accelerate can raise spurious floating-point flags in NumPy 2.0 matmul.
    with np.errstate(invalid="ignore", divide="ignore", over="ignore"):
        c = a @ b
    if not np.all(np.isfinite(c)):
        raise ArithmeticError("Non-finite matrix product")
    return c


def beam(delta, od, wall):
    """Integrate extension, twist and two transverse deflections in global axes."""
    length = np.linalg.norm(delta)
    axis = delta / length
    bore = od - 2 * wall
    area = np.pi * (od**2 - bore**2) / 4
    inertia = np.pi * (od**4 - bore**4) / 64
    mass = 7850 * area + 998.2 * np.pi * bore**2 / 4
    young = 202.28e9
    k, m = np.zeros((2, 12, 12))
    zero = np.zeros(3)
    # All runs in this fixture are parallel to a global axis.
    transverse = [v for v in np.eye(3) if v @ axis == 0]
    for x, weight in zip(*GAUSS):
        r = (x + 1) / 2
        dx = length * weight / 2
        for vector, stiffness, density in (
            (np.r_[axis, zero], young * area, mass),
            (np.r_[zero, axis], young / 2.6 * 2 * inertia, mass * 2 * inertia / area),
        ):
            h = np.r_[(1 - r) * vector, r * vector]
            grad = np.r_[-vector, vector] / length
            k += dx * stiffness * np.outer(grad, grad)
            m += dx * density * np.outer(h, h)
        for v in transverse:
            turn = length * np.cross(axis, v)
            h = np.r_[(1 - 3*r**2 + 2*r**3)*v, r*(1-r)**2*turn,
                      (3*r**2 - 2*r**3)*v, r**2*(r-1)*turn]
            curv = np.r_[(12*r-6)*v, (6*r-4)*turn,
                         (6-12*r)*v, (6*r-2)*turn] / length**2
            k += dx * young * inertia * np.outer(curv, curv)
            m += dx * mass * np.outer(h, h)
    return k, m


def assemble(divisions):
    """Free operators, anchor rows and load locations of the header."""
    # Stations are one-based to match the drawing. Internal nodes start at 39.
    stations = {i + 1: np.array([5*i, 0., 4.]) for i in range(14)}
    runs = [(i, i+1, .2191, .00818) for i in range(1, 14)]
    for i in range(1, 13):
        y = (3.4 + .12*i) * (-1)**i
        n = 13 + 2*i
        stations[n] = np.array([5*i, y, 4.])
        stations[n+1] = np.array([5*i, y, .25*(i % 5)])
        runs.extend([(i+1, n, .1143, .00602), (n, n+1, .1143, .00602)])

    size = 6 * (len(stations) + len(runs)*(divisions-1))
    k, m = np.zeros((2, size, size))
    next_node = 39
    for a, b, od, wall in runs:
        ke, me = beam((stations[b] - stations[a]) / divisions, od, wall)
        for part in range(divisions):
            end = b if part == divisions - 1 else next_node
            next_node += end != b
            ix = np.r_[6*(a-1):6*a, 6*(end-1):6*end]
            k[np.ix_(ix, ix)] += ke
            m[np.ix_(ix, ix)] += me
            a = end

    fixed = np.concatenate([np.arange(6*(n-1), 6*n) for n in ANCHORS])
    free = np.setdiff1d(np.arange(size), fixed)
    krf, mrf = k[np.ix_(fixed, free)], m[np.ix_(fixed, free)]
    kff, mff = k[np.ix_(free, free)], m[np.ix_(free, free)]
    loaded = np.searchsorted(free, [6*5 + 2, 6*30 + 1])
    return kff, mff, krf, mrf, loaded


def basis(divisions, *, with_static=False):
    """Solve the entire generalized eigenproblem with stiffness whitening."""
    kff, mff, krf, mrf, loaded = assemble(divisions)
    inv = np.linalg.inv(np.linalg.cholesky(kff))
    inv_w2, v = np.linalg.eigh(product(product(inv, mff), inv.T))
    if not np.all(inv_w2 > 0):
        raise ArithmeticError("Nonpositive inverse eigenvalue")
    omega = 1 / np.sqrt(inv_w2[::-1])
    phi = product(inv.T, v[:, ::-1]) * omega
    del v
    participation = phi[loaded].T
    # Closure for each independent unit load, in inertia and static flexibility.
    loads = np.zeros((len(kff), 2))
    loads[loaded, [0, 1]] = 1.
    np.testing.assert_allclose(product(mff, product(phi, participation)), loads, atol=1e-6, rtol=0)
    static = product(phi, participation / omega[:, None]**2)
    np.testing.assert_allclose(product(kff, static), loads, atol=1e-6, rtol=0)
    frame = omega, participation, product(krf, phi), product(mrf, phi)
    if not with_static:
        return frame
    # Solve for each unit load directly. A truncated modal implementation
    # has these two right-hand sides but no access to the discarded modes.
    direct = product(inv.T, product(inv, loads))
    np.testing.assert_allclose(product(kff, direct), loads, atol=1e-6, rtol=0)
    return frame, product(krf, direct)


def forcing(t):
    x = [0., .02, .08, .12]
    y = [0., 1., -1., 0.]
    return np.array([2000 * np.interp(t, x, y), -1200 * np.interp(t - .03, x, y)])


def newmark(omega, participation, steps, load=forcing):
    """Average acceleration, with output averaged between adjacent time levels."""
    t = np.linspace(0., 1.2, steps + 1)
    h = t[1]
    p = product(participation, load(t))
    q = np.zeros_like(p)
    v, a = np.zeros((2, len(omega)))
    c = 2 * ZETA * omega
    denom = 1 + .5*h*c + .25*(h*omega)**2
    for i in range(steps):
        qp = q[:, i] + h*v + .25*h*h*a
        vp = v + .5*h*a
        a = (p[:, i+1] - c*vp - omega**2*qp) / denom
        q[:, i+1] = qp + .25*h*h*a
        v = vp + .5*h*a
    return (q[:, 1:] + q[:, :-1]) / 2, (p[:, 1:] + p[:, :-1]) / 2


def reactions(frame, solution, modes):
    w, _, k, m = frame
    q, p = (arr[:modes] for arr in solution)
    # Modal acceleration plus damping, projected to the consistent mass rows.
    rows = product(k[:, :modes], q) + product(m[:, :modes], p - w[:modes, None]**2 * q)
    return rows.reshape(len(ANCHORS), 2, 3, -1) / 1000


def analytical(omega, participation, steps, load=forcing, knots=KNOTS):
    """Particular linear ramp plus free damped response on each knot interval."""
    t = (np.arange(steps) + .5) * (1.2 / steps)
    p = product(participation, load(knots))
    q = np.empty((len(omega), steps))
    u, v = np.zeros((2, len(omega)))
    decay = ZETA * omega
    wd = omega * np.sqrt(1 - ZETA**2)
    for i, (start, end) in enumerate(zip(knots, knots[1:])):
        # Exact state at the knot carries over even when the slope jumps.
        lo, hi = np.searchsorted(t, [start, end])
        slope = (p[:, i+1] - p[:, i]) / (end - start)
        vp = slope / omega**2
        up = (p[:, i] - 2*decay*vp) / omega**2
        a = u - up
        b = (v - vp + decay*a) / wd
        for j in range(lo, hi, 256):
            stop = min(j + 256, hi)
            tau = t[j:stop] - start
            arg = wd[:, None]*tau
            free = a[:, None]*np.cos(arg) + b[:, None]*np.sin(arg)
            q[:, j:stop] = up[:, None] + vp[:, None]*tau + np.exp(-decay[:, None]*tau)*free
        dt = end - start
        c = np.cos(wd*dt) * np.exp(-decay*dt)
        s = np.sin(wd*dt) * np.exp(-decay*dt)
        u = up + vp*dt + a*c + b*s
        v = vp + wd*(b*c - a*s) - decay*(a*c + b*s)
    return q, product(participation, load(t))


def differences(low, high):
    """All anchors. Each time corresponds to the largest simultaneous vector error."""
    if low.shape != high.shape:
        raise ValueError("Samples must share a grid")
    peak = np.linalg.norm(high, axis=2).max(axis=2)
    delta = np.linalg.norm(high - low, axis=2)
    values = delta.max(axis=2)
    if not np.all(peak > 0) or not np.all(np.isfinite(values)):
        raise ArithmeticError("Invalid anchor response")
    times = (delta.argmax(axis=2) + .5) * (1.2 / low.shape[-1])
    return peak, values, times, values > np.maximum(1e-6, .05 * peak)


def anchor_records(low, high, peak, delta, times, flags):
    """Signed vectors at the instant of maximum simultaneous error per output."""
    rows = []
    for j, node in enumerate(ANCHORS):
        row = {"nodeId": node}
        for i, name in enumerate(("forceKn", "momentKnm")):
            k = int(times[j, i] * low.shape[-1] / 1.2)
            row[name] = dict(
                peak=peak[j, i], difference=delta[j, i], timeS=times[j, i],
                sensitive=bool(flags[j, i]), candidate=low[j, i, :, k].tolist(),
                reference=high[j, i, :, k].tolist(),
            )
        rows.append(row)
    return rows


def compare(title, low, high):
    peak, delta, times, flags = differences(low, high)
    print(title, end="")
    for i in range(2):
        n = np.argmax(delta[:, i])
        pct = 100 * delta[:, i] / peak[:, i]
        print(f" | {flags[:, i].sum():2}  {delta[n,i]:.7f} N{ANCHORS[n]} "
              f"{1000 * times[n,i]:g} ms  {pct.max():.3f}% N{ANCHORS[pct.argmax()]}", end="")
    print(flush=True)
    return anchor_records(low, high, peak, delta, times, flags)


def verify_native(h, w, low, high):
    """Verify the Rust extrema and sensitivity records against the Newmark histories."""
    np.testing.assert_allclose(h["frequenciesHz"], w[:128]/(2*np.pi), atol=0, rtol=1e-8)
    _, delta, times, flags = differences(low, high)
    rows = {p["nodeId"]: p for p in h["supportSensitivity"]}
    max_error = 0.
    for i, name in enumerate(("force", "moment")):
        peaks = h["supportPeaks" if i == 0 else "supportMomentPeaks"]
        for p in peaks:
            j = ANCHORS.index(p["nodeId"])
            row = rows[p["nodeId"]]
            for values, record in ((high, p), (low, row["reduced" + name.title() + "Peak"])):
                k = np.linalg.norm(values[j, i], axis=0).argmax()
                np.testing.assert_allclose(record["timeS"], (k+.5)*.0005, atol=1e-12, rtol=0)
                expected = values[j, :, :, k]
                actual = np.array([record["forceKn"], record["momentKnm"]])
                max_error = max(max_error, np.max(np.abs(actual - expected)))
                np.testing.assert_allclose(actual, expected, atol=1e-7, rtol=0)
            diff = row[name + "Difference"]
            np.testing.assert_allclose(diff["timeS"], times[j, i], atol=1e-12, rtol=0)
            np.testing.assert_allclose(diff["magnitude"], delta[j, i], atol=1e-7, rtol=0)
            if flags[j, i] != diff["sensitive"]:
                raise AssertionError(f"N{p['nodeId']} {name} sensitivity mismatch")
            k = int(times[j, i] / .0005)
            for values, key in ((low, "reduced"), (high, "full")):
                np.testing.assert_allclose(diff[key], values[j, i, :, k], atol=1e-7, rtol=0)
    freq_error = np.max(np.abs(h["frequenciesHz"] / (w[:128]/(2*np.pi)) - 1))
    print(f"128 frequencies, 56 peaks, 28 differences verified. Max relative frequency "
          f"error {freq_error:.3g}, peak component max error {max_error:.3g}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary")
    parser.add_argument("--raw", help="Write per-anchor comparisons as JSON")
    args = parser.parse_args()
    native = measure(args.binary, (8, 128, 2400))
    summarize(native)
    print(f"Native 128 modes {native['solveSeconds']:.3f} s, {native['peakMiB']:.1f} MiB, "
          f"supportModeCheck={native['history']['supportModeCheck']}")
    frame = basis(8)
    w, p = frame[:2]
    nm = newmark(w[:128], p[:128], 2400)
    low, high = (reactions(frame, nm, m) for m in (64, 128))
    verify_native(native["history"], w, low, high)
    print("Comparison | force kN | moment kN·m  (count, max difference, location, time, max percentage, location)")
    data = {"64 vs 128 Newmark": compare("64 vs 128 Newmark", low, high)}
    exact = analytical(w, p, 2400)
    full = reactions(frame, exact, len(w))
    for n in (48, 96, 128, 256, 512, 1024):
        label = f"{n} vs {len(w)} modes"
        data[label] = compare(label, reactions(frame, exact, n), full)
    del exact
    # Repeat on a different set of midpoints to expose sample-grid sensitivity.
    fine = analytical(w, p, 4800)
    fine_full = reactions(frame, fine, len(w))
    for n in (128, 512, 1024):
        label = f"{n} vs {len(w)} modes at 0.25 ms"
        data[label] = compare(label, reactions(frame, fine, n), fine_full)
    del fine, fine_full
    for steps in (1200, 2400, 4800):
        label = f"128 modes, {1200/steps:g} ms vs analytical"
        approx = newmark(w[:128], p[:128], steps)
        exact = analytical(w[:128], p[:128], steps)
        data[label] = compare(label, reactions(frame, approx, 128), reactions(frame, exact, 128))
    prev = None
    for d in (4, 8, 12):
        if d == 8:
            current = full
        else:
            mesh = basis(d)
            current = reactions(mesh, analytical(*mesh[:2], 2400), len(mesh[0]))
        if prev is not None:
            label = f"Mesh {d-4} vs {d}"
            data[label] = compare(label, prev, current)
        prev = current
    if args.raw:
        with open(args.raw, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, allow_nan=False)


if __name__ == "__main__":
    main()

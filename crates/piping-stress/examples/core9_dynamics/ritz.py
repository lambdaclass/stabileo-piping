"""Experimental load-dependent Ritz vectors on the twelve-branch header.

Build extra directions with the two static solves and repeated applications
of inverse stiffness times mass. No omitted mode enters the enrichment.
"""
import argparse
import json

import numpy as np

from reference import ZETA, analytical, assemble, basis, newmark, product, reactions
from residual import histories, summarize


def blocks(a, g, low, count):
    """Block Krylov basis in stiffness-whitened coordinates, excluding low."""
    if count < 1 or low.shape[1] + count * g.shape[1] > a.shape[0]:
        raise ValueError("Requested space larger than the free model or empty")
    q = np.empty((len(a), low.shape[1] + count*g.shape[1]))
    n = low.shape[1]
    q[:, :n] = low
    y = g.copy()
    for _ in range(count):
        span = q[:, :n]
        scale = np.linalg.norm(y, axis=0)
        for _ in range(2):
            y -= product(span, product(span.T, y))
        block, r = np.linalg.qr(y, mode='reduced')
        if np.any(np.abs(np.diag(r)) <= 1e-11*scale):
            raise ArithmeticError("Dependent load directions in Ritz iteration")
        q[:, n:n+block.shape[1]] = block
        n += block.shape[1]
        y = product(a, block)
    np.testing.assert_allclose(product(q.T, q), np.eye(n), atol=1e-10, rtol=0)
    return q[:, low.shape[1]:]


def enrich(divisions, keep, counts):
    """Reference extraction uses a dense eigensolve and discards all but keep."""
    k, m, kr, mr, loaded = assemble(divisions)
    inv = np.linalg.inv(np.linalg.cholesky(k))
    a = product(product(inv, m), inv.T)
    g = inv[:, loaded]
    low = np.linalg.eigh(a)[1][:, -keep:][:, ::-1]
    extra = blocks(a, g, low, max(counts))
    static = product(kr, product(inv.T, g))
    frames = {}
    for count in counts:
        q = np.column_stack((low, extra[:, :count*g.shape[1]]))
        vals, v = np.linalg.eigh(product(q.T, product(a, q)))
        if not np.all(vals > 0):
            raise ArithmeticError("Nonpositive projected mass")
        w = 1/np.sqrt(vals[::-1])
        phi = product(inv.T, product(q, v[:, ::-1]))*w
        p = phi[loaded].T
        frame = w, p, product(kr, phi), product(mr, phi)
        # The first block contains the missing static flexibility exactly.
        np.testing.assert_allclose(product(frame[2], p / w[:, None]**2),
                                   static, rtol=0, atol=1e-7)
        frames[keep + count*g.shape[1]] = frame
    return frames


def midpoint_substeps(w, p, steps, load, count):
    """Newmark with even substeps. Read the actual common midpoint state."""
    if count < 2 or count % 2:
        raise ValueError("Use an even number of substeps")
    dt = 1.2/steps
    h = dt/count
    # The forcing in this benchmark is linear between outer steps.
    endpoint = product(p, load(np.arange(steps+1)*dt))
    q, v = np.zeros((2, len(w)))
    a = endpoint[:, 0].copy()
    damping = 2*ZETA*w
    stiffness = w*w
    accel = 1/(1 + .5*h*damping + .25*h*h*stiffness)
    samples = np.empty((len(w), steps))
    for i in range(steps):
        f = endpoint[:, i]
        df = (endpoint[:, i+1]-f)/count
        for j in range(1, count+1):
            qp = q + h*v + .25*h*h*a
            vp = v + .5*h*a
            a = accel*(f + j*df - damping*vp - stiffness*qp)
            q = qp + .25*h*h*a
            v = vp + .5*h*a
            if 2*j == count:
                samples[:, i] = q
    return samples, (endpoint[:, 1:] + endpoint[:, :-1])/2


def simulate(frame, knots, values, steps, method):
    def load(t):
        return np.stack([np.interp(t, knots, row) for row in values])
    if method == "analytical":
        sol = analytical(*frame[:2], steps, load, knots)
    elif method == "newmark":
        sol = newmark(*frame[:2], steps, load)
    elif isinstance(method, int):
        dt = 1.2/steps
        np.testing.assert_allclose(knots/dt, np.round(knots/dt), atol=1e-10, rtol=0)
        sol = midpoint_substeps(*frame[:2], steps, load, method)
    else:
        raise ValueError(method)
    return reactions(frame, sol, len(frame[0]))


def study():
    enriched = enrich(8, 128, [1, 64, 96, 128])
    full = basis(8)
    for name, knots, values in histories():
        for steps in (2400, 4800):
            ref = simulate(full, knots, values, steps, "analytical")
            for size, frame in enriched.items():
                low = tuple(x[:size] if i < 2 else x[:, :size] for i, x in enumerate(full))
                for kind, candidate in (("ritz", frame), ("modal", low)):
                    methods = ["analytical", "newmark"]
                    if size == 384 and kind == "ritz" and steps == 2400:
                        methods.extend([2, 4, 8, 16, 32])
                    for method in methods:
                        actual = simulate(candidate, knots, values, steps, method)
                        result = summarize(actual, ref)
                        row = dict(history=name, dtMs=1200/steps, size=size,
                                   basis=kind, method=method, **result)
                        print(name, row["dtMs"], size, kind, method,
                              *(round(result[key]["maxPercent"], 4)
                                for key in ("forceKn", "momentKnm")), flush=True)
                        yield row


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", help="Per-anchor worst simultaneous vectors as JSON")
    args = parser.parse_args()
    results = list(study())
    if args.raw:
        with open(args.raw, 'w') as f:
            json.dump(results, f, allow_nan=False)

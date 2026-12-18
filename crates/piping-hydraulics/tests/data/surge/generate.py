"""Staggered finite-volume check for the two valve closures in docs/SURGE_REFERENCE.md.

Only NumPy is needed. Inputs are independent of the application. SI throughout.
"""
import json
from math import copysign, log10, pi, sqrt
from pathlib import Path

import numpy as np

G, SPEED = 9.80665, 1000.0
BORE = 0.1683 - 2 * 0.00711
AREA = pi * BORE**2 / 4
ROUGHNESS, DENSITY, VISCOSITY = 4.5e-5, 998.2, 0.001
INLET, OUTLET, K = 250.0, 240.0, 250.0


def darcy(v):
    # Positive turbulent velocity in each pipe at steady state.
    re = DENSITY * v * BORE / VISCOSITY
    assert re > 4000
    inv = 7.0
    for _ in range(20):
        inv = -2 * log10(ROUGHNESS / (3.7 * BORE) + 2.51 * inv / re)
    return inv**-2


def steady(draw):
    # Bisection on the speed through the valve. The first 400 m also feeds the branch.
    lo, hi = 0.1, 2.0
    for _ in range(60):
        v = (lo + hi) / 2
        u = v + draw
        head_loss = (400 * darcy(u) * u**2 / BORE + (200 * darcy(v) / BORE + K) * v**2) / (2 * G)
        if head_loss < INLET - OUTLET:
            lo = v
        else:
            hi = v
    return v


class Pipe:
    def __init__(self, length, dx, v, head):
        cells = round(length / dx)
        # Pressure heads on the nodes, velocity at cell centres half a step earlier.
        self.h = head - np.arange(cells + 1) * dx * darcy(v) * v**2 / (2 * G * BORE)
        self.v = np.full(cells, v)
        self.drag = darcy(v) * dx / (2 * SPEED * BORE)

    def momentum(self):
        # Solve for the average velocity with a centred quadratic drag term.
        avg = self.v - (G / (2 * SPEED)) * np.diff(self.h)
        self.v = 4 * avg / (1 + np.sqrt(1 + 2 * self.drag * abs(avg))) - self.v

    def continuity(self):
        self.h[1:-1] -= SPEED / G * np.diff(self.v)


def simulate(dx, branch):
    dt = dx / SPEED
    draw = 0.004 / AREA if branch else 0.0
    v = steady(draw)
    if branch:
        supply = Pipe(400, dx, v + draw, INLET)
        side = Pipe(100, dx, draw, supply.h[-1])
        line = Pipe(200, dx, v, supply.h[-1])
        pipes = [supply, side, line]
    else:
        line = Pipe(600, dx, v, INLET)
        pipes = [line]
    assert abs(line.h[-1] - OUTLET - K * v**2 / (2 * G)) < 1e-10
    times = np.arange(round(3 / dt) + 1) * dt
    data = np.empty((len(times), 4 if branch else 2))
    z = SPEED / G
    for i, t in enumerate(times):
        if i:
            for p in pipes:
                p.momentum()
                p.continuity()
            if branch:
                # Three half cells share the tee head. Constant withdrawal at the far end.
                supply.h[-1] += 2*z/3 * (supply.v[-1] - line.v[0] - side.v[0])
                line.h[0] = side.h[0] = supply.h[-1]
                side.h[-1] += 2*z * (side.v[-1] - draw)
            # The last half cell discharges at the mean of old and new valve speeds.
            # Eliminate H_new algebraically against v_new = c sign(dH) sqrt(|dH|).
            tau = min(1.0, max(0.0, (0.3 - t) / 0.2))**2
            c = tau * sqrt(2 * G / K)
            rhs = line.h[-1] - OUTLET + z * (2 * line.v[-1] - v)
            speed = 2*c*abs(rhs) / (sqrt((z*c)**2 + 4*abs(rhs)) + z*c) if c else 0.0
            v = copysign(speed, rhs)
            line.h[-1] = OUTLET + rhs - z*v
        data[i, :2] = [AREA*v, line.h[-1]]
        if branch:
            data[i, 2:] = [line.h[0], side.h[-1]]
    assert np.all(np.isfinite(data)) and data[:, 1:].min() > 0
    return times, data


def generate(branch):
    t, fine = simulate(0.125, branch)
    _, coarse = simulate(0.25, branch)
    np.testing.assert_allclose(fine[::2, 0], coarse[:, 0], rtol=0, atol=1e-7)
    np.testing.assert_allclose(fine[::2, 1:], coarse[:, 1:], rtol=0, atol=0.01)
    extrema = []
    for h in fine[:, 1:].T:
        a, b = np.argmax(h), np.argmin(h)
        extrema.append([h[a], t[a], h[b], t[b]])
    # Common samples every 10 ms and full-grid extrema.
    return dict(extrema=np.round(extrema, 8).tolist(), samples=np.round(fine[::80], 11).tolist())


if __name__ == "__main__":
    for name in ("line", "branch"):
        result = generate(name == "branch")
        print(name, result["samples"][0], result["samples"][20], result["extrema"])
        samples = ",\n".join("    " + json.dumps(row) for row in result["samples"])
        Path(__file__).with_name(name + ".json").write_text(
            '{"extrema": ' + json.dumps(result["extrema"]) + ',\n "samples": [\n' + samples + '\n]}\n')

"""Exact modal response to a reversing ramp. Run with Python 3 and NumPy."""
import json

import numpy as np

from asymmetric_arms import modes

# All knots coincide with time stations of both midpoint integrations.
KNOTS = [0., 0.02, 0.08, 0.12, 0.24]
LOAD = [0., 1000., -1000., 0., 0.]


def response(model, count, t):
    omega, shapes, stiffness, mass = model
    w = omega[:count, None]
    zeta = 0.035
    a = zeta * w
    b = w * np.sqrt(1 - zeta**2)
    # Integrate the unit step solution analytically. A unit ramp starting
    # at each knot changes the slope of the piecewise linear nodal load.
    q = np.zeros((count, len(t)))
    slopes = np.diff(LOAD) / np.diff(KNOTS)
    for start, change in zip(KNOTS, np.diff(np.r_[0., slopes])):
        u = np.maximum(t - start, 0.)
        offset = 2 * a / w**2
        transient = np.exp(-a*u) * (offset*np.cos(b*u) + (a*offset-1)/b * np.sin(b*u))
        q += change * (u - offset + transient) / w**2
    projection = shapes[0, :count, None]
    q *= projection
    acceleration = projection*np.interp(t, KNOTS, LOAD) - w**2*q
    # Restrained rows include inertia and continued modal damping.
    return ((np.dot(stiffness[:, :count], q) + np.dot(mass[:, :count], acceleration))
            / 1000).reshape(3, 3, -1)


def differences(spans):
    model = modes(spans)
    t = np.linspace(0., KNOTS[-1], 38401)
    low, full = (response(model, count, t) for count in (4, 9))
    result = []
    for arm in range(3):
        for subset in (slice(0, 1), slice(1, 3)):
            a, b = low[arm, subset], full[arm, subset]
            delta = np.linalg.norm(b - a, axis=0)
            i = np.argmax(delta)
            p, q = (np.max(np.linalg.norm(x, axis=0)) for x in (a, b))
            result.append([t[i], delta[i], p, q, *a[:, i], *b[:, i]])
    return result


if __name__ == '__main__':
    coarse, fine = differences(24), differences(48)
    for a, b in zip(coarse, fine):
        assert abs(a[0]-b[0]) <= 1.3e-5
        np.testing.assert_allclose(a[1:], b[1:], atol=0.001*b[3], rtol=0)
    # Hold the spatial grid fixed to isolate time integration error.
    same_mesh = [round(row[1], 10) for row in differences(12)]
    print(json.dumps(dict(times=KNOTS, loads=LOAD, same_mesh=same_mesh,
                          comparisons=[np.round(row, 10).tolist() for row in fine]),
                     indent=2, allow_nan=False))

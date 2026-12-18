"""Independent out-of-plane frame solution for the damped step in response_spectrum.rs.

Only NumPy is required. Units are N, m, kg, s until the final conversion.
Each station carries vertical displacement and rotations about global X and Y.
"""
import json

import numpy as np

OD = 0.1683
ID = OD - 2 * 0.00711
AREA = np.pi * (OD**2 - ID**2) / 4
I = np.pi * (OD**4 - ID**4) / 64
E = 202.28e9
G = E / 2.6
MASS = 7850 * AREA + 998.2 * np.pi * ID**2 / 4


def member(length, angle):
    # Integrate Hermite bending and linear twist in global coordinates.
    k, m = np.zeros((2, 6, 6))
    x, y = np.cos(angle), np.sin(angle)
    project = np.kron(np.eye(2), [[1, 0, 0], [0, y, -x], [0, x, y]])
    roots, weights = np.polynomial.legendre.leggauss(4)
    for r, weight in zip((roots + 1) / 2, weights * length / 2):
        l = length
        w = np.array([1 - 3*r**2 + 2*r**3, l*r*(1-r)**2, 0,
                      3*r**2 - 2*r**3, l*r**2*(r-1), 0])
        curvature = np.array([12*r-6, l*(6*r-4), 0, 6-12*r, l*(6*r-2), 0]) / l**2
        twist = np.array([0, 0, 1-r, 0, 0, r])
        rate = np.array([0, 0, -1, 0, 0, 1]) / l
        k += weight * I * (E*np.outer(curvature, curvature) + 2*G*np.outer(rate, rate))
        m += weight * MASS * (np.outer(w, w) + 2*I/AREA*np.outer(twist, twist))
    return project.T @ k @ project, project.T @ m @ project


def modes(spans):
    size = 3 * (1 + 3 * spans)
    k, m = np.zeros((2, size, size))
    fixed = []
    for arm, length in enumerate([4.5, 6, 7.5]):
        stiffness, mass = member(length / spans, arm * 2*np.pi/3)
        start = 0
        for j in range(spans):
            end = 1 + arm * spans + j
            ix = np.r_[3*start:3*start+3, 3*end:3*end+3]
            k[np.ix_(ix, ix)] += stiffness
            m[np.ix_(ix, ix)] += mass
            start = end
        fixed.extend(range(3*end, 3*end + 3))
    free = np.delete(np.arange(size), fixed)
    # Symmetric mass whitening, followed by a dense eigensolve.
    inv = np.linalg.inv(np.linalg.cholesky(m[np.ix_(free, free)]))
    sym = np.einsum("ij,jk->ik", inv, k[np.ix_(free, free)])
    lam, vectors = np.linalg.eigh(np.einsum("ij,jk->ik", sym, inv.T))
    phi = np.zeros((size, len(lam)))
    phi[free] = np.einsum("ij,jk->ik", inv.T, vectors)
    assert np.all(lam > 0)
    return np.sqrt(lam), phi, np.dot(k[fixed], phi), np.dot(m[fixed], phi)


def step(model, count, spans):
    omega, shapes, stiffness, mass = model
    w = omega[:count, None]
    load = 1000 * shapes[0, :count, None]
    zeta = 0.035
    wd = w * np.sqrt(1 - zeta**2)
    t = np.linspace(0, 0.24, 9601)
    # Exact damped unit step for each mass-normalized coordinate.
    q = load / w**2 * (1 - np.exp(-zeta*w*t) * (np.cos(wd*t) + zeta*w/wd*np.sin(wd*t)))
    # Viscous modal damping continued to the constrained rows through M phi.
    reaction = (np.dot(stiffness[:, :count], q)
                + np.dot(mass[:, :count], load - w**2*q)) / 1000
    stations = np.arange(0, len(shapes), 3 * (spans // 12))
    motion = np.max(abs(np.dot(shapes[stations, :count], q)), axis=0)
    result = dict(hz=w[:, 0] / (2*np.pi), travel=motion[::400], force=[], moment=[])
    for fz, mx, my in reaction.reshape(3, 3, -1):
        for key, field in [('force', abs(fz)), ('moment', np.hypot(mx, my))]:
            i = np.argmax(field)
            result[key].append([t[i], fz[i], mx[i], my[i]])
    return result


if __name__ == "__main__":
    coarse, fine = modes(24), modes(48)
    cases = []
    for count in (4, 9):
        a, b = step(coarse, count, 24), step(fine, count, 48)
        for key in b:
            np.testing.assert_allclose(a[key], b[key], rtol=0.001, atol=3e-7)
            b[key] = np.round(b[key], 10).tolist()
        cases.append(b)
    print(json.dumps(cases, indent=2, allow_nan=False))

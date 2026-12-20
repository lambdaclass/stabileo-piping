"""Quadratic pipe strips with Fourier modes around the wall. Units m, kN, kPa.

This experiment builds a fresh elastic model of the two-seat riser. Only the
Coulomb enumerator and the sampling convention are shared with the solid runs.
"""
import argparse
import json

import numpy as np
from scipy.linalg import solveh_banded
from scipy.linalg.blas import dgemm, dgemv

from pressure_3d import advance

X, Y, Z = np.eye(3)
RO, RI = .1683/2, .1683/2-.00711
AREA = np.pi*(RO**2-RI**2)
BORE = np.pi*RI**2
E, NU = 200e6, .30
G = E/(2*(1+NU))
LAME = 2*G*NU/(1-2*NU)
BODY = 9.80665e-3*(7850 + 998.2*BORE/AREA)
NOMINAL = .2286


def stations(n, radius):
    """Centres and two transported unit directors, including midside stations."""
    if n < 2 or n % 2 or not RO < radius < .5:
        raise ValueError('expected an even axial count and an admissible bend radius')
    def line(p, q, a, b, count):
        for t in np.arange(2*count)/(2*count):
            yield p+t*(q-p), a, b

    yield from line(0*X, .5*X, Y, Z, n)
    yield from line(.5*X, (1-radius)*X, Y, Z, n//2)
    angles = np.arange(2*n)*np.pi/(4*n)
    for t in angles:
        d = np.cos(t)*Z - np.sin(t)*X
        yield X+radius*(Z-X-d), Y, d
    yield from line(X+radius*Z, X+(1.5-radius)*Z, Y, -X, 2*n)
    for t in angles:
        d = np.cos(t)*Y - np.sin(t)*Z
        yield X+1.5*Z+radius*(Y-Z-d), d, -X
    end = X+1.5*Z+.5*Y
    yield from line(X+1.5*Z+radius*Y, end, -Z, -X, n//2)
    yield end, -Z, -X


def basis(order, face=None):
    """Tensor product in axial coordinate, thickness and periodic angle."""
    if order < 1:
        raise ValueError('the geometry needs at least the first harmonic')
    q, w = np.polynomial.legendre.leggauss(3)
    s, r = (q, w), (q, w)
    if face == 'bore':
        r = ([-1.], [1.])
    if face == 'cap':
        s = ([1.], [1.])
    count = max(24, 4*order+4)
    a = (np.arange(count)*2*np.pi/count, np.full(count, 2*np.pi/count))
    x, y, t = [arr.ravel() for arr in np.meshgrid(s[0], r[0], a[0], indexing='ij')]
    weights = np.einsum('i,j,k->ijk', s[1], r[1], a[1]).ravel()

    def lagrange(v):
        return (np.column_stack((v*(v-1)/2, 1-v*v, v*(v+1)/2)),
                np.column_stack((v-.5, -2*v, v+.5)))

    def product(u, v, z):
        return np.einsum('ij,ik,il->ijkl', u, v, z).reshape(len(t), -1)

    l, dl = lagrange(x)
    h, dh = lagrange(y)
    m = np.arange(1, order+1)
    c, d = np.cos(np.outer(t, m)), np.sin(np.outer(t, m))
    angular = np.column_stack((np.ones_like(t), c, d))
    deriv = np.column_stack((np.zeros_like(t), -d*m, c*m))
    gradients = np.stack([product(dl, h, angular), product(l, dh, angular),
                          product(l, h, deriv)], axis=-1)
    return product(l, h, angular), gradients, weights


def coordinates(frames, order):
    # The position field is exactly representable in the trial space, so a
    # rigid rotation has zero strain even where the centreline curves.
    out = np.zeros((len(frames), 3, 2*order+1, 3))
    for i, (centre, a, b) in enumerate(frames):
        out[i, :, 0] = centre
        out[i, :, 1] = np.linspace(RI, RO, 3)[:, None]*a
        out[i, :, order+1] = np.linspace(RI, RO, 3)[:, None]*b
    return out.reshape(-1, 3)


def traction(x, rule, cap):
    shape, grad, w = rule
    ds, dr, dt = np.einsum('qi,aqj->jai', x, grad)
    area = np.cross(dr, dt) if cap else np.cross(dt, ds)
    return dgemm(1., shape.T, area * (w*1000*(BORE/AREA if cap else 1.))[:, None])


def element(x, rule):
    shape, grad, w = rule
    jac = x.T @ grad
    dv = w*np.linalg.det(jac)
    if not np.all(dv > 0):
        raise ValueError('invalid geometry')
    # Engineering shear strains ordered xy, yz, zx. Form the elastic energy
    # as a Gram matrix with separate volumetric and shear terms.
    g = grad @ np.linalg.inv(jac) * np.sqrt(dv)[:, None, None]
    b = np.zeros((7, len(w), len(x), 3))
    for j in range(3):
        k = (j+1) % 3
        b[j, :, :, j] = np.sqrt(2*G)*g[:, :, j]
        b[j+3, :, :, j] = np.sqrt(G)*g[:, :, k]
        b[j+3, :, :, k] = np.sqrt(G)*g[:, :, j]
    b[6] = np.sqrt(LAME)*g
    b = b.reshape(-1, x.size)
    # Use the same BLAS as SciPy's linear solves. The default NumPy
    # matmul on Accelerate can flag overflow for these finite products.
    return dgemm(1., b.T, b), dgemv(-BODY, shape.T, dv)


def solve(n, order, radius=NOMINAL):
    """Return the six-seat response, gravity and pressure per MPa."""
    frames = list(stations(n, radius))
    xyz = coordinates(frames, order)
    width = 3*(2*order+1)*3
    size = xyz.size
    # Every element couples only three consecutive axial stations.
    band = np.zeros((3*width, size))
    loads = np.zeros((size, 8))
    for j, station in enumerate((2*n, len(frames)-1)):
        for layer in (0, 2):
            start = width*station+layer*width//3
            loads[start:start+3, 3*j:3*j+3] = .5*np.eye(3)
    i, j = np.tril_indices(3*width)
    volume, bore, cap = [basis(order, face) for face in (None, 'bore', 'cap')]
    for start in range(0, size-width, 2*width):
        end = start+3*width
        x = xyz[start//3:end//3]
        k, gravity = element(x, volume)
        band[i-j, start+j] += k[i, j]
        loads[start+2:end:3, 6] += gravity
        f = traction(x, bore, False)
        if end == size:
            f += traction(x, cap, True)
        loads[start:end, 7] += f.ravel()
    # Constant translations and infinitesimal rotations give the pressure wrench.
    p = loads[:, 7].reshape(-1, 3)
    np.testing.assert_allclose(p[::2*order+1].sum(axis=0), 1000*BORE*X, atol=1e-10, rtol=0)
    np.testing.assert_allclose(np.cross(xyz, p).sum(axis=0), 0., atol=1e-10)
    f = loads[width:]  # clamp the entire inlet
    u = solveh_banded(band[:, width:], f, lower=True)
    response = dgemm(1., f[:, :6].T, u)
    h = response[:, :6]
    np.testing.assert_allclose(h, h.T, atol=1e-11, rtol=0)
    np.linalg.cholesky(h)
    return (h+h.T)/2, response[:, 6], response[:, 7]


def replay(fields, radius, count):
    h, gravity, pressure = fields
    inertia = np.pi*(RO**4-RI**4)/4
    kn = 3e4*E*inertia/np.array([.5, 2.5+(np.pi-4)*radius])**3
    offset = np.zeros((2, 3))
    for i in range(4*count+1):
        phase = i % (2*count)
        pa = 100000 + 7900000*min(phase, 2*count-phase)/count
        contacts = advance(0., offset, h, gravity + pa/1e6*pressure, kn)
        yield dict(pressure_kpa=pa/1000, contacts=contacts)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--axial', type=int, choices=range(2, 49, 2), default=24)
    parser.add_argument('--order', type=int, choices=range(1, 9), default=6)
    parser.add_argument('--radius', type=float, default=NOMINAL)
    parser.add_argument('--steps', type=int, choices=(16, 32), default=16)
    args = parser.parse_args()
    fields = solve(args.axial, args.order, args.radius)
    print(json.dumps(dict(axial=args.axial, order=args.order, radius_m=args.radius,
                          steps_per_leg=args.steps, steps=list(replay(fields, args.radius, args.steps))),
                     allow_nan=False))

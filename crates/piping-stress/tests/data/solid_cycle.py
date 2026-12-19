"""Independent Q2 solid check of the offset riser, in metres, kN and kPa.

Run with NumPy and SciPy, see docs/CORE_9_PRESSURE.md. The geometry, loads,
elasticity and constraints here do not read a Piping or CalculiX solution.
Only the two-seat Coulomb enumerator is shared with the CalculiX experiment.
"""
from itertools import product
import json
import sys

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import splu

from pressure_3d import advance

RO, T = 0.1683 / 2, 0.00711
RI = RO - T
STEEL, WATER = 7850., 998.2
E, NU = 200e6, 0.30
BORE, METAL = np.pi*RI**2, np.pi*(RO**2-RI**2)
INERTIA = np.pi*(RO**4-RI**4)/4
RHO_G = 9.80665e-3 * (STEEL + WATER*BORE/METAL)
STRAIN = 1000*BORE/METAL*(1-2*NU)/E
MU = E/(2*(1+NU))
LAMBDA = 2*MU*NU/(1-2*NU)
X, Y, Z = np.eye(3)


def mesh(n, sectors, radius, straight, single=False):
    """Analytic centreline and transported radial frames, no chord input."""
    assert n >= 2 and n % 2 == 0 and sectors % 4 == 0 and RO < radius < .5
    theta = np.arange(2*sectors)*np.pi/sectors
    r = np.linspace(RI, RO, 3)
    slices = []

    def ring(c, a, b):
        direction = np.outer(np.cos(theta), a) + np.outer(np.sin(theta), b)
        slices.append(c + r[:, None, None]*direction)

    def line(p, q, a, b, count):
        for t in np.linspace(0, 1, 2*count, endpoint=False):
            ring(p + t*(q-p), a, b)

    line(0*X, .5*X, Y, Z, n)
    if straight:
        line(.5*X, 3*X, Y, Z, 5*n)
        ring(3*X, Y, Z)
    else:
        angles = np.linspace(0, np.pi/2, 2*n, endpoint=False)
        # At each bend the local frame rotates about the binormal.
        a, b = X, X+1.5*Z
        line(.5*X, a-radius*X, Y, Z, n//2)
        for t in angles:
            normal = np.cos(t)*Z - np.sin(t)*X
            ring(a + radius*(Z-X-normal), Y, normal)
        if single:
            line(a+radius*Z, a+Z, Y, -X, 3*n//2)
            ring(a+Z, Y, -X)
        else:
            line(a+radius*Z, b-radius*Z, Y, -X, 2*n)
            for t in angles:
                normal = np.cos(t)*Y - np.sin(t)*Z
                ring(b + radius*(Y-Z-normal), normal, -X)
            line(b+radius*Y, b+.5*Y, -Z, -X, n//2)
            ring(b+.5*Y, -Z, -X)

    p = np.asarray(slices)
    grid = np.arange(p.size//3).reshape(p.shape[:-1])
    starts = np.asarray(list(product(range(0, len(p)-1, 2), range(0, 2*sectors, 2))))
    i, j, k = np.indices((3, 3, 3)).reshape(3, -1)
    conn = grid[starts[:, :1]+i, j, (starts[:, 1:]+k) % (2*sectors)]
    return p.reshape(-1, 3), conn, grid


def quadrature(face=None):
    """Tensor-product quadratic Lagrange interpolation, three Gauss points per axis."""
    x, w = np.polynomial.legendre.leggauss(3)
    rules = [list(zip(x, w))]*3
    if face == "outlet":
        rules[0] = [(1., 1.)]
    if face == "bore":
        rules[1] = [(-1., 1.)]
    for sample in product(*rules):
        q, weight = np.array(sample).T
        shape = np.stack((q*(q-1)/2, 1-q*q, q*(q+1)/2), axis=1)
        deriv = np.stack((q-.5, -2*q, q+.5), axis=1)

        def tensor(rows):
            return np.einsum('i,j,k->ijk', *rows).ravel()

        grad = []
        for axis in range(3):
            rows = shape.copy()
            rows[axis] = deriv[axis]
            grad.append(tensor(rows))
        yield tensor(shape), np.stack(grad, axis=1), weight.prod()


def element_matrices(coords):
    """Assemble isotropic stiffness using physical gradients at all 27 points."""
    k = np.zeros((len(coords), 27, 3, 27, 3))
    gravity = np.zeros((len(coords), 27))
    for shape, grad, weight in quadrature():
        jac = coords.transpose(0, 2, 1) @ grad
        det = np.linalg.det(jac)
        assert det.min() > 0
        dv = det * weight
        g = grad @ np.linalg.inv(jac)
        # K_ai,bj = lambda g_ai g_bj + mu (g_aj g_bi + delta_ij g_a.g_b).
        flat = g.reshape(len(coords), 81)
        pair = (flat[:, :, None] * flat[:, None, :] * dv[:, None, None]).reshape(k.shape)
        k += LAMBDA*pair + MU*pair.swapaxes(2, 4)
        dot = (g @ g.transpose(0, 2, 1)) * (MU*dv[:, None, None])
        for i in range(3):
            k[:, :, i, :, i] += dot
        gravity -= RHO_G * dv[:, None]*shape
    return k.reshape(-1, 81, 81), gravity


def surface(xyz, cells, kind):
    """Integrate vector tractions. The bore force points into the metal."""
    f = np.zeros_like(xyz)
    coords = xyz[cells].transpose(0, 2, 1)
    for shape, grad, w in quadrature(kind):
        jac = coords @ grad
        area = np.cross(jac[:, :, 2], jac[:, :, 0]) if kind == "bore" else np.cross(jac[:, :, 1], jac[:, :, 2])
        np.add.at(f, cells, area[:, None, :]*(shape*w)[None, :, None])
    return f


def fields(n, sectors, radius, straight=False, breathing=False, single=False):
    xyz, cells, grid = mesh(n, sectors, radius, straight, single)
    ndof = xyz.size
    # Six unit seat loads, weight, pressure on bore, end thrust.
    loads = np.zeros((len(xyz), 3, 9))
    rings = [grid[i, [0, 2]].ravel() for i in (2*n, -1)]
    for j, ring in enumerate(rings):
        loads[ring, :, 3*j:3*j+3] = np.eye(3)/len(ring)
    loads[:, :, 7] = 1000*surface(xyz, cells, "bore")
    loads[:, :, 8] = 1000*BORE/METAL*surface(xyz, cells[-sectors:], "outlet")
    # The pressure wrench on the full pipe (excluding inlet cap) must
    # equal pA along X at the inlet. It cannot apply a net moment there.
    pressure = loads[:, :, 7:].sum(axis=2)
    np.testing.assert_allclose(pressure.sum(axis=0), 1000*BORE*X, atol=.003, rtol=0)
    np.testing.assert_allclose(np.cross(xyz, pressure).sum(axis=0), 0., atol=1e-9)
    dofs = (3*cells[:, :, None] + np.arange(3)).reshape(-1, 81).astype(np.int32)
    stiffness = np.empty((len(cells), 81, 81))
    for i in range(0, len(cells), 64):
        block = cells[i:i+64]
        stiffness[i:i+64], gravity = element_matrices(xyz[block])
        np.add.at(loads[:, 2, 6], block, gravity)
    rows = np.broadcast_to(dofs[:, :, None], stiffness.shape)
    cols = np.broadcast_to(dofs[:, None, :], stiffness.shape)
    k = coo_matrix((stiffness.ravel(), (rows.ravel(), cols.ravel())), shape=(ndof, ndof)).tocsc()
    del stiffness
    fixed = np.zeros_like(xyz, dtype=bool)
    if breathing:
        # Hold the inlet in its plane and block tangential motion at the
        # four quadrants, leaving radial expansion of the inlet ring free.
        fixed[grid[0], 0] = True
        fixed[grid[0, :, ::sectors], 2] = True
        fixed[grid[0, :, sectors//2::sectors], 1] = True
    else:
        fixed[grid[0]] = True
    free = ~fixed.ravel()
    f = loads.reshape(ndof, 9)[free]
    matrix = k[free, :][:, free]
    u = splu(matrix, permc_spec="NATURAL").solve(f)
    assert np.isfinite(u).all()
    assert np.max(np.abs(matrix @ u - f)) < 1e-6
    movement = f[:, :6].T @ u
    h = movement[:, :6]
    assert np.linalg.eigvalsh(h).min() > 0 and np.max(abs(h-h.T)) < 1e-10
    full = np.zeros(ndof)
    full[free] = u[:, 7]+u[:, 8]
    return xyz, grid, full.reshape(-1, 3), (h+h.T)/2, movement[:, 6], movement[:, 7]+movement[:, 8]


def solve(n, sectors, radius, straight=False, breathing=False):
    xyz, grid, displacement, h, weight, pressure = fields(n, sectors, radius, straight, breathing)
    # Measure change of transverse position over the middle half of the
    # straight riser, away from the tangent points. No contact loads here.
    rings = grid[[6*n, 8*n]].reshape(2, -1)
    dx = displacement[rings, 0].mean(axis=1)
    dz = xyz[rings, 2].mean(axis=1)
    slope = 0. if straight else (dx[1]-dx[0])/(dz[1]-dz[0])
    return h, weight, pressure, slope


def history(radius, count, h, weight, free):
    lengths = np.array([.5, 2.5 + (np.pi-4)*radius])
    kn = 3e4*E*INERTIA/lengths**3
    offset = np.zeros((2, 3))
    rows = []
    for step in range(4*count + 1):
        phase = step % (2*count)
        p = 100 + 7900*min(phase, 2*count-phase)/count
        # The entire free pressure field has already been applied. Pass
        # zero to suppress the enumerator's own axial-strain contribution.
        seats = advance(0., offset, h, weight + p/1000*free, kn)
        rows.append(dict(pressure_kpa=p, contacts=seats))
    return rows


def summary(rows, count):
    top = [r['contacts'][1] for r in rows]
    off = [c['state'] == 'open' for c in top]
    changes = [i for i in range(1, len(off)) if off[i] != off[i-1]]
    assert not off[0] and not off[-1]
    return dict(transitions=changes, opening_mm=round(max(0., top[count]['motion'][2])*1000, 9),
                at_high=rows[count]['contacts'])


def generate():
    nominal = .2286
    # A flat, radially free inlet reproduces the straight closed tube
    # solution. The cap pressure alone must not enter as a second strain.
    _, _, p, _ = solve(6, 16, nominal, straight=True, breathing=True)
    np.testing.assert_allclose(p, STRAIN*np.array([.5, 0, 0, 3, 0, 0]), rtol=1e-5, atol=1e-10)
    for n, sectors, radius, breathing in [
        (6, 16, nominal, False), (10, 24, nominal, False), (12, 32, nominal, False),
        (10, 24, .16, False), (10, 24, .35, False), (10, 24, nominal, True),
    ]:
        h, g, pressure, slope = solve(n, sectors, radius, breathing=breathing)
        full = history(radius, 16, h, g, pressure)
        refined = history(radius, 32, h, g, pressure)
        uniform = history(radius, 16, h, g, STRAIN*np.array([.5, 0, 0, 1, .5, 1.5]))
        data = dict(radius_m=radius, breathing=breathing, elements=6*n*sectors,
                    free_m_per_mpa=pressure.round(12).tolist(),
                    dx_dz_per_mpa=round(float(slope), 12), base=summary(full, 16),
                    refined=summary(refined, 32), uniform=summary(uniform, 16))
        print(n, sectors, radius, breathing, data['base']['transitions'],
              data['refined']['transitions'], data['base']['opening_mm'],
              data['uniform']['opening_mm'], slope, file=sys.stderr, flush=True)
        if n == 12:
            data['steps'] = full
        yield data


if __name__ == '__main__':
    print('[')
    for i, case in enumerate(generate()):
        if i:
            print(',')
        rows = case.pop('steps', None)
        header = json.dumps(case, allow_nan=False)
        if rows:
            print(header[:-1] + ', "steps": [')
            print(',\n'.join(json.dumps(row, allow_nan=False) for row in rows))
            print(']}', end='')
        else:
            print(header, end='')
    print('\n]')

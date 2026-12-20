"""Closed-end pressure riser. Generate with python3 -B ccx_cycle.py /path/to/ccx.

CalculiX C3D20R solids supply the seat influence columns and the free
responses to weight and internal pressure. Contact is solved separately in
Python using the enumerator in pressure_3d.py. Units: m, kN, kPa.
"""
import json
import math
import sys

import numpy as np

from calculix.generate import run, tables, id_lines
from pressure_3d import advance, SEATS
from pressure_rests import R, OD, WALL, E, NU, I, BORE, A, WEIGHT

# Corner nodes then the twelve edge midpoints. Axes: radial, circumferential,
# longitudinal. Face 6 is the bore and face 2 is the outlet annulus.
OFFSETS = [(0,0,0),(2,0,0),(2,2,0),(0,2,0),(0,0,2),(2,0,2),(2,2,2),(0,2,2),
           (1,0,0),(2,1,0),(1,2,0),(0,1,0),(1,0,2),(2,1,2),(1,2,2),(0,1,2),
           (0,0,1),(2,0,1),(2,2,1),(0,2,1)]


def sections(n, upper_radius=None):
    """Sweep an orthonormal basis along the exact centreline, including N2."""
    stations = []
    def add(x, u, v):
        stations.append(tuple(map(np.array, (x, u, v))))

    for x in np.linspace(0, .5, 2*n+1):
        add([x,0,0], [0,1,0], [0,0,1])
    for x in np.linspace(.5, 1-R, n+1)[1:]:
        add([x,0,0], [0,1,0], [0,0,1])
    for th in np.linspace(0, math.pi/2, 2*n+1)[1:]:
        c, s = math.cos(th), math.sin(th)
        add([1-R+R*s,0,R*(1-c)], [0,1,0], [-s,0,c])
    top = R if upper_radius is None else upper_radius
    for z in np.linspace(R, 1.5-top, 4*n+1)[1:]:
        add([1,0,z], [0,1,0], [-1,0,0])
    for th in np.linspace(0, math.pi/2, 2*n+1)[1:]:
        c, s = math.cos(th), math.sin(th)
        add([1,top*(1-c),1.5-top+top*s], [0,c,-s], [-1,0,0])
    for y in np.linspace(top, .5, n+1)[1:]:
        add([1,y,1.5], [0,0,-1], [-1,0,0])
    return stations


def solve(ccx, n, nc, nr=1, straight=False, upper_radius=None, extra_rest=False):
    assert n % 2 == 0 and nc % 4 == 0
    stations = sections(n, upper_radius)
    if straight:
        stations = [(np.array([x, 0, 0]), np.array([0, 1, 0]), np.array([0, 0, 1]))
                    for x in np.linspace(0, 3, 12*n+1)]
    ids, points, elements = {}, [], []
    last = len(stations)-1
    def node(i, j, k):
        key = (i, j % (2*nc), k)
        if key not in ids:
            x, u, v = stations[i]
            th = math.pi * key[1] / nc
            radius = OD/2 - WALL + WALL*k/(2*nr)
            points.append(x + radius*(math.cos(th)*u + math.sin(th)*v))
            ids[key] = len(points)
        return ids[key]
    for i in range(0, last, 2):
        for j in range(0, 2*nc, 2):
            for layer in range(nr):
                elements.append([node(i+c,j+b,2*layer+a) for a,b,c in OFFSETS])
    fixed = [v for (i,_,_),v in ids.items() if i==0]
    # Equal work-conjugate weights for the nodal forces and displacements.
    # Extra vertical rest on the riser at z=0.75 m, halfway between equal bends.
    if extra_rest:
        assert not straight and upper_radius is None
        np.testing.assert_allclose(stations[7*n][0], [1., 0., .75])
    sites = (2*n, 7*n, last) if extra_rest else (2*n, last)
    dofs = 3 * len(sites)
    rings = [[ids[i,j,k] for j in range(2*nc) for k in (0,2*nr)] for i in sites]
    d = ["*NODE"] + ["%d,%.11g,%.11g,%.11g" % (i+1,*x) for i,x in enumerate(points)]
    d += ["*ELEMENT,TYPE=C3D20R,ELSET=BODY"]
    for i, e in enumerate(elements):
        d += [f"{i+1},"+",".join(map(str,e[:14]))+",", ",".join(map(str,e[14:]))]
    d += ["*ELSET,ELSET=CAP"] + id_lines(range(len(elements)-nc*nr+1,len(elements)+1))
    d += ["*ELSET,ELSET=BORE"] + id_lines(range(1,len(elements)+1,nr))
    d += ["*MATERIAL,NAME=STEEL","*ELASTIC",f"{E},{NU}","*DENSITY",f"{WEIGHT/(9.80665*A)}",
          "*SOLID SECTION,ELSET=BODY,MATERIAL=STEEL","*NSET,NSET=BASE"] + id_lines(fixed)
    d += ["*NSET,NSET=OUT"] + id_lines([idx for ring in rings for idx in ring]) + ["*BOUNDARY","BASE,1,3"]
    for j in range(dofs+2):
        d += ["*STEP","*STATIC"]
        if j < dofs:
            ring = rings[j//3]
            d += ["*CLOAD,OP=NEW"] + [f"{idx},{1+j%3},{1/len(ring):.14g}" for idx in ring]
        elif j == dofs:
            d += ["*CLOAD,OP=NEW",f"{rings[0][0]},1,0.","*DLOAD","BODY,GRAV,9.80665,0,0,-1"]
        else:
            # 1 MPa at the bore plus the missing cap thrust over the end wall.
            d += ["*DLOAD,OP=NEW","BODY,GRAV,0.,0,0,-1","BORE,P6,1000.",f"CAP,P2,{-1000*BORE/A:.12g}"]
        d += ["*NODE PRINT,NSET=OUT","U","*END STEP"]
    result = tables(run(ccx,d),"displacements")
    assert len(result)==dofs+2
    cols = np.array([[np.mean([r[k] for k in ring],axis=0) for ring in rings] for r in result]).reshape(dofs+2,dofs).T
    h = cols[:,:dofs]
    assert np.isfinite(cols).all()
    print(n,nc,len(elements),'asym',np.max(np.abs(h-h.T)), 'free',cols[:,dofs:],file=sys.stderr)
    assert np.max(np.abs(h-h.T)) < 1e-9 and np.linalg.eigvalsh(h).min()>0
    return (h+h.T)/2, cols[:,dofs], cols[:,dofs+1]


def history(h, weight, pressure, count=16):
    kn = 3e4*E*I/np.array([.5, 2.5-4*R+math.pi*R])**3
    offset = np.zeros((2,3))
    rows = []
    for i in range(4*count+1):
        p = 100 + 7900*(1-abs(i%(2*count)-count)/count)
        rows.append(dict(pressure_kpa=p, contacts=advance(0.,offset,h,weight+p/1000*pressure,kn)))
    return rows


def reference(ccx):
    strain = (1-2*NU)*1000*BORE/(E*A)
    # Closed straight tube: test the bore face, cap thrust, sign and units
    # away from the built-in end before applying either elbow.
    _, _, u = solve(ccx, 4, 24, straight=True)
    assert abs(u[3] / (3*strain) - 1) < .01 and max(abs(u[4:])) < 1e-8
    for n, nc, nr in [(8,24,1), (12,32,1), (12,32,2)]:
        h, weight, pressure = solve(ccx, n, nc, nr)
        yield 6*n*nc*nr, pressure, history(h, weight, pressure)
    # Keep compliance and weight unchanged. Replace only free pressure
    # displacement by uniform closed-end strain on the same centreline.
    uniform = strain*SEATS.ravel()
    yield 0, uniform, history(h, weight, uniform)


if __name__ == "__main__":
    print("[")
    for i, (size, free, rows) in enumerate(reference(sys.argv[1])):
        if i:
            print(",")
        print('{"elements":', size, ', "free_m_per_mpa":', json.dumps(free.tolist()),
              ', "steps_per_leg": 16, "steps": [')
        print(",\n".join(json.dumps(row, allow_nan=False) for row in rows))
        print("]}", end="")
    print("\n]")

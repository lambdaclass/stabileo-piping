"""Unreinforced equal tee in docs/examples/pressure-tee.json, units m, kN, kPa.

Run with CalculiX 2.24 and NumPy from this directory:
    python3 -B ccx_flexible_tee.py /path/to/ccx /tmp/flex

Each output tee-N.json contains [H,g,p] in the ccx_branch.py convention.
Only the six unit ring loads, gravity and closed-end pressure enter the
continuum solves. Contact and all piping-engine calculations are separate.
"""
import argparse
import hashlib
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np

from calculix.generate import id_lines, run, tables
from ccx_cycle import OFFSETS
from pressure_rests import A, BORE, E, NU, OD, WALL, WEIGHT


def mesh(n, nc, nr):
    """Conforming 20-node bricks on three tube sectors.

    In coordinates relative to N2 let x be the through axis and y the branch.
    On each cylinder of radius r the seam is y=|x| on the branch side. The
    rear half of the two through sectors joins at x=0. Sampling both sides
    of the seam at the same angles and radii gives shared quadratic nodes,
    including the two radial edges common to all three blocks.
    """
    assert n % 2 == 0 and nc % 4 == 0
    coords, shared, cells, clamp, rings = [], {}, [], [], []
    outer, bore = [], []
    for arm in (-1, 1, 2):
        ids = {}

        def node(i, j, k):
            key = i, j % (2*nc), k
            if key in ids:
                return ids[key]
            theta = math.pi * key[1]/nc
            radius = OD/2 - WALL + WALL*k/(2*nr)
            a, z = radius*math.cos(theta), radius*math.sin(theta)
            start = abs(a) if arm == 2 else max(0., a)
            # Grade the first 200 mm toward the intersection. The other
            # half of the stations is uniform, including the clamped end.
            s = i/n
            length = (start+(.2-start)*(.12*s+.88*s*s) if s <= 1.
                      else .2+.8*(s-1.))
            pt = (1.-a, length, z) if arm == 2 else (1.+arm*length, a, arm*z)
            # No coordinate-based welding outside the analytic interfaces.
            if i == 0:
                joint_key = tuple(round(x, 12) for x in pt)
                if joint_key in shared:
                    ids[key] = shared[joint_key]
                    return ids[key]
            coords.append(pt)
            ids[key] = len(coords)
            if i == 0:
                shared[joint_key] = ids[key]
            return ids[key]

        for i in range(0, 2*n, 2):
            for j in range(0, 2*nc, 2):
                for k in range(0, 2*nr, 2):
                    cells.append([node(i+c, j+b, k+a) for a, b, c in OFFSETS])
                    if not k:
                        bore.append(len(cells))
                    if i == 2*n-2:
                        outer.append(len(cells))
        if arm == -1:
            clamp = [idx for (i, _, _), idx in ids.items() if i == 2*n]
        else:
            rings.append([ids[2*n, j, k] for j in range(2*nc) for k in (0, 2*nr)])
    # Count all eight nodes on each face, including the mid-edge nodes.
    # The only free faces are the three annuli and the two tube skins.
    faces = [[i for i, off in enumerate(OFFSETS) if off[axis] == side]
             for axis in range(3) for side in (0, 2)]
    count = Counter(tuple(sorted(cell[i] for i in face)) for cell in cells for face in faces)
    assert all(len(set(c)) == 20 for c in cells)
    assert max(count.values()) == 2
    assert sum(v == 1 for v in count.values()) == 3*nc*(2*n+nr)
    assert len(set(outer)) == 3*nc*nr and len(set(bore)) == 3*n*nc
    return np.array(coords), cells, clamp, rings, outer, bore


def deck_for(n, nc, nr):
    return make_deck(*mesh(n, nc, nr))


def make_deck(coords, cells, clamp, rings, outer, bore):
    deck = ["*NODE"] + ["%d,%.14g,%.14g,%.14g" % (i, *x)
                        for i, x in enumerate(coords, 1)]
    deck.append("*ELEMENT,TYPE=C3D20R,ELSET=BODY")
    for i, el in enumerate(cells, 1):
        deck += [f"{i},"+",".join(map(str, el[:14]))+",", ",".join(map(str, el[14:]))]
    deck += ["*ELSET,ELSET=CAPS"] + id_lines(outer)
    deck += ["*ELSET,ELSET=BORE"] + id_lines(bore)
    deck += ["*MATERIAL,NAME=STEEL", "*ELASTIC", f"{E},{NU}",
             "*DENSITY", f"{WEIGHT/(9.80665*A)}", "*SOLID SECTION,ELSET=BODY,MATERIAL=STEEL"]
    deck += ["*NSET,NSET=BASE"] + id_lines(clamp)
    deck += ["*NSET,NSET=OUT"] + id_lines(rings[0]+rings[1])
    deck += ["*BOUNDARY", "BASE,1,3"]
    for j in range(8):
        deck += ["*STEP", "*STATIC"]
        if j < 6:
            ring = rings[j//3]
            deck += ["*CLOAD,OP=NEW"] + [f"{node},{1+j%3},{1/len(ring):.14g}" for node in ring]
        elif j == 6:
            deck += ["*CLOAD,OP=NEW", f"{rings[0][0]},1,0.", "*DLOAD", "BODY,GRAV,9.80665,0,0,-1"]
        else:
            cap = -1000*BORE/A
            deck += ["*DLOAD,OP=NEW", "BODY,GRAV,0.,0,0,-1", "BORE,P6,1000.",
                     f"CAPS,P2,{cap:.14g}"]
        deck += ["*NODE PRINT,NSET=OUT", "U", "*NODE PRINT,NSET=BASE", "RF", "*END STEP"]
    return deck, coords, cells, rings


def balance(coords, rf, n):
    """Integrated internal RF at N1 plus external loads on unconstrained nodes."""
    r = OD/2
    def filled(radius):
        # Half of the equal-cylinder intersection volume and its first
        # moment in Y are removed from the three overlapping cylinders.
        return np.array([3*math.pi*radius**2 - 8/3*radius**3,
                         .5*math.pi*radius**2 - 3*math.pi/8*radius**4])
    vol, first = filled(r)-filled(r-WALL)
    weight = WEIGHT*vol/A
    residual = []
    for j, forces in enumerate(rf):
        positions = coords[np.array(list(forces))-1]
        loads = np.array(list(forces.values()))
        force = np.sum(loads, axis=0)
        moment = np.sum(np.cross(positions, loads), axis=0)
        if j < 6:
            f = np.eye(3)[j%3]
            loc = [2.,0.,0.] if j < 3 else [1.,1.,0.]
            force += f
            moment += np.cross(loc, f)
        elif j == 6:
            # End-plane quadratic weights sum to 1/6 of the last layer.
            force[2] += WEIGHT*(1.6/n)/6 - weight
            moment += np.cross([1.,first/vol,0.], [0.,0.,-weight])
        else:
            # The closed resultant vanishes, including the thrust applied
            # directly on the clamp. RF includes that clamp-plane traction.
            force[0] += 1000*BORE
        residual.append([*force, *moment])
    return np.array(residual)


def solve(ccx, output, n, nc, nr, *, recheck=False):
    deck, coords, cells, rings = deck_for(n, nc, nr)
    path = output / f'tee-{n}'
    source = '\n'.join(deck)+'\n'
    if recheck:
        assert path.with_suffix('.inp').read_text() == source, f"Deck changed at {path}"
        dat = path.with_suffix('.dat').read_text()
    else:
        path.with_suffix('.inp').write_text(source)
        dat = run(ccx, deck)
        path.with_suffix('.dat').write_text(dat)
    result = tables(dat, "displacements")
    rf = tables(dat, "forces")
    assert len(result) == len(rf) == 8
    clamp = set(np.flatnonzero(coords[:, 0] == 0.) + 1)
    assert clamp and all(set(r) == clamp for r in rf)
    assert all(set(r) == set(rings[0]+rings[1]) for r in result)
    cols = np.array([[np.mean([r[idx] for idx in ring], axis=0)
                      for ring in rings] for r in result]).reshape(8, 6).T
    h = cols[:, :6]
    assert np.isfinite(cols).all()
    asym = np.max(np.abs(h-h.T))
    h = (h+h.T)/2
    eig = np.linalg.eigvalsh(h)
    residual = balance(coords, rf, n)
    print(n, nc, nr, len(coords), len(cells), "asym", asym, "min eigenvalue", eig.min(),
          "peak residuals", np.max(np.abs(residual), axis=0), flush=True)
    assert asym < 1e-9 and eig.min() > 0
    # Six-decimal RF tables, quadratic circle approximation and analytic
    # rather than discrete mass/area in balance(). Compare per component.
    assert np.max(np.abs(residual[:6])) < 1e-5
    assert np.max(np.abs(residual[6])) < 5e-5
    assert np.max(np.abs(residual[7])) < 5e-4
    # Mirror symmetry across Z=0 separates in-plane from out-of-plane
    # work. Pressure and gravity individually preserve this parity.
    assert np.max(np.abs(h[np.ix_([2, 5], [0, 1, 3, 4])])) < 1e-9
    assert np.max(np.abs(cols[[2, 5], 7])) < 1e-9
    assert np.max(np.abs(cols[[0, 1, 3, 4], 6])) < 1e-9
    assert max(cols[[2, 5], 6]) < 0
    assert cols[0, 7] > 0 and cols[4, 7] > 0
    fields = h, cols[:, 6], cols[:, 7]
    path.with_suffix('.json').write_text(json.dumps([x.tolist() for x in fields], allow_nan=False))
    return fields


def change(a, b):
    """Largest absolute change divided by peak magnitude of the finer field."""
    return [float(np.max(np.abs(x-y))/np.max(np.abs(y))) for x, y in zip(a, b)]


def main():
    if not __debug__:
        raise RuntimeError("This validation requires assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ccx', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--recheck', action='store_true',
                        help='Recheck saved CalculiX tables if the regenerated decks match')
    args = parser.parse_args()
    sample = Path(__file__).resolve().parents[4]/'docs/examples/pressure-tee.json'
    digest = hashlib.sha256(sample.read_bytes()).hexdigest()
    assert digest == '0118e5e4ba17b96fa84ab40e8f9993a7c0a584de610454702c35685426e7da21'
    reference = Path(__file__).with_suffix('.json')
    assert reference.resolve().parent != args.output.resolve(), "Choose a separate output directory"
    expected = json.loads(reference.read_text())
    meshes = {}
    for n, nc, nr in ((16, 24, 1), (24, 36, 2), (32, 48, 2), (24, 36, 3)):
        path = args.output/'three-layers' if nr == 3 else args.output
        path.mkdir(parents=True, exist_ok=True)
        label = "24x3" if nr == 3 else str(n)
        meshes[label] = solve(str(args.ccx.resolve()), path, n, nc, nr, recheck=args.recheck)
    frozen = {label: [v.tolist() for v in values] for label, values in meshes.items()}
    (args.output/'ccx_flexible_tee.json').write_text(json.dumps(frozen, indent=2, allow_nan=False)+'\n')
    for a, b in [('16', '32'), ('24', '32'), ('24', '24x3')]:
        delta = change(meshes[a], meshes[b])
        print(a, 'to', b, "relative mesh changes H, g and p", delta)
        # The single-layer mesh is reported separately. Test the two
        # refinements of the two-layer intermediate mesh independently.
        if a == '24':
            assert max(delta) < .002
    assert meshes.keys() == expected.keys()
    for label, fields in meshes.items():
        assert len(expected[label]) == 3
        for field, ref in zip(fields, expected[label]):
            np.testing.assert_allclose(field, ref, rtol=1.e-5, atol=1.e-10)


if __name__ == '__main__':
    main()

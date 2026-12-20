"""Independent closed-end branch elasticity using CalculiX C3D20R.

From the repository root:
    OMP_NUM_THREADS=2 python3 -B crates/piping-stress/tests/data/ccx_branch.py /path/to/ccx /tmp/branch

The tubes extend to each junction centre and have separate meshes.
All nodes of the three incident end sections share the six linearized
rigid motions at each tee. There is no tee cutback, extra mass, weld, shell
intersection or local flexibility in this idealization. Each tube has
closed-end thrust on both ends. The induced resultant on the joint
therefore accounts for the change of pressure area vector at the branch.
Only linear elastic fields are computed here. The JSON arrays in order
are H (m/kN), gravity (m), pressure (m/MPa), in N3 XYZ, N4 XYZ order.
No support stiffness, friction history or production outputs enter CCX.
The tee, offset and inclined cases use N1=(0,0,0) and N2=(1,0,0). The
respective N3/N4 pairs are (2,0,0)/(1,1,0), (2.25,0,0)/(1,-.75,0) and
(2,0,0)/(1,.6,.8). The double case puts a second junction at
(2,0,0), its free run end at (3,0,0), and uses the rings N4=(1,1,0) and N6=(2,-1,0) as outputs.
The suffix gives the number of elements per metre.
"""
import argparse
import json
from pathlib import Path

import numpy as np

from calculix.generate import id_lines, run, tables
from ccx_cycle import OFFSETS
from pressure_rests import A, BORE, E, NU, OD, WALL, WEIGHT


def rigid_section(nodes, coords, translation, rotation):
    """u_node = t + theta cross (x_node - x_tee), linear MPCs."""
    lines = ["*EQUATION"]
    for node in nodes:
        x, y, z = coords[node-1] - coords[translation-1]
        for axis, row in enumerate(((0., z, -y), (-z, 0., x), (y, -x, 0.)), 1):
            terms = [f"{node},{axis},1.", f"{translation},{axis},-1."]
            terms.extend(f"{rotation},{j},{-v:.14g}" for j, v in enumerate(row, 1)
                         if abs(v) > 1e-14)
            lines.extend((str(len(terms)), ",".join(terms)))
    return lines


def solve(ccx, main, lateral, per_m, nc, nr, rise=0., double=False):
    """N3 and N4 offsets from N2 are (main,0,0) and (0,lateral,rise)."""
    coords, elements = [], []
    clamp, rings, starts, ends = [], [], [], []
    inlet, joint = np.zeros(3), np.array([1., 0., 0.])
    run_end, branch_end = joint + [main, 0., 0.], joint + [0., lateral, rise]
    junctions = [joint]
    # Start and end coordinates, junction indices, and output ring flag.
    pipes = [(inlet, joint, None, 0, False),
             (joint, run_end, 0, 1 if double else None, not double),
             (joint, branch_end, 0, None, True)]
    if double:
        assert (main, lateral, rise) == (1., 1., 0.)
        junctions.append(run_end)
        pipes.extend([(run_end, run_end + [1., 0., 0.], 1, None, False),
                      (run_end, run_end + [0., -1., 0.], 1, None, True)])
    faces = [[] for _ in junctions]
    for base, tip, start, end, output in pipes:
        vector = tip-base
        length = np.linalg.norm(vector)
        nz = round(length*per_m)
        u = np.cross([0., 0., 1.], vector/length)
        u /= np.linalg.norm(u)
        v = np.cross(vector/length, u)
        ids = {}

        def node(i, j, k):
            key = i, j % (2*nc), k
            if key not in ids:
                angle = np.pi*key[1]/nc
                radius = OD/2-WALL + WALL*k/(2*nr)
                coords.append(base + vector*(i/(2*nz)) +
                              radius*(np.cos(angle)*u + np.sin(angle)*v))
                ids[key] = len(coords)
            return ids[key]

        for i in range(0, 2*nz, 2):
            for j in range(0, 2*nc, 2):
                for k in range(0, 2*nr, 2):
                    elements.append([node(i+c, j+b, k+a) for a, b, c in OFFSETS])
                    if i == 0:
                        starts.append(len(elements))
                    if i == 2*nz-2:
                        ends.append(len(elements))
        for (i, _, _), idx in ids.items():
            if i == 0:
                (clamp if start is None else faces[start]).append(idx)
            elif i == 2*nz and end is not None:
                faces[end].append(idx)
        if output:
            rings.append([ids[2*nz, j, k] for j in range(2*nc) for k in (0, 2*nr)])

    # Two auxiliary nodes per joint carry translations and rotations.
    controls = []
    for center in junctions:
        controls.append((len(coords)+1, len(coords)+2))
        coords.extend((center, center))
    translation, rotation = controls[0]
    deck = ["*NODE"] + ["%d,%.14g,%.14g,%.14g" % (i, *x)
                        for i, x in enumerate(coords, 1)]
    deck += ["*ELEMENT,TYPE=C3D20R,ELSET=BODY"]
    for i, el in enumerate(elements, 1):
        deck += [f"{i},"+",".join(map(str, el[:14]))+",", ",".join(map(str, el[14:]))]
    deck += ["*ELSET,ELSET=STARTS"] + id_lines(starts)
    deck += ["*ELSET,ELSET=ENDS"] + id_lines(ends)
    deck += ["*ELSET,ELSET=BORE"] + id_lines(range(1, len(elements)+1, nr))
    deck += ["*MATERIAL,NAME=STEEL", "*ELASTIC", f"{E},{NU}",
             "*DENSITY", f"{WEIGHT/(9.80665*A)}", "*SOLID SECTION,ELSET=BODY,MATERIAL=STEEL"]
    deck += ["*NSET,NSET=BASE"] + id_lines(clamp)
    deck += ["*NSET,NSET=OUT"] + id_lines(rings[0]+rings[1]+[translation, rotation])
    for face, pair in zip(faces, controls):
        deck += rigid_section(face, coords, *pair)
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
                     f"STARTS,P1,{cap:.14g}", f"ENDS,P2,{cap:.14g}"]
        deck += ["*NODE PRINT,NSET=OUT", "U", "*END STEP"]
    result = tables(run(ccx, deck), "displacements")
    assert len(result) == 8
    cols = np.array([[np.mean([r[idx] for idx in ring], axis=0)
                      for ring in rings] for r in result]).reshape(8, 6).T
    h = cols[:, :6]
    assert np.isfinite(cols).all()
    asym = np.max(np.abs(h-h.T))
    eig = np.linalg.eigvalsh((h+h.T)/2)
    print(main, lateral, rise, len(elements), "asym", asym, "min eigenvalue", eig.min(),
          "joint", result[7][translation], result[7][rotation], "free", cols[:, 6:], flush=True)
    assert asym < 1e-9 and eig.min() > 0
    # Uniform pressure cannot bend the straight inlet when the annular
    # thrusts from both branches are self-equilibrated. Check signed axial
    # extension separately. Rigid end constraints cause local end effects.
    np.testing.assert_allclose(result[7][translation][1:], 0., atol=1.e-10)
    np.testing.assert_allclose(result[7][rotation], 0., atol=1.e-10)
    strain = (1-2*NU)*1000*BORE/(E*A)
    joint_x = result[7][translation][0]
    np.testing.assert_allclose(joint_x, strain, rtol=.07)
    delta = cols[:, 7].reshape(2, 3)-[joint_x, 0., 0.]
    directions = [[0., 1., 0.], [1., -1., 0.]] if double else [[main, 0., 0.], [0., lateral, rise]]
    np.testing.assert_allclose(delta, strain*np.array(directions),
                               rtol=.07, atol=1.e-10)
    assert cols[2, 6] < 0 and cols[5, 6] < 0
    return (h+h.T)/2, cols[:, 6], cols[:, 7]


def check_refinement(name, coarse, fine):
    """Peak entry difference divided by the largest magnitude in each fine field."""
    rel = [np.max(np.abs(a-b))/np.max(np.abs(b)) for a, b in zip(coarse, fine)]
    print(name, "relative mesh changes H, g and p", *rel, flush=True)
    assert max(rel) < .002


def check_rotation(horizontal, inclined):
    # Rotating about X leaves the rigid node unchanged. Pressure follows the
    # geometry. Gravity stays vertical, so its response does not transform this way.
    q = np.kron(np.eye(2), np.array([[1., 0., 0.], [0., .6, -.8], [0., .8, .6]]))
    h, _, p = horizontal
    h_rot, _, p_rot = inclined
    np.testing.assert_allclose(q @ h @ q.T, h_rot, rtol=0, atol=1.e-9)
    np.testing.assert_allclose(q @ p, p_rot, rtol=0, atol=1.e-10)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError("This validation requires assertions")
    baseline = {}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ccx', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    fixture = {}
    for name, main, lateral, rise in [
            ('tee', 1., 1., 0.), ('offset', 1.25, -.75, 0.), ('inclined', 1., .6, .8),
            ('double', 1., 1., 0.)]:
        meshes = {}
        for per_m, nc, nr in [(16, 24, 1), (32, 32, 2)]:
            fields = solve(str(args.ccx.resolve()), main, lateral, per_m, nc, nr, rise, double=name == "double")
            meshes[per_m] = fields
            if name == 'tee':
                baseline[per_m] = fields
            elif name == 'inclined':
                check_rotation(baseline[per_m], fields)
        check_refinement(name, meshes[16], meshes[32])
        for per_m, fields in meshes.items():
            path = args.output / f'{name}-{per_m}.json'
            path.write_text(json.dumps([x.tolist() for x in fields], allow_nan=False))
        fixture[name] = [x.tolist() for x in meshes[32]]
    (args.output/'ccx_branch.json').write_text(json.dumps(fixture, allow_nan=False, indent=2)+'\n')

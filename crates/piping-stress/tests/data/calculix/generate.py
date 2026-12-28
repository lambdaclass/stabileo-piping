#!/usr/bin/env python3
"""Writes reference.json: CalculiX results for the models of ../../calculix_references.rs.

    python3 generate.py /path/to/ccx /path/to/gmsh        (CalculiX 2.24, gmsh 4.15.2, ~10 minutes)

Three families of models, all built from 3D solid elements, so that they share neither code nor
beam theory with the engine:

- frame: a four-leg DN 100 line in space. B32R elements with SECTION=PIPE, which CalculiX expands
  into C3D20R solids. Weight, uniform heating, an imposed anchor movement, spring hangers or
  one-way rests (GAPUNI), and natural frequencies.
- elbows: 90 degree elbows with straight tangents, meshed with C3D20R, one end fixed and a moment
  on the other. The flexibility factor is what is left of the end rotation after the tangents (and,
  out of plane, the torsion of the bend) are taken away with beam theory.
- tees: unreinforced branches set on a header anchored at both ends, meshed by gmsh with C3D10,
  without the fillet weld, and a moment on the end of the branch about each axis. The branch
  flexibility factor is what is left of the end rotation after the header and the branch, taken
  from the surface of the header, are removed with beam theory.

Every model is solved on two meshes; "meshChange" is the largest relative change between them.
Lengths in m, forces in N, moments in N.m, stresses in Pa.
"""

import json
import math
import os
import re
import subprocess
import sys
import tempfile

E, NU, ALPHA, RHO_STEEL, RHO_WATER, G = 200e9, 0.3, 1.2e-5, 7850.0, 998.2, 9.80665
T_INSTALL, T_HOT = 21.0, 150.0


def run(ccx, deck):
    with tempfile.TemporaryDirectory() as d:
        with open(os.path.join(d, "model.inp"), "w") as f:
            f.write("\n".join(deck) + "\n")
        p = subprocess.run([ccx, "-i", "model"], cwd=d, capture_output=True, text=True)
        if p.returncode != 0 or "*ERROR" in p.stdout:
            sys.exit(p.stdout[-2000:] + p.stderr[-500:])
        with open(os.path.join(d, "model.dat")) as f:
            return f.read()


def tables(dat, what):
    """The node tables of `what` ("displacements" or "forces"), one dict per step."""
    out = []
    for block in re.split(r"\n (?=displacements|forces)", dat)[1:]:
        if block.startswith(what):
            rows = [line.split() for line in block.splitlines()[1:] if re.match(r"\s+\d+\s+[-\d]", line)]
            out.append({int(r[0]): [float(x) for x in r[1:]] for r in rows})
    return out


def id_lines(ids):
    ids = sorted(ids)
    return [",".join(map(str, ids[i : i + 12])) for i in range(0, len(ids), 12)]


# ---------------------------------------------------------------------------------------- frame

OD, WALL = 0.1143, 0.00602
CORNERS = [(0, 0, 0), (8, 0, 0), (8, 6, 0), (8, 6, 5), (15, 6, 5)]
SUPPORTS = [(4, 0, 0), (8, 3, 0), (11, 6, 5)]
POINTS = [(0, 0, 0), (4, 0, 0), (8, 0, 0), (8, 3, 0), (8, 6, 0), (8, 6, 5), (11, 6, 5), (15, 6, 5)]
SPRING_RATE, SPRING_COLD_LOAD = 50e3, 1500.0
ANCHOR_MOVEMENT = (0.010, -0.005, 0.050)
BORE = math.pi * (OD / 2 - WALL) ** 2
METAL = math.pi * (OD / 2) ** 2 - BORE
MASS_PER_M = RHO_STEEL * METAL + RHO_WATER * BORE


def frame(ccx, kind, per_m):
    """`kind`: "springs", "rests" or "modes"; `per_m` quadratic elements per metre.

    The rests are solved twice. GAPUNI only opens in an NLGEOM step (in a linear one it is a
    spring that also pulls), and that step adds the geometric nonlinearity the engine leaves out.
    So it only tells which rests stay closed; the results are those of the linear solve with the
    closed ones held, where every rest must push and every open one must be clear.
    """
    if kind == "rests":
        contact = frame_solve(ccx, "gaps", per_m, None)
        closed = {case: [tuple(r["position"]) for r in rows if tuple(r["position"]) in SUPPORTS and r["supportForce"][2] > 1.0]
                  for case, rows in contact.items()}
        held = {case: frame_solve(ccx, "held", per_m, at)[case] for case, at in closed.items()}
        for case, rows in held.items():
            for r in rows:
                if r["position"] in SUPPORTS:
                    ok = r["supportForce"][2] > 0 if r["position"] in closed[case] else r["displacement"][2] > 0
                    if not ok:
                        sys.exit(f"{case}: the rest at {r['position']} changes state in the linear solve")
        return held
    return frame_solve(ccx, kind, per_m, SUPPORTS)


def frame_mesh(per_m):
    nodes, legs = [tuple(map(float, CORNERS[0]))], []
    for a, b in zip(CORNERS, CORNERS[1:]):
        n = round(math.dist(a, b)) * per_m * 2
        ids = [len(nodes)]
        for i in range(1, n + 1):
            nodes.append(tuple(a[k] + (b[k] - a[k]) * i / n for k in range(3)))
            ids.append(len(nodes))
        legs.append((a, b, ids))
    last = len(nodes)
    at = {p: min(range(last), key=lambda i: math.dist(nodes[i], p)) + 1 for p in POINTS}

    deck = ["*NODE,NSET=PIPE"] + ["%d,%.9g,%.9g,%.9g" % (i + 1, *p) for i, p in enumerate(nodes)]
    el = 0
    for j, (_, _, ids) in enumerate(legs):
        deck.append(f"*ELEMENT,TYPE=B32R,ELSET=L{j}")
        for i in range(0, len(ids) - 1, 2):
            el += 1
            deck.append(f"{el},{ids[i]},{ids[i + 1]},{ids[i + 2]}")
    # The contents weigh but do not stiffen: their mass goes into the density of the steel.
    deck += ["*ELSET,ELSET=ALL", ",".join(f"L{j}" for j in range(len(legs)))]
    deck += ["*MATERIAL,NAME=S", "*ELASTIC", f"{E},{NU}", "*DENSITY", f"{MASS_PER_M / METAL}"]
    deck += [f"*EXPANSION,ZERO={T_INSTALL}", f"{ALPHA}"]
    for j, (a, b, _) in enumerate(legs):
        normal = "1,0,0" if a[2] != b[2] else "0,0,1"
        deck += [f"*BEAM SECTION,ELSET=L{j},MATERIAL=S,SECTION=PIPE", f"{OD / 2},{WALL}", normal]
    return deck, at, last, el


def frame_solve(ccx, kind, per_m, held):
    deck, at, last, el = frame_mesh(per_m)
    ends = ["*BOUNDARY", "1,1,6", f"{last},1,6"]

    if kind == "modes":
        dat = run(ccx, deck + ends + ["*STEP", "*FREQUENCY", "8", "*END STEP"])
        rows = dat.split("E I G E N V A L U E   O U T")[1].splitlines()
        return [float(r.split()[3]) for r in rows if re.match(r"\s+\d+\s+\d\.\d+E", r)][:8]

    loads = []
    for i, p in enumerate(SUPPORTS if held is None else held):
        if kind == "held":
            ends += [f"{at[p]},3"]
        elif kind == "springs":
            deck += [f"*ELEMENT,TYPE=SPRING1,ELSET=S{i}", f"{el + 1 + i},{at[p]}"]
            deck += [f"*SPRING,ELSET=S{i}", "3", f"{SPRING_RATE}"]
            loads += ["*CLOAD", f"{at[p]},3,{SPRING_COLD_LOAD}"]
        else:
            ground = last + 1 + i
            deck += ["*NODE,NSET=GROUND", "%d,%g,%g,%g" % (ground, *p)]
            deck += [f"*ELEMENT,TYPE=GAPUNI,ELSET=S{i}", f"{el + 1 + i},{ground},{at[p]}"]
            deck += [f"*GAP,ELSET=S{i}", "0.,0.,0.,1.,,1.e10,1.e-3"]
    if kind == "gaps":
        deck += ["*BOUNDARY", "GROUND,1,3"]
    deck += ["*NSET,NSET=OUT"] + id_lines(at.values())
    deck += ["*INITIAL CONDITIONS,TYPE=TEMPERATURE", f"PIPE,{T_INSTALL}"]
    if kind == "gaps":
        deck.append(f"GROUND,{T_INSTALL}")
    out = ["*NODE PRINT,NSET=OUT,FREQUENCY=10000", "U,RF", "*END STEP"]
    step = ["*STEP,NLGEOM,INC=1000" if kind == "gaps" else "*STEP", "*STATIC"]
    deck += step + ends + ["*DLOAD", f"ALL,GRAV,{G},0,0,-1"] + loads + out
    deck += step + ["*TEMPERATURE", f"PIPE,{T_HOT}", "*BOUNDARY"]
    deck += [f"{last},{k + 1},{k + 1},{v}" for k, v in enumerate(ANCHOR_MOVEMENT)] + out
    cases = frame_rows(run(ccx, deck), at, per_m)
    return {"sustained": cases[0], "operating": cases[1]}


def frame_rows(dat, at, per_m, applied_z_n=None):
    """Subtract independent point loads from RF, leaving the force on the pipe."""
    cases = []
    for u, rf in zip(tables(dat, "displacements"), tables(dat, "forces")):
        rows = []
        for p in POINTS:
            # RF is the internal force: the share of the weight lumped at the node is added to
            # it (1/6 of each quadratic element that ends there).
            force = list(rf[at[p]])
            force[2] += MASS_PER_M * G / per_m / 6 * (1 if p in (POINTS[0], POINTS[-1]) else 2)
            if applied_z_n:
                force[2] -= applied_z_n.get(p, 0.0)
            supported = p in SUPPORTS or p in (POINTS[0], POINTS[-1])
            rows.append({"position": p, "displacement": [round(x, 8) for x in u[at[p]]],
                         "supportForce": [round(x, 2) for x in force] if supported else None})
        cases.append(rows)
    return cases


def frame_change(coarse, fine):
    """Largest change of a displacement or a force, relative to the largest of its case."""
    worst = 0.0
    for case in fine:
        for key in ("displacement", "supportForce"):
            pairs = [(x, y) for a, b in zip(coarse[case], fine[case]) if b[key] for x, y in zip(a[key], b[key])]
            worst = max(worst, max(abs(x - y) for x, y in pairs) / max(abs(y) for _, y in pairs))
    return worst


# --------------------------------------------------------------------------------------- elbows

TANGENT_DIAMETERS = 6
MOMENT = 1000.0


def elbow(ccx, od, wall, radius, pressure, nc, nb, nt):
    """End rotations [about Y under My, about X under Mx] of an elbow that turns from +X to +Z.

    `nc` elements around, `nb` along the bend, `nt` along each tangent (finer next to the bend).
    """
    length = TANGENT_DIAMETERS * od
    graded = [(i / (2 * nt)) ** 1.5 * length for i in range(2 * nt + 1)]
    # Stations along the centreline, two per element: centre and the in-plane normal.
    st = [((-x, 0.0, 0.0), (0.0, 0.0, -1.0)) for x in graded[::-1]]
    for i in range(1, 2 * nb + 1):
        a = math.pi / 2 * i / (2 * nb)
        st.append(((radius * math.sin(a), 0.0, radius - radius * math.cos(a)), (math.sin(a), 0.0, -math.cos(a))))
    st += [((radius, 0.0, radius + x), (1.0, 0.0, 0.0)) for x in graded[1:]]
    # A short closed row: the thrust of the pressure on the plug turns with the pipe.
    st += [((radius, 0.0, radius + length + 0.05 * od * q), (1.0, 0.0, 0.0)) for q in (0.5, 1.0)]
    ns, inner = len(st), od / 2 - wall

    nodes, ids = [], {}

    def node(i, j, k):
        key = (i, j % (2 * nc), k)
        if key not in ids:
            c, n = st[i]
            r, th = inner + wall * k / 2, math.pi * key[1] / nc
            nodes.append((c[0] + r * math.cos(th) * n[0], r * math.sin(th), c[2] + r * math.cos(th) * n[2]))
            ids[key] = len(nodes)
        return ids[key]

    bricks = []
    for i in range(0, ns - 1, 2):
        for j in range(0, 2 * nc, 2):
            offsets = [(2, 0, 0), (2, 2, 0), (2, 2, 2), (2, 0, 2), (0, 0, 0), (0, 2, 0), (0, 2, 2), (0, 0, 2),
                       (2, 1, 0), (2, 2, 1), (2, 1, 2), (2, 0, 1), (0, 1, 0), (0, 2, 1), (0, 1, 2), (0, 0, 1),
                       (1, 0, 0), (1, 2, 0), (1, 2, 2), (1, 0, 2)]
            bricks.append([node(i + a, j + b, k) for a, b, k in offsets])

    b, m, t = ns - 3, ns - 2, ns - 1
    centre = {}
    for i in (b, m, t):
        nodes.append(st[i][0])
        centre[i] = len(nodes)
    halfway = {}

    def spoke(i, j):
        j %= 2 * nc
        if (i, j) not in halfway:
            p, c = nodes[ids[i, j, 0] - 1], st[i][0]
            nodes.append(tuple((p[q] + c[q]) / 2 for q in range(3)))
            halfway[i, j] = len(nodes)
        return halfway[i, j]

    plug = []
    for j in range(0, 2 * nc, 2):
        rim = lambda i, jj: ids[i, jj % (2 * nc), 0]
        plug.append([centre[b], rim(b, j), rim(b, j + 2), centre[t], rim(t, j), rim(t, j + 2),
                     spoke(b, j), rim(b, j + 1), spoke(b, j + 2), spoke(t, j), rim(t, j + 1), spoke(t, j + 2),
                     centre[m], rim(m, j), rim(m, j + 2)])

    def det(a, x, y, z):
        u, v, w = ([p[q] - a[q] for q in range(3)] for p in (x, y, z))
        return sum(u[q] * (v[(q + 1) % 3] * w[(q + 2) % 3] - v[(q + 2) % 3] * w[(q + 1) % 3]) for q in range(3))

    at = lambda n: nodes[n - 1]
    if det(*(at(bricks[0][q]) for q in (0, 1, 3, 4))) < 0:
        sys.exit("brick numbering is inside out")
    if det(*(at(plug[0][q]) for q in (0, 1, 2, 3))) < 0:
        plug = [[w[q] for q in (0, 2, 1, 3, 5, 4, 8, 7, 6, 11, 10, 9, 12, 14, 13)] for w in plug]

    fixed = [v for (i, _, _), v in ids.items() if i == 0]
    tip = [v for (i, _, _), v in ids.items() if i == t] + [centre[t]] + [v for (i, _), v in halfway.items() if i == t]
    ref, rot = len(nodes) + 1, len(nodes) + 2
    deck = ["*NODE"] + ["%d,%.10g,%.10g,%.10g" % (i + 1, *p) for i, p in enumerate(nodes)]
    deck += ["%d,%.10g,%.10g,%.10g" % (i, *st[t][0]) for i in (ref, rot)]
    deck.append("*ELEMENT,TYPE=C3D20R,ELSET=ELBOW")
    for i, e in enumerate(bricks):
        deck += [f"{i + 1}," + ",".join(map(str, e[:14])) + ",", ",".join(map(str, e[14:]))]
    deck.append("*ELEMENT,TYPE=C3D15,ELSET=PLUG")
    deck += [f"{len(bricks) + i + 1}," + ",".join(map(str, e)) for i, e in enumerate(plug)]
    deck += ["*ELSET,ELSET=WETTED"] + id_lines(range(1, len(bricks) - nc + 1))
    deck += ["*NSET,NSET=FIXED"] + id_lines(fixed) + ["*NSET,NSET=TIP"] + id_lines(tip)
    deck += ["*NSET,NSET=END", f"{ref},{rot}", "*MATERIAL,NAME=S", "*ELASTIC", f"{E},{NU}"]
    deck += ["*SOLID SECTION,ELSET=ELBOW,MATERIAL=S", "*SOLID SECTION,ELSET=PLUG,MATERIAL=S"]
    deck += [f"*RIGID BODY,NSET=TIP,REF NODE={ref},ROT NODE={rot}", "*BOUNDARY", "FIXED,1,3"]
    # Large displacements only where they matter: the pressure stiffens the bend through them.
    # The default residual tolerance is relative to the pressure forces and would leave the
    # response to the small moment unconverged.
    tight = ["*CONTROLS,PARAMETERS=FIELD", "1.e-7,1.e-6"]
    step = ["*STEP,NLGEOM,INC=100", "*STATIC", "0.5,1."] + tight if pressure else ["*STEP", "*STATIC"]
    out = ["*NODE PRINT,NSET=END,FREQUENCY=100", "U", "*END STEP"]
    if pressure:
        deck += step + ["*DLOAD", f"WETTED,P3,{pressure}", f"PLUG,P1,{pressure}"] + out
    for moment in ((0.0, MOMENT, 0.0), (MOMENT, 0.0, 0.0)):
        deck += step + ["*CLOAD"] + [f"{rot},{q + 1},{v}" for q, v in enumerate(moment)] + out
    turns = [u[rot] for u in tables(run(ccx, deck), "displacements")]
    start = turns.pop(0) if pressure else [0.0] * 3
    return [abs(turns[0][1] - start[1]), abs(turns[1][0] - start[0])]


def flexibility(od, wall, radius, rotations):
    """(k in plane, k out of plane): the bend's share of the rotation over that of a straight
    pipe of the same length. The moment about X twists leg 1 and bends leg 2."""
    i = math.pi / 64 * (od**4 - (od - 2 * wall) ** 4)
    ei, gj, length = E * i, E / (2 * (1 + NU)) * 2 * i, TANGENT_DIAMETERS * od
    in_plane = (rotations[0] / MOMENT - 2 * length / ei) * ei / (radius * math.pi / 2)
    twist = (length + radius * math.pi / 4) / gj
    out_of_plane = (rotations[1] / MOMENT - twist - length / ei) * ei / (radius * math.pi / 4)
    return in_plane, out_of_plane


ELBOWS = [  # DN, schedule, od, wall, long radius, pressures
    (100, "80", 0.1143, 0.00856, 0.1524, [0.0]),
    (200, "40", 0.2191, 0.00818, 0.3048, [0.0]),
    (600, "STD", 0.6096, 0.00953, 0.9144, [0.0, 1.5e6, 3.0e6, 5.0e6]),
]


# ---------------------------------------------------------------------------------------- tees

# The anchors must be far: the twist of an equal tee grows by 45 % from 6 to 20 header diameters
# and would still gain about 15 %; bending has settled.
HEADER_DIAMETERS, BRANCH_DIAMETERS = 20, 6


def tee(ccx, gmsh, header_od, header_wall, od, wall, fineness):
    """End rotations of the branch (along +Z from a header along X) per N.m about X, Y and Z.

    `fineness`: element size at the intersection over the thinner wall.
    """
    half, top = HEADER_DIAMETERS * header_od, header_od / 2 + BRANCH_DIAMETERS * od
    size = fineness * min(header_wall, wall)
    geometry = f"""SetFactory("OpenCASCADE");
Cylinder(1) = {{-{half}, 0, 0, {2 * half}, 0, 0, {header_od / 2}}};
Cylinder(2) = {{0, 0, 0, 0, 0, {top}, {od / 2}}};
Cylinder(3) = {{-{half}, 0, 0, {2 * half}, 0, 0, {header_od / 2 - header_wall}}};
Cylinder(4) = {{0, 0, 0, 0, 0, {top}, {od / 2 - wall}}};
BooleanUnion(5) = {{Volume{{1}}; Delete;}}{{Volume{{2}}; Delete;}};
BooleanDifference(6) = {{Volume{{5}}; Delete;}}{{Volume{{3, 4}}; Delete;}};
Physical Volume("TEE") = {{6}};
Field[1] = MathEval;
Field[1].F = "{size} + 0.14*Max(0, Sqrt(x*x + y*y + (z - {header_od / 2})*(z - {header_od / 2})) - {0.75 * od})";
Field[2] = MathEval;
Field[2].F = "{0.22 * min(header_od, od)}";
Field[3] = Min;
Field[3].FieldsList = {{1, 2}};
Background Field = 3;
Mesh.MeshSizeExtendFromBoundary = 0;
Mesh.MeshSizeFromPoints = 0;
Mesh.ElementOrder = 2;
Mesh.HighOrderOptimize = 2;
Mesh.Algorithm3D = 10;
"""
    with tempfile.TemporaryDirectory() as d:
        with open(os.path.join(d, "tee.geo"), "w") as f:
            f.write(geometry)
        subprocess.run([gmsh, "tee.geo", "-3", "-format", "inp", "-o", "tee.inp"], cwd=d, check=True, capture_output=True)
        with open(os.path.join(d, "tee.inp")) as f:
            mesh = f.read()
    nodes, elements, pending, reading = {}, [], [], None
    for line in mesh.splitlines():
        if line.startswith("*"):
            key = line.upper().replace(" ", "")
            reading = "node" if key.startswith("*NODE") else "element" if "TYPE=C3D10" in key else None
        elif reading == "node":
            n, x, y, z = line.split(",")
            nodes[int(n)] = (float(x), float(y), float(z))
        elif reading == "element":
            pending += [int(v) for v in line.split(",") if v.strip()]
            while len(pending) >= 11:
                elements.append(pending[:11])
                pending = pending[11:]

    used = {n for e in elements for n in e[1:]}
    anchored = [n for n in used if abs(abs(nodes[n][0]) - half) < 1e-7]
    tip = [n for n in used if abs(nodes[n][2] - top) < 1e-7]
    ref, rot = max(nodes) + 1, max(nodes) + 2
    deck = ["*NODE"] + ["%d,%.10g,%.10g,%.10g" % (n, *nodes[n]) for n in sorted(used)]
    deck += [f"{ref},0,0,{top}", f"{rot},0,0,{top}", "*ELEMENT,TYPE=C3D10,ELSET=TEE"]
    deck += [",".join(map(str, e)) for e in elements]
    deck += ["*NSET,NSET=FIXED"] + id_lines(anchored) + ["*NSET,NSET=TIP"] + id_lines(tip)
    deck += ["*NSET,NSET=END", f"{ref},{rot}", "*MATERIAL,NAME=S", "*ELASTIC", f"{E},{NU}"]
    deck += ["*SOLID SECTION,ELSET=TEE,MATERIAL=S", f"*RIGID BODY,NSET=TIP,REF NODE={ref},ROT NODE={rot}"]
    deck += ["*BOUNDARY", "FIXED,1,3"]
    for axis in (1, 2, 3):
        deck += ["*STEP", "*STATIC", "*CLOAD,OP=NEW", f"{rot},{axis},{MOMENT}", "*NODE PRINT,NSET=END", "U", "*END STEP"]
    return [u[rot][axis] / MOMENT for axis, u in enumerate(tables(run(ccx, deck), "displacements"))]


def branch_flexibility(header_od, header_wall, od, wall, rotations):
    """(k out of plane, k in plane, k in torsion) in units of d/(E.I_b), d the mean diameter of
    the branch (ASME B31J-2017 Table 1-2)."""
    inertia = lambda outer, thick: math.pi / 64 * (outer**4 - (outer - 2 * thick) ** 4)
    ei, ei_b, shear = E * inertia(header_od, header_wall), E * inertia(od, wall), 1 / (1 + NU)
    half, length = HEADER_DIAMETERS * header_od, BRANCH_DIAMETERS * od
    beams = (half / (2 * ei * shear) + length / ei_b,  # the header twists, the branch bends
             half / (8 * ei) + length / ei_b,
             half / (8 * ei) + length / (ei_b * shear))  # the branch twists
    return [(r - b) * ei_b / (od - wall) for r, b in zip(rotations, beams)]


TEES = [  # header DN, schedule, od, wall, branch DN, schedule, od, wall
    (200, "40", 0.2191, 0.00818, 100, "40", 0.1143, 0.00602),
    (200, "40", 0.2191, 0.00818, 200, "40", 0.2191, 0.00818),
    (600, "STD", 0.6096, 0.00953, 200, "40", 0.2191, 0.00818),
]


def main():
    ccx, gmsh = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    version = subprocess.run([ccx, "-v"], capture_output=True, text=True).stdout.strip()
    ref = {"generator": "generate.py", "program": "CalculiX CrunchiX: " + version, "frame": {}, "elbows": [], "tees": []}
    for kind in ("springs", "rests"):
        coarse, fine = frame(ccx, kind, 4), frame(ccx, kind, 8)
        ref["frame"][kind] = {"meshChange": round(frame_change(coarse, fine), 5), **fine}
    coarse, fine = frame(ccx, "modes", 4), frame(ccx, "modes", 8)
    change = max(abs(a - b) / b for a, b in zip(coarse, fine))
    ref["frame"]["modes"] = {"meshChange": round(change, 5), "frequencyHz": fine}
    for dn, schedule, od, wall, radius, pressures in ELBOWS:
        for p in pressures:
            coarse = flexibility(od, wall, radius, elbow(ccx, od, wall, radius, p, 24, 16, 12))
            rotations = elbow(ccx, od, wall, radius, p, 36, 24, 18)
            fine = flexibility(od, wall, radius, rotations)
            ref["elbows"].append({
                "dn": dn, "schedule": schedule, "odM": od, "wallM": wall, "bendRadiusM": radius, "pressurePa": p,
                "meshChange": round(max(abs(a - b) / b for a, b in zip(coarse, fine)), 5),
                "kInPlane": round(fine[0], 4), "kOutOfPlane": round(fine[1], 4)})
    for dn, schedule, od, wall, branch_dn, branch_schedule, branch_od, branch_wall in TEES:
        sizes = (od, wall, branch_od, branch_wall)
        coarse, fine = (branch_flexibility(*sizes, tee(ccx, gmsh, *sizes, f)) for f in (1.6, 1.1))
        ref["tees"].append({
            "dn": dn, "schedule": schedule, "branchDn": branch_dn, "branchSchedule": branch_schedule,
            "meshChange": round(max(abs(a - b) / b for a, b in zip(coarse, fine)), 5),
            "kOutOfPlane": round(fine[0], 4), "kInPlane": round(fine[1], 4), "kTorsion": round(fine[2], 4)})
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reference.json")
    with open(path, "w") as f:
        json.dump(ref, f, indent=1)
        f.write("\n")


if __name__ == "__main__":
    main()

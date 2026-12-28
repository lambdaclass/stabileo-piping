#!/usr/bin/env python3
"""Independent CalculiX 2.24 dynamic fixture. Run in an empty scratch directory.
python3 frame_dynamic.py /path/to/ccx
Uses Python's standard library. Sequential direct solves using one thread.
The small C3D8 test establishes RF semantics. The public DN100 line has short
massless end elements because CCX RF omits consistent inertia at the restraints.
No gravity, thermal action, imposed motion, modal truncation, or damping.
"""

import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path

POINTS = [
    (0, 0, 0),
    (4, 0, 0),
    (8, 0, 0),
    (8, 3, 0),
    (8, 6, 0),
    (8, 6, 5),
    (11, 6, 5),
    (15, 6, 5),
]
CORNERS = [POINTS[i] for i in (0, 2, 4, 5, 7)]
OD, WALL = 0.1143, 0.00602
BORE = math.pi * (OD / 2 - WALL) ** 2
METAL = math.pi * (OD / 2) ** 2 - BORE
DENSITY = (7850 * METAL + 998.2 * BORE) / METAL
AMP = [round(math.sin(math.pi * i / 40) ** 2, 12) for i in range(41)]
DT = 0.00125
DURATION = 1.6  # Include at least one fundamental period after unloading.
ROD = """*NODE,NSET=TOT
1,0.,0.,0.
2,1.,0.,0.
3,1.,1.,0.
4,0.,1.,0.
5,0.,0.,1.
6,1.,0.,1.
7,1.,1.,1.
8,0.,1.,1.
*ELEMENT,TYPE=C3D8,ELSET=ROD
1,1,2,3,4,5,6,7,8
*NSET,NSET=FIXED
1,4,5,8
*NSET,NSET=FREE
2,3,6,7
*MATERIAL,NAME=S
*ELASTIC
100.,0.
*DENSITY
1.
*SOLID SECTION,ELSET=ROD,MATERIAL=S
*BOUNDARY
TOT,2,3
FIXED,1,1
*AMPLITUDE,NAME=P
0.,0.,0.1,1.,0.2,0.
*STEP,INC=100
*DYNAMIC,DIRECT,ALPHA=0.
0.005,0.2
*CLOAD,AMPLITUDE=P
FREE,1,0.25
*NODE PRINT,NSET=TOT,FREQUENCY=1
U,RF,V
*END STEP
"""


def run(name, deck):
    inp = Path(name + ".inp")
    if sys.argv[1] == "--read-existing":
        if inp.read_text() != deck:
            raise ValueError(f"Changed deck: {name}")
    else:
        inp.write_text(deck)
        env = dict(
            os.environ,
            OMP_NUM_THREADS="1",
            CCX_NPROC_STIFFNESS="1",
            CCX_NPROC_RESULTS="1",
            OPENBLAS_NUM_THREADS="1",
            VECLIB_MAXIMUM_THREADS="1",
        )
        p = subprocess.run(
            [sys.argv[1], "-i", name],
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        Path(name + ".log").write_text(p.stdout + p.stderr)
    log = Path(name + ".log").read_text()
    if (
        not ("CalculiX Version 2.24," in log and "Job finished" in log)
        or "*ERROR" in log
        or "*WARNING" in log
    ):
        raise ValueError(f"Check solver and log: {name}")
    return Path(name + ".dat").read_text()


def tables(dat, quantity):
    out = []
    for block in re.split(
        r"\n (?=displacements|forces|velocities|total | +INCREMENT)", dat
    ):
        if not block.startswith(quantity + " "):
            continue
        time = float(block.splitlines()[0].split()[-1])
        rows = [
            r.split() for r in block.splitlines()[1:] if re.match(r"\s+\d+\s+[-\d]", r)
        ]
        result = {int(r[0]): [float(x) for x in r[1:]] for r in rows}
        assert len(result) == len(rows) and all(
            len(v) == 3 and math.isfinite(math.hypot(*v)) for v in result.values()
        )
        out.append((time, result))
    return out


def check_rod():
    # Unit cube in uniform axial strain, A=L=rho=1, E=100, nu=0.
    # M_ff=1/3 and M_rf=1/6 for face translations. RF_fixed=-K u.
    dat = run("rod", ROD)
    u, rf, v = (tables(dat, k) for k in ("displacements", "forces", "velocities"))
    assert len(u) == len(rf) == len(v) == 40
    speed = accel = 0.0
    for i, ((t, x), (tr, r), (tv, w)) in enumerate(zip(u, rf, v), 1):
        assert t == tr == tv and abs(t - i * 0.005) < 1e-12
        Kq = 100 * x[2][0]
        fixed = sum(r[n][0] for n in [1, 4, 5, 8])
        free = sum(r[n][0] for n in [2, 3, 6, 7])
        applied = min(t, 0.2 - t) * 10
        a = 3 * (applied - Kq)
        assert abs(fixed + Kq) < 2e-6 and abs(free - Kq) < 2e-6
        assert abs((w[2][0] - speed) - 0.0025 * (a + accel)) < 2e-7
        speed, accel = w[2][0], a
        if i == 1:
            assert fixed < 0 < fixed + a / 6
            result = dict(
                timeS=t, forceN=applied, uM=x[2][0], rfN=fixed, reactionN=fixed + a / 6
            )
    return result


def deck(per_m, h, massless=True, *, tip=None):
    # Same B32R PIPE expansion and fluid mass in the wall as the public static frame.
    nodes = [CORNERS[0]]
    legs = []
    for a, b in zip(CORNERS, CORNERS[1:]):
        n = round(math.dist(a, b)) * 2 * per_m
        first = len(nodes)
        nodes.extend(
            tuple(a[k] + (b[k] - a[k]) * i / n for k in range(3))
            for i in range(1, n + 1)
        )
        legs.append(list(range(first, len(nodes) + 1)))
    end = len(nodes)
    loaded = nodes.index(POINTS[4]) + 1
    if tip is None:
        tip = 1 / (8 * per_m)
    if not 0 < tip < 1 / per_m:
        raise ValueError("Tip must lie inside the end element")
    # Split each terminal element. Use zero density only in the short end pieces.
    raw = ["%d,%.9g,%.9g,%.9g" % (i + 1, *p) for i, p in enumerate(nodes)]
    raw[1] = f"2,{(1 / per_m + tip) / 2},0.,0."
    raw[-2] = f"{end - 1},{15 - (1 / per_m + tip) / 2},6.,5."
    d = [
        "*NODE,NSET=PIPE",
        *raw,
        f"{end + 1},{tip / 2},0.,0.",
        f"{end + 2},{tip},0.,0.",
        f"{end + 3},{15 - tip},6.,5.",
        f"{end + 4},{15 - tip / 2},6.,5.",
    ]
    legs[0][0], legs[-1][-1] = end + 2, end + 3
    el = 0
    for j, ids in enumerate(legs):
        d.append(f"*ELEMENT,TYPE=B32R,ELSET=L{j}")
        for i in range(0, len(ids) - 1, 2):
            el += 1
            d.append(f"{el},{ids[i]},{ids[i + 1]},{ids[i + 2]}")
    d += [
        "*ELEMENT,TYPE=B32R,ELSET=CAPS",
        f"{el + 1},1,{end + 1},{end + 2}",
        f"{el + 2},{end + 3},{end + 4},{end}",
        "*ELSET,ELSET=ALL",
        "L0,L1,L2,L3,CAPS",
        "*MATERIAL,NAME=S",
        "*ELASTIC",
        "200000000000.0,0.3",
        "*DENSITY",
        str(DENSITY),
    ]
    for j in range(4):
        d += [
            f"*BEAM SECTION,ELSET=L{j},MATERIAL=S,SECTION=PIPE",
            f"{OD / 2},{WALL}",
            "1,0,0" if j == 2 else "0,0,1",
        ]
    if massless:
        d += ["*MATERIAL,NAME=F", "*ELASTIC", "200000000000.0,0.3", "*DENSITY", "0."]
    material = "F" if massless else "S"
    d += [
        f"*BEAM SECTION,ELSET=CAPS,MATERIAL={material},SECTION=PIPE",
        f"{OD / 2},{WALL}",
        "0,0,1",
        "*NSET,NSET=OUT",
        f"1,{loaded},{end}",
        "*BOUNDARY",
        "1,1,6",
        f"{end},1,6",
    ]
    if h is None:
        d += ["*STEP", "*STATIC", "*CLOAD", f"{loaded},3,100."]
    else:
        d += ["*AMPLITUDE,NAME=R"] + [
            f"{i * 0.005:.6f},{y:.12f}" for i, y in enumerate(AMP)
        ]
        d += [
            f"{DURATION},0.",
            "*STEP,INC=10000",
            "*DYNAMIC,DIRECT,ALPHA=0.",
            f"{h},{DURATION}",
            "*CLOAD,AMPLITUDE=R",
            f"{loaded},3,100.",
            "*EL PRINT,ELSET=ALL,TOTALS=ONLY",
            "ELKE,ELSE",
        ]
    d += [
        "*NODE PRINT,NSET=OUT,FREQUENCY=1",
        "U,RF",
        "*NODE FILE,OUTPUT=3D",
        "RF",
        "*END STEP",
    ]
    return "\n".join(d) + "\n", loaded, end


def add(*v):
    return [sum(x) for x in zip(*v)]


def sub(a, b):
    return [x - y for x, y in zip(a, b)]


def cross(a, b):
    return [
        a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]
        for i in range(3)
    ]


def expanded(name):
    # Recover moments from nodal forces on each end face, about its pipe centre.
    with Path(name + ".frd").open() as f:

        def block(keep=None):
            out = {}
            for row in f:
                if row.startswith(" -3"):
                    break
                if not row.startswith(" -1"):
                    continue
                n = int(row[3:13])
                if keep is None or n in keep:
                    assert n not in out
                    out[n] = [float(row[i : i + 12]) for i in (13, 25, 37)]
            return out

        for row in f:
            if row.startswith("    2C"):
                nodes = block()
                ends = [
                    (p, [n for n, v in nodes.items() if v[0] == p[0]])
                    for p in (POINTS[0], POINTS[-1])
                ]
                assert all(len(ids) == 8 for _, ids in ends)
                keep = set(ends[0][1] + ends[1][1])
            if row.startswith("  100CL"):
                t = float(row[12:24])
            if row.startswith(" -4  FORC"):
                rf = block(keep)
                assert set(rf) == keep
                yield (
                    t,
                    [
                        (
                            add(*(rf[n] for n in ids)),
                            add(*(cross(sub(nodes[n], p), rf[n]) for n in ids)),
                        )
                        for p, ids in ends
                    ],
                )


def case(name, mesh, h, massless=True):
    inp, load, end = deck(mesh, h, massless)
    dat = run(name, inp)
    u = tables(dat, "displacements")
    rf = tables(dat, "forces")
    out = list(expanded(name))
    expected = round(DURATION / h) if h else 1
    assert len(u) == len(rf) == len(out) == expected
    rows = {1: [], 8: []}
    closure = 0.0
    for i, ((t, f), (tf, m), (tu, x)) in enumerate(zip(rf, out, u), 1):
        assert abs(t - i * (h or 1.0)) < 1e-10 and t == tu and abs(tf - t) < 1e-9
        assert set(x) == set(f) == {1, load, end}
        assert all(math.isfinite(v) for pair in m for triple in pair for v in triple)
        for j, (k, id) in enumerate([(1, 1), (end, 8)]):
            assert math.hypot(*x[k]) < 1e-14
            closure = max(closure, math.dist(f[k], m[j][0]))
            rows[id].append((f[k], m[j][1]))
    if h is None:
        (a, m), (b, n) = rows[1][0], rows[8][0]
        p = [0, 0, 100]
        f = math.hypot(*add(a, b, p))
        r = math.hypot(*add(m, n, cross(POINTS[-1], b), cross(POINTS[4], p)))
        assert f < 0.001 and r < 0.01
        return dict(forceResidualN=f, momentResidualNm=r)

    # In this release the generic console summary gives zero beam energies.
    # Use the actual ELKE and ELSE sums printed in .dat.
    def energies(key):
        return [
            (float(t), float(v))
            for t, v in re.findall(
                "total " + key + r" energy for set ALL and time\s+(\S+)\s+(\S+)", dat
            )
        ]

    kinetic, internal = energies("kinetic"), energies("internal")
    assert len(kinetic) == len(internal) == expected
    # Include the unloading instant and retain the free-vibration energy range.
    free_energy = []
    work = err = scale = prev_force = prev_z = 0.0
    for i, ((t, x), (tk, k), (ti, e)) in enumerate(zip(u, kinetic, internal), 1):
        assert t == tk == ti
        assert k >= 0 and e >= 0 and math.isfinite(k + e)
        if t >= 0.2:
            free_energy.append(k + e)
        j, offset = divmod(i, round(0.005 / h))
        f = (
            100 * (AMP[j] + (AMP[j + 1] - AMP[j]) * offset / round(0.005 / h))
            if j < 40
            else 0.0
        )
        z = x[load][2]
        work += 0.5 * (f + prev_force) * (z - prev_z)
        err = max(err, abs(work - k - e))
        scale = max(scale, abs(work))
        prev_z, prev_force = z, f
    assert scale > 0 and math.isfinite(err / scale) and work > 0
    assert len(free_energy) == round((DURATION - 0.2) / h) + 1
    return rows, dict(
        relativeEnergyResidual=err / scale, maxForcePrintDiscrepancyN=closure,
        finalWorkJ=work, freeEnergyRangeOverFinalWork=(max(free_energy)-min(free_energy))/work,
    )


def difference(a, b):
    result = {}
    for id in (1, 8):
        assert len(a[id]) == len(b[id])
        for j, key in enumerate(["force", "moment"]):
            peak = max(math.hypot(*row[j]) for row in b[id])
            result[f"N{id}_{key}"] = (
                max(math.dist(x[j], y[j]) for x, y in zip(a[id], b[id])) / peak
            )
    return result


def interval_means(history):
    # Initial rest with zero applied load gives zero incremental reactions at t=0.
    zero = ([0.0] * 3, [0.0] * 3)
    return {
        node: [
            tuple([(x + y) / 2 for x, y in zip(v, w)] for v, w in zip(left, right))
            for left, right in zip([zero] + rows, rows)
        ]
        for node, rows in history.items()
    }


def main():
    if not __debug__:
        raise SystemExit("Run without -O so the fixture checks are active.")
    if len(sys.argv) != 2:
        raise SystemExit(
            "Supply the ccx executable or --read-existing in a previous run directory."
        )
    if sys.argv[1] != "--read-existing" and any(
        file.name != Path(__file__).name for file in Path.cwd().iterdir()
    ):
        raise SystemExit("Generate in an empty scratch directory.")
    checks = {"axialRF": check_rod(), "static": case("stat", 1, None)}
    fine, checks["fine"] = case("target", 4, DT / 2)
    coarse, checks["coarse"] = case("half", 2, DT / 2)
    slower, checks["longerStep"] = case("finer", 4, DT)
    nominal, checks["uniformDensity"] = case("nominal", 4, DT, False)
    at = lambda data, i: {node: rows[i::2] for node, rows in data.items()}
    mid = at(fine, 0)
    checks["meshChangeAtMidpoints"] = difference(at(coarse, 0), mid)
    checks["timeChangeAtEndpoints"] = difference(slower, at(fine, 1))
    # Compare both histories at the actual instants used by the reference.
    # The first change isolates endpoint averaging within one fine solve.
    # The second also includes the effect of doubling the integration step.
    checks["endpointAverageAtMidpoints"] = difference(interval_means(at(fine, 1)), mid)
    checks["longerStepAverageAtMidpoints"] = difference(interval_means(slower), mid)
    checks["rawRFUniformVsMasslessEnds"] = difference(nominal, slower)
    histories = []
    for id, rows in mid.items():

        def series(j):
            return [[v * 1e-3 for v in row[j]] for row in rows]

        histories.append(
            dict(
                nodeId=id,
                timesS=[(i * DT + (i + 1) * DT) / 2 for i in range(len(rows))],
                forceKn=series(0),
                momentKnm=series(1),
            )
        )
    Path("supports.json").write_text(
        json.dumps(histories, separators=(",", ":"), allow_nan=False) + "\n"
    )
    Path("checks.json").write_text(json.dumps(checks, indent=2, allow_nan=False) + "\n")
    print(json.dumps(checks, indent=2))


if __name__ == "__main__":
    main()

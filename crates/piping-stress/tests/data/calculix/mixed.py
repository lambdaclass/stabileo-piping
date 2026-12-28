#!/usr/bin/env python3
"""Direct mixed spring/rest benchmarks in the public CalculiX frame, no field interpolation.

python3 -B mixed.py /path/to/ccx > mixed.json
Length m, force N. Node numbers are indices in POINTS starting at 1.
"""
import argparse
import itertools
import json
import math
from pathlib import Path
import subprocess
import sys

import generate as g

# The first three points reproduce the earlier comparison. Then vary one input at a time.
# Entries are (label, fractions of heating and anchor motion, upward N7 load in N,
#             spring nodes, expected closed rest nodes).
CASES = [
    ("closed", 0.6186775755283775, 0.6186775755283775, 1072.47, (2, 4), (7,)),
    ("open", 1.0, 1.0, 1072.47, (2, 4), ()),
    ("spring", 0.5043544074576476, 0.5043544074576476, 0.0, (7,), (2, 4)),
    ("heat", 1.0, 0.0, 500.0, (7,), (2, 4)),
    ("movement", 0.0, 1.0, 500.0, (7,), (2, 4)),
    ("weight", 0.0, 0.0, 500.0, (7,), (2, 4)),
]


def solve(ccx, per_m, fraction, travel, external_n, springs, closed, save_to):
    """One linear equilibrium at the specified operating point and active set."""
    deck, at, last, el = g.frame_mesh(per_m)
    node = {i: at[p] for i, p in enumerate(g.POINTS, 1)}
    point_loads = {}
    for i in springs:
        el += 1
        deck += [f"*ELEMENT,TYPE=SPRING1,ELSET=S{i}", f"{el},{node[i]}"]
        deck += [f"*SPRING,ELSET=S{i}", "3", str(g.SPRING_RATE)]
        point_loads[i] = g.SPRING_COLD_LOAD
    if external_n:
        point_loads[7] = point_loads.get(7, 0) + external_n
    loads = [f"{node[i]},3,{value}" for i, value in point_loads.items()]
    deck += ["*NSET,NSET=OUT"] + g.id_lines(at.values())
    deck += ["*INITIAL CONDITIONS,TYPE=TEMPERATURE", f"PIPE,{g.T_INSTALL}"]
    deck += ["*STEP", "*STATIC", "*BOUNDARY", "1,1,6", f"{last},4,6"]
    deck += [f"{last},{j},{j},{travel * value}" for j, value in enumerate(g.ANCHOR_MOVEMENT, 1)]
    deck += [f"{node[i]},3" for i in closed]
    deck += ["*TEMPERATURE", f"PIPE,{g.T_INSTALL + fraction * (g.T_HOT - g.T_INSTALL)}"]
    deck += ["*DLOAD", f"ALL,GRAV,{g.G},0,0,-1", "*CLOAD"] + loads
    deck += ["*NODE PRINT,NSET=OUT", "U,RF", "*END STEP"]
    if save_to:
        suffix = "-".join(map(str, closed)) or "none"
        path = save_to / f"{per_m}pm-held-{suffix}.inp"
        path.write_text("\n".join(deck) + "\n")
    dat = g.run(ccx, deck)
    # Check each SPRING1 before JSON rounding. The printed RF already has only
    # seven significant digits and includes the two adjacent nodal weight shares.
    u, = g.tables(dat, "displacements")
    rf, = g.tables(dat, "forces")
    for i in springs:
        z = u[node[i]][2]
        f = rf[node[i]][2] + 2 * g.MASS_PER_M * g.G / (6 * per_m)
        if i == 7:
            f -= external_n
        if not abs(f - (g.SPRING_COLD_LOAD - g.SPRING_RATE * z)) <= 0.005 + g.SPRING_RATE * 5e-9:
            raise ValueError(f"N{i} inconsistent spring ({z}, {f})")
    # A spring's preload belongs to its support force. The other CLOAD is external.
    rows, = g.frame_rows(dat, at, per_m, {g.POINTS[6]: external_n})
    if not all(math.isfinite(x) for row in rows for x in row["displacement"] + (row["supportForce"] or [])):
        raise ValueError("Nonfinite solution")
    # Check the total before selecting a contact state. RF has seven
    # significant digits and the exported reactions were rounded to 0.01 N.
    weight = g.MASS_PER_M * g.G * sum(math.dist(a, b) for a, b in zip(g.CORNERS, g.CORNERS[1:]))
    forces = [r["supportForce"][2] for r in rows if r["supportForce"]]
    rounding = sum(0.005 + 5e-7 * abs(rf[node[i]][2]) for i in [1, 2, 4, 7, 8])
    if abs(sum(forces) + external_n - weight) > rounding:
        raise ValueError("Support reactions and applied loads do not balance the pipe weight")
    return rows


def contact_solution(ccx, per_m, fraction, travel, external_n, springs, save_to=None):
    """Enumerate all rest states independently of the expected active set."""
    rests = sorted({2, 4, 7} - set(springs))
    valid = []
    for flags in itertools.product((False, True), repeat=len(rests)):
        closed = tuple(i for i, held in zip(rests, flags) if held)
        rows = solve(ccx, per_m, fraction, travel, external_n, springs, closed, save_to)
        admissible = True
        for i in rests:
            z, f = rows[i-1]["displacement"][2], rows[i-1]["supportForce"][2]
            admissible &= (z == 0 and f > 0) if i in closed else (z > 0 and f == 0)
        if admissible:
            valid.append((closed, rows))
    if len(valid) != 1:
        raise ValueError(f"{per_m}/m heat={fraction} travel={travel} expected one admissible mask, got {len(valid)}")
    return valid[0]


def main(ccx, decks):
    version = subprocess.run([ccx, "-v"], capture_output=True, text=True).stdout.strip()
    if version != "This is Version 2.24":
        raise ValueError(f"Expected CalculiX 2.24, got {version!r}")
    result = {
        "generator": "mixed.py", "program": "CalculiX CrunchiX 2.24",
        "perM": [4, 8], "cases": {},
    }
    for label, fraction, travel, load, springs, expected in CASES:
        save_to = decks / label if decks else None
        if save_to:
            save_to.mkdir(parents=True, exist_ok=False)
        meshes = []
        for per_m in result["perM"]:
            closed, rows = contact_solution(ccx, per_m, fraction, travel, load, springs, save_to)
            if closed != expected:
                raise ValueError(f"{label} at {per_m}/m found closed rests {closed}, expected {expected}")
            meshes.append({"operating": rows})
        result["cases"][label] = {
            "heat": fraction, "travel": travel, "externalZ7N": load, "springs": springs, "closed": expected,
            "meshChange": round(g.frame_change(*meshes), 5), **meshes[1],
        }
    json.dump(result, sys.stdout, indent=1, allow_nan=False)
    print()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ccx", type=Path)
    parser.add_argument("--decks", type=Path, help="save all input decks in a new directory")
    args = parser.parse_args()
    main(args.ccx.resolve(), args.decks)

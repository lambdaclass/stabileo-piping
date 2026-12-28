#!/usr/bin/env python3
"""Three equilibria on one public spatial line, with contact chosen by the solid model.

python3 -B held.py /path/to/ccx > held.json
Length m, force N. Keep generated files in a new directory with --decks DIR.
"""
import argparse
import json
from pathlib import Path
import subprocess

import mixed as m

SPRINGS = (2,)
MESHES = (4, 8)


def fields(ccx, density, decks):
    def directory(state):
        if decks is None:
            return None
        dest = decks / str(density) / state
        dest.mkdir(parents=True)
        return dest

    cold, installed = m.contact_solution(ccx, density, 0., 0., 0., SPRINGS, directory("installed"))
    hot, operating = m.contact_solution(ccx, density, 1., 1., 0., SPRINGS, directory("operating"))
    if cold != (4, 7) or hot != (4,):
        raise ValueError(f"Expected N7 to lift at {density}/m, got cold={cold} hot={hot}")
    # Cold inputs with the operating contact pattern frozen. N7 is absent
    # even if it would bear at this temperature. This represents a distinct
    # sustained scenario, not the equilibrium of a line cooled in place.
    held = m.solve(ccx, density, 0., 0., 0., SPRINGS, hot, directory("held"))
    if not (held[6]["displacement"][2] < 0 and held[6]["supportForce"][2] == 0):
        raise ValueError(f"Expected sag past the absent N7 seat at {density}/m")
    if held[3]["supportForce"][2] <= 0:
        raise ValueError(f"N4 no longer carries compression at {density}/m")
    return dict(installed=installed, held=held, operating=operating)


def main(ccx, decks):
    version = subprocess.run([ccx, "-v"], capture_output=True, text=True).stdout.strip()
    if version != "This is Version 2.24":
        raise ValueError(f"Expected CalculiX 2.24, got {version!r}")
    if decks is not None:
        decks.mkdir()
    coarse, fine = (fields(ccx, density, decks) for density in MESHES)
    changes = {k: m.g.frame_change({k: coarse[k]}, {k: fine[k]}) for k in fine}
    data = dict(program=version, perM=MESHES, springs=SPRINGS, installedClosed=[4, 7],
                operatingClosed=[4], meshChange=changes, **fine)
    print(json.dumps(data, indent=1, allow_nan=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ccx", type=Path)
    parser.add_argument("--decks", type=Path)
    args = parser.parse_args()
    main(args.ccx.resolve(), args.decks)

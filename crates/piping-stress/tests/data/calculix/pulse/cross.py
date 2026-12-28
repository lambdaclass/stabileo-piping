"""Independent CCX 2.24 controls of refinement and anchor end length.

Run in an empty directory with an absolute path to ccx or --read-existing.
Use the public three-axis 1.2 s load history for all four cases.
"""
import json
from pathlib import Path
import sys

import three_axis as xyz

CASES = {
    "A": ("coarse", "modes1", 1, .125),
    "B": ("shortCoarse", "modes1short", 1, .0625),
    "C": ("longFine", "modes2long", 2, .125),
    "D": ("reference", "modes2", 2, .0625),
}


def main():
    if not __debug__ or len(sys.argv) != 2:
        raise SystemExit(__doc__)
    if sys.argv[1] != "--read-existing" and (
        not Path(sys.argv[1]).is_absolute() or any(Path.cwd().iterdir())
    ):
        raise SystemExit(__doc__)
    xyz.LONG, xyz.COUNT = True, 960
    xyz.DURATION = xyz.COUNT * xyz.DT
    histories, metadata = {}, {}
    for key, (label, modal, mesh, tip) in CASES.items():
        eigen = xyz.frequencies(mesh, tip=tip, name=modal)
        raw, checks = xyz.case(label, mesh, xyz.DT / 2, tip=tip)
        histories[key] = xyz.series(raw, 2)
        assert len(raw) == 1920 and all(len(seq) == 960 for seq in histories[key].values())
        checks.update(elementsPerM=mesh, tipM=tip, frequencyHz=eigen,
                      massKg=(26. - 2 * tip) * xyz.base.METAL * xyz.base.DENSITY)
        metadata[key] = checks
        print(key, label, eigen[0], flush=True)
    payload = dict(midpointS=[(i * xyz.DT + (i + 1) * xyz.DT) / 2 for i in range(xyz.COUNT)],
                   endS=[(i + 1) * xyz.DT for i in range(xyz.COUNT)],
                   cases=histories, checks=metadata)
    Path("controls.json").write_text(json.dumps(payload, allow_nan=False, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()

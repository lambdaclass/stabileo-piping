#!/usr/bin/env python3
"""Reject malformed input to the full-model bridge before running the kernel."""

import json
import pathlib
import subprocess
import sys
import tempfile

root = pathlib.Path(__file__).resolve().parent
bridge = pathlib.Path(sys.argv[1]).resolve()
source = (root / "models-json/tee_two_conditions.json").read_text()


def check(reason, change):
    data = json.loads(source)
    change(data)
    with tempfile.TemporaryDirectory() as work:
        path = pathlib.Path(work) / "altered.json"
        path.write_text(json.dumps(data))
        result = subprocess.run(
            [bridge, "model", path, work], text=True, capture_output=True, check=False
        )
        if not result.returncode or reason not in result.stderr:
            sys.exit(f"expected {reason}, got exit {result.returncode}: {result.stderr}")
        print(f"rejected: {reason}")


check("missing full model field ranges", lambda d: d.pop("ranges"))
check("missing or extra scale", lambda d: d["scales"].pop())
check("duplicate scale", lambda d: d["scales"].append(d["scales"][0]))
check("scaled contribution exceeds maximum", lambda d: d["scales"][0].update(ratio_upper_bound=1000))
check("orphan scale", lambda d: d["scales"][0].update(to="unknown"))
check("duplicate range", lambda d: d["ranges"].append(d["ranges"][0]))
check("duplicate recovery state", lambda d: d["recovery"].append(d["recovery"][0]))
check("inconsistent member inventory", lambda d: d["inventory"]["members"].pop())
check("rigid inventory mismatch", lambda d: [r.update(rigid_ids=[]) for r in d["recovery"]])

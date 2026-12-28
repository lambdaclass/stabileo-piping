"""Compare window maxima and the shared prefix in kN, kN·m, m and s."""
import json
import math
from pathlib import Path

if not __debug__:
    raise SystemExit("Run with assertions enabled, without -O")

short = json.loads(Path("three-axis.json").read_text())
long = json.loads(Path("three-axis-long.json").read_text())
assert short["series"].keys() == long["series"].keys()
for clock in ("endS","midpointS"):
    assert len(long[clock]) == 960 and len(short[clock]) == 256
    assert long[clock][:256] == short[clock]
out = {}
for key, samples in long["series"].items():
    clock = "endS" if key.endswith("translationM") else "midpointS"
    def peak(data):
        row = data["series"][key]
        i = max(range(len(row)), key=lambda j: math.hypot(*row[j]))
        return {"timeS": data[clock][i], "magnitude": math.hypot(*row[i]), "xyz": row[i]}
    first = short["series"][key]
    assert len(first) == 256 and len(samples) == 960
    differences = [math.dist(x,y) for x,y in zip(samples, first)]
    out[key] = {"short":peak(short), "extended":peak(long),
                "prefixDifference":max(differences), "changedVectors":sum(d>0 for d in differences)}
print(json.dumps(out,indent=2,allow_nan=False))

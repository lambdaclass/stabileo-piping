"""Read the four public P-101 browser downloads with ezdxf, independently of the exporter."""

from collections import Counter
import json
import math
from pathlib import Path
import re
import sys

import ezdxf


SOURCE = Path(__file__).resolve().parents[2] / "docs/examples/cooling-water-review.json"
# The public line reaches N13 via the pump discharge E19 and E8 through E12.
SPOOLS = {"spool": {19, *range(8, 13)}, "second": set(range(13, 18))}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def check(doc, network, selection):
    audit = doc.audit()
    require(not audit.errors and not audit.fixes, "reader found errors or made repairs")
    require(doc.dxfversion == "AC1015" and doc.units == 4, "expected R2000 in millimetres")
    require(doc.header["$MEASUREMENT"] == 1 and tuple(doc.header["$INSBASE"]) == (0, 0, 0),
            "metric or insertion origin mismatch")
    expected = {"AXES", "COMPONENTS", "NODES", "LENGTHS", "SUPPORTS", "TRACE"}
    require(all(k in doc.layers for k in expected), "missing layer")
    entities = doc.modelspace()
    require(all(e.dxf.layer in expected and e.dxftype() in {"TEXT", "POINT", "LINE"} for e in entities),
            "unexpected model-space entity")
    edges = {e["id"]: e for e in network["edges"]}
    discharge = {k for k, e in edges.items() if e.get("lineSpec", {}).get("number") == "CW-102"}
    require(set.union(*SPOOLS.values()) == discharge and not set.intersection(*SPOOLS.values()),
            "public spool selection changed")
    chosen = {**SPOOLS, "discharge": discharge, "all": set(edges)}[selection]
    nodes = {edges[k][name] for k in chosen for name in ["from", "to"]}
    points = {n["id"]: tuple(x * 1000 for x in n["position"]) for n in network["nodes"] if n["id"] in nodes}
    supports = {n["id"] for n in network["nodes"] if n["id"] in nodes and n["support"]["kind"] != "free"}
    segments = Counter()
    labels = {}
    for key in chosen:
        edge = edges[key]
        a, b = edge["from"], edge["to"]
        layer = "COMPONENTS" if key == 18 else "AXES"
        segments[layer, points[a], points[b]] += 1
        labels[key] = (a, b, math.dist(points[a], points[b]))
    actual = Counter((e.dxf.layer, tuple(e.dxf.start), tuple(e.dxf.end)) for e in entities.query("LINE"))
    require(actual == segments, "axis, layer, direction or scale mismatch")
    require(Counter((e.dxf.layer, tuple(e.dxf.location)) for e in entities.query("POINT"))
            == Counter(("NODES", p) for p in points.values()), "point mismatch")

    def text(layer):
        return [e.dxf.text for e in entities.query("TEXT") if e.dxf.layer == layer]

    require(Counter(text("NODES")) == Counter(f"N{i}" for i in nodes), "node label mismatch")
    require(Counter(s.split()[0] for s in text("SUPPORTS")) == Counter(f"N{i}" for i in supports),
            "support label mismatch")
    for row in text("LENGTHS"):
        match = re.fullmatch(r"E(\d+)\s+([0-9.]+) mm\s+N(\d+)-N(\d+)\s+.+", row)
        require(match is not None, "malformed length label")
        key, value, a, b = match.groups()
        expected_label = labels.pop(int(key), None)
        require(expected_label and expected_label[:2] == (int(a), int(b))
                and abs(expected_label[2] - float(value)) <= 0.000501, "wrong length label")
    require(not labels, "missing length label")
    trace = "\n".join(text("TRACE"))
    require("REVIEW ONLY" in trace and ("UNSAVED DRAFT" in trace) == (selection in SPOOLS),
            "review or draft status mismatch")
    require("Design check" in trace and "Import warnings" in trace and
            re.search(r"Network SHA-256 [a-f0-9]{64}\b", trace), "missing trace")
    return {"runs": len(actual), "nodes": len(nodes), "supports": len(supports)}


def verify(folder):
    net = json.loads(SOURCE.read_text(encoding="utf-8"))["network"]
    summary = {}
    for name in ("all", "discharge", *SPOOLS):
        doc = ezdxf.readfile(folder / (name + ".dxf"))
        summary[name] = check(doc, net, name)
        # Negative control. A syntactically valid change in elevation must fail.
        line = doc.modelspace().query("LINE")[0]
        line.dxf.end = line.dxf.end + (0, 0, 1)
        try:
            check(doc, net, name)
        except ValueError as exc:
            require(str(exc).startswith("axis,"), "wrong reason for negative control")
        else:
            raise ValueError("accepted a changed elevation")
    return summary


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1])), indent=2))

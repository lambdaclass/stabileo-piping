#!/usr/bin/env python3
"""Check the recorded XML export inventory for the CAESAR II rerun.

Run list or check with --root pointing at a directory of input/output pairs.
This checks metadata only. The Rust comparison harness runs separately.
"""
import argparse
import hashlib
import json
import os
import re
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), os.pardir, os.pardir))
DEFAULT_ROOT = os.path.join(REPO_ROOT, "thoughts", "cii-reales", "busqueda-2026-12")

# Reference signatures from the existing runs. Candidate counts are unique
# in this set. Check case expressions separately before accepting the pairing.
MANIFEST = {
    "A": {
        "cases": ["CASE 3 (OPE) W+T1+P1+H", "CASE 5 (EXP) L5=L3-L4"],
        "numelt": 15, "imported_edges": 15,
        "require_kinds": ["OPE", "SUS", "EXP"], "forbid_kinds": [],
        "stress_label": "KPa",
        "note": "BM1_LEG; reducer candidate 20-30 (B16.9 12x10 left as pipe in CAESAR II).",
    },
    "B": {
        "cases": ["CASE 3 (OPE) W+T1+P1"],
        "numelt": 35, "imported_edges": 57,
        "require_kinds": ["OPE", "SUS"], "forbid_kinds": ["EXP"],
        "stress_label": "MPa",
        "note": "B31.3-2022 run; output export carries no EXP case, so it is outside the "
                "P0-101 rerun set (docs/CAESAR_COMPARISON.md row B).",
    },
    "C": {
        "cases": ["CASE 8 (EXP) L8=L3-L5"],
        "numelt": 24, "imported_edges": 48,
        "require_kinds": ["OPE", "SUS", "OCC", "EXP"], "forbid_kinds": [],
        "stress_label": "N. / sq.mm.",
        "note": "Both B31J tees at N35/N40 report 1.000000 in each plane in the export; "
                "branch types undeclared.",
    },
    "D": {
        "cases": ["CASE 21 (EXP) L21=L20-L19", "CASE 40 (EXP) L40=L2-L17"],
        "numelt": 96, "imported_edges": 185,
        "require_kinds": ["OPE", "SUS", "EXP"], "forbid_kinds": [],
        "stress_label": "KPa",
        "note": "Reducer candidate 20280-20290 (eccentric); four B16.9 candidates in total.",
    },
    "E": {
        "cases": ["CASE 2 (OPE) W+D1+T1+P1", "CASE 10 (EXP) L10=L2-L8"],
        "numelt": 287, "imported_edges": 378,
        "require_kinds": ["OPE", "Alt-SUS", "EXP"], "forbid_kinds": [],
        "stress_label": "KPa",
        "note": "L2 = W+D1+T1+P1 carries a 2.2 m imposed lift; "
                "hydraulic circuit of node 10 has no fixed head (stress-only review).",
    },
    "F": {
        "cases": ["CASE 2 (OPE) W+T1+P1", "CASE 9 (EXP) L9=L2-L8"],
        "numelt": 244, "imported_edges": 265,
        "require_kinds": ["OPE", "SUS", "EXP"], "forbid_kinds": [],
        "stress_label": "KPa",
        "note": "Input carries the 2.2 m movement but "
                "reference L2 = W+T1+P1 has no D1; node 50 circuit lacks a fixed head.",
    },
}

DEFAULT_MODELS = ["A", "C", "D", "E", "F"]

_ATTR_RE = re.compile(r'([\w-]+)="([^"]*)"')
_MODEL_TAG_RE = re.compile(r"<PIPINGMODEL\b([^>]*)>")
_UNITS_BLOCK_RE = re.compile(r"<UNITS>(.*?)</UNITS>", re.S)
_UNIT_ROW_RE = re.compile(r'<([\w-]+)\s+LABEL="([^"]*)"\s+FACTOR="([^"]*)"\s*/>')
_REPORT_TAG_RE = re.compile(r"<(\w+_REPORT)\b([^>]*)>")
_LOADCASE_RE = re.compile(r"CASE\s+(\S+)\s+\(([^)]+)\)\s*(.*)")
_RANGE_RE = re.compile(r"(L\d+)\s*=\s*(L\d+)\s*-\s*(L\d+)")


def sniff(path):
    """Mirror of `sniff` in caesar_xml_bench.rs: first 4096 bytes must hold <CAESARII
    and XML_TYPE=\"Input\" / \"Output\". A leading browser text line (as in
    BM1_CIIOutput.xml) is tolerated."""
    with open(path, "rb") as fh:
        head = fh.read(4096).decode("latin-1", "replace")
    if "<CAESARII" not in head:
        return None
    if 'XML_TYPE="Input"' in head:
        return "input"
    if 'XML_TYPE="Output"' in head:
        return "output"
    return None


def job_stem(path, tag):
    """Mirror of `job_stem`: file stem minus a trailing _input/_output (any case,
    also '-' or ' ' separator), e.g. 'Sample (01)_INPUT.XML' -> 'Sample (01)'."""
    stem = os.path.splitext(os.path.basename(path))[0]
    if len(stem) <= len(tag) + 1:
        return None
    cut = len(stem) - len(tag) - 1
    job, suffix = stem[:cut], stem[cut:]
    if suffix[0] in "_- " and suffix[1:].lower() == tag:
        return job.strip()
    return None


def find_models(root):
    """Mirror of `find_models` in caesar_xml_bench.rs: every directory holding exactly
    one input and one output XML is a model named by its path relative to root;
    otherwise <job>_INPUT.XML / <job>_OUTPUT.XML pairs in the same directory are
    matched by job stem."""
    models = []
    for dirpath, _dirnames, filenames in os.walk(root):
        inputs, outputs = [], []
        for name in sorted(filenames):
            if not name.lower().endswith(".xml"):
                continue
            path = os.path.join(dirpath, name)
            kind = sniff(path)
            if kind == "input":
                inputs.append(path)
            elif kind == "output":
                outputs.append(path)
        rel = os.path.relpath(dirpath, root)
        name = "" if rel == "." else rel
        if len(inputs) == 1 and len(outputs) == 1:
            models.append({"name": name, "input": inputs[0], "output": outputs[0]})
            continue
        for inp in inputs:
            job = job_stem(inp, "input")
            if job is None:
                continue
            for out in outputs:
                if job_stem(out, "output") == job:
                    models.append({
                        "name": (name + "/" + job) if name else job,
                        "input": inp, "output": out,
                    })
    models.sort(key=lambda m: m["name"])
    return models


def scan_input(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    data = raw.decode("latin-1")
    info = {"path": path, "size_bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    m = _MODEL_TAG_RE.search(data)
    info["model_attrs"] = dict(_ATTR_RE.findall(m.group(1))) if m else {}
    u = _UNITS_BLOCK_RE.search(data)
    info["units"] = {name: {"label": label, "factor": factor}
                     for name, label, factor in _UNIT_ROW_RE.findall(u.group(1))} if u else {}
    return info


def scan_output(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    data = raw.decode("latin-1")
    info = {"path": path, "size_bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    reports = {}
    cases = []
    for m in _REPORT_TAG_RE.finditer(data):
        tag, attrs_str = m.group(1), m.group(2)
        attrs = dict(_ATTR_RE.findall(attrs_str))
        nums = {k: v for k, v in attrs.items() if k.startswith("NUM_")}
        reports.setdefault(tag, []).append(nums)
        label = attrs.get("LOADCASE")
        if label:
            c = _LOADCASE_RE.match(label)
            if c:
                num, kind, rest = c.group(1), c.group(2), c.group(3).strip()
                r = _RANGE_RE.fullmatch(rest)
                cases.append({
                    "label": label, "case": num, "kind": kind,
                    "range": [r.group(1), r.group(2), r.group(3)] if r else None,
                    "terms": None if r else [t.strip() for t in rest.split("+") if t.strip()],
                })
    info["reports"] = reports
    info["cases"] = cases
    info["row_units"] = sorted(set(re.findall(r'UNITS="([^"]*)"', data)))
    return info


def norm_label(label):
    return " ".join(label.split())


def check_model(model, spec):
    """Return (findings, info). findings is a list of human-readable problems."""
    findings = []
    inp = scan_input(model["input"])
    out = scan_output(model["output"])
    info = {"name": model["name"], "input": inp, "output": out,
            "imported_edges_expected": spec.get("imported_edges"),
            "note": spec.get("note", "")}
    if "numelt" in spec:
        got = inp["model_attrs"].get("NUMELT")
        if got != str(spec["numelt"]):
            findings.append("input NUMELT=%s, expected %s" % (got, spec["numelt"]))
    kinds = sorted({c["kind"] for c in out["cases"]})
    info["case_kinds"] = kinds
    info["cases"] = [c["label"] for c in out["cases"]]
    for kind in spec.get("require_kinds", []):
        if kind not in kinds:
            findings.append("output has no %s case (kinds: %s)" % (kind, ", ".join(kinds) or "none"))
    for kind in spec.get("forbid_kinds", []):
        if kind in kinds:
            findings.append("output unexpectedly has a %s case" % kind)
    labels = {norm_label(label) for label in info["cases"]}
    for expected in spec["cases"]:
        if expected not in labels:
            findings.append("missing reference case " + expected)
    if "stress_label" in spec:
        got = norm_label(inp["units"].get("STRESS", {}).get("label", ""))
        if got != norm_label(spec["stress_label"]):
            findings.append("input STRESS unit label %r, expected %r" % (got, spec["stress_label"]))
    return findings, info


def run_check(root, letters, json_path=None):
    models = find_models(root)
    report = {"root": os.path.abspath(root), "models_found": [m["name"] for m in models],
              "checked": [], "ok": True}
    by_count = {}
    for model in models:
        count = scan_input(model["input"])["model_attrs"].get("NUMELT")
        by_count.setdefault(count, []).append(model)
    for letter in letters:
        spec = MANIFEST[letter]
        match = "NUMELT=" + str(spec["numelt"])
        matched = by_count.get(str(spec["numelt"]), [])
        if not matched:
            report["checked"].append({"letter": letter, "match": match,
                                     "found": False, "findings": ["no model matching %r" % match]})
            report["ok"] = False
            continue
        if len(matched) > 1:
            report["checked"].append({"letter": letter, "match": match,
                                      "found": False, "findings": ["ambiguous match: %s" % [m["name"] for m in matched]]})
            report["ok"] = False
            continue
        findings, info = check_model(matched[0], spec)
        entry = {"letter": letter, "match": match, "found": True,
                 "name": info["name"], "findings": findings,
                 "numelt": info["input"]["model_attrs"].get("NUMELT"),
                 "case_kinds": info["case_kinds"], "cases": info["cases"],
                 "stress_unit_label": info["input"]["units"].get("STRESS", {}).get("label"),
                 "input_sha256": info["input"]["sha256"], "output_sha256": info["output"]["sha256"],
                 "input_bytes": info["input"]["size_bytes"], "output_bytes": info["output"]["size_bytes"],
                 "imported_edges_expected": info["imported_edges_expected"],
                 "note": info["note"]}
        report["checked"].append(entry)
        if findings:
            report["ok"] = False
    if json_path:
        with open(json_path, "w") as fh:
            json.dump(report, fh, indent=2)
    return report


def print_report(report, verbose=False):
    print("root: %s" % report["root"])
    print("models found: %d" % len(report["models_found"]))
    for name in report["models_found"]:
        print("  - %s" % name)
    for entry in report["checked"]:
        status = "OK  " if entry["found"] and not entry["findings"] else "FAIL"
        print("[%s] model %s (%s)" % (status, entry["letter"], entry.get("name", entry["match"])))
        if entry.get("found"):
            print("       NUMELT=%s case kinds: %s" % (entry.get("numelt"), ", ".join(entry["case_kinds"])))
            print("       input  sha256=%s (%d bytes)" % (entry["input_sha256"], entry["input_bytes"]))
            print("       output sha256=%s (%d bytes)" % (entry["output_sha256"], entry["output_bytes"]))
            if verbose:
                for c in entry["cases"]:
                    print("       case: %s" % c)
        for f in entry["findings"]:
            print("       finding: %s" % f)
    print("XML metadata: %s" % ("matched" if report["ok"] else "mismatch"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("list", "check"):
        p = sub.add_parser(name)
        p.add_argument("--root", default=DEFAULT_ROOT,
                       help="root scanned for CAESAR II XML export pairs (default: %(default)s)")
    p = sub.choices["check"]
    p.add_argument("--models", default=",".join(DEFAULT_MODELS),
                   help="comma-separated manifest letters (default: %(default)s)")
    p.add_argument("--json", default=None, help="write the machine-readable report to this file")
    p.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)

    if not os.path.isdir(args.root):
        print("root not found: %s" % args.root, file=sys.stderr)
        return 2
    if args.command == "list":
        for m in find_models(args.root):
            print("%-60s in=%s out=%s" % (m["name"], os.path.basename(m["input"]), os.path.basename(m["output"])))
        return 0
    letters = [x.strip().upper() for x in args.models.split(",") if x.strip()]
    if not letters or len(set(letters)) != len(letters):
        print("specify one or more distinct model letters", file=sys.stderr)
        return 2
    unknown = [x for x in letters if x not in MANIFEST]
    if unknown:
        print("unknown model letters: %s (known: %s)" % (unknown, sorted(MANIFEST)), file=sys.stderr)
        return 2
    report = run_check(args.root, letters, args.json)
    print_report(report, verbose=args.verbose)
    if args.json:
        print("json report: %s" % args.json)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())

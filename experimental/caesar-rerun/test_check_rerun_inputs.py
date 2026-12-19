#!/usr/bin/env python3
"""Tests for check_rerun_inputs.py. Standard library only (unittest + tempfile).

Run from anywhere:
    python3 -m unittest discover -s experimental/caesar-rerun -v
or directly:
    python3 experimental/caesar-rerun/test_check_rerun_inputs.py

The synthetic fixtures mirror the real export layout: <CAESARII ... XML_TYPE="Input">
with a PIPINGMODEL header and a UNITS block, and XML_TYPE="Output" with *_REPORT
sections carrying LOADCASE="CASE n (KIND) terms" labels. One fixture reproduces the
leading browser text line of the real BM1_CIIOutput.xml. The last test class runs
the checker against the real repository export tree when it is present (it is
git-ignored, so the test skips on a fresh clone).
"""

import itertools
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import check_rerun_inputs as cri

INPUT_TEMPLATE = """<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input"><PIPINGMODEL xmlns="" JOBNAME="{job}" NUMELT="{numelt}" NUMNOZ="0" NOHGRS="0" NUMBEND="{numbend}" NUMRIGID="0" NUMEXPJNT="0" NUMREST="{numrest}" NORTH_Z="0" NORTH_Y="0" NORTH_X="-1"><PIPINGELEMENT FROM_NODE="10.000000" TO_NODE="20.000000" DELTA_X="1000.000000" DELTA_Y="-1.010100" DELTA_Z="-1.010100" DIAMETER="219.100000" WALL_THICK="8.180000" TEMP_EXP_C1="120.000000" PRESSURE1="1000.000000" MODULUS="203395328.000000" POISSONS="0.292000" PIPE_DENSITY="0.007833" FLUID_DENSITY="0.001000" MATERIAL_NAME="A106 Grade B" NAME=""/><UNITS><LENGTH LABEL="mm." FACTOR="25.400000"/><FORCE LABEL="N." FACTOR="4.448222"/><STRESS LABEL="{stress}" FACTOR="6.894757"/><TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/><EMOD LABEL="KPa" FACTOR="6.894757"/><DIAMETER LABEL="mm." FACTOR="25.400000"/><THICKNESS LABEL="mm." FACTOR="25.400000"/></UNITS></PIPINGMODEL></CAESARII>"""

OUTPUT_TEMPLATE = """<CAESARII VERSION="14.00.00.0910,  (Build 231113)" XML_TYPE="Output"><PIPINGMODEL JOBNAME="{job}._P" ISSUE_NO="">{reports}</PIPINGMODEL></CAESARII>"""

REPORT_TEMPLATE = ('<{tag} NUM_NODES="{nodes}" NUM_ELEMENTS="{elements}" LOADCASE="{loadcase}">'
                   '<NODE NUMBER="10"><TRANSLATIONS DX="0.000000" DY="1.000000" DZ="0.000000" UNITS="mm." CNVCON="25.400000"/></NODE></{tag}>')


def make_input(path, job="JOB", numelt=15, numbend=2, numrest=10, stress="KPa"):
    with open(path, "w") as fh:
        fh.write(INPUT_TEMPLATE.format(job=job, numelt=numelt, numbend=numbend,
                                      numrest=numrest, stress=stress))


def make_output(path, job="JOB", cases=("CASE 3 (OPE) W+T1+P1+H",
                                        "CASE 4 (SUS) W+P1+H",
                                        "CASE 5 (EXP) L5=L3-L4"),
                  nodes=20, elements=19, browser_prefix=False):
    reports = "".join(REPORT_TEMPLATE.format(tag=t, nodes=nodes, elements=elements, loadcase=c)
                      for t, c in zip(itertools.cycle(
                          ("DISPLACEMENT_REPORT", "RESTRAINT_REPORT", "STRESS_REPORT")), cases))
    body = OUTPUT_TEMPLATE.format(job=job, reports=reports)
    with open(path, "w") as fh:
        if browser_prefix:
            fh.write("This XML file does not appear to have any style information associated with it. The document tree is shown below.\n")
        fh.write(body)


class SniffTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def test_sniff_input_and_output(self):
        inp = os.path.join(self.dir, "JOB_INPUT.XML")
        out = os.path.join(self.dir, "JOB_OUTPUT.XML")
        make_input(inp)
        make_output(out)
        self.assertEqual(cri.sniff(inp), "input")
        self.assertEqual(cri.sniff(out), "output")

    def test_sniff_tolerates_browser_prefix_line(self):
        # The real BM1_CIIOutput.xml starts with the browser's "This XML file does not
        # appear..." sentence before <CAESARII.
        out = os.path.join(self.dir, "BM1_CIIOutput.xml")
        make_output(out, browser_prefix=True)
        self.assertEqual(cri.sniff(out), "output")

    def test_sniff_rejects_non_caesar_xml(self):
        other = os.path.join(self.dir, "notes.xml")
        with open(other, "w") as fh:
            fh.write('<?xml version="1.0"?><!-- comment --><OTHER/>')
        self.assertIsNone(cri.sniff(other))


class JobStemTest(unittest.TestCase):
    def test_pairs_by_name(self):
        self.assertEqual(cri.job_stem("/x/Sample A (01)_INPUT.XML", "input"),
                         "Sample A (01)")
        self.assertEqual(cri.job_stem("/x/Sample A (01)_OUTPUT.XML", "output"),
                         "Sample A (01)")
        self.assertIsNone(cri.job_stem("/x/sample2.xml", "input"))
        self.assertIsNone(cri.job_stem("/x/Output_BM2.xml", "input"))


class FindModelsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def test_single_pair_directory(self):
        sub = os.path.join(self.dir, "BM1")
        os.makedirs(sub)
        make_input(os.path.join(sub, "BM1_InputXML.xml"), job="BM1_LEG")
        make_output(os.path.join(sub, "BM1_CIIOutput.xml"), job="BM1_LEG")
        models = cri.find_models(self.dir)
        self.assertEqual([m["name"] for m in models], ["BM1"])

    def test_multi_job_directory_pairs_by_stem(self):
        sub = os.path.join(self.dir, "pairs")
        os.makedirs(sub)
        make_input(os.path.join(sub, "Sample A (01)_INPUT.XML"), job="Example A")
        make_output(os.path.join(sub, "Sample A (01)_OUTPUT.XML"), job="Example A")
        make_input(os.path.join(sub, "Sample B (02)_INPUT.XML"), job="Example B")
        make_output(os.path.join(sub, "Sample B (02)_OUTPUT.XML"), job="Example B")
        make_input(os.path.join(sub, "sample2.xml"), job="1001-P")  # no _input suffix: ignored
        models = cri.find_models(self.dir)
        names = [m["name"] for m in models]
        self.assertEqual(names, ["pairs/Sample A (01)",
                                 "pairs/Sample B (02)"])


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def test_scan_input_counts_and_units(self):
        p = os.path.join(self.dir, "in.xml")
        make_input(p, numelt=287, numbend=34, numrest=89, stress="KPa")
        info = cri.scan_input(p)
        self.assertEqual(info["model_attrs"]["NUMELT"], "287")
        self.assertEqual(info["model_attrs"]["NUMBEND"], "34")
        self.assertEqual(info["model_attrs"]["NUMREST"], "89")
        self.assertEqual(info["units"]["STRESS"]["label"], "KPa")
        self.assertEqual(info["units"]["LENGTH"]["label"], "mm.")
        self.assertEqual(len(info["sha256"]), 64)

    def test_scan_output_cases_and_reports(self):
        p = os.path.join(self.dir, "out.xml")
        make_output(p, cases=("CASE 1 (HYD) WW+HP",
                             "CASE 2 (OPE) W+D1+T1+P1",
                             "CASE 3 (Alt-SUS) W+P1",
                             "CASE 10 (EXP) L10=L2-L8"))
        info = cri.scan_output(p)
        kinds = [c["kind"] for c in info["cases"]]
        self.assertEqual(kinds, ["HYD", "OPE", "Alt-SUS", "EXP"])
        exp = info["cases"][3]
        self.assertEqual(exp["range"], ["L10", "L2", "L8"])
        self.assertIsNone(exp["terms"])
        self.assertEqual(info["cases"][1]["terms"], ["W", "D1", "T1", "P1"])
        self.assertIn("DISPLACEMENT_REPORT", info["reports"])
        self.assertEqual(info["reports"]["DISPLACEMENT_REPORT"][0]["NUM_NODES"], "20")
        self.assertIn("mm.", info["row_units"])


class CheckTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        sub = os.path.join(self.dir, "examples", "BM1")
        os.makedirs(sub)
        make_input(os.path.join(sub, "BM1_InputXML.xml"), job="BM1_LEG", numelt=15)
        make_output(os.path.join(sub, "BM1_CIIOutput.xml"), job="BM1_LEG")

    def test_check_pass(self):
        report = cri.run_check(self.dir, ["A"])
        self.assertTrue(report["ok"], report)
        entry = report["checked"][0]
        self.assertEqual(entry["numelt"], "15")
        self.assertEqual(entry["case_kinds"], ["EXP", "OPE", "SUS"])

    def test_check_fail_on_wrong_numelt(self):
        spec = dict(cri.MANIFEST["A"], numelt=99)
        model = cri.find_models(self.dir)[0]
        findings, _ = cri.check_model(model, spec)
        self.assertTrue(any("NUMELT" in f for f in findings))

    def test_check_fail_on_missing_kind_and_forbidden_kind(self):
        sub = os.path.join(self.dir, "examples", "BM2")
        os.makedirs(sub)
        make_input(os.path.join(sub, "Input_BM2.xml"), job="BM2", numelt=35, stress="MPa")
        make_output(os.path.join(sub, "Output_BM2.xml"), job="BM2",
                    cases=("CASE 3 (OPE) W+T1+P1", "CASE 4 (SUS) W+P1"))
        report = cri.run_check(self.dir, ["B"])  # B forbids EXP and its fixture has none
        self.assertTrue(report["ok"], report)
        # Now pretend the rerun set required EXP for B: must fail.
        spec = dict(cri.MANIFEST["B"], require_kinds=["OPE", "SUS", "EXP"])
        model = [m for m in cri.find_models(self.dir) if "BM2" in m["name"]][0]
        findings, _ = cri.check_model(model, spec)
        self.assertTrue(any("no EXP case" in f for f in findings))

    def test_check_missing_model(self):
        report = cri.run_check(self.dir, ["E"])
        self.assertFalse(report["ok"])
        self.assertIn("no model matching", report["checked"][0]["findings"][0])

    def test_ambiguous_candidates_and_empty_selection(self):
        shutil.copytree(os.path.join(self.dir, "examples"), os.path.join(self.dir, "second"))
        self.assertEqual(cri.main(["check", "--root", self.dir, "--models", "A"]), 1)
        self.assertEqual(cri.main(["check", "--root", self.dir, "--models", ","]), 2)

    def test_different_terms_with_same_case_kinds(self):
        make_output(cri.find_models(self.dir)[0]["output"], cases=(
            "CASE 3 (OPE) W+D1+T1+P1+H", "CASE 4 (SUS) W+P1+H", "CASE 5 (EXP) L5=L3-L4"))
        report = cri.run_check(self.dir, ["A"])
        self.assertFalse(report["ok"])
        self.assertIn("missing reference case", report["checked"][0]["findings"][0])

    def test_main_exit_codes_and_json(self):
        json_path = os.path.join(self.dir, "report.json")
        rc = cri.main(["check", "--root", self.dir, "--models", "A", "--json", json_path])
        self.assertEqual(rc, 0)
        with open(json_path) as fh:
            data = json.load(fh)
        self.assertTrue(data["ok"])
        self.assertEqual(data["checked"][0]["letter"], "A")
        rc = cri.main(["check", "--root", self.dir, "--models", "C"])
        self.assertEqual(rc, 1)
        rc = cri.main(["list", "--root", self.dir])
        self.assertEqual(rc, 0)
        rc = cri.main(["check", "--root", self.dir, "--models", "Z"])
        self.assertEqual(rc, 2)


class RepoIntegrationTest(unittest.TestCase):
    """Run the checker against the real local export tree when present (it is
    git-ignored via .git/info/exclude, so a fresh clone skips this)."""

    def test_repo_rerun_set_integrity(self):
        if not os.path.isdir(cri.DEFAULT_ROOT):
            self.skipTest("local CAESAR II exports not present: %s" % cri.DEFAULT_ROOT)
        report = cri.run_check(cri.DEFAULT_ROOT, cri.DEFAULT_MODELS)
        for entry in report["checked"]:
            self.assertEqual(entry["findings"], [],
                             "model %s: %s" % (entry["letter"], entry["findings"]))
        self.assertTrue(report["ok"], report)
        letters = {e["letter"]: e for e in report["checked"]}
        self.assertEqual(letters["A"]["numelt"], "15")
        self.assertEqual(letters["C"]["numelt"], "24")
        self.assertEqual(letters["D"]["numelt"], "96")
        self.assertEqual(letters["E"]["numelt"], "287")
        self.assertEqual(letters["F"]["numelt"], "244")
        self.assertIn("EXP", letters["A"]["case_kinds"])
        self.assertNotIn("EXP", cri.run_check(cri.DEFAULT_ROOT, ["B"])["checked"][0]["case_kinds"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

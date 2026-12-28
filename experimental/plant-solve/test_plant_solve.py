#!/usr/bin/env python3
"""Tests for plant_solve.py. Standard library only.

    python3 -m unittest discover -s experimental/plant-solve -v

The solver is replaced by a small script that answers like `piping-cli --input`
and misbehaves on request, so no model and no built binary is needed.
"""

import contextlib
import io
import json
import os
import shutil
import stat
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import plant_solve as ps

FAKE_CLI = r'''#!/usr/bin/env python3
import json, os, sys, time
request = json.load(open(sys.argv[sys.argv.index("--input") + 1]))
def answer(value):
    print(json.dumps(value)); sys.exit(0)
if request["command"] in ("importCii", "importPcf"):
    mode = request["content"].split()[0]
    if mode == "import-error":
        answer({"status": "error", "message": "SECRET-IMPORT-MESSAGE"})
    if mode == "import-garbage":
        print("not json"); sys.exit(0)
    if mode == "import-hang":
        time.sleep(30)
    answer({"status": "ok", "data": {"warnings": ["w"], "network": {
        "mode": mode, "nodes": [0, 1, 2], "edges": [0, 1], "conditions": [0]}}})
mode = request["network"]["mode"]
result = {"converged": True, "certificate": {"linearCertified": True},
          "usedNonlinearContact": True, "warnings": [], "unverifiedSifNodes": [7],
          "solverDiagnostics": [{"code": "KnownIssue", "severity": "warning", "message": "m"}]}
if mode == "hang":
    time.sleep(30)
if mode == "crash":
    os.abort()
if mode == "error":
    answer({"status": "error", "message": "SECRET-SOLVE-MESSAGE"})
if mode == "truncated":
    print('{"status": "ok", "data": {"conv'); sys.exit(0)
if mode == "not-converged":
    result["converged"] = False
if mode == "no-certificate":
    result["certificate"]["linearCertified"] = False
if mode == "error-diagnostic":
    result["solverDiagnostics"].append({"code": "ResidualHigh", "severity": "error", "message": "m"})
if mode == "memory":
    block = bytearray(300 * 2**20)
    for i in range(0, len(block), 4096):
        block[i] = 1
    time.sleep(30)
if mode in ("flaky", "drift"):
    marker = os.path.join(os.path.dirname(sys.argv[0]), "flaky-seen")
    if os.path.exists(marker):
        if mode == "flaky":
            result["converged"] = False
        else:
            result["displacement"] = 0.01
    open(marker, "w").close()
answer({"status": "ok", "data": result})
'''


class PlantSolveTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="plant-solve-test-")
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.cli = os.path.join(self.dir, "fake-cli")
        with open(self.cli, "w") as handle:
            handle.write(FAKE_CLI.replace("#!/usr/bin/env python3", "#!" + sys.executable, 1))
        os.chmod(self.cli, os.stat(self.cli).st_mode | stat.S_IXUSR)
        self.corpus = os.path.join(self.dir, "corpus")
        os.mkdir(self.corpus)

    def model(self, mode, name=None, padding=0, extension=".cii"):
        path = os.path.join(self.corpus, (name or f"PRIVATE-{mode}") + extension)
        with open(path, "w") as handle:
            handle.write(mode + "\n" + "x" * padding)
        return path

    def run_tool(self, *extra, mode="run"):
        out = os.path.join(self.dir, "report.json")
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = ps.main([mode, "--cli", self.cli, "--corpus", self.corpus, "--json", out,
                            "--solve-timeout", "1", "--import-timeout", "1", *extra])
        with open(out) as handle:
            report = json.load(handle)
        return code, report, stdout.getvalue() + stderr.getvalue()

    def outcome(self, mode, *extra):
        self.model(mode)
        code, report, _ = self.run_tool(*extra)
        self.assertEqual(len(report["cases"]), 1)
        return code, report["cases"][0]

    def test_completed_needs_convergence_certificate_and_no_error_diagnostic(self):
        code, row = self.outcome("ok")
        self.assertEqual((code, row["outcome"]), (0, "completed"))
        self.assertEqual(row["model"]["edges"], 2)
        result = row["solve"]["result"]
        self.assertTrue(result["converged"] and result["floatingPointCertificate"])
        self.assertEqual(result["solverDiagnosticsByCode"], {"KnownIssue": 1})
        self.assertEqual(result["nodesWithUnverifiedSif"], 1)
        self.assertGreater(row["solve"]["peakRssMiB"], 0)
        self.assertGreater(row["solve"]["wallS"], 0)

    def test_missing_certificate_is_unverified_and_does_not_fail_the_run(self):
        code, row = self.outcome("no-certificate")
        self.assertEqual((code, row["outcome"]), (0, "unverified"))

    def test_error_diagnostic_is_unverified(self):
        self.assertEqual(self.outcome("error-diagnostic")[1]["outcome"], "unverified")

    def test_not_converged_is_incomplete(self):
        code, row = self.outcome("not-converged")
        self.assertEqual((code, row["outcome"]), (1, "not-converged"))
        self.assertFalse(row["solve"]["result"]["converged"])

    def test_timeout_kills_the_solve_and_reports_no_result(self):
        code, row = self.outcome("hang")
        self.assertEqual((code, row["outcome"]), (1, "timeout"))
        self.assertNotIn("result", row["solve"])
        self.assertLess(row["solve"]["wallS"], 5)

    def test_crash_truncated_answer_and_cli_error_are_failures(self):
        for mode, expected in (("crash", "crashed"), ("truncated", "crashed"), ("error", "solve-error")):
            self.model(mode)
        code, report, _ = self.run_tool()
        self.assertEqual(code, 1)
        self.assertEqual(sorted(row["outcome"] for row in report["cases"]),
                         ["crashed", "crashed", "solve-error"])
        self.assertEqual(report["summary"]["byClass"], {"failed": 3})

    def test_import_failures_are_separate_from_solve_failures(self):
        for mode in ("import-error", "import-garbage", "import-hang"):
            self.model(mode)
        _, report, _ = self.run_tool()
        self.assertEqual(sorted(row["outcome"] for row in report["cases"]),
                         ["import-crashed", "import-error", "import-timeout"])
        self.assertTrue(all("solve" not in row for row in report["cases"]))

    def test_memory_limit_kills_the_solve(self):
        code, row = self.outcome("memory", "--max-memory-mb", "150", "--solve-timeout", "20")
        self.assertEqual((code, row["outcome"]), (1, "memory-limit"))
        self.assertLess(row["solve"]["wallS"], 15)

    def test_budget_skips_models_instead_of_running_past_it(self):
        self.model("ok", name="a")
        self.model("ok", name="b", padding=10)
        _, report, _ = self.run_tool("--budget", "1.5")
        self.assertEqual([row["outcome"] for row in report["cases"]], ["skipped-budget"] * 2)
        self.assertEqual(report["summary"]["byClass"], {"not-run": 2})

    def test_repeats_that_disagree_report_the_less_favourable_outcome(self):
        code, row = self.outcome("flaky", "--repeat", "3")
        self.assertEqual((code, row["outcome"]), (1, "not-converged"))
        self.assertEqual(row["solve"]["outcomesDiffer"], ["completed", "not-converged"])

        self.assertFalse(row["solve"]["result"]["converged"])

    def test_changes_with_the_same_class_are_visible(self):
        code, row = self.outcome("drift", "--repeat", "2")
        self.assertEqual((code, row["outcome"]), (1, "completed"))
        self.assertFalse(row["solve"]["identicalResponses"])

    def test_identical_repeats(self):
        code, row = self.outcome("ok", "--repeat", "2")
        self.assertEqual(code, 0)
        self.assertTrue(row["solve"]["identicalResponses"])

    def test_baseline_compares_the_whole_exchange_without_disclosing_paths(self):
        self.model("no-certificate")
        code, report, printed = self.run_tool("--baseline", self.cli)
        self.assertEqual(code, 0)
        pair = report["cases"][0]["baseline"]
        self.assertEqual(pair["outcome"], "unverified")
        self.assertTrue(pair["identicalRequest"] and pair["identicalResponse"])
        self.assertEqual(report["baseline"], report["binary"])
        self.assertNotIn(self.dir, json.dumps(report) + printed)

    def test_baseline_detects_drift_even_when_both_solves_complete(self):
        code, row = self.outcome("drift", "--baseline", self.cli)
        self.assertEqual((code, row["outcome"], row["baseline"]["outcome"]), (1, "completed", "completed"))
        self.assertTrue(row["baseline"]["identicalRequest"])
        self.assertFalse(row["baseline"]["identicalResponse"])

    def test_baseline_detects_changed_import_with_the_same_solve_response(self):
        baseline = os.path.join(self.dir, "other-cli")
        with open(self.cli) as src, open(baseline, "w") as dest:
            dest.write(src.read().replace('"edges": [0, 1]', '"edges": [0, 2]'))
        os.chmod(baseline, 0o700)
        code, row = self.outcome("ok", "--baseline", baseline)
        self.assertEqual(code, 1)
        self.assertFalse(row["baseline"]["identicalRequest"])
        self.assertTrue(row["baseline"]["identicalResponse"])

    def test_baseline_does_not_count_missing_files_as_a_match(self):
        self.model("ok")
        self.model("truncated")
        self.model("import-error")
        code, report, _ = self.run_tool("--baseline", self.cli)
        self.assertEqual(code, 1)
        for row in report["cases"]:
            if row["outcome"] != "completed":
                self.assertIsNone(row["baseline"]["identicalRequest"])
                self.assertIsNone(row["baseline"]["identicalResponse"])
        self.assertEqual(self.run_tool("--baseline", self.cli, "--budget", "0.1")[0], 1)
        with self.assertRaises(SystemExit):
            self.run_tool("--baseline", self.cli, "--repeat", "2")
        with self.assertRaises(SystemExit):
            self.run_tool("--baseline", self.cli, mode="inventory")

    def test_nonfinite_limits_are_rejected(self):
        for option in ("--budget", "--max-memory-mb", "--solve-timeout", "--import-timeout"):
            with self.assertRaises(SystemExit):
                self.run_tool(option, "nan")

    def test_inventory_imports_without_solving(self):
        self.model("hang")
        code, report, _ = self.run_tool(mode="inventory")
        self.assertEqual((code, report["cases"][0]["outcome"]), (0, "import-only"))
        self.assertNotIn("solve", report["cases"][0])

    def test_labels_follow_size_ignore_duplicates_and_select_with_only(self):
        self.model("ok", name="big", padding=100)
        self.model("error", name="small")
        self.model("error", name="small-copy")
        self.model("ok", name="ignored", extension=".txt")
        _, report, _ = self.run_tool()
        self.assertEqual([(r["label"], r["outcome"]) for r in report["cases"]],
                         [("case-01", "solve-error"), ("case-02", "completed")])
        code, report, _ = self.run_tool("--only", "case-02")
        self.assertEqual((code, len(report["cases"]), report["modelsDiscovered"]), (0, 1, 2))
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            self.run_tool("--only", "case-09")

    def test_report_keeps_private_text_out_unless_asked(self):
        for mode in ("ok", "error", "import-error"):
            self.model(mode)
        _, report, printed = self.run_tool()
        text = json.dumps(report) + printed
        for secret in ("PRIVATE", "SECRET", self.corpus):
            self.assertNotIn(secret, text)
        _, report, _ = self.run_tool("--show-private")
        text = json.dumps(report)
        for secret in ("PRIVATE-ok", "SECRET-SOLVE-MESSAGE", "SECRET-IMPORT-MESSAGE"):
            self.assertIn(secret, text)

    def test_work_files_are_removed(self):
        before = set(os.listdir(tempfile.gettempdir()))
        self.outcome("ok")
        left = set(os.listdir(tempfile.gettempdir())) - before
        self.assertFalse([name for name in left if name.startswith("plant-solve-") and "test" not in name])

    def test_rejects_bad_arguments(self):
        self.model("ok")
        for extra in (("--solve-timeout", "0"), ("--repeat", "0"), ("--cpus", "0")):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                ps.main(["run", "--cli", self.cli, "--corpus", self.corpus, *extra])
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            ps.main(["run", "--cli", os.path.join(self.dir, "missing"), "--corpus", self.corpus])


if __name__ == "__main__":
    unittest.main()

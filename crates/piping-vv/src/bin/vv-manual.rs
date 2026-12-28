//! Generates the verification and validation manual `docs/VV_MANUAL.md` from the benchmark
//! tests of the workspace.
//!
//! ```sh
//! cargo run --release -p piping-vv --bin vv-manual
//! ```
//!
//! Each benchmark suite (an integration test target) is run with `--include-ignored`, with
//! `PIPING_VV_OUT` set so that its comparison helpers write one JSON record per compared
//! quantity (see the `piping_vv` library). The tests marked `#[ignore]` are the documented
//! disagreements with their references: they are run so that their numbers appear in the
//! manual, and their failure is expected. Any other failing test stops the generation.
//!
//! Options: `--out <path>` (default `docs/VV_MANUAL.md`), `--records <dir>` to keep the JSON
//! records in a given directory (default `target/vv-records`), `--allow-failures` to write
//! the manual even when a benchmark test fails.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

use piping_vv::{read_records, Record, OUT_ENV};

/// Class of evidence a suite provides, after ASME V&V 10-2006 §4.1.1 (hierarchy of referents
/// for code verification) and ASME V&V 20-2009 §1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Class {
    /// Code verification against exact analytical (closed-form) solutions, V&V 10 §4.1.1.1.
    Analytical,
    /// Code verification of the formulas of a standard, evaluated independently in the test.
    CodeFormula,
    /// Worked examples published by the standard itself (ASME B31.3 Appendix S) or by a
    /// textbook: published solutions of the same mathematical model.
    PublishedExample,
    /// Code-to-code comparison with published results of other programs (CAESAR II, EPIPE,
    /// EPANET): numerical benchmark solutions in the sense of V&V 10 §4.1.1.3.
    CodeToCode,
    /// Consistency tests (conservation, equilibrium, symmetry), V&V 10 §4.1.1.4.
    Consistency,
}

impl Class {
    fn title(self) -> &'static str {
        match self {
            Class::Analytical => "Code verification: exact analytical solutions (V&V 10 §4.1.1.1)",
            Class::CodeFormula => {
                "Code verification: formulas and requirements of the design codes"
            }
            Class::PublishedExample => "Code verification: published worked examples",
            Class::CodeToCode => {
                "Code-to-code comparison: results of other programs (V&V 10 §4.1.1.3)"
            }
            Class::Consistency => "Code verification: consistency tests (V&V 10 §4.1.1.4)",
        }
    }

    fn short(self) -> &'static str {
        match self {
            Class::Analytical => "analytical",
            Class::CodeFormula => "code formula",
            Class::PublishedExample => "published example",
            Class::CodeToCode => "code-to-code",
            Class::Consistency => "consistency",
        }
    }
}

struct Suite {
    /// Test target name (file stem under `<package>/tests/`).
    id: &'static str,
    package: &'static str,
    class: Class,
    title: &'static str,
    /// Referent (V&V 10: "data, theory, or information against which simulation results will
    /// be compared").
    referent: &'static str,
}

const SUITES: &[Suite] = &[
    Suite {
        id: "analytical_benchmarks",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Closed-form beam solutions through the piping solver",
        referent: "Closed-form Euler–Bernoulli solutions with axial deformation, small displacements: fixed straight pipe under uniform heating, cantilevers, guided cantilever, L-bend by the force method, fixed–fixed beam under weight, with mesh refinement: the same quantity appears once per mesh density.",
    },
    Suite {
        id: "rack_condensation",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Three attachment points on a linear rack",
        referent: "One-way transfer of operating loads to a cantilever. Compare the condensed stiffness to the full analytical flexibility including cross terms. See docs/STRUCTURAL_COUPLING.md.",
    },
    Suite {
        id: "pressure_elbow",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Pressure-sensitive elbow with an axial restraint",
        referent: "Unit-load integrals on a quarter circle and eight chords. The displacement component excludes separate pressure-cycle effects. See docs/CORE_3_VALIDATION.md for assumptions and tolerances.",
    },
    Suite {
        id: "friction_rests",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Friction on a straight heated line",
        referent: "Exact solution of a bar that grows over Coulomb friction supports: the compression steps by μN at each sliding rest up to EA·α·ΔT, where the line locks. The normal loads are those of a continuous beam, from the three-moment equation.",
    },
    Suite {
        id: "multi_condition",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Displacement stress range between operating conditions",
        referent: "Straight line held between two anchors: S_E = E_a·|ε_i − ε_j| exactly (ASME B31.3 §319.2.3(b) range between two operating states).",
    },
    Suite {
        id: "pipeline_codes",
        package: "piping-stress",
        class: Class::Analytical,
        title: "ASME B31.4-2012 / B31.8-2014 pipeline checks",
        referent: "Closed-form values on a straight anchored line: hoop P·D/(2t), B31.8 §841.1.1(a) design pressure, restrained thermal stress E·α·ΔT, fixed–fixed end moment w·L²/12, and the clause formulas of B31.4 §402–403 and B31.8 §833.",
    },
    Suite {
        id: "vessel_nozzles",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Vessel nozzle shell model",
        referent: "Kirchhoff plate theory for an annular plate clamped at the outer edge with a rigid central boss (axial stiffness and surface bending stress at the boss, solved in closed form in the test); unpierced thin cylinder under internal pressure, hoop P·D/(2t) on the mean diameter, axial half of it.",
    },
    Suite {
        id: "b313_allowables",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "ASME B31.3-2022 allowables",
        referent: "ASME B31.3-2022 §302.3.5 eqs. (1a)–(1c) (cycle factor f, f_m, 138 MPa limit on S_c and S_h), §302.3.6(a) occasional limit, Table A-1M minimum temperatures.",
    },
    Suite {
        id: "external_pressure",
        package: "piping-stress",
        class: Class::PublishedExample,
        title: "External pressure, UG-28(c)",
        referent: "ASME PTB-4-2013 Example E4.4.1 (VIII-1 solution): cylinder under external pressure by UG-28(c) with Section II Part D Figure G and chart CS-2; values read off the charts by the example.",
    },
    Suite {
        id: "response_spectrum",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Response spectrum member forces",
        referent: "Euler–Bernoulli clamped–free beam, first mode in closed form: base shear m·S_a·(∫φ)²/∫φ² and base moment m·S_a·∫φ·∫φx/∫φ² (integrals by Simpson's rule on the exact mode shape); consistency of the static modal solve with Γ·S_a/ω²·φ and of S_occ with M/Z.",
    },
    Suite {
        id: "sustained_support_conditions",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "S_L over all support conditions",
        referent: "ASME B31.3-2022 §302.3.5(d) definition of S_L (maximum over all support conditions) and Appendix S, Example 2, Table S302.6.2 support scenarios; installed-state solve as independent reference.",
    },
    Suite {
        id: "flanged_bends",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "B31J flanged-bend factor c",
        referent: "ASME B31J-2017 Table 1-1 item 1.1 and Note (2), Figure 1-5: c = h^(1/6) (one end) and h^(1/3) (both ends) on k, i_i and i_o, evaluated independently of the compiler.",
    },
    Suite {
        id: "miter_bends",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "Miter bends: B31J factors and B31.3 pressure design",
        referent: "ASME B31J-2017 Table 1-1 items 1.2 and 1.3 with Notes (4) and (5), and ASME B31.3-2022 §304.2.3 eqs. (4a), (4b), (4c) and (5), evaluated by hand in the test.",
    },
    Suite {
        id: "occasional_displacements",
        package: "piping-stress",
        class: Class::Consistency,
        title: "Nodal displacements of the occasional cases",
        referent: "Symmetry of the load: a 1 g lateral acceleration on a straight run between anchors is its weight turned by 90°, so the midspan sways by exactly its sag under weight.",
    },
    Suite {
        id: "modal_span_mesh",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Natural frequencies of a span drawn as one pipe",
        referent: "Bending frequencies of a uniform Euler–Bernoulli beam, f = (βL)²/(2πL²)·√(EI/m), cantilever and fixed–fixed, for the same 12 m pipe drawn as one and as three pipes.",
    },
    Suite {
        id: "snubbers",
        package: "piping-stress",
        class: Class::Analytical,
        title: "Snubbers in the occasional and modal solves",
        referent: "Closed-form beam solutions: a fixed-fixed beam propped at midspan is two fixed-fixed halves under a uniform load (end moment w·L²/48, prop w·L/2), and its first mode is the free beam's antisymmetric one, two fixed-pinned halves (β·L/2 = 3.9266 against β·L = 4.7300).",
    },
    Suite {
        id: "eq16_screen",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "Empirical flexibility screen, eq. (16)",
        referent: "ASME B31.3-2022 §319.4.1(c) and eq. (16), D·y/(L − U)² ≤ 208 000·S_A/E_a with S_A by eq. (1a), evaluated by hand in the test on L-shaped lines.",
    },
    Suite {
        id: "occasional_elevated_temperature",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "Occasional allowable in Elevated Temperature Fluid Service",
        referent: "ASME B31.3-2022 §302.3.6(a)(2)(-a), (-b): the lower of SRF·0.9·S_y(T) (SRF 1.0 austenitic, 0.8 others) and 4·S_h, at or above T_cr of Table 302.3.5 General Note (b) from BPVC II-D (2015) Table 1A Notes T1–T9; evaluated by hand in the test.",
    },
    Suite {
        id: "cirsoc",
        package: "piping-stress",
        class: Class::CodeFormula,
        title: "CIRSOC 103-2018 seismic and CIRSOC 102-2025 wind loads",
        referent: "INPRES-CIRSOC 103-2018 Parte I (Tables, Chapter 10 item 13 ductile piping a_p = 2.5, R_p = 6.0, spectrum branches) and CIRSOC 102-2025 (velocity pressure, Annex I drag), evaluated by hand in the test; ASCE 7 regression.",
    },
    Suite {
        id: "api610_nozzle_loads",
        package: "piping-stress",
        class: Class::Consistency,
        title: "API 610 nozzle loads",
        referent: "Equilibrium: the nozzle loads are the loads the piping imposes (pump weight excluded), compared with the anchor reaction of the same cantilever without the pump; API 610 Table 5 looked up at each nozzle's own DN.",
    },
    Suite {
        id: "appendix_s",
        package: "piping-stress",
        class: Class::PublishedExample,
        title: "ASME B31.3 Appendix S worked examples",
        referent: "ASME B31.3-2022 Appendix S, Examples 1–3 (published reactions, moments and stresses), plus closed-form flexibility checks (guided cantilever, force-method L-bend, fixed–fixed beam).",
    },
    Suite {
        id: "flange_design",
        package: "piping-stress",
        class: Class::PublishedExample,
        title: "Flange design (ASME VIII-1 Appendix 2) and bolted joint assembly (ASME PCC-1)",
        referent: "ASME PTB-4-2013 worked examples E4.16.1 (integral weld-neck flange) and E4.16.2 (loose slip-on flange with hub): gasket and bolt loads, required bolt area, flange stresses and rigidity index in operation and seating; ASME PCC-1-2010 Appendix O example O-4.3 (NPS 3 Class 300): assembly bolt stress and its gasket, flange-rotation and maximum-gasket limits, torque per bolt (published to whole ksi, hence the looser band).",
    },
    Suite {
        id: "caesar_tutorial_a",
        package: "piping-stress",
        class: Class::CodeToCode,
        title: "CAESAR II Applications Guide 15.1, Tutorial A (TUTOR-A)",
        referent: "CAESAR II output listings of Tutorial A (Hexagon, Applications Guide 15.1): hanger table, CASE 3 (OPE) and CASE 4 (SUS) displacements, restraint summary, CASE 4 (SUS) stresses, CASE 5 (EXP) stress summary. The model is rebuilt from the published input; the module documentation of the test lists every modelling difference.",
    },
    Suite {
        id: "nrc_benchmarks",
        package: "piping-stress",
        class: Class::CodeToCode,
        title: "US NRC piping benchmark problems (BNL-NUREG-21241-R2)",
        referent: "Brookhaven National Laboratory, BNL-NUREG-21241-R2 (1977, public domain): published results of EPIPE / SPANDLE / PIPDYN and analytical solutions for Problem 1 (Hovgaard bend, NRG1), Problem 4 (Spence's pipe work, NRG4) and Problem 2 (natural frequencies, NRG2); CAESAR II V&V manual values quoted as comparison only.",
    },
    Suite {
        id: "calculix_references",
        package: "piping-stress",
        class: Class::CodeToCode,
        title: "CalculiX 2.24 models and derived mixed-support references",
        referent: "CalculiX CrunchiX 2.24 with 3D solid elements, run by `tests/data/calculix/generate.py` on two mesh densities. A four-leg DN 100 line in space on spring hangers and on one-way rests (weight, uniform heating, anchor movement, lift-off) and its natural frequencies. Direct mixed-support rows use 40 linear static runs from mixed.py on two meshes with enumerated seat states. Separate derived rows use superposition of these stored linear fields with the N7 reaction treated as an applied force. They reuse the original runs. 90° elbows with tangents, whose flexibility factor is compared with the two ASME B31J-2017 gives for them (1.65/h and Note (3) 1.3/h), also under pressure (Note (4)): the solid model lies between both. Unreinforced branches on a header, whose flexibility factors are compared with Sketch 2.3.",
    },
    Suite {
        id: "epanet_reference",
        package: "piping-hydraulics",
        class: Class::CodeToCode,
        title: "Steady-state hydraulics against OWA EPANET 2.2",
        referent: "OWA EPANET 2.2 (tag v2.2, commit 4d8d82dd) run on the same networks; the saved INP files are checked against the IR on every run and the reference tables carry their provenance header.",
    },
    Suite {
        id: "multiphase_reference",
        package: "piping-hydraulics",
        class: Class::PublishedExample,
        title: "Two-phase flow (Beggs & Brill, homogeneous)",
        referent: "Brill & Mukherjee, Multiphase Flow in Wells, Example 4.7 (vertical pressure gradient), single-phase limits against Darcy–Weisbach, flow-map boundaries and mass conservation along a path.",
    },
    Suite {
        id: "epanet_benchmarks",
        package: "piping-hydraulics",
        class: Class::Consistency,
        title: "Classic water-network problems: conservation and closed forms",
        referent: "Alperovits & Shamir (1977) / Todini–Pilati (1988) two-loop network, three-reservoir junction and parallel identical pumps: mass balance, Kirchhoff loop residuals, Colebrook–White residual, symmetry and pump-curve/NPSH closed forms to machine precision.",
    },
];

/// Tests that are tools, not benchmarks.
const SKIPPED_TESTS: &[&str] = &["regenerate_epanet_references"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Ok,
    Failed,
    NotRun,
}

struct TestInfo {
    name: String,
    doc: String,
    ignore_reason: Option<String>,
    outcome: Outcome,
}

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let root = root.canonicalize().unwrap_or(root);
    let mut out_path = root.join("docs/VV_MANUAL.md");
    let mut records_dir = root.join("target/vv-records");
    let mut allow_failures = false;
    while let Some(a) = args.next() {
        match a.as_str() {
            "--out" => out_path = PathBuf::from(args.next().expect("--out <path>")),
            "--records" => records_dir = PathBuf::from(args.next().expect("--records <dir>")),
            "--allow-failures" => allow_failures = true,
            other => {
                eprintln!("unknown argument {other}");
                return ExitCode::FAILURE;
            }
        }
    }

    let records_dir = match prepare_records(&records_dir) {
        Ok(dir) => dir,
        Err(e) => {
            eprintln!("cannot prepare {}: {e}", records_dir.display());
            return ExitCode::FAILURE;
        }
    };

    let mut suites: Vec<(&Suite, Vec<TestInfo>)> = Vec::new();
    let mut failures = Vec::new();
    for suite in SUITES {
        eprintln!("running {} ({})", suite.id, suite.package);
        let source = root.join(format!("crates/{}/tests/{}.rs", suite.package, suite.id));
        let mut tests = match std::fs::read_to_string(&source) {
            Ok(text) => parse_tests(&text),
            Err(e) => {
                eprintln!("cannot read {}: {e}", source.display());
                return ExitCode::FAILURE;
            }
        };
        let outcomes = match run_suite(&root, suite, &records_dir) {
            Ok(o) => o,
            Err(e) => {
                eprintln!("{}: {e}", suite.id);
                return ExitCode::FAILURE;
            }
        };
        for t in &mut tests {
            t.outcome = outcomes.get(&t.name).copied().unwrap_or(Outcome::NotRun);
            if t.ignore_reason.is_none() && t.outcome != Outcome::Ok {
                failures.push(format!("{}::{} ({:?})", suite.id, t.name, t.outcome));
            }
        }
        suites.push((suite, tests));
    }
    if !failures.is_empty() {
        eprintln!("benchmark tests that did not pass: {failures:?}");
        if !allow_failures {
            eprintln!("the manual is not written (use --allow-failures to write it anyway)");
            return ExitCode::FAILURE;
        }
    }

    let records = match read_records(&records_dir) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("cannot read records: {e}");
            return ExitCode::FAILURE;
        }
    };
    for (suite, _) in &suites {
        if !records.iter().any(|r| r.suite == suite.id) {
            eprintln!("no comparison records for {}. Refusing to write an incomplete manual.", suite.id);
            return ExitCode::FAILURE;
        }
    }
    let known_issues =
        std::fs::read_to_string(root.join("docs/KNOWN_ISSUES.md")).unwrap_or_default();
    let manual = render(&root, &suites, &records, &known_issues, &failures);
    if let Err(e) = std::fs::write(&out_path, manual) {
        eprintln!("cannot write {}: {e}", out_path.display());
        return ExitCode::FAILURE;
    }
    eprintln!(
        "wrote {} ({} records from {} suites)",
        out_path.display(),
        records.len(),
        suites.len()
    );
    ExitCode::SUCCESS
}

/// Cargo runs tests from each package directory. Resolve a caller-relative path once
/// before passing it to child processes. Only clear files created by benchmark suites.
fn prepare_records(path: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(path)?;
    let dir = path.canonicalize()?;
    let mut stale = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let file = entry.path();
        if file.extension().is_none_or(|x| x != "jsonl") {
            continue;
        }
        let generated = file
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.rsplit_once('-'))
            .is_some_and(|(suite, pid)| {
                pid.parse::<u32>().is_ok() && SUITES.iter().any(|s| s.id == suite)
            });
        if !generated || !entry.file_type()?.is_file() {
            return Err(std::io::Error::other(format!(
                "use a dedicated records directory, found {}",
                file.display()
            )));
        }
        stale.push(file);
    }
    for file in stale {
        std::fs::remove_file(file)?;
    }
    Ok(dir)
}

/// Runs one test target with every test included and returns the outcome of each test.
fn run_suite(
    root: &Path,
    suite: &Suite,
    records: &Path,
) -> Result<BTreeMap<String, Outcome>, String> {
    let mut cmd = Command::new(std::env::var("CARGO").unwrap_or_else(|_| "cargo".into()));
    cmd.current_dir(root)
        .args([
            "test",
            "--release",
            "-p",
            suite.package,
            "--test",
            suite.id,
            "--",
            "--include-ignored",
        ])
        .env(OUT_ENV, records);
    for skip in SKIPPED_TESTS {
        cmd.args(["--skip", skip]);
    }
    let out = cmd.output().map_err(|e| format!("cannot run cargo: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut outcomes = BTreeMap::new();
    for line in stdout.lines() {
        let Some(rest) = line.strip_prefix("test ") else {
            continue;
        };
        let Some((name, status)) = rest.split_once(" ... ") else {
            continue;
        };
        let outcome = match status.trim() {
            "ok" => Outcome::Ok,
            "FAILED" => Outcome::Failed,
            _ => continue,
        };
        outcomes.insert(name.trim().to_string(), outcome);
    }
    if outcomes.is_empty() {
        return Err(format!(
            "no test results (did it build?)\n{}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(outcomes)
}

/// The `#[test]` functions of a test file with their doc comments and `#[ignore]` reasons.
fn parse_tests(src: &str) -> Vec<TestInfo> {
    let mut out = Vec::new();
    let mut doc: Vec<String> = Vec::new();
    let mut is_test = false;
    let mut ignore: Option<String> = None;
    for line in src.lines() {
        let t = line.trim();
        if let Some(d) = t.strip_prefix("///") {
            doc.push(d.trim().to_string());
        } else if t == "#[test]" {
            is_test = true;
        } else if t.starts_with("#[ignore") {
            ignore = Some(
                t.split_once('"')
                    .and_then(|(_, r)| r.rsplit_once('"'))
                    .map(|(r, _)| r.replace("\\\"", "\""))
                    .unwrap_or_else(|| "ignored".into()),
            );
        } else if t.starts_with("#[") {
        } else if let Some(rest) = t.strip_prefix("fn ").or_else(|| t.strip_prefix("pub fn ")) {
            if is_test {
                let name = rest
                    .split(['(', '<'])
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !SKIPPED_TESTS.contains(&name.as_str()) {
                    out.push(TestInfo {
                        name,
                        doc: doc.join(" "),
                        ignore_reason: ignore.take(),
                        outcome: Outcome::NotRun,
                    });
                }
            }
            doc.clear();
            is_test = false;
            ignore = None;
        } else {
            doc.clear();
            is_test = false;
            ignore = None;
        }
    }
    out
}

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn rustc_version() -> String {
    Command::new(std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into()))
        .arg("-V")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "unknown".into())
}

/// The pinned `dedaliano-engine` revision from the workspace manifest.
fn engine_rev(root: &Path) -> String {
    std::fs::read_to_string(root.join("Cargo.toml"))
        .ok()
        .and_then(|toml| {
            let line = toml
                .lines()
                .find(|l| l.trim_start().starts_with("dedaliano-engine"))?;
            let git = line
                .split("git = \"")
                .nth(1)?
                .split('"')
                .next()?
                .to_string();
            let rev = line
                .split("rev = \"")
                .nth(1)?
                .split('"')
                .next()?
                .to_string();
            Some(format!("{git} @ {rev}"))
        })
        .unwrap_or_else(|| "unknown".into())
}

/// Today's date (UTC) as YYYY-MM-DD, from the Unix time (civil-from-days algorithm).
fn today() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Six significant digits in plain notation where readable, scientific otherwise.
fn num(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    if !v.is_finite() {
        return format!("{v}");
    }
    let a = v.abs();
    if (1e-3..1e7).contains(&a) {
        let decimals = (5 - a.log10().floor() as i32).max(0) as usize;
        format!("{v:.decimals$}")
    } else {
        format!("{v:.5e}")
    }
}

fn rel(r: Option<f64>) -> String {
    match r {
        None => "—".into(),
        Some(0.0) => "0".into(),
        Some(r) if r >= 1e-4 => format!("{:.3}%", r * 100.0),
        Some(r) => format!("{r:.1e}"),
    }
}

fn md_escape(s: &str) -> String {
    s.replace('|', "\\|")
}

fn render(
    root: &Path,
    suites: &[(&Suite, Vec<TestInfo>)],
    records: &[Record],
    known_issues: &str,
    failures: &[String],
) -> String {
    let mut by_test: BTreeMap<(&str, &str), Vec<&Record>> = BTreeMap::new();
    for r in records {
        by_test
            .entry((r.suite.as_str(), r.test.as_str()))
            .or_default()
            .push(r);
    }
    let sha = git(root, &["rev-parse", "HEAD"]).unwrap_or_else(|| "unknown".into());
    let dirty = git(root, &["status", "--porcelain", "--untracked-files=no"])
        .map(|s| !s.is_empty())
        .unwrap_or(true);

    let mut o = String::new();
    let w = &mut o;
    let _ = writeln!(
        w,
        "# Verification and Validation Manual — stabileo-piping v2\n"
    );
    let _ = writeln!(
        w,
        "> Generated by `cargo run --release -p piping-vv --bin vv-manual` from the benchmark tests of this repository. Do not edit by hand: change the tests or the generator and regenerate.\n"
    );

    // 1. Purpose and scope.
    let _ = writeln!(w, "## 1. Purpose and scope\n");
    let _ = writeln!(
        w,
        "This manual collects the evidence, produced by the repository's own automated tests, that the stabileo-piping v2 engine solves its mathematical models correctly and agrees with published references. It covers the piping flexibility and stress analysis to ASME B31.3 (with ASME B31J stress intensification and flexibility factors), the ASME B31.4 / B31.8 pipeline checks, the CIRSOC seismic and wind occasional loads, and the steady-state and two-phase hydraulics.\n"
    );
    let _ = writeln!(
        w,
        "**This is not a certification.** ASME does not certify, approve or endorse software, and neither ASME V&V 10 nor ASME V&V 20 is a certification scheme: they are guides to plan and report verification and validation. Agreement with a benchmark shows agreement on that benchmark only. The user remains responsible for the model, its inputs and the engineering judgement that the code of construction requires; the known limitations in section 7 bound where the results apply.\n"
    );

    // 2. Tool identification.
    let _ = writeln!(w, "## 2. Identification of the software\n");
    let _ = writeln!(w, "| Item | Value |\n|---|---|");
    let _ = writeln!(
        w,
        "| Software | stabileo-piping v2 (workspace version {}) |",
        env!("CARGO_PKG_VERSION")
    );
    let _ = writeln!(
        w,
        "| Source revision | `{sha}`{} |",
        if dirty {
            " with uncommitted changes"
        } else {
            ""
        }
    );
    let _ = writeln!(w, "| Structural engine | `{}` |", engine_rev(root));
    let _ = writeln!(w, "| Compiler | `{}` |", rustc_version());
    let _ = writeln!(w, "| Build profile | release |");
    let _ = writeln!(w, "| Generated on | {} |", today());
    let _ = writeln!(w);
    let _ = writeln!(
        w,
        "The source revision is the commit the tests were run on. A commit that only updates this file is therefore one commit later than the revision above.\n"
    );

    // 3. Method.
    let _ = writeln!(w, "## 3. Method\n");
    let _ = writeln!(
        w,
        "The terminology and the structure follow ASME V&V 10-2006 (*Guide for Verification and Validation in Computational Solid Mechanics*) and ASME V&V 20-2009 (*Standard for Verification and Validation in Computational Fluid Dynamics and Heat Transfer*).\n"
    );
    let _ = writeln!(
        w,
        "- **Verification** is \"the process of determining that a computational model accurately represents the underlying mathematical model and its solution\" (V&V 10, Mandatory Appendix I, Glossary). It has two parts: **code verification** (are the algorithms implemented correctly, V&V 10 §4.1) and **calculation (solution) verification** (how accurate is a particular calculation, V&V 10 §4.2, V&V 20 §2-4).\n- **Validation** is \"the process of determining the degree to which a model is an accurate representation of the real world from the perspective of the intended uses of the model\" (V&V 10, Mandatory Appendix I, Glossary). It requires validation experiments: physical measurements of the system.\n- The **referent** is the \"data, theory, or information against which simulation results will be compared\" (V&V 10, Mandatory Appendix I, Glossary).\n"
    );
    let _ = writeln!(
        w,
        "Each compared quantity is reported with the notation of V&V 20 §1-5: the computed value **S**, the reference value **D** and the comparison error **E = S − D**, with its relative value |E|/|D| and the acceptance tolerance stated in the test. In a code verification against an exact solution E is the numerical error; against another program's results E also contains that program's modelling differences, which the test documentation lists.\n"
    );
    let _ = writeln!(w, "### 3.1 Classes of evidence\n");
    let _ = writeln!(
        w,
        "V&V 10 §4.1.1 ranks the referents for code verification from the highest confidence: exact analytical solutions (including manufactured solutions), semianalytic solutions, then highly accurate numerical solutions. The suites below are grouped accordingly:\n"
    );
    for class in [
        Class::Analytical,
        Class::CodeFormula,
        Class::PublishedExample,
        Class::CodeToCode,
        Class::Consistency,
    ] {
        let detail = match class {
            Class::Analytical => "closed-form solutions of the same mathematical model (beam theory, restrained thermal expansion); the highest-confidence referent of V&V 10 §4.1.1.",
            Class::CodeFormula => "the equations and requirements of the design codes (ASME B31.3, B31J, CIRSOC) evaluated independently inside the test and compared with what the engine reports.",
            Class::PublishedExample => "worked examples published with the standard (ASME B31.3 Appendix S) or in a reference textbook. They are solutions of the same model, but published with limited printed precision and their own modelling simplifications.",
            Class::CodeToCode => "published results of other programs (CAESAR II, EPIPE/SPANDLE/PIPDYN) and our own models solved with another program (EPANET, CalculiX). V&V 10 §4.1.1.3 cautions that no published numerical solution can be considered a benchmark until the code that produced it has been thoroughly verified and documented, and that credibility grows when independent programs agree. These comparisons are therefore evidence of agreement with industry practice, not proof of correctness of either program.",
            Class::Consistency => "conservation of mass and energy, equilibrium and symmetry (V&V 10 §4.1.1.4): their failure would reveal an error, their success is necessary but not sufficient.",
        };
        let _ = writeln!(w, "- **{}** — {detail}", class.title());
    }
    let _ = writeln!(w);
    let _ = writeln!(w, "### 3.2 What this manual does not contain\n");
    let _ = writeln!(
        w,
        "- **No validation against experimental data.** None of the referents below is a measurement of a physical piping system, so in the sense of V&V 10 and V&V 20 the engine has been verified and compared with other codes, not validated. The NRC benchmarks were themselves code-to-code exercises.\n- **No formal order-of-accuracy study.** The analytical suite runs several mesh densities and checks the converged values, but does not compute observed orders of accuracy (V&V 10 §4.1.1, V&V 20 §2-3).\n- **No uncertainty quantification.** Input uncertainties (material data, support stiffness, as-built geometry) are not propagated; V&V 20's validation uncertainty u_val is not estimated.\n- **Calculation verification of a user's model** is the user's task. The engine reports, per analysis, an interval certificate of the linear solve (floating-point error bound on displacements and on the governing stress ratio); it does not bound discretisation or modelling error.\n"
    );
    let _ = writeln!(w, "### 3.3 Acceptance criteria and procedure\n");
    let _ = writeln!(
        w,
        "Every benchmark is an automated test (`cargo test --workspace --release`). Each compared quantity has an explicit tolerance in the test, with its justification in the test's documentation (printed precision of the reference, known modelling differences). A test passes when every quantity it checks is inside its tolerance; the tests are run on every change.\n\nTests marked `#[ignore]` are **known disagreements**: the comparison is kept, the reason is written in the test, and the manual runs them anyway so that their numbers appear below. They are not counted as passes.\n"
    );

    // 4. Summary.
    let _ = writeln!(w, "## 4. Summary\n");
    let _ = writeln!(
        w,
        "| Suite | Class | Tests passed | Known disagreements | Quantities compared | Inside tolerance |\n|---|---|---:|---:|---:|---:|"
    );
    let (mut t_pass, mut t_known, mut t_total, mut q_total, mut q_in) = (0, 0, 0, 0, 0);
    for (suite, tests) in suites {
        let passed = tests
            .iter()
            .filter(|t| t.ignore_reason.is_none() && t.outcome == Outcome::Ok)
            .count();
        let known = tests.iter().filter(|t| t.ignore_reason.is_some()).count();
        let recs: Vec<&Record> = records.iter().filter(|r| r.suite == suite.id).collect();
        let inside = recs.iter().filter(|r| r.pass).count();
        t_pass += passed;
        t_known += known;
        t_total += tests.len();
        q_total += recs.len();
        q_in += inside;
        let _ = writeln!(
            w,
            "| [{}](#{}) | {} | {passed} / {} | {known} | {} | {inside} |",
            suite.id,
            suite.id.replace('_', "-"),
            suite.class.short(),
            tests.len() - known,
            recs.len(),
        );
    }
    let _ = writeln!(
        w,
        "| **Total** | | **{t_pass} / {}** | **{t_known}** | **{q_total}** | **{q_in}** |\n",
        t_total - t_known
    );
    if failures.is_empty() {
        let _ = writeln!(
            w,
            "All {} benchmark tests that are not marked as known disagreements pass. Quantities outside tolerance belong to the known disagreements (section 6).\n",
            t_total - t_known
        );
    } else {
        let _ = writeln!(
            w,
            "**Benchmark tests that did not pass:** {}\n",
            failures.join(", ")
        );
    }
    let _ = writeln!(
        w,
        "Suites whose tests compare through assertions without the recording helpers appear with their tests but no quantity table; their pass/fail status is still that of the test.\n"
    );

    // 5. Benchmarks.
    let _ = writeln!(w, "## 5. Benchmarks\n");
    let mut n = 0;
    for class in [
        Class::Analytical,
        Class::CodeFormula,
        Class::PublishedExample,
        Class::CodeToCode,
        Class::Consistency,
    ] {
        let members: Vec<_> = suites.iter().filter(|(s, _)| s.class == class).collect();
        if members.is_empty() {
            continue;
        }
        let _ = writeln!(w, "### {}\n", class.title());
        for (suite, tests) in members {
            n += 1;
            let _ = writeln!(w, "<a id=\"{}\"></a>\n", suite.id.replace('_', "-"));
            let _ = writeln!(w, "#### 5.{n} {} (`{}`)\n", suite.title, suite.id);
            let _ = writeln!(
                w,
                "- **Source:** `crates/{}/tests/{}.rs`",
                suite.package, suite.id
            );
            let _ = writeln!(w, "- **Referent:** {}", suite.referent);
            let _ = writeln!(
                w,
                "- **Reproduce:** `cargo test --release -p {} --test {} -- --nocapture`\n",
                suite.package, suite.id
            );
            let _ = writeln!(w, "| Test | What it checks | Result |\n|---|---|---|");
            for t in tests {
                let result = match (&t.ignore_reason, t.outcome) {
                    (None, Outcome::Ok) => "pass".to_string(),
                    (None, Outcome::Failed) => "**FAIL**".to_string(),
                    (None, Outcome::NotRun) => "not run".to_string(),
                    (Some(_), _) => "known disagreement".to_string(),
                };
                let doc = if t.doc.is_empty() {
                    "—".to_string()
                } else {
                    md_escape(&t.doc)
                };
                let _ = writeln!(w, "| `{}` | {} | {} |", t.name, doc, result);
            }
            let _ = writeln!(w);
            for t in tests {
                let Some(recs) = by_test.get(&(suite.id, t.name.as_str())) else {
                    continue;
                };
                let inside = recs.iter().filter(|r| r.pass).count();
                let _ = writeln!(
                    w,
                    "<details><summary><code>{}</code>: {} quantities, {} inside tolerance{}</summary>\n",
                    t.name,
                    recs.len(),
                    inside,
                    if t.ignore_reason.is_some() { " (known disagreement)" } else { "" }
                );
                let _ = writeln!(
                    w,
                    "| Quantity | Reference D | Computed S | E = S − D | \\|E\\|/\\|D\\| | Tolerance | In |\n|---|---:|---:|---:|---:|---|---|"
                );
                for r in recs {
                    let _ = writeln!(
                        w,
                        "| {} | {} | {} | {} | {} | {} | {} |",
                        md_escape(&r.quantity),
                        num(r.reference),
                        num(r.computed),
                        num(r.error),
                        rel(r.rel_error),
                        md_escape(&r.tolerance),
                        if r.pass { "yes" } else { "**no**" }
                    );
                }
                let _ = writeln!(w, "\n</details>\n");
            }
        }
    }

    // 6. Known disagreements.
    let _ = writeln!(w, "## 6. Known disagreements\n");
    let _ = writeln!(
        w,
        "Benchmarks kept in the suite but marked `#[ignore]`, with the reason recorded in the test. Each one is either a difference of edition or convention with the referent (stated in the reason) or an open item of section 7.\n"
    );
    let _ = writeln!(w, "| Suite | Test | Reason |\n|---|---|---|");
    for (suite, tests) in suites {
        for t in tests {
            if let Some(reason) = &t.ignore_reason {
                let _ = writeln!(
                    w,
                    "| `{}` | `{}` | {} |",
                    suite.id,
                    t.name,
                    md_escape(reason)
                );
            }
        }
    }
    let _ = writeln!(w);

    // 7. Known limitations.
    let _ = writeln!(w, "## 7. Known limitations\n");
    let _ = writeln!(
        w,
        "Reproduced from `docs/KNOWN_ISSUES.md` at the source revision above. Results are valid only within the checks and assumptions listed there.\n"
    );
    for line in known_issues.lines() {
        if line.starts_with('#') {
            let _ = writeln!(w, "##{line}");
        } else {
            let _ = writeln!(w, "{line}");
        }
    }
    let _ = writeln!(w);

    // 8. Reproduction.
    let _ = writeln!(w, "## 8. Reproducing this manual\n");
    let _ = writeln!(
        w,
        "```sh\ngit checkout {sha}\ncargo test --workspace --release            # every test, benchmarks included\ncargo run --release -p piping-vv --bin vv-manual   # reruns the benchmarks and rewrites this file\n```\n\nThe JSON records behind the tables are written to `target/vv-records/` (one JSON object per line: suite, test, quantity, reference, computed, error, rel_error, tolerance, pass). Setting `PIPING_VV_OUT=<dir>` on any `cargo test` run writes the same records without regenerating the manual."
    );
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tests_docs_and_ignore_reasons() {
        let src = r#"
/// Checks a thing.
/// Over two lines.
#[test]
fn first() {}

// not a doc
#[test]
#[ignore = "disagrees with X: 1.0 vs 2.0"]
fn second() {}

/// A helper, not a test.
fn helper() {}

#[test]
fn regenerate_epanet_references() {}
"#;
        let t = parse_tests(src);
        assert_eq!(t.len(), 2);
        assert_eq!(t[0].name, "first");
        assert_eq!(t[0].doc, "Checks a thing. Over two lines.");
        assert!(t[0].ignore_reason.is_none());
        assert_eq!(t[1].name, "second");
        assert_eq!(t[1].doc, "");
        assert_eq!(
            t[1].ignore_reason.as_deref(),
            Some("disagrees with X: 1.0 vs 2.0")
        );
    }

    #[test]
    fn relative_records_are_shared_by_all_packages_and_preserve_other_files() {
        let dir = PathBuf::from(format!("target/vv-path-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let keep = dir.join("notes.txt");
        let stale = dir.join("pressure_elbow-123.jsonl");
        let unrelated = dir.join("other.jsonl");
        std::fs::write(&keep, "keep").unwrap();
        std::fs::write(&stale, "").unwrap();
        std::fs::write(&unrelated, "").unwrap();
        assert!(prepare_records(&dir).is_err());
        assert!(stale.exists() && unrelated.exists());
        std::fs::remove_file(unrelated).unwrap();
        assert_eq!(prepare_records(&dir).unwrap(), dir.canonicalize().unwrap());
        assert!(!stale.exists());
        assert_eq!(std::fs::read_to_string(&keep).unwrap(), "keep");
        std::fs::remove_file(keep).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn numbers_are_readable() {
        assert_eq!(num(0.0), "0");
        assert_eq!(num(15865.1), "15865.1");
        assert_eq!(num(0.0779), "0.0779000");
        assert_eq!(num(1.5e-9), "1.50000e-9");
        assert_eq!(rel(Some(0.0213)), "2.130%");
        assert_eq!(rel(None), "—");
    }
}

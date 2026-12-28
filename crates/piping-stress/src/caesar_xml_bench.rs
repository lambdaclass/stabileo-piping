//! Comparison against CAESAR II results from its XML exports (local data only).
//!
//! `CAESAR_XML_DIR=/path cargo test -p piping-stress --release caesar_xml -- --ignored --nocapture`
//!
//! Every directory under `CAESAR_XML_DIR` holding one CAESAR II XML input export and one
//! output export of the same job is a model (`CAESAR_XML_MATCH` filters by directory name,
//! `CAESAR_XML_VERBOSE` prints every compared item). The input is imported with
//! [`piping_interop::caesar_xml`]; the load cases are rebuilt from the output's case labels:
//!
//! * A primary case with a temperature, a force or a displacement set (`W+T1+P1+H`,
//!   `W+P1+H+F1`) becomes one operating condition with exactly those terms; its `ope` state is
//!   compared with the case. Cases with the same terms share a condition.
//! * Alt-SUS compares stress only with vertical support status held from the immediately
//!   preceding numbered OPE. It cannot supply structural actions or enter differences.
//! * A primary case with weight and pressure only (`W+P1+H`) is the installed sustained state
//!   (`sus`) of a condition with the same pressure; a `SUS` case of that form is compared with
//!   that condition's S_L and S_h.
//! * A primary case without `H` in a model with spring hangers is a condition of its own whose
//!   operating state carries no hanger preset (`StressCase::without_hanger_preset`).
//! * OPE minus SUS subtracts signed installed actions for the named cases on compatible
//!   meshes at equal pressure. OPE minus OPE uses the operating range.
//! * Other terms (`WW`, `HP`, wind, uniform loads) are not modeled and the case is skipped.
//!
//! CAESAR II designs the spring hangers it is asked to design; the hangers of its hanger table
//! (rate and theoretical installed load) are installed in the model before solving, so hanger
//! sizing is not part of the comparison.
//!
//! Stresses are compared per run between two nodes that both models have (CAESAR II's bend
//! points and our split nodes are interior to a run): the largest value over the run.
//! Operating reactions are compared before our ASME B31.3 §319.5.1 `Em/Ea` scaling, since
//! CAESAR II's operating case reports the plain solve; a sustained case's SIF is compared as
//! the sustained index CAESAR II prints there. Where a CAESAR II bend has no station at its
//! near tangent, its stress there is rebuilt by statics from its element end forces.
//!
//! `CAESAR_XML_TEE_ENDS` compares EXP tee factors by leg, endpoint and plane. This
//! keeps a neighbouring bend or tee from masking a local factor in the run maximum.
//!
//! The Code choices CAESAR II made are read from the output and set in `StressOptions`: S_A by
//! eq. (1a) (`CAESAR_XML_SA_EQ1B` switches to eq. (1b)), and under B31.3-2022 the 90° bend k from
//! 1.3/h and the bend SIF as its sustained index.
//!
//! `CAESAR_XML_BILINEAR` runs the static two-slope diagnostic on models with bilinear stops.
//! Conditioning errors fail the run. For sensitivity only, `CAESAR_XML_NO_TEE_FITTINGS`
//! requests plain junctions and `CAESAR_XML_BRANCHES` sets explicit branch types by node.
//! `CAESAR_XML_INFER_REDUCERS` takes elements that match an ASME B16.9 Table 11 reducer as
//! reducers (the XML export has no reducer records; off by default, as in the importer).

mod actions;
mod coverage;
mod end_stresses;
mod guide_gaps;
mod station_match;
mod stations;
use station_match::StationMap;
mod reducer_ends;
mod replay_basis;
mod trial;
use trial::Trial;

macro_rules! trace {
    ($($arg:tt)*) => {{
        #[cfg(test)]
        println!($($arg)*);
        #[cfg(not(test))]
        let _ = format_args!($($arg)*);
    }}
}
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
#[cfg(test)]
use std::fs;
#[cfg(test)]
use std::path::{Path, PathBuf};

use piping_interop::caesar_xml::{
    review_pair_with_loads, CaesarCase, CaesarOutput, CaesarXmlOptions, Coverage, ReviewLoads,
};
#[cfg(test)]
use piping_interop::cii::import_cii_raw;
use piping_interop::cii::{CiiElement, CiiRaw, BEND_STATION_RAD};
use piping_ir::{OperatingCondition, PipingNetwork, StressCase};

use crate::{BendPoint, EdgeStressResult, NodalDisplacement, StressOptions, StressResult};

#[cfg(test)]
mod tee_ends;
#[cfg(test)]
use piping_interop::caesar_xml::{parse_caesar_input_xml_with, parse_caesar_output_xml};

const N_PER_LBF: f64 = 4.448_222;

/// Cycles that give the stress range factor f = 1.0 by ASME B31.3-2022 eq. (1c),
/// 20·N^-0.333 (N = 20^(1/0.333) ≈ 8070). None of the inputs enters CYC_RED_FACTOR, and the
/// S_A that CAESAR II prints for BM1 and BM3 (eq. (1a) with Sc = Sh = 137.9 MPa: 206.84 MPa)
/// is f = 1.0.
const CAESAR_DEFAULT_CYCLES: u64 = 8_070;

#[cfg(test)]
fn sniff(path: &Path) -> Option<&'static str> {
    let bytes = fs::read(path).ok()?;
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).into_owned();
    if !head.contains("<CAESARII") {
        None
    } else if head.contains("XML_TYPE=\"Input\"") {
        Some("input")
    } else if head.contains("XML_TYPE=\"Output\"") {
        Some("output")
    } else {
        None
    }
}

#[cfg(test)]
struct ModelFiles {
    name: String,
    input: PathBuf,
    output: PathBuf,
}

#[cfg(test)]
fn find_models(root: &Path, dir: &Path, models: &mut Vec<ModelFiles>) -> std::io::Result<()> {
    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
    entries.sort_by_key(|e| e.path());
    for entry in entries {
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            find_models(root, &path, models)?;
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("xml"))
        {
            match sniff(&path) {
                Some("input") => inputs.push(path),
                Some("output") => outputs.push(path),
                _ => {}
            }
        }
    }
    let name = dir
        .strip_prefix(root)
        .ok()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(dir)
        .display()
        .to_string();
    if let ([input], [output]) = (inputs.as_slice(), outputs.as_slice()) {
        models.push(ModelFiles {
            name,
            input: input.clone(),
            output: output.clone(),
        });
        return Ok(());
    }
    // Several jobs in one folder: pair `<job>_INPUT.XML` with `<job>_OUTPUT.XML`.
    for input in &inputs {
        let Some(job) = job_stem(input, "input") else {
            continue;
        };
        if let Some(output) = outputs
            .iter()
            .find(|o| job_stem(o, "output").as_deref() == Some(job.as_str()))
        {
            models.push(ModelFiles {
                name: format!("{name}/{job}"),
                input: input.clone(),
                output: output.clone(),
            });
        }
    }
    Ok(())
}

/// The file name without its extension and a trailing `_input`/`_output` tag (any case).
#[cfg(test)]
fn job_stem(path: &Path, tag: &str) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    let cut = stem.len().checked_sub(tag.len() + 1)?;
    let (job, suffix) = stem.split_at(cut);
    (suffix.starts_with(['_', '-', ' ']) && suffix[1..].eq_ignore_ascii_case(tag))
        .then(|| job.trim().to_string())
}

// ---------------------------------------------------------------------------
// Load cases
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Terms {
    temperature: Option<usize>,
    pressure: Option<usize>,
    forces: Vec<usize>,
    displacements: Vec<usize>,
    hanger: bool,
    weight: bool,
    other: Vec<String>,
}

fn parse_terms(definition: &str) -> Terms {
    let mut t = Terms {
        temperature: None,
        pressure: None,
        forces: Vec::new(),
        displacements: Vec::new(),
        hanger: false,
        weight: false,
        other: Vec::new(),
    };
    for term in definition.split('+').map(str::trim) {
        let slot = |prefix: &str| {
            term.strip_prefix(prefix)
                .filter(|n| n.len() == 1)
                .and_then(|n| n.parse::<usize>().ok())
                .filter(|n| (1..=9).contains(n))
        };
        if term == "W" {
            t.weight = true;
        } else if term == "H" {
            t.hanger = true;
        } else if let (Some(n), None) = (slot("T"), t.temperature) {
            t.temperature = Some(n);
        } else if let (Some(n), None) = (slot("P"), t.pressure) {
            t.pressure = Some(n);
        } else if let Some(n) = slot("F") {
            t.forces.push(n);
        } else if let Some(n) = slot("D") {
            t.displacements.push(n);
        } else {
            t.other.push(term.to_string());
        }
    }
    t
}

/// `L5=L3-L4` -> (3, 4).
fn parse_difference(case: &CaesarCase) -> Option<(u32, u32)> {
    let (target, rhs) = case.definition.split_once('=')?;
    let (a, b) = rhs.split_once('-')?;
    let num = |s: &str| {
        let digits = s.trim().strip_prefix('L')?;
        digits
            .bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| digits.parse::<u32>().ok())
            .flatten()
    };
    if num(target)? != case.number? {
        return None;
    }
    Some((num(a)?, num(b)?))
}

/// What a CAESAR II case corresponds to in our results.
#[derive(Debug, Clone, PartialEq)]
enum Source {
    /// `ope` of the condition.
    Ope(String),
    /// Installed sustained state of the condition.
    Sus(String),
    /// Difference of two sources.
    Diff(Box<Source>, Box<Source>),
}

impl Source {
    fn depth(&self) -> usize {
        match self {
            Self::Diff(a, b) => 1 + a.depth().max(b.depth()),
            _ => 0,
        }
    }
}

struct CasePlan {
    /// Original XML rest -> imported support, never a displacement alias.
    short_rests: BTreeMap<usize, usize>,
    /// SUS as printed for an explicitly heated primary case, never the installed envelope.
    primary_sustained: BTreeSet<u32>,
    /// CAESAR case number -> source.
    sources: BTreeMap<u32, Source>,
    alternate: BTreeMap<u32, String>,
    /// CAESAR case number -> reason it is not compared.
    skipped: BTreeMap<u32, String>,
    load_gaps: BTreeMap<u32, Vec<String>>,
    friction_basis: BTreeMap<u32, String>,
    conditions: Vec<OperatingCondition>,
    cases: BTreeMap<String, StressCase>,
    notes: Vec<String>,
}

impl CasePlan {
    fn has_stress_source(&self, case: &CaesarCase, number: u32) -> bool {
        self.alternate.contains_key(&number)
            || self.sources.get(&number).is_some_and(|src| {
                end_stresses::quantity(case, src, self.primary_sustained.contains(&number)).is_some()
            })
    }

    // Keep every label for the skipped-case report. Only the tables we replay
    // can establish common nodes, split runs or supply a coverage baseline.
    // Alt-SUS has a held stress solution but no movement or action solution.
    fn retain_comparable_tables(&self, cases: &mut [CaesarCase]) -> BTreeSet<u32> {
        let mut withheld = BTreeSet::new();
        for case in cases {
            let active = case.number.filter(|n| !self.skipped.contains_key(n));
            if let Some(n) = active.filter(|n| self.sources.contains_key(n)) {
                // A movement source need not define a stress state. Preserve its
                // other quantities and diagnostics without using its stress
                // stations or edition to interpret a different case.
                if !case.stresses.is_empty() && !self.has_stress_source(case, n) {
                    withheld.insert(n);
                    case.stresses.clear();
                    case.stress_codes.clear();
                }
                continue;
            }
            case.displacements.clear();
            case.restraints.clear();
            // Retain Alt-SUS forces only to reconstruct its own unprinted
            // near-tangent stress. They cannot define action stations.
            if !active.is_some_and(|n| self.alternate.contains_key(&n)) {
                case.forces.clear();
                case.stresses.clear();
                case.stress_codes.clear();
            }
        }
        withheld
    }
}

fn is_alternate(case: &CaesarCase) -> bool {
    case.kind.eq_ignore_ascii_case("Alt-SUS")
}

// The export can group reports by quantity. Follow case numbers, never file order
// or the first condition with the same pressure. Exclude other sustained loads
// until their membership in the solver's sustained vector is established.
fn alternate_owner(
    number: u32,
    case: &CaesarCase,
    out: &CaesarOutput,
    plan: &CasePlan,
    has_hangers: bool,
) -> Result<String, String> {
    let previous = number.checked_sub(1).ok_or("missing previous OPE")?;
    let ope = out
        .cases
        .iter()
        .find(|c| c.number == Some(previous) && c.kind == "OPE")
        .ok_or_else(|| format!("Alt-SUS needs OPE at L{previous}"))?;
    let Some(Source::Ope(id)) = plan.sources.get(&previous) else {
        return Err(format!("Alt-SUS needs a solved primary OPE at L{previous}"));
    };
    let a = parse_terms(&case.definition);
    let o = parse_terms(&ope.definition);
    if !a.weight
        || a.temperature.is_some()
        || !a.displacements.is_empty()
        || !a.forces.is_empty()
        || !a.other.is_empty()
        || !o.forces.is_empty()
        || !o.weight
        || !o.other.is_empty()
        || a.pressure != o.pressure
        || a.hanger != o.hanger
        || (has_hangers && !a.hanger)
        || [case, ope].iter().any(|c| {
            ["W", "H"]
                .iter()
                .any(|key| c.definition.split('+').filter(|t| t.trim() == *key).count() > 1)
        })
    {
        return Err(format!("Alt-SUS load terms, pressure or hanger preset differ from supported L{previous} sustained loads"));
    }
    Ok(id.clone())
}

// OPE indices in the neutral model are shared by T, P, D and F. An OPE2
// created for a force alone provides no evidence of a second pressure.
fn unavailable(terms: &Terms, loads: &ReviewLoads) -> Vec<String> {
    let mut missing = Vec::new();
    let mut check = |family: char, n: usize, slots: &[Coverage; 9]| match slots[n - 1] {
        Coverage::Available => (),
        Coverage::Absent => missing.push(format!("{family}{n} absent")),
        Coverage::Incomplete => missing.push(format!("{family}{n} incomplete or not fully mapped")),
    };
    if let Some(n) = terms.temperature {
        check('T', n, &loads.temperatures);
    }
    if let Some(n) = terms.pressure {
        check('P', n, &loads.pressures);
    }
    for &n in &terms.forces {
        check('F', n, &loads.forces);
    }
    for &n in &terms.displacements {
        check('D', n, &loads.movements);
    }
    missing
}

fn repeated_terms(case: &CaesarCase) -> bool {
    let mut seen = BTreeSet::new();
    case.definition
        .split('+')
        .any(|term| !seen.insert(term.trim()))
}

// These choices precede geometry import. Only weight cases with optional
// pressure and hanger preset are independent of the final F/D mapping.
fn inference_terms(case: &CaesarCase, loads: &ReviewLoads) -> Option<Terms> {
    case.number?;
    let t = parse_terms(&case.definition);
    (matches!(case.kind.as_str(), "SUS" | "OPE")
        && t.weight
        && t.temperature.is_none()
        && t.forces.is_empty()
        && t.displacements.is_empty()
        && t.other.is_empty()
        && !repeated_terms(case)
        && unavailable(&t, loads).is_empty())
    .then_some(t)
}

fn plan_cases(
    net: &PipingNetwork,
    out: &CaesarOutput,
    loads: &ReviewLoads,
    vertical: Option<usize>,
    force_zero_friction: bool,
    withheld: &BTreeMap<u32, String>,
) -> CasePlan {
    let install = net.install_temperature_c;
    let mut plan = CasePlan {
        short_rests: loads
            .short_rest_sources
            .iter()
            .map(|(&to, &from)| (from, to))
            .collect(),
        primary_sustained: BTreeSet::new(),
        sources: BTreeMap::new(),
        alternate: BTreeMap::new(),
        skipped: BTreeMap::new(),
        load_gaps: BTreeMap::new(),
        friction_basis: BTreeMap::new(),
        conditions: Vec::new(),
        cases: BTreeMap::new(),
        notes: Vec::new(),
    };
    let imported = &net.stress_data.cases;
    let has_hangers = net
        .nodes
        .iter()
        .any(|n| matches!(n.support, piping_ir::SupportKind::Spring { .. }));
    // The same support can be absent from every printed case, so comparing
    // output row counts alone cannot establish coverage.
    let rough_rests: Vec<_> = net
        .nodes
        .iter()
        .filter(
            |n| matches!(n.support, piping_ir::SupportKind::Rest { friction } if friction > 0.0),
        )
        .map(|n| loads.rest_source(n.id))
        .collect();
    type TermsKey = (
        Option<usize>,
        Option<usize>,
        Vec<usize>,
        Vec<usize>,
        bool,
        bool,
    );
    let mut by_terms: BTreeMap<TermsKey, String> = BTreeMap::new();
    // Resolve operating owners first, even if their reports come later.
    // If none survive, a sustained case can still supply its own pressure.
    let installed = |t: &Terms| {
        (!has_hangers || t.hanger)
            && t.temperature.is_none()
            && t.forces.is_empty()
            && t.displacements.is_empty()
    };
    let mut ordered = out
        .cases
        .iter()
        .map(|c| (c, parse_terms(&c.definition)))
        .collect::<Vec<_>>();
    ordered.sort_by_key(|(_, t)| installed(t));
    let mut owners = BTreeMap::<(Option<usize>, bool), String>::new();
    for (case, terms) in ordered {
        let Some(number) = case.number else { continue };
        if is_alternate(case) || parse_difference(case).is_some() {
            continue;
        }
        if let Some(reason) = withheld.get(&number) {
            plan.skipped.insert(number, reason.clone());
            continue;
        }
        if case.definition.contains('=') {
            plan.skipped.insert(
                number,
                format!(
                    "Expected L{number}=La-Lb with the declared case number. Check {}",
                    case.definition
                ),
            );
            continue;
        }
        if !terms.other.is_empty() || !terms.weight {
            plan.skipped
                .insert(number, format!("terms not modeled: {}", case.definition));
            continue;
        }
        let missing = unavailable(&terms, loads);
        if !missing.is_empty() {
            plan.skipped.insert(
                number,
                format!("load vector coverage: {}", missing.join(", ")),
            );
            plan.load_gaps.insert(number, missing);
            continue;
        }
        // Summing a repeated force doubles its load. Inserting multiple
        // displacement vectors overwrites the first one, including held axes.
        if terms.displacements.len() > 1 || repeated_terms(case) {
            plan.skipped.insert(
                number,
                format!(
                    "repeated terms or multiple displacement vectors: {}",
                    case.definition
                ),
            );
            continue;
        }
        // Cases with the same terms can differ in CAESAR II's per-case friction multiplier;
        // one solved without friction is a condition of its own (see `frictionless_case`).
        // Keep the original case keys for matching OPE and SUS even in a
        // sensitivity. An explicit zero override is applied later by Trial.
        let evidence = if let Some(r) = case
            .restraints
            .iter()
            .find(|r| loads.short_rest_sources.contains_key(&r.node))
        {
            Err(format!("unexpected reaction on merged node N{}", r.node))
        } else if let Some(r) = case.restraints.iter().find(|r| {
            plan.short_rests.contains_key(&r.node) && r.moment_nm != [0.; 3]
        }) {
            Err(format!("unexpected moment at merged rest N{}", r.node))
        } else {
            frictionless_case(case, &rough_rests, vertical)
        };
        let frictionless = matches!(evidence, Ok((true, _)));
        let note = match evidence {
            Err(reason) => {
                let fallback = if force_zero_friction {
                    "Zero friction is an explicit sensitivity."
                } else {
                    "Keeping input friction."
                };
                Some(format!("cannot infer zero friction from the output · {reason}. {fallback}"))
            }
            Ok((true, detail)) if !force_zero_friction => Some(format!(
                "assumed multiplier 0 from the reported forces on loaded rests. A case without sliding can show the same pattern. Check the original case settings.{}", detail.map(|s| format!(" {s}")).unwrap_or_default()
            )),
            Ok((_, detail)) => detail,
        };
        if let Some(note) = note {
            plan.notes.push(format!("{}: {note}", case.label));
            plan.friction_basis.insert(number, note);
        }
        // Without `H` CAESAR II solves its spring hangers with their stiffness only, no
        // preset (CAESAR II Applications Guide 15.1, tutorial A: `H` is "the sized hanger
        // preload"; BM3's `W+P1` case prints spring loads of under 0.1 kN against a 6.3 kN
        // preset): its own condition, solved without the preset.
        let without_preset = has_hangers && !terms.hanger;
        let sustained = installed(&terms);
        let pressure_key = (terms.pressure, frictionless);
        if sustained && !owners.is_empty() {
            if let Some(id) = owners.get(&pressure_key) {
                plan.sources.insert(number, Source::Sus(id.clone()));
            } else {
                let reason = if owners.contains_key(&(terms.pressure, !frictionless)) {
                    "operating case at the same pressure has a different friction basis"
                } else {
                    "no condition with the same pressure for its sustained state"
                };
                plan.skipped.insert(number, reason.into());
            }
            continue;
        }
        let key = (
            terms.temperature,
            terms.pressure,
            terms.forces.clone(),
            terms.displacements.clone(),
            without_preset,
            frictionless,
        );
        let id =
            by_terms
                .entry(key)
                .or_insert_with(|| {
                    let id = format!("L{number}");
                    let slot_case = |slot: usize| imported.get(&format!("OPE{slot}"));
                    let mut stress_case = StressCase {
                        without_hanger_preset: without_preset,
                        friction_multiplier: frictionless.then_some(0.0),
                        ..StressCase::default()
                    };
                    let edge_ids: BTreeSet<_> = imported
                        .values()
                        .flat_map(|c| c.edges.keys().copied())
                        .collect();
                    for edge in edge_ids {
                        let t = terms
                            .temperature
                            .and_then(slot_case)
                            .and_then(|c| c.edges.get(&edge));
                        let p = terms
                            .pressure
                            .and_then(slot_case)
                            .and_then(|c| c.edges.get(&edge));
                        stress_case.edges.insert(
                            edge,
                            piping_ir::StressEdgeCase {
                                temperature_c: t.map_or(install, |e| e.temperature_c),
                                pressure_pa: p.map_or(0.0, |e| e.pressure_pa),
                                thermal_strain: t.and_then(|e| e.thermal_strain),
                            },
                        );
                    }
                    for &slot in &terms.forces {
                        for (node, load) in slot_case(slot).into_iter().flat_map(|c| &c.loads) {
                            let sum = stress_case.loads.entry(*node).or_insert([0.0; 6]);
                            for (s, v) in sum.iter_mut().zip(load) {
                                *s += v;
                            }
                        }
                    }
                    // A displacement vector the case leaves out holds its node at zero, as a
                    // restraint (CAESAR II solves a case without `D` that way); the imported model
                    // would otherwise move the node by its first nonzero displacement.
                    for c in imported.values() {
                        for (node, m) in &c.movements {
                            let held = m.map(|v| v.map(|_| 0.0));
                            let entry = stress_case.movements.entry(*node).or_insert([None; 6]);
                            for (e, h) in entry.iter_mut().zip(held) {
                                if e.is_none() {
                                    *e = h;
                                }
                            }
                        }
                    }
                    for &slot in &terms.displacements {
                        for (node, m) in slot_case(slot).into_iter().flat_map(|c| &c.movements) {
                            stress_case.movements.insert(*node, *m);
                        }
                    }
                    // The edge temperature farthest from installation: a cold case is cold.
                    let temperature_c = stress_case.edges.values().map(|e| e.temperature_c).fold(
                        install,
                        |a, t| {
                            if (t - install).abs() > (a - install).abs() {
                                t
                            } else {
                                a
                            }
                        },
                    );
                    let pressure_pa = stress_case
                        .edges
                        .values()
                        .map(|e| e.pressure_pa)
                        .fold(0.0, f64::max);
                    plan.conditions.push(OperatingCondition {
                        id: id.clone(),
                        name: case.label.clone(),
                        temperature_c,
                        pressure_pa,
                        cycles: CAESAR_DEFAULT_CYCLES,
                    });
                    if without_preset {
                        plan.notes.push(format!(
                            "{}: without H, solved with the springs' stiffness only (no preset)",
                            case.label
                        ));
                    }
                    plan.cases.insert(id.clone(), stress_case);
                    id
                })
                .clone();
        if sustained {
            plan.sources.insert(number, Source::Sus(id));
        } else {
            if !without_preset {
                owners.entry(pressure_key).or_insert_with(|| id.clone());
            }
            if end_stresses::heated_primary(net, case) {
                plan.primary_sustained.insert(number);
            }
            plan.sources.insert(number, Source::Ope(id));
        }
    }
    let mut pending = BTreeSet::new();
    let mut ready = Vec::new();
    for case in &out.cases {
        if is_alternate(case) {
            if let Some(number) = case.number {
                match alternate_owner(number, case, out, &plan, has_hangers) {
                    Ok(id) => {
                        plan.alternate.insert(number, id);
                    }
                    Err(reason) => {
                        plan.skipped.insert(number, reason);
                    }
                }
            }
            continue;
        }
        let (Some(number), Some((a, b))) = (case.number, parse_difference(case)) else {
            continue;
        };
        pending.insert(number);
        ready.push((number, a, b));
    }
    // The export may group reports by quantity, so an operand can first appear
    // after a difference that needs it. Wait for each pending operand in turn.
    // A skipped operand also releases its dependants, but supplies no source.
    let mut waiting: BTreeMap<u32, Vec<(u32, u32, u32)>> = BTreeMap::new();
    while let Some((number, a, b)) = ready.pop() {
        if let Some(parent) = [a, b].into_iter().find(|n| pending.contains(n)) {
            waiting.entry(parent).or_default().push((number, a, b));
            continue;
        }
        pending.remove(&number);
        if let Some(children) = waiting.remove(&number) {
            ready.extend(children);
        }
        match (plan.sources.get(&a), plan.sources.get(&b)) {
            (Some(sa), Some(sb)) => {
                if sa.depth().max(sb.depth()) >= 8 {
                    plan.skipped
                        .insert(number, "nested difference exceeds eight levels".into());
                    continue;
                }
                let diff = Source::Diff(Box::new(sa.clone()), Box::new(sb.clone()));
                plan.sources.insert(number, diff);
            }
            _ => {
                plan.skipped
                    .insert(number, format!("L{a} or L{b} not compared"));
            }
        }
    }
    // Every remaining difference waits on another remaining difference.
    for number in pending {
        plan.skipped
            .insert(number, "blocked by a cyclic load-case dependency".into());
    }
    plan
}

/// The XML omits the per-case friction multiplier. Infer zero only from
/// identifiable, single one-way vertical rests with friction. At least one
/// must carry weight, and a filtered report cannot establish absence of
/// horizontal loads at the other rests.
fn frictionless_case(
    case: &CaesarCase,
    rough_rests: &[usize],
    vertical: Option<usize>,
) -> Result<(bool, Option<String>), String> {
    if rough_rests.is_empty() {
        return Ok((false, None));
    }
    let mut rows: BTreeMap<usize, Vec<&piping_interop::caesar_xml::CaesarRestraintLoad>> =
        BTreeMap::new();
    for r in &case.restraints {
        rows.entry(r.node).or_default().push(r);
    }
    // Missing or repeated rows can withhold the gravity axis. Name the
    // affected rest even when we cannot check its direction.
    let Some(vertical) = vertical else {
        for &node in rough_rests {
            match rows.get(&node).map(Vec::len) {
                None => return Err(format!("missing restraint row at N{node}")),
                Some(1) => {}
                Some(_) => return Err(format!("multiple restraint rows at N{node}")),
            }
        }
        return Err("vertical axis unconfirmed".into());
    };
    let label = format!("Rigid +{}", ["X", "Y", "Z"][vertical]);
    let mut loaded = 0;
    let mut matched = 0;
    let mut largest: Option<(f64, usize, f64, f64)> = None;
    let mut horizontal = false;
    for &node in rough_rests {
        let Some(at) = rows.get(&node) else {
            return Err(format!("missing restraint row at N{node}"));
        };
        let [row] = at.as_slice() else {
            return Err(format!("multiple restraint rows at N{node}"));
        };
        if row.restraint_type != label {
            return Err(format!("expected {label} restraint at N{node}"));
        }
        let fv = row.force_n[vertical].abs();
        if fv < 1.0 {
            continue;
        }
        loaded += 1;
        // Displacement is not incremental slip. Keep this observation separate
        // from the component test that assigns replay cases to friction bases.
        if let Some(d) = case.displacements.get(&node) {
            let transverse = |v: [f64; 3]| v[(vertical + 1) % 3].hypot(v[(vertical + 2) % 3]);
            let mm = transverse(d.translation_m) * 1000.;
            let force = transverse(row.force_n);
            if mm.is_finite() && force.is_finite() {
                matched += 1;
                if largest.as_ref().is_none_or(|p| mm > p.0) {
                    largest = Some((mm, node, fv, force));
                }
            }
        }
        let fh = (0..3)
            .filter(|&i| i != vertical)
            .map(|i| row.force_n[i].abs())
            .fold(0.0, f64::max);
        horizontal |= fh > 1e-6 * fv;
    }
    let detail = largest.map(|(mm, node, fv, force)| format!(
        "Reference horizontal motion at loaded rough rests ({matched}/{loaded} matched) · largest at N{node}, {mm:.4} mm, |V| {:.5} kN, |H| {:.5} kN, H/V {:.5}. Motion alone does not establish slip.",
        fv/1000., force/1000., force/fv
    ));
    Ok((loaded > 0 && !horizontal, detail))
}

// ---------------------------------------------------------------------------
// Our results seen from CAESAR II
// ---------------------------------------------------------------------------

struct Ours<'a> {
    stations: StationMap,
    expansion: HashMap<(String, String), HashMap<usize, f64>>,
    held: HashMap<String, Result<HashMap<usize, f64>, String>>,
    result: &'a StressResult,
    single: bool,
    y_up: bool,
    nodes: HashSet<usize>,
}

impl Ours<'_> {
    /// Only surviving points named by the source XML may split a printed run.
    fn has_node(&self, node: usize) -> bool {
        self.nodes.contains(&node)
    }

    /// Z-up plant axes -> CAESAR II axes.
    fn axes(&self, v: [f64; 3]) -> [f64; 3] {
        if self.y_up {
            [v[0], v[2], -v[1]]
        } else {
            v
        }
    }

    fn displacements(&self, condition: &str) -> &[crate::NodeDisplacementResult] {
        if self.single {
            &self.result.displacements
        } else {
            self.result
                .condition_displacements
                .iter()
                .find(|c| c.condition_id == condition)
                .map_or(&[], |c| &c.displacements)
        }
    }

    fn reactions(&self, condition: &str) -> &[crate::SupportReactionResult] {
        if self.single {
            &self.result.reactions
        } else {
            self.result
                .condition_reactions
                .iter()
                .find(|c| c.condition_id == condition)
                .map_or(&[], |c| &c.reactions)
        }
    }

    fn edges(&self, condition: &str) -> &[EdgeStressResult] {
        if self.single {
            &self.result.edges
        } else {
            self.result
                .condition_stresses
                .iter()
                .find(|c| c.condition_id == condition)
                .map_or(&[], |c| &c.edges)
        }
    }

    fn displacement(
        &self,
        source: &Source,
        node: usize,
        point: Option<BendPoint>,
    ) -> Option<NodalDisplacement> {
        match source {
            Source::Ope(c) | Source::Sus(c) => {
                let d = self
                    .displacements(c)
                    .iter()
                    .find(|d| d.node_id == node && d.bend_point == point)?;
                Some(if matches!(source, Source::Ope(_)) {
                    d.ope
                } else {
                    d.sus
                })
            }
            Source::Diff(a, b) => Some(
                self.displacement(a, node, point)?
                    .minus(&self.displacement(b, node, point)?),
            ),
        }
    }

    /// Load on the restraints at `node` (the negative of the support force on the pipe), N
    /// and N m in CAESAR II axes.
    fn restraint_load(&self, source: &Source, node: usize) -> Option<([f64; 3], [f64; 3])> {
        match source {
            Source::Ope(c) | Source::Sus(c) => {
                // An internal CNODE restraint can have no support reaction record.
                // A missing record must not be scored as a zero load.
                let r = self.reactions(c).iter().find(|r| r.node_id == node)?;
                let (f, m) = if matches!(source, Source::Ope(_)) {
                    // Our operating reactions scale the range from the sustained state (held
                    // in the operating support state) by `(1 - 2C/3)·Em/Ea` (ASME B31.3
                    // §319.5.1); CAESAR II's operating case is the plain solve, so undo it.
                    let ratio = r.reaction_modulus_ratio;
                    let sf = r.sus_held_force_kn.unwrap_or(r.sus_force_kn);
                    let sm = r.sus_held_moment_knm.unwrap_or(r.sus_moment_knm);
                    let raw = |o: [f64; 3], s: [f64; 3]| -> [f64; 3] {
                        std::array::from_fn(|i| {
                            if ratio > 0.0 {
                                s[i] + (o[i] - s[i]) / ratio
                            } else {
                                o[i]
                            }
                        })
                    };
                    (raw(r.ope_force_kn, sf), raw(r.ope_moment_knm, sm))
                } else {
                    (r.sus_force_kn, r.sus_moment_knm)
                };
                Some((
                    self.axes(f.map(|v| -v * 1000.0)),
                    self.axes(m.map(|v| -v * 1000.0)),
                ))
            }
            Source::Diff(a, b) => {
                let (fa, ma) = self.restraint_load(a, node)?;
                let (fb, mb) = self.restraint_load(b, node)?;
                Some((
                    std::array::from_fn(|i| fa[i] - fb[i]),
                    std::array::from_fn(|i| ma[i] - mb[i]),
                ))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Stat {
    // Label, reference, prediction and signed scalar error or vector distance.
    items: Vec<(String, f64, f64, f64)>,
}

impl Stat {
    fn push(&mut self, label: String, caesar: f64, ours: f64) {
        self.items.push((label, caesar, ours, ours - caesar));
    }

    fn push_vector(&mut self, label: String, caesar: [f64; 3], ours: [f64; 3]) {
        let norm = |v: [f64; 3]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
        let distance = norm(std::array::from_fn(|i| ours[i] - caesar[i]));
        self.items.push((label, norm(caesar), norm(ours), distance));
    }

    fn reference(&self) -> f64 {
        self.items.iter().map(|i| i.1.abs()).fold(0.0, f64::max)
    }

    fn worst(&self) -> Option<&(String, f64, f64, f64)> {
        self.items
            .iter()
            .max_by(|a, b| a.3.abs().total_cmp(&b.3.abs()))
    }

    fn rms(&self) -> f64 {
        let n = self.items.len().max(1) as f64;
        (self.items.iter().map(|i| i.3.powi(2)).sum::<f64>() / n).sqrt()
    }

    /// Largest error relative to the item's own CAESAR value, over items above 10% of the
    /// largest CAESAR value.
    fn max_rel_significant(&self) -> f64 {
        let floor = 0.1 * self.reference();
        self.items
            .iter()
            .filter(|i| i.1.abs() >= floor && i.1 != 0.0)
            .map(|i| (i.3 / i.1).abs())
            .fold(0.0, f64::max)
    }
}

#[test]
fn vector_error_does_not_change_the_reported_prediction() {
    let mut stat = Stat::default();
    stat.push_vector("reversal".into(), [3.0, 4.0, 0.0], [-3.0, -4.0, 0.0]);
    let (_, reference, ours, error) = *stat.worst().unwrap();
    assert_eq!((reference, ours, error), (5.0, 5.0, 10.0));
    assert_eq!(stat.rms(), 10.0);
    assert_eq!(stat.max_rel_significant(), 2.0);
}

fn verbose() -> bool {
    cfg!(test) && std::env::var_os("CAESAR_XML_VERBOSE").is_some()
}

fn print_stat(case: &str, what: &str, unit: &str, scale: f64, stat: &Stat) {
    let Some((label, c, o, err)) = stat.worst() else {
        trace!("  {case:<26} {what:<10} (nothing to compare)");
        return;
    };
    let reference = stat.reference() * scale;
    let max_err = err.abs() * scale;
    let pct = |v: f64| {
        if reference > 0.0 {
            format!("{:>6.2}%", 100.0 * v / reference)
        } else {
            "      -".into()
        }
    };
    trace!(
        "  {case:<26} {what:<10} n={:<4} max|C|={reference:>10.3} {unit:<5} maxerr={max_err:>9.3} ({}) rms={:>9.3} ({}) maxrel>10%={:>6.2}%  worst {label}: C={:.3} ours={:.3}",
        stat.items.len(),
        pct(max_err),
        stat.rms() * scale,
        pct(stat.rms() * scale),
        100.0 * stat.max_rel_significant(),
        c * scale,
        o * scale,
    );
    if verbose() {
        for (label, c, o, err) in &stat.items {
            trace!(
                "      {label:<24} C={:>12.4} ours={:>12.4} err={:>10.4}",
                c * scale,
                o * scale,
                err * scale
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Runs between common nodes
// ---------------------------------------------------------------------------

/// Group `edges` into runs whose ends are in `common` (or are not plain pass-through
/// nodes); the key is the sorted pair of end nodes.
fn runs<T: Copy>(
    edges: &[(usize, usize, T)],
    common: &HashSet<usize>,
) -> BTreeMap<(usize, usize), Vec<T>> {
    let mut adjacency: HashMap<usize, Vec<usize>> = HashMap::new();
    for (k, &(a, b, _)) in edges.iter().enumerate() {
        adjacency.entry(a).or_default().push(k);
        adjacency.entry(b).or_default().push(k);
    }
    let is_end = |n: usize| common.contains(&n) || adjacency[&n].len() != 2;
    let mut used = vec![false; edges.len()];
    let mut out: BTreeMap<(usize, usize), Vec<T>> = BTreeMap::new();
    for start in adjacency.keys().copied().filter(|&n| is_end(n)) {
        for &first in &adjacency[&start] {
            if used[first] {
                continue;
            }
            let mut members = Vec::new();
            let (mut node, mut edge) = (start, first);
            loop {
                used[edge] = true;
                members.push(edges[edge].2);
                let (a, b, _) = edges[edge];
                node = if a == node { b } else { a };
                if is_end(node) {
                    break;
                }
                match adjacency[&node].iter().copied().find(|&k| !used[k]) {
                    Some(next) => edge = next,
                    None => break,
                }
            }
            out.entry((start.min(node), start.max(node)))
                .or_default()
                .extend(members);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// One model
// ---------------------------------------------------------------------------

type BendIndex<'a> = HashMap<usize, Vec<&'a CiiElement>>;

/// A virtual corner needs exactly one continuation, directed away from it.
/// Two bends ending at the same corner do not establish a unique arc.
fn bend_legs(incident: &BendIndex<'_>, e: &CiiElement) -> Option<([f64; 3], [f64; 3])> {
    let [a, b] = incident.get(&e.to)?.as_slice() else {
        return None;
    };
    let next = if std::ptr::eq(*a, e) { *b } else { *a };
    if e.from == e.to || next.from == next.to || (next.to == e.to && next.aux.bend != 0) {
        return None;
    }
    let outgoing = if next.from == e.to {
        next.delta
    } else {
        next.delta.map(|v| -v)
    };
    Some((unit(e.delta)?, unit(outgoing)?))
}

/// CAESAR node -> our displacement point: bend far points carry the corner's number, near
/// and mid points the numbers listed in the bend record.
fn displacement_points(
    raw: &CiiRaw,
    incident: &BendIndex<'_>,
) -> HashMap<usize, (usize, Option<BendPoint>)> {
    let mut map = HashMap::new();
    for e in &raw.elements {
        let Some(bend) = raw.bends.get(e.aux.bend.wrapping_sub(1)) else {
            continue;
        };
        let Some((a, b)) = bend_legs(incident, e) else {
            continue;
        };
        map.insert(e.to, (e.to, Some(BendPoint::Far)));
        let angle = dot(a, b).clamp(-1.0, 1.0).acos().to_degrees();
        for station in &bend.nodes {
            // A paired import rejects a second location for the corner.
            // On shallow bends even the far angle can fall inside the
            // midpoint search band. Keep the original far-end identity.
            if station.node == e.to {
                continue;
            }
            // A virtual bend reports only near, mid and far. Other
            // stations must have their own physical displacement record.
            let at = |a: f64| (station.angle - a).to_radians().abs() < BEND_STATION_RAD;
            let point = if at(0.0) {
                Some(BendPoint::Near)
            } else if station.automatic_midpoint() || at(angle / 2.0) {
                Some(BendPoint::Mid)
            } else {
                None
            };
            if let Some(point) = point {
                map.insert(station.node, (e.to, Some(point)));
            }
        }
    }
    map
}

/// A CAESAR II element whose bend has no station at its near tangent: CAESAR II prints its
/// stresses at the element's from node and at the far point only, so the largest bend stress,
/// at the near tangent, is not in its report. Its geometry, for rebuilding that stress from
/// CAESAR II's own element end forces.
#[derive(Clone, Copy)]
struct NearTangent {
    corner: usize,
    /// From node to near tangent, m.
    tangent_m: f64,
    /// Centerline length from node to far point (tangent plus arc), m.
    length_m: f64,
    /// Unit direction of the incoming tangent (CAESAR II global axes).
    along: [f64; 3],
    /// Unit normal of the bend plane: the in-plane bending axis.
    normal: [f64; 3],
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn unit(a: [f64; 3]) -> Option<[f64; 3]> {
    let n = dot(a, a).sqrt();
    (n > 0.0).then(|| a.map(|v| v / n))
}

// At a tee, several outgoing elements can share a from node. Key each
// reconstruction by both printed endpoints. None means the arc could not be confirmed uniquely.
type UnreportedNear = HashMap<(usize, usize), Option<NearTangent>>;

fn bends_without_near_station(raw: &CiiRaw, incident: &BendIndex<'_>) -> UnreportedNear {
    let metre = 0.0254 / raw.units.map_or(1.0, |u| u[0]);
    let mut out = HashMap::new();
    for e in &raw.elements {
        let Some(bend) = raw.bends.get(e.aux.bend.wrapping_sub(1)) else {
            continue;
        };
        if bend
            .nodes
            .iter()
            .any(|s| s.angle.to_radians().abs() < BEND_STATION_RAD)
        {
            continue;
        }
        let Some((along, out_dir)) = bend_legs(incident, e) else {
            continue;
        };
        let Some(normal) = unit(cross(along, out_dir)) else {
            continue;
        };
        let angle = dot(along, out_dir).clamp(-1.0, 1.0).acos();
        let radius = if bend.radius > 0.0 {
            bend.radius
        } else {
            1.5 * e.od
        } * metre;
        let chord = dot(e.delta, e.delta).sqrt() * metre;
        let tangent_m = chord - radius * (angle / 2.0).tan();
        if tangent_m < 0.0 {
            continue;
        }
        let geometry = NearTangent {
            corner: e.to,
            tangent_m,
            length_m: tangent_m + radius * angle,
            along,
            normal,
        };
        // A printed piece can end at the corner or a named station of this
        // bend. A repeated name on the same arc is only one destination.
        let mut ends: BTreeSet<_> = bend
            .nodes
            .iter()
            .map(|s| s.node)
            .filter(|&n| n > 0)
            .collect();
        ends.insert(e.to);
        for to in ends {
            out.entry((e.from, to))
                .and_modify(|value| *value = None)
                .or_insert(Some(geometry));
        }
    }
    out
}

/// CAESAR II's code stress at the near tangent of a bend it has no station at, by statics
/// from its own element end forces: the internal moment at the tangent point (its distributed
/// load taken uniform over the element), split into in-plane, out-of-plane and torsion about
/// the bend plane, with the bend's printed SIFs. The section modulus and the way CAESAR II
/// combines the components are the ones that reproduce its printed stress at the element's
/// from node. `None` when the from end does not pin them down.
fn caesar_near_tangent_code(
    case: &CaesarCase,
    pair: (usize, usize),
    geometry: &NearTangent,
) -> Option<f64> {
    let mut stresses = case.stresses.iter().filter(|s| (s.from, s.to) == pair);
    let mut forces = case.forces.iter().filter(|f| (f.from, f.to) == pair);
    let (stress, force) = (stresses.next()?, forces.next()?);
    if stresses.next().is_some() || forces.next().is_some() {
        return None;
    }
    let g = geometry;
    let out_plane = cross(g.along, g.normal);
    let (f0, m0) = (force.force_n[0], force.moment_nm[0]);
    let load: [f64; 3] = std::array::from_fn(|k| -(f0[k] + force.force_n[1][k]) / g.length_m);
    let a = g.tangent_m;
    let uf = cross(g.along, f0);
    let uq = cross(g.along, load);
    let at_near: [f64; 3] = std::array::from_fn(|k| -m0[k] + a * uf[k] + a * a / 2.0 * uq[k]);
    let parts = |m: [f64; 3]| (dot(m, g.normal), dot(m, out_plane), dot(m, g.along));
    // From end: section modulus from the printed bending stress.
    let (mi0, mo0, mt0) = parts(m0);
    let bending0 = (stress.sif_in[0] * mi0).hypot(stress.sif_out[0] * mo0);
    if stress.bending_pa[0] <= 0.0 || bending0 <= 0.0 {
        return None;
    }
    let z = bending0 / stress.bending_pa[0];
    let combine = |axial: f64, bending: f64, torsion: f64, with_axial: bool| {
        let normal = if with_axial {
            axial.abs() + bending
        } else {
            bending
        };
        normal.hypot(2.0 * torsion)
    };
    let printed = stress.code_pa[0];
    let torsion0 = mt0.abs() / (2.0 * z);
    let with_axial = (combine(stress.axial_pa[0], stress.bending_pa[0], torsion0, true) - printed)
        .abs()
        < (combine(stress.axial_pa[0], stress.bending_pa[0], torsion0, false) - printed).abs();
    // The axial stress changes along the tangent only with the distributed load, which a
    // range case does not have; keep the printed one.
    let (mi, mo, mt) = parts(at_near);
    let bending = (stress.sif_in[1] * mi).hypot(stress.sif_out[1] * mo) / z;
    Some(combine(
        stress.axial_pa[0],
        bending,
        mt.abs() / (2.0 * z),
        with_axial,
    ))
}

/// Where CAESAR II prints stresses, seen from our model.
struct Stations {
    /// Our edges with an end at a node CAESAR II prints stresses at.
    edges: HashSet<usize>,
    /// CAESAR II elements whose bend has no near-tangent station.
    unreported_near: UnreportedNear,
}

fn install_caesar_hangers(raw: &mut CiiRaw, out: &CaesarOutput, notes: &mut Vec<String>) {
    let units = raw.units.unwrap_or([1.0; 22]);
    for h in &mut raw.hangers {
        let Some(designed) = out.hangers.iter().find(|d| d.node == h.node) else {
            continue;
        };
        if h.rate > 0.0 {
            continue;
        }
        // User units of the input: stiffness factor 13 (per lb/in), force factor 1 (per lbf).
        h.rate = designed.rate_n_m / (N_PER_LBF / 0.0254) * units[13];
        h.cold_load = designed.installed_load_n / N_PER_LBF * units[1];
        h.count = designed.count;
        notes.push(format!(
            "hanger {}: CAESAR II design installed ({:.1} kN/m, installed load {:.3} kN, hot load {:.3} kN)",
            h.node,
            designed.rate_n_m / 1000.0,
            designed.installed_load_n / 1000.0,
            designed.hot_load_n / 1000.0
        ));
    }
}

#[derive(serde::Serialize)]
struct ModelReport {
    #[serde(rename = "replayBasis")]
    replay_basis: replay_basis::ReplayBasis,
    #[serde(rename = "plainSingleJunction", skip_serializing_if = "Option::is_none")]
    plain_single_junction: Option<usize>,
    #[serde(rename = "splitTransitions", skip_serializing_if = "Vec::is_empty")]
    split_transitions: Vec<[usize; 2]>,
    #[serde(rename = "bilateralGuides", skip_serializing_if = "Vec::is_empty")]
    bilateral_guides: Vec<guide_gaps::Guide>,
    #[cfg_attr(feature = "commercial-review", serde(skip))]
    compared: usize,
    nodes: Vec<(usize, [f64; 3])>,
    edges: Vec<(usize, usize)>,
    cases: Vec<CaseReport>,
    notes: Vec<String>,
    bilinear: bool,
    vertical: &'static str,
}

#[derive(serde::Serialize, Default)]
struct CaseReport {
    /// Run endpoints and number of printed ends without any positive reference.
    #[serde(rename = "missingAllowables", skip_serializing_if = "Vec::is_empty")]
    missing_allowables: Vec<(&'static str, usize, usize, usize)>,

    #[serde(rename = "loadGaps", skip_serializing_if = "Vec::is_empty")]
    load_gaps: Vec<String>,
    #[serde(rename = "fittingChecks", skip_serializing_if = "Vec::is_empty")]
    fitting_checks: Vec<(usize, usize, &'static str)>,
    #[serde(rename = "reducerLimits", skip_serializing_if = "Vec::is_empty")]
    reducer_limits: Vec<(usize, usize, crate::tees::ReducerLimit)>,
    #[serde(
        rename = "expansionSectionConflicts",
        skip_serializing_if = "Vec::is_empty"
    )]
    expansion_section_conflicts: Vec<(usize, usize)>,
    #[serde(
        rename = "primarySustained",
        skip_serializing_if = "std::ops::Not::not"
    )]
    primary_sustained: bool,
    /// Printed stress table with no matching state. Retain the original notes.
    #[serde(skip)]
    withheld_stress: bool,
    /// Subset of unstressed ends with a unique direct link to a modeled rigid item.
    #[serde(rename = "unstressedRigidEnds", skip_serializing_if = "Vec::is_empty")]
    unstressed_rigid_ends: Vec<(usize, usize)>,
    #[serde(rename = "endFactors", skip_serializing_if = "Vec::is_empty")]
    end_factors: Vec<end_stresses::FactorReport>,
    #[serde(
        rename = "pendingBranchSifs",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pending_branch_sifs: BTreeMap<usize, piping_ir::BranchType>,
    /// Printed ends without stress or SIF. Missing data must never appear as 0 MPa.
    #[serde(rename = "unstressedEnds", skip_serializing_if = "Vec::is_empty")]
    unstressed_ends: Vec<(usize, usize)>,
    #[serde(rename = "tangentEnds", skip_serializing_if = "BTreeSet::is_empty")]
    tangent_ends: BTreeSet<(usize, usize)>,
    #[serde(rename = "reducerEnds", skip_serializing_if = "Vec::is_empty")]
    reducer_ends: Vec<reducer_ends::End>,
    name: String,
    notes: Vec<String>,
    rows: Vec<Comparison>,
    unmatched: Vec<String>,
}

// For vector quantities the error is the norm of the difference, not the
// difference of the magnitudes. Keep both vectors for component inspection.
#[derive(serde::Serialize)]
struct Comparison {
    /// Positive and total printed ends for a partial run minimum only.
    #[serde(rename = "partialEnds", skip_serializing_if = "Option::is_none")]
    partial_ends: Option<[usize; 2]>,
    quantity: &'static str,
    node: usize,
    to: Option<usize>,
    reference: Vec<f64>,
    calculated: Vec<f64>,
}

impl CaseReport {
    fn vector(
        &mut self,
        quantity: &'static str,
        node: usize,
        a: [f64; 3],
        b: [f64; 3],
        scale: f64,
    ) {
        self.rows.push(Comparison {
            partial_ends: None,
            quantity,
            node,
            to: None,
            reference: a.map(|v| v * scale).to_vec(),
            calculated: b.map(|v| v * scale).to_vec(),
        });
    }
    fn stress(
        &mut self,
        quantity: &'static str,
        ends: (usize, usize),
        a: f64,
        b: f64,
        partial_ends: Option<[usize; 2]>,
    ) {
        self.rows.push(Comparison {
            partial_ends,
            quantity,
            node: ends.0,
            to: Some(ends.1),
            reference: vec![a],
            calculated: vec![b],
        });
    }
}

#[cfg(feature = "commercial-review")]
pub fn compare_caesar_exports(input: &str, output: &str, bilinear: bool) -> Result<String, String> {
    replay(
        input,
        output,
        Trial {
            bilinear,
            ..Default::default()
        },
    )
}

#[cfg(feature = "commercial-review")]
pub fn compare_caesar_trial(input: &str, output: &str, settings: &str) -> Result<String, String> {
    if settings.len() > 1024 * 1024 {
        return Err("Trial settings exceed 1 MiB.".into());
    }
    replay(
        input,
        output,
        serde_json::from_str(settings).map_err(|e| format!("Trial settings: {e}"))?,
    )
}

#[cfg(feature = "commercial-review")]
fn replay(input: &str, output: &str, trial: Trial) -> Result<String, String> {
    if input.len() > 32 * 1024 * 1024 || output.len() > 32 * 1024 * 1024 {
        return Err("Each export must be at most 32 MiB.".into());
    }
    let report = compare_text(input, output, trial.options()?, &trial)?;
    if report.compared == 0 {
        let mut message =
            "No comparable values. Check the job, node IDs and load case definitions.".to_owned();
        for c in report
            .cases
            .iter()
            .filter(|c| !c.load_gaps.is_empty())
            .take(8)
        {
            message.push_str(&format!(" {} · {}", c.name, c.load_gaps.join(", ")));
        }
        return Err(message);
    }
    serde_json::to_string(&report).map_err(|e| e.to_string())
}

#[cfg(test)]
fn run_model(model: &ModelFiles) -> Result<ModelReport, String> {
    let read = |p: &Path| {
        fs::read(p)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .map_err(|e| e.to_string())
    };
    let output_text = read(&model.output)?;

    // `CAESAR_XML_INFER_REDUCERS` takes B16.9 Table 11 matches as reducers (off by default, as
    // in the importer). A unit factor in Model A does not establish a plain pipe. Its printed
    // far-end section is inconsistent with both the inlet and the inferred outlet wall.
    let options = CaesarXmlOptions {
        infer_b169_reducers: std::env::var_os("CAESAR_XML_INFER_REDUCERS").is_some(),
        reducer_elements: std::env::var("CAESAR_XML_REDUCER_ELEMENTS")
            .ok()
            .map(|s| {
                serde_json::from_str(&s).map_err(|e| format!("Invalid reducer node pairs: {e}"))
            })
            .transpose()?
            .unwrap_or_default(),
    };
    compare_text(
        &read(&model.input)?,
        &output_text,
        options,
        &Trial {
            bilinear: std::env::var_os("CAESAR_XML_BILINEAR").is_some(),
            ..Default::default()
        },
    )
}

fn compare_text(
    input: &str,
    output_text: &str,
    options: CaesarXmlOptions,
    trial: &Trial,
) -> Result<ModelReport, String> {
    let (mut raw, mut out, zero_intersections, loads) =
        review_pair_with_loads(input, output_text, options)?;
    let mut notes = Vec::new();
    let fitting_checks = piping_interop::caesar_xml::fitting_checks(&raw);
    let use_bilinear = trial.bilinear;
    trial.ambient(&mut raw, &mut notes)?;
    trial.dimensions(&mut raw, &mut notes)?;
    let geometry = trial.joints(&raw, &out, zero_intersections, &mut notes)?;
    let plain_single_junction = if trial.plain_single_junction {
        geometry.plain.iter().next().copied()
    } else {
        None
    };
    if !out.repeated_cases.is_empty() {
        notes.push(format!(
            "output repeats the reports of {} case(s); first kept",
            out.repeated_cases.len()
        ));
    }
    install_caesar_hangers(&mut raw, &out, &mut notes);
    // The spring stiffness also affects cases that omit the preload term H.
    // Reject an unresolved physical hanger before it becomes a rigid restraint.
    for h in &raw.hangers {
        if h.rate <= 0.0 || !h.rate.is_finite() {
            return Err(format!(
                "Missing or invalid HANGER_REPORT design for hanger at node {}.",
                h.node
            ));
        }
    }
    let hangers: BTreeSet<_> = raw.hangers.iter().map(|h| h.node).collect();
    let designed: BTreeSet<_> = out.hangers.iter().map(|h| h.node).collect();
    if hangers.len() != raw.hangers.len()
        || designed.len() != out.hangers.len()
        || hangers != designed
    {
        return Err(
            "Expected a single HANGER_REPORT design for each unique input hanger node.".into(),
        );
    }
    let corrosion_mm: f64 = raw.elements.iter().map(|e| e.corrosion).fold(0.0, f64::max)
        * (0.0254 / raw.units.map_or(1.0, |u| u[0]));
    // Generated tangent, chord and reducer nodes have ordinary numeric IDs.
    // A coincident number in another revision's output is not an input station.
    // Take the inventory before the trial can split any transition.
    let mut source_nodes = HashSet::new();
    for e in &raw.elements {
        source_nodes.extend([e.from, e.to]);
        if let Some(bend) = raw.bends.get(e.aux.bend.wrapping_sub(1)) {
            source_nodes.extend(bend.nodes.iter().map(|s| s.node));
        }
    }
    let incident = stations::bend_index(&raw.elements, |e| (e.from, e.to, e.aux.bend != 0));
    let points = displacement_points(&raw, &incident);
    let mut unreported_near = bends_without_near_station(&raw, &incident);
    let mut reducer_limits = BTreeMap::new();
    let reducers = if trial.infer_reducers {
        reducer_ends::candidates(
            &raw,
            trial.split_short_transitions,
            &mut reducer_limits,
            &mut notes,
        )
    } else {
        Vec::new()
    };
    let mut stations = StationMap::new(stations::PrintedBends::from_raw(&raw));
    let has_bends = !raw.bends.is_empty();
    let replay_basis::Prepared {
        imported,
        plan,
        gravity,
        vertical,
        y_up,
        pressure_stretch,
        bilateral_guides,
        split_transitions,
    } = replay_basis::prepare(input, raw, &out, &loads, trial, &reducers, &mut notes)?;
    let bends = replay_basis::bend_basis(&out, &plan)?;
    let withheld = plan.retain_comparable_tables(&mut out.cases);
    let mechanical_only = !bends.mechanical_only_codes.is_empty();
    if mechanical_only {
        let codes = bends.mechanical_only_codes.iter().copied().collect::<Vec<_>>().join(", ");
        notes.push(format!("Stress comparison withheld for the entire replay ({codes}). Mechanical quantities use default bend options. Confirm flexibility before interpreting the differences."));
    }
    let mut net = imported.network;
    reducer_ends::verify_splits(&net, &split_transitions)?;
    let ids: HashSet<_> = net
        .nodes
        .iter()
        .map(|n| n.id)
        .filter(|id| source_nodes.contains(id))
        .collect();
    let mut reported = HashSet::new();
    for case in &out.cases {
        reported.extend(case.displacements.keys().copied());
    }
    const NO_COMMON_MOTION: &str =
        "The exports share no displacement nodes. Check the model revision.";
    if !reported.is_empty()
        && reported
            .iter()
            .all(|id| !ids.contains(id) && !points.contains_key(id))
    {
        return Err(NO_COMMON_MOTION.into());
    }
    let mut warning_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for w in &imported.warnings {
        *warning_counts.entry(w.code.as_str()).or_default() += 1;
        if matches!(
            w.code.as_str(),
            "ciiNotRead"
                | "ciiRestraintSkipped"
                | "ciiSkewed"
                | "ciiXmlMaterial"
                | "ciiElementOptions"
        ) || verbose()
        {
            trace!("  import {}: {}", w.code, w.message);
        }
    }
    trace!(
        "  import: {} edges, {} nodes, warnings {warning_counts:?}",
        net.edges.len(),
        net.nodes.len()
    );

    let springs: BTreeSet<_> = net
        .nodes
        .iter()
        .filter(|n| matches!(n.support, piping_ir::SupportKind::Spring { .. }))
        .map(|n| n.id)
        .collect();
    if !hangers.is_subset(&springs) {
        return Err("Hanger design cannot be paired with an imported spring. Check the input and HANGER_REPORT.".into());
    }
    if plan.conditions.is_empty() {
        let reasons = plan
            .skipped
            .iter()
            .take(8)
            .map(|(n, reason)| format!("L{n} {reason}"))
            .collect::<Vec<_>>()
            .join(" · ");
        return Err(format!("No comparable values. Check load cases. {reasons}"));
    }
    net.conditions = plan.conditions.clone();
    net.stress_data.cases = plan.cases.clone();
    notes.extend(plan.notes.iter().cloned());
    let mut opts = StressOptions {
        corrosion_allowance_m: corrosion_mm,
        ..Default::default()
    };
    opts.review_geometry = geometry;
    opts.review_geometry.bilateral_guides = bilateral_guides.iter().map(|g| g.node).collect();
    trial.apply(&mut net, &mut opts, &mut notes)?;
    // CAESAR II's choices where the Code leaves one, read back from its output:
    // * S_A by eq. (1a): BM1 and BM3, the only models with EXP cases, print f(1.25 Sc + 0.25 Sh).
    // * Under B31.3-2022 its bends take k = 1.3/h (B31J Table 1-1 Note (3); the k backed out
    //   of BM2's printed moments and rotations is 4.2 against 1.3/h = 4.16 and 1.65/h = 5.28)
    //   and print the SIF itself as the sustained index (B31J General Note (d)). Under
    //   B31.3-2018 (BM1, BM3) they take 1.65/h and print max(0.75 i, 1).
    opts.allowable_range_equation =
        if cfg!(test) && std::env::var_os("CAESAR_XML_SA_EQ1B").is_some() {
            crate::AllowableRangeEquation::Eq1b
        } else {
            crate::AllowableRangeEquation::Eq1a
        };
    if let Some(ratio) = pressure_stretch.pooled_ratio {
        opts.enable_bourdon = ratio > 0.5;
        if opts.enable_bourdon && has_bends {
            notes.push("Bourdon scope · axial pressure elongation only. Pressure-induced opening of bends is not modeled. Check the source pressure options before attributing motion or reaction differences to support friction.".into());
        }
        notes.push(format!(
            "Bourdon pressure elongation {} inferred from the same reference displacements used for comparison. Pooled pressure stretch ratio {ratio:.3}. Confirm the source setting.",
            if opts.enable_bourdon { "on" } else { "off" }
        ));
        if pressure_stretch.conflicting {
            notes.push("Individual pressure cases suggest different Bourdon settings. Review the pooled choice before interpreting any differences.".into());
        }
    } else {
        notes.push("No usable pressure stretch. Bourdon pressure elongation defaults to off.".into());
    }
    let edition_2022 = bends.edition == Some(2022);
    notes.push(match bends.edition {
        Some(year) => format!("B31.3-{year} bend options applied across the replay, including any undated tables."),
        None if mechanical_only => "Default bend options for mechanical comparison only.".into(),
        None => "No explicit B31.3 edition in the compared stress tables. Using default bend options.".into(),
    });
    opts.bend_k_90deg_note3 = edition_2022;
    opts.bend_sustained_index_is_sif = edition_2022;
    if corrosion_mm > 0.0 {
        notes.push(format!(
            "corrosion allowance: each element's own from the file; elements without one take {:.2} mm, the largest in the file",
            corrosion_mm * 1000.0
        ));
    }
    notes.push(format!(
        "options: S_A {:?}, 90 deg bend k from 1.3/h: {}, bend sustained index = SIF: {}",
        opts.allowable_range_equation, opts.bend_k_90deg_note3, opts.bend_sustained_index_is_sif
    ));
    for note in &notes {
        trace!("  note: {note}");
    }
    trace!(
        "  conditions: {}",
        net.conditions
            .iter()
            .map(|c| format!(
                "{} ({:.1} C, {:.0} kPa)",
                c.id,
                c.temperature_c,
                c.pressure_pa / 1e3
            ))
            .collect::<Vec<_>>()
            .join("; ")
    );
    #[cfg(test)]
    if let Ok(raw) = std::env::var("CAESAR_XML_BRANCHES") {
        if std::env::var_os("CAESAR_XML_NO_TEE_FITTINGS").is_some() {
            return Err("Cannot override branches with fittings disabled".into());
        }
        let overrides: std::collections::BTreeMap<piping_ir::NodeId, piping_ir::BranchType> =
            serde_json::from_str(&raw).map_err(|e| format!("CAESAR_XML_BRANCHES: {e}"))?;
        for (id, kind) in overrides {
            if net
                .edges
                .iter()
                .filter(|e| e.from == id || e.to == id)
                .count()
                != 3
            {
                return Err(format!("Expected a three-leg junction at node {id}"));
            }
            trace!("  note: sensitivity override at node {id}: {kind:?}");
            net.stress_data.branches.insert(id, kind);
        }
    }
    #[cfg(test)]
    if std::env::var_os("CAESAR_XML_NO_TEE_FITTINGS").is_some() {
        opts.enable_tee_fittings = false;
        trace!("  note: B31J tee fittings off (CAESAR_XML_NO_TEE_FITTINGS)");
    }
    #[cfg(test)]
    let start = std::time::Instant::now();
    // Never change the model after a conditioning failure. Plain junctions
    // remain available as an explicitly requested sensitivity study above.
    let bilinear = use_bilinear && !net.stress_data.bilinear_stops.is_empty();
    if use_bilinear && !bilinear {
        notes.push(
            "Bilinear trial requested but there are no bilinear stops. Base model used.".into(),
        );
    }
    if bilinear {
        notes.push(
            "Bilinear stop backbone uses small displacements and no unloading history.".into(),
        );
    }
    let mut actions = actions::Actions::default();
    let mut end_stresses = end_stresses::EndStresses::default();
    let record_stress = !mechanical_only && out.cases.iter().any(|case| {
        matches!(case.kind.as_str(), "SUS" | "EXP") && !case.stresses.is_empty()
    });
    let record = out
        .cases
        .iter()
        .any(|case| !is_alternate(case) && !case.forces.is_empty());
    let mut held = HashMap::new();
    let mut expansion = HashMap::new();
    let result = crate::solve_observed(&net, &opts, bilinear, &mut |sols| {
        stations.resolve(&net, sols);
        for sol in sols {
            if !mechanical_only && plan.alternate.values().any(|id| id == &sol.cond.id) {
                held.insert(
                    sol.cond.id.clone(),
                    crate::check::held_sustained_by_edge(&net, &opts, sol),
                );
            }
            if record {
                actions.collect(&net, sol, &stations);
            }
            if record_stress {
                end_stresses.collect(&net, &opts, sol, &stations);
            }
        }
        if !record_stress {
            return;
        }
        let by_id: HashMap<_, _> = sols.iter().map(|s| (&s.cond.id, s)).collect();
        for case in out
            .cases
            .iter()
            .filter(|c| c.kind == "EXP" && !c.stresses.is_empty())
        {
            let Some(Source::Diff(a, b)) = case.number.and_then(|n| plan.sources.get(&n)) else {
                continue;
            };
            let (Source::Ope(left), Source::Sus(right)) = (&**a, &**b) else {
                continue;
            };
            let (Some(ope), Some(sus)) = (by_id.get(left), by_id.get(right)) else {
                continue;
            };
            let key = (left.clone(), right.clone());
            if let std::collections::hash_map::Entry::Vacant(entry) = expansion.entry(key) {
                if let Some(rows) = crate::check::xml_expansion_by_edge(&net, &opts, ope, sus) {
                    entry.insert(rows);
                }
            }
        }
    })?;
    #[cfg(test)]
    trace!(
        "  solve: converged={} max_ratio={:.3} time={:.2}s",
        result.converged,
        result.max_ratio,
        start.elapsed().as_secs_f64()
    );
    if verbose() {
        for w in &result.warnings {
            trace!("  solver: {w}");
        }
    }
    if !result.converged {
        let why = result
            .warnings
            .iter()
            .find(|w| w.contains("converge") || w.contains("settle"))
            .map(String::as_str)
            .unwrap_or("Review restraint contact and load steps.");
        return Err(format!(
            "Unconverged model excluded from the XML comparison. {why}"
        ));
    }
    let ours = Ours {
        stations,
        expansion,
        held,
        result: &result,
        single: net.conditions.len() == 1,
        y_up,
        nodes: ids,
    };

    // Our pipe runs between nodes CAESAR II also has.
    let common: HashSet<usize> = out
        .cases
        .iter()
        .flat_map(|c| c.stresses.iter().flat_map(|s| [s.from, s.to]))
        .filter(|&n| ours.has_node(n))
        .collect();
    let our_runs = runs(
        &net.edges
            .iter()
            .map(|e| (e.from, e.to, e.id))
            .collect::<Vec<_>>(),
        &common,
    );
    #[cfg(test)]
    if std::env::var_os("CAESAR_XML_TEE_ENDS").is_some() {
        tee_ends::report(&net, &opts, &out, &common, &our_runs)?;
    }
    if !unreported_near.is_empty() {
        // Only extrapolate a printed stress along an arc confirmed by both
        // models. Use the same side and distance checks as the end comparison.
        // A listed station can split the run before its last chord, so look up
        // the original far tangent independently of the printed piece.
        let mut ends: HashMap<usize, Vec<usize>> = HashMap::new();
        for e in &net.edges {
            for node in [e.from, e.to] {
                if ours.stations.is_tangent((e.id, node)) {
                    ends.entry(node).or_default().push(e.id);
                }
            }
        }
        let matched_arc = |from, corner| {
            ends.get(&corner).is_some_and(|ids| {
                ids.iter()
                    .any(|&id| ours.stations.check((id, corner), from, corner).is_ok())
            })
        };
        for (&(from, _), candidate) in &mut unreported_near {
            if candidate.is_some_and(|g| !matched_arc(from, g.corner)) {
                *candidate = None;
            }
        }
    }
    let stations = Stations {
        edges: net
            .edges
            .iter()
            .filter(|e| common.contains(&e.from) || common.contains(&e.to))
            .map(|e| e.id)
            .collect(),
        unreported_near,
    };

    // Reference-arm check only. A small linear residual cannot validate large rotations.
    let peak_rotation = result
        .displacements
        .iter()
        .chain(
            result
                .condition_displacements
                .iter()
                .flat_map(|c| &c.displacements),
        )
        .map(|d| {
            let [x, y, z] = d.ope.rotation_rad;
            x.hypot(y).hypot(z)
        })
        .fold(0.0_f64, f64::max);
    let stretch = 100. * (peak_rotation.hypot(1.) - 1.);
    if stretch > 1. {
        notes.push(format!("Large rotation · Peak linear OPE rotation {:.2}°. A perpendicular rigid arm would appear {:.2}% longer in this approximation. Check finite rotation before using these loads. The 1% display threshold is a diagnostic choice.",peak_rotation.to_degrees(),stretch));
    }
    let mut compared = 0;
    let mut matched_motion = false;
    notes.extend(
        imported
            .warnings
            .iter()
            .map(|w| {
                if w.code == "ciiVertical" && vertical.is_some() {
                    let axis = if y_up { "Y" } else { "Z" };
                    format!("ciiVertical · CAESAR II vertical axis {axis} (inferred from sustained reactions, converted to Z-up)")
                } else {
                    format!("{} · {}", w.code, w.message)
                }
            }),
    );
    notes.extend(result.warnings.iter().cloned());
    let mut cases = vec![];
    for case in &out.cases {
        let mut report = CaseReport {
            name: case.label.clone(),
            ..Default::default()
        };
        let Some(number) = case.number else {
            report.notes.push("Skipped · no numeric case label".into());
            cases.push(report);
            continue;
        };
        if let Some(note) = plan.friction_basis.get(&number) {
            report.notes.push(format!("Friction · {note}"));
        }
        let name = format!("L{number} {} {}", case.kind, case.definition);
        if let Some(reason) = plan.skipped.get(&number) {
            report.load_gaps = plan.load_gaps.get(&number).cloned().unwrap_or_default();
            report.notes.push(format!("Skipped · {reason}"));
            cases.push(report);
            trace!("  {name:<26} skipped: {reason}");
            continue;
        }
        // Some exports include H in the standard labels even for a model
        // with no hangers. Make that empty term explicit in the case report.
        if springs.is_empty() && parse_terms(&case.definition).hanger {
            report.notes.push("H named but no spring hangers in the input or design report. No hanger preset applied.".into());
        }
        if mechanical_only {
            report.notes.push("Stress comparison withheld for this model. See the code labels in Replay settings.".into());
            if plan.alternate.contains_key(&number) {
                cases.push(report);
                continue;
            }
        }
        if let Some(id) = plan.alternate.get(&number) {
            let stresses = ours
                .held
                .get(id)
                .ok_or("Missing Alt-SUS condition")?
                .as_ref()
                .map_err(Clone::clone)?;
            report.notes.push(format!("Alt-SUS from OPE L{} · stress only. Vertical support status held. Friction and lateral gaps settle again. No structural loads or movement. Diagnostic only.", number - 1));
            compared += compare_stresses(
                case,
                &name,
                &Source::Ope(id.clone()),
                &ours,
                &common,
                &our_runs,
                &stations,
                &opts,
                &mut report,
                Some(stresses),
            );
            cases.push(report);
            continue;
        }
        let Some(source) = plan.sources.get(&number) else {
            report.notes.push("Skipped · no corresponding solve".into());
            cases.push(report);
            continue;
        };
        report.withheld_stress = withheld.contains(&number);
        let (count, motion) = compare_motion_and_reactions(
            case,
            &name,
            source,
            &ours,
            &points,
            &plan.short_rests,
            &mut report,
        );
        compared += count;
        matched_motion |= motion;
        // Preserve the source tables for coverage and station matching even
        // when the code labels rule out every stress comparison.
        if !mechanical_only {
            compared += compare_stresses(
                case, &name, source, &ours, &common, &our_runs, &stations, &opts, &mut report, None,
            );
        }
        actions.compare(&net, &ours, &out, case, source, &mut report);
        report.primary_sustained = plan.primary_sustained.contains(&number);
        if mechanical_only {
            cases.push(report);
            continue;
        }
        end_stresses.compare(&net, &ours, &out, case, source, &mut report);
        if matches!(case.kind.as_str(), "SUS" | "EXP") {
            let mut seen = BTreeSet::new();
            for row in &report.rows {
                if row.quantity.starts_with("End ") {
                    if let Some(to) = row.to {
                        seen.insert([row.node, to]);
                    }
                }
            }
            for [node, to] in seen {
                if let Some(&limit) = reducer_limits.get(&[node, to]) {
                    report.reducer_limits.push((node, to, limit));
                }
                if let Some(&reason) = fitting_checks.get(&[node, to]) {
                    report.fitting_checks.push((node, to, reason));
                }
            }
        }
        for f in &report.end_factors {
            if let Some(kind) = net.stress_data.pending_branch_sifs.get(&f.node) {
                report.pending_branch_sifs.insert(f.node, *kind);
            }
        }
        if !report.pending_branch_sifs.is_empty() {
            report.notes.push(format!("Unverified branch factors at {}. The input names a fitting without a modeled branch. End stresses are for review only.",
                report.pending_branch_sifs.keys().map(|id| format!("N{id}")).collect::<Vec<_>>().join(", ")));
        }
        if !report.tangent_ends.is_empty() {
            report.notes.push(format!("{} directed ends use the far tangent of a bend. The side and tangent distance agree. The drawing marks the nominal node.", report.tangent_ends.len()));
        }
        reducer_ends::inspect(&reducers, case, source, &mut report);
        cases.push(report);
    }
    // The preflight knows the XML stations, but a short or ignored bend
    // can still leave the solve without any of the named virtual points.
    if !reported.is_empty() && !matched_motion {
        return Err(NO_COMMON_MOTION.into());
    }
    trial::check_plain_evidence(&opts.review_geometry.plain, &out.cases, &cases)?;
    reducer_ends::flag_sustained_sections(&mut cases);
    coverage::annotate(&out.cases, &mut cases);
    Ok(ModelReport {
        replay_basis: replay_basis::ReplayBasis {
            gravity_convention: replay_basis::GRAVITY_CONVENTION,
            gravity,
            pressure_stretch,
            bourdon_enabled: opts.enable_bourdon,
            bends,
        },
        plain_single_junction,
        split_transitions,
        bilateral_guides,
        compared,
        notes,
        cases,
        bilinear,
        vertical: if y_up { "Y" } else { "Z" },
        nodes: net.nodes.iter().map(|n| (n.id, n.position)).collect(),
        edges: net.edges.iter().map(|e| (e.from, e.to)).collect(),
    })
}

fn compare_motion_and_reactions(
    case: &CaesarCase,
    name: &str,
    source: &Source,
    ours: &Ours,
    points: &HashMap<usize, (usize, Option<BendPoint>)>,
    short_rests: &BTreeMap<usize, usize>,
    report: &mut CaseReport,
) -> (usize, bool) {
    let mut translation = Stat::default();
    let mut rotation = Stat::default();
    let mut unmatched = 0;
    for (&node, d) in &case.displacements {
        // Virtual stations are named in the input but need not be mesh nodes.
        // Physical stations must survive import under their original numbers.
        let found = points
            .get(&node)
            .and_then(|&(id, point)| ours.displacement(source, id, point))
            .or_else(|| {
                if ours.has_node(node) {
                    ours.displacement(source, node, None)
                } else {
                    None
                }
            });
        let Some(o) = found else {
            if verbose() {
                trace!("    {name} node {node}: no displacement at a source point");
            }
            report.unmatched.push(format!("Motion N{node}"));
            unmatched += 1;
            continue;
        };
        let (t, r) = (ours.axes(o.translation_m), ours.axes(o.rotation_rad));
        #[cfg(test)]
        if let Some(path) = std::env::var_os("CAESAR_XML_DUMP") {
            use std::io::Write as _;
            let line = format!(
                "{name}\t{node}\t{}\t{}\t{}\t{}\n",
                d.translation_m.map(|v| format!("{:.4}", v * 1e3)).join(","),
                t.map(|v| format!("{:.4}", v * 1e3)).join(","),
                d.rotation_rad
                    .map(|v| format!("{:.5}", v.to_degrees()))
                    .join(","),
                r.map(|v| format!("{:.5}", v.to_degrees())).join(","),
            );
            if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = f.write_all(line.as_bytes());
            }
        }
        report.vector("Translation", node, d.translation_m, t, 1000.);
        report.vector(
            "Rotation",
            node,
            d.rotation_rad,
            r,
            180. / std::f64::consts::PI,
        );
        translation.push_vector(format!("node {node}"), d.translation_m, t);
        rotation.push_vector(format!("node {node}"), d.rotation_rad, r);
    }

    let mut force = Stat::default();
    let mut moment = Stat::default();
    let mut by_node: BTreeMap<usize, ([f64; 3], [f64; 3], Vec<&str>)> = BTreeMap::new();
    for r in &case.restraints {
        let e = by_node.entry(r.node).or_default();
        for i in 0..3 {
            e.0[i] += r.force_n[i];
            e.1[i] += r.moment_nm[i];
        }
        e.2.push(&r.restraint_type);
    }
    let merged: BTreeSet<_> = short_rests.values().copied().collect();
    let rest_label = if ours.y_up { "Rigid +Y" } else { "Rigid +Z" };
    let mut restraints_unmatched = Vec::new();
    for (&node, (f, m, types)) in &by_node {
        let target = short_rests.get(&node).copied().unwrap_or(node);
        if merged.contains(&node)
            || (target != node
                && (types.len() != 1
                    || by_node.contains_key(&target)
                    || *m != [0.; 3]
                    || types[0] != rest_label))
            || !ours.has_node(target)
        {
            restraints_unmatched.push(node.to_string());
            continue;
        }
        let Some((of, om)) = ours.restraint_load(source, target) else {
            restraints_unmatched.push(format!("{node} (missing reaction)"));
            continue;
        };
        report.vector("Force", node, *f, of, 0.001);
        report.vector("Moment", node, *m, om, 0.001);
        let label = format!("node {node} {}", types.join("+"));
        for i in 0..3 {
            force.push(format!("{label} F{}", ["X", "Y", "Z"][i]), f[i], of[i]);
            moment.push(format!("{label} M{}", ["X", "Y", "Z"][i]), m[i], om[i]);
        }
    }

    print_stat(name, "transl", "mm", 1e3, &translation);
    print_stat(
        name,
        "rotation",
        "deg",
        180.0 / std::f64::consts::PI,
        &rotation,
    );
    print_stat(name, "force", "kN", 1e-3, &force);
    print_stat(name, "moment", "kN m", 1e-3, &moment);
    if unmatched > 0 {
        trace!("  {name:<26} {unmatched} CAESAR nodes without a displacement counterpart");
    }
    report.unmatched.extend(
        restraints_unmatched
            .iter()
            .map(|n| format!("Restraint N{n}")),
    );
    if !restraints_unmatched.is_empty() {
        trace!(
            "  {name:<26} restraints not compared (missing node or reaction): {}",
            restraints_unmatched.join(", ")
        );
    }
    let count = translation.items.len() + force.items.len();
    (count, !translation.items.is_empty())
}

#[allow(clippy::too_many_arguments)]
fn compare_stresses(
    case: &CaesarCase,
    name: &str,
    source: &Source,
    ours: &Ours,
    common: &HashSet<usize>,
    our_runs: &BTreeMap<(usize, usize), Vec<usize>>,
    stations: &Stations,
    opts: &StressOptions,
    report: &mut CaseReport,
    held: Option<&HashMap<usize, f64>>,
) -> usize {
    let sustained = case.kind == "SUS" || held.is_some();
    // Stresses per run.
    let mut code = Stat::default();
    let mut allowable = Stat::default();
    let mut sif = Stat::default();
    let installed_range = match (case.kind.as_str(), source) {
        ("EXP", Source::Diff(a, b)) => match (&**a, &**b) {
            (Source::Ope(left), Source::Sus(right)) => {
                ours.expansion.get(&(left.clone(), right.clone()))
            }
            _ => None,
        },
        _ => None,
    };
    if installed_range.is_some() {
        report.notes.push("Expansion stress uses signed operating minus installed sustained actions for the named cases. The design envelope can also include held support states.".into());
    }
    let stress_view = match (case.kind.as_str(), source) {
        ("SUS", Source::Sus(c)) => Some(c),
        (_, Source::Ope(c)) if held.is_some() => Some(c),
        ("EXP", Source::Diff(a, b)) => match (a.as_ref(), b.as_ref()) {
            (Source::Ope(ca), Source::Sus(_)) if installed_range.is_some() => Some(ca),
            _ => None,
        },
        _ => None,
    };
    let range_view = match (case.kind.as_str(), source) {
        ("EXP", Source::Diff(a, b)) => match (a.as_ref(), b.as_ref()) {
            (Source::Ope(ca), Source::Ope(cb)) => ours
                .result
                .condition_ranges
                .iter()
                .find(|r| {
                    (r.from_condition == *cb && r.to_condition == *ca)
                        || (r.from_condition == *ca && r.to_condition == *cb)
                })
                .map(|r| {
                    if !r.verified {
                        report.notes.push("Unverified operating range".into());
                        trace!("  {name:<26} UNVERIFIED operating range, diagnostic values only");
                    }
                    r.edges
                        .iter()
                        .map(|e| (e.edge_id, (e.se_mpa, e.sa_mpa)))
                        .collect::<HashMap<_, _>>()
                }),
            _ => None,
        },
        _ => None,
    };
    if (report.withheld_stress || !case.stresses.is_empty())
        && stress_view.is_none()
        && range_view.is_none()
    {
        report.notes.push("No corresponding stress comparison for this load combination. Motion and restraint records are compared separately.".into());
    }
    let mut stress_note = None;
    if stress_view.is_some() || range_view.is_some() {
        let caesar_runs = runs(
            &case
                .stresses
                .iter()
                .enumerate()
                .map(|(k, s)| (s.from, s.to, k))
                .collect::<Vec<_>>(),
            common,
        );
        let edge_results: HashMap<usize, (f64, f64, f64)> = match (&stress_view, &range_view) {
            (Some(c), _) => ours
                .edges(c)
                .iter()
                .filter_map(|e| {
                    // Never substitute the larger design envelope for either sustained case.
                    let (s, a) = if let Some(held) = held {
                        (*held.get(&e.edge_id)?, e.sh_mpa)
                    } else if sustained {
                        (e.sl_installed_mpa.unwrap_or(e.sl_mpa), e.sh_mpa)
                    } else {
                        (*installed_range?.get(&e.edge_id)?, e.sa_mpa)
                    };
                    // CAESAR II reports the sustained index of ASME B31.3 §320.2 in a
                    // sustained case, and i itself elsewhere.
                    let i = e.sif_in_plane.max(e.sif_out_plane);
                    let i = if sustained {
                        opts.sustained_index(
                            i,
                            matches!(e.sif_source, crate::SifSource::Bend { .. }),
                        )
                    } else {
                        i
                    };
                    Some((e.edge_id, (s, a, i)))
                })
                .collect(),
            (None, Some(range)) => {
                let sifs: HashMap<usize, f64> = ours
                    .result
                    .edges
                    .iter()
                    .map(|e| (e.edge_id, e.sif_in_plane.max(e.sif_out_plane)))
                    .collect();
                range
                    .iter()
                    .map(|(&id, &(s, a))| (id, (s, a, sifs.get(&id).copied().unwrap_or(1.0))))
                    .collect()
            }
            _ => HashMap::new(),
        };
        let mut unmatched_runs = 0;
        let mut rebuilt_near = Vec::new();
        let mut unbuilt_near = Vec::new();
        for (key, members) in &caesar_runs {
            let Some(our_edges) = our_runs.get(key) else {
                report.unmatched.push(format!("Run {}–{}", key.0, key.1));
                unmatched_runs += 1;
                continue;
            };
            // CAESAR II prints stresses at its nodes; compare the edges that end at one (on
            // a bend modeled with physical stations, the chords next to the stations).
            let at_stations: Vec<_> = our_edges
                .iter()
                .filter(|id| stations.edges.contains(id))
                .filter_map(|id| edge_results.get(id))
                .collect();
            let values: Vec<_> = if at_stations.is_empty() {
                our_edges
                    .iter()
                    .filter_map(|id| edge_results.get(id))
                    .collect()
            } else {
                at_stations
            };
            if values.is_empty() {
                continue; // rigid-only run
            }
            let mut c_code = members
                .iter()
                .flat_map(|&k| case.stresses[k].code_pa)
                .fold(0.0, f64::max);
            // Our edges carry the bend's near-tangent stress; CAESAR II does not print it
            // for a bend without a station there, so rebuild it from its element forces.
            for &k in members {
                let from = case.stresses[k].from;
                let pair = (from, case.stresses[k].to);
                let Some(geometry) = stations.unreported_near.get(&pair) else {
                    continue;
                };
                match geometry
                    .as_ref()
                    .and_then(|g| caesar_near_tangent_code(case, pair, g))
                {
                    Some(near) => {
                        rebuilt_near.push(format!("{}-{}", from, case.stresses[k].to));
                        c_code = c_code.max(near);
                    }
                    None => unbuilt_near.push(format!("{}-{}", from, case.stresses[k].to)),
                }
            }
            let mut positive = 0;
            let mut c_allow = f64::INFINITY;
            for a in members.iter().flat_map(|&k| case.stresses[k].allowable_pa) {
                if a > 0.0 {
                    positive += 1;
                    c_allow = c_allow.min(a);
                }
            }
            let c_sif = members
                .iter()
                .flat_map(|&k| {
                    let s = &case.stresses[k];
                    [s.sif_in[0], s.sif_in[1], s.sif_out[0], s.sif_out[1]]
                })
                .fold(0.0, f64::max);
            if c_code == 0.0 && c_sif == 0.0 {
                continue; // CAESAR II prints no stresses on rigid elements
            }
            let o_code = values.iter().map(|v| v.0).fold(0.0, f64::max) * 1e6;
            let o_allow = values.iter().map(|v| v.1).fold(f64::INFINITY, f64::min) * 1e6;
            let o_sif = values.iter().map(|v| v.2).fold(0.0, f64::max);
            let label = format!("run {}-{}", key.0, key.1);
            if verbose() {
                let theirs: Vec<String> = members
                    .iter()
                    .map(|&k| {
                        let s = &case.stresses[k];
                        format!("{}-{} {:.2?} MPa", s.from, s.to, s.code_pa.map(|v| v / 1e6))
                    })
                    .collect();
                let mine: Vec<String> = our_edges
                    .iter()
                    .filter_map(|id| {
                        edge_results
                            .get(id)
                            .map(|v| format!("e{id} {:.2} MPa sif {:.3}", v.0, v.2))
                    })
                    .collect();
                trace!(
                    "    {name} {label}: CAESAR [{}] ours [{}]",
                    theirs.join("; "),
                    mine.join("; ")
                );
            }
            report.stress(
                if sustained { "S_L" } else { "S_E" },
                *key,
                c_code * 1e-6,
                o_code * 1e-6,
                None,
            );
            if c_sif > 0.0 {
                report.stress("SIF", *key, c_sif, o_sif, None);
            }
            let quantity = if sustained { "S_h" } else { "S_A" };
            let printed = 2 * members.len();
            if positive == 0 {
                report
                    .missing_allowables
                    .push((quantity, key.0, key.1, printed));
            } else if c_allow.is_finite() && o_allow.is_finite() {
                // Keep the minimum positive reference for inspection. Partial
                // minima cannot establish the run's limiting allowable.
                report.stress(
                    quantity,
                    *key,
                    c_allow * 1e-6,
                    o_allow * 1e-6,
                    (positive < printed).then_some([positive, printed]),
                );
                if positive == printed {
                    allowable.push(label.clone(), c_allow, o_allow);
                }
            } else {
                report
                    .notes
                    .push(format!("{quantity} unavailable at {label}."));
            }
            code.push(label.clone(), c_code, o_code);
            sif.push(label, c_sif, o_sif);
        }
        let partial = report
            .rows
            .iter()
            .filter(|r| r.partial_ends.is_some())
            .count();
        let missing = report.missing_allowables.len();
        let mut parts = Vec::new();
        if partial + missing > 0 {
            let q = if sustained { "S_h" } else { "S_A" };
            parts.push(format!(
                "{q} printed reference · Partial runs {partial} · Runs with no positive allowable {missing}. Partial minima excluded from peaks and tolerance checks."
            ));
        }
        if unmatched_runs > 0 {
            parts.push(format!(
                "{unmatched_runs} CAESAR runs without a counterpart"
            ));
        }
        if !rebuilt_near.is_empty() {
            parts.push(format!(
                "CAESAR II near-tangent stress rebuilt by statics on {}",
                rebuilt_near.join(", ")
            ));
        }
        if !unbuilt_near.is_empty() {
            parts.push(format!(
                "near-tangent stress of {} not rebuilt (missing or ambiguous geometry, printed bending or end forces): compared at the printed stations only",
                unbuilt_near.join(", ")
            ));
        }
        if !parts.is_empty() {
            stress_note = Some(parts.join("; "));
        }
    }

    if !code.items.is_empty() {
        let what = if sustained { "S_L" } else { "S_E" };
        let allow = if sustained { "S_h" } else { "S_A" };
        print_stat(name, what, "MPa", 1e-6, &code);
        print_stat(name, allow, "MPa", 1e-6, &allowable);
        print_stat(name, "SIF", "", 1.0, &sif);
    } else if sustained || case.kind == "EXP" {
        report.notes.push("No matching stress view".into());
        trace!("  {name:<26} stresses not compared (no matching S_L/S_E view)");
    }
    if let Some(note) = stress_note {
        report.notes.push(note.clone());
        trace!("  {name:<26} {note}");
    }
    code.items.len()
}

#[test]
#[ignore = "requires local CAESAR II XML exports via CAESAR_XML_DIR"]
fn caesar_xml_benchmarks() {
    let Some(dir) = std::env::var_os("CAESAR_XML_DIR") else {
        return;
    };
    let dir = PathBuf::from(dir);
    let mut models = Vec::new();
    find_models(&dir, &dir, &mut models).expect("read CAESAR_XML_DIR");
    if let Ok(pattern) = std::env::var("CAESAR_XML_MATCH") {
        models.retain(|m| m.name.contains(&pattern));
    }
    assert!(
        !models.is_empty(),
        "no input/output XML pairs under CAESAR_XML_DIR"
    );
    let mut failures = Vec::new();
    for model in &models {
        trace!("\n=== {}", model.name);
        match std::panic::catch_unwind(|| run_model(model)) {
            Ok(Ok(report)) if report.compared > 0 => {}
            Ok(Ok(_)) => failures.push(format!("{}: nothing compared", model.name)),
            Ok(Err(e)) => failures.push(format!("{}: {e}", model.name)),
            Err(_) => failures.push(format!("{}: panic", model.name)),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// The XML input export and the neutral file of the same job import to the same model.
/// `CAESAR_XML_CII_PAIR=/path/input.xml:/path/job.cii`.
#[test]
#[ignore = "requires a local XML input export and the .cii of the same job"]
fn caesar_xml_input_matches_neutral_file() {
    let Some(pair) = std::env::var_os("CAESAR_XML_CII_PAIR") else {
        return;
    };
    let pair = pair.to_string_lossy().into_owned();
    let (xml, cii) = pair.split_once(':').expect("xml:cii");
    let read = |p: &str| String::from_utf8_lossy(&fs::read(p).unwrap()).into_owned();
    let a = piping_interop::caesar_xml::import_caesar_input_xml(&read(xml))
        .unwrap()
        .network;
    let b = piping_interop::import_cii(&read(cii)).unwrap().network;
    let mut diffs = Vec::new();
    if a.edges.len() != b.edges.len() || a.nodes.len() != b.nodes.len() {
        diffs.push(format!(
            "counts: xml {} edges {} nodes, cii {} edges {} nodes",
            a.edges.len(),
            a.nodes.len(),
            b.edges.len(),
            b.nodes.len()
        ));
    }
    for (ea, eb) in a.edges.iter().zip(&b.edges) {
        // Same kind, numbers equal to the 6 significant digits of the XML export.
        let numbers = |e: &piping_ir::PipingEdge| -> Vec<f64> {
            let mut out = Vec::new();
            let mut walk = vec![serde_json::to_value(&e.kind).unwrap()];
            while let Some(v) = walk.pop() {
                match v {
                    serde_json::Value::Number(n) => out.push(n.as_f64().unwrap()),
                    serde_json::Value::Object(m) => walk.extend(m.into_iter().map(|(_, v)| v)),
                    serde_json::Value::Array(a) => walk.extend(a),
                    _ => {}
                }
            }
            out
        };
        let same_numbers = numbers(ea)
            .iter()
            .zip(numbers(eb))
            .all(|(x, y)| (x - y).abs() <= 1e-5 * y.abs().max(1e-3));
        let tag = |e: &piping_ir::PipingEdge| {
            let mut v = serde_json::to_value(&e.kind).unwrap();
            if let Some(m) = v.as_object_mut() {
                m.retain(|_, x| !x.is_number());
            }
            v
        };
        if (ea.from, ea.to) != (eb.from, eb.to) || tag(ea) != tag(eb) || !same_numbers {
            diffs.push(format!("edge {}: {:?} vs {:?}", ea.id, ea, eb));
        }
    }
    // The neutral file may carry absolute coordinates (COORDS); the XML export does not.
    let (oa, ob) = (a.nodes[0].position, b.nodes[0].position);
    for (na, nb) in a.nodes.iter().zip(&b.nodes) {
        let dp = (0..3)
            .map(|i| ((na.position[i] - oa[i]) - (nb.position[i] - ob[i])).abs())
            .fold(0.0, f64::max);
        if na.id != nb.id || na.support != nb.support || dp > 1e-4 {
            diffs.push(format!(
                "node {}: {:?} {:?} vs {} {:?} {:?}",
                na.id, na.support, na.position, nb.id, nb.support, nb.position
            ));
        }
    }
    for (id, sa) in &a.stress_data.sections {
        let Some(sb) = b.stress_data.sections.get(id) else {
            diffs.push(format!("section {id} missing in cii"));
            continue;
        };
        let rel = |x: f64, y: f64| (x - y).abs() / y.abs().max(1e-12);
        if rel(sa.od_m, sb.od_m) > 1e-4
            || rel(sa.wall_m, sb.wall_m) > 1e-4
            || (sa.fluid_density_kg_m3 - sb.fluid_density_kg_m3).abs() > 1.0
            || sa.rigid_mass_kg.is_some() != sb.rigid_mass_kg.is_some()
            || sa
                .rigid_mass_kg
                .zip(sb.rigid_mass_kg)
                .is_some_and(|(x, y)| (x - y).abs() > 0.05)
        {
            diffs.push(format!("section {id}: {sa:?} vs {sb:?}"));
        }
    }
    if a.stress_data.branches != b.stress_data.branches {
        diffs.push(format!(
            "branches {:?} vs {:?}",
            a.stress_data.branches, b.stress_data.branches
        ));
    }
    for (id, ca) in &a.stress_data.cases {
        let Some(cb) = b.stress_data.cases.get(id) else {
            diffs.push(format!("case {id} missing in cii"));
            continue;
        };
        for (edge, xa) in &ca.edges {
            let xb = cb.edges[edge];
            if (xa.temperature_c - xb.temperature_c).abs() > 0.01
                || (xa.pressure_pa - xb.pressure_pa).abs() > 1.0
            {
                diffs.push(format!("{id} edge {edge}: {xa:?} vs {xb:?}"));
            }
        }
    }
    for d in &diffs {
        trace!("{d}");
    }
    assert!(diffs.is_empty(), "{} differences", diffs.len());
}

// Compare fitting assumptions before solving. Keep the source stations fixed
// across both imports, even when a reducer introduces a new internal node.
#[cfg(test)]
mod fitting_review {
    use super::*;
    use crate::compiler::compile_network;

    fn expansion<'a>(
        out: &'a CaesarOutput,
        number: u32,
        definition: &str,
    ) -> Result<&'a CaesarCase, String> {
        let mut cases = out.cases.iter().filter(|c| c.number == Some(number));
        let case = cases.next().ok_or_else(|| format!("missing L{number}"))?;
        if cases.next().is_some() || out.repeated_cases.contains(&case.label) {
            return Err(format!("ambiguous reports for L{number}"));
        }
        if case.kind != "EXP" || case.definition != definition || case.stresses.is_empty() {
            return Err(format!("expected EXP stresses for {definition}"));
        }
        Ok(case)
    }

    // Require a single source element, even if its printed direction is reversed.
    // The ordinary run maximum can hide a missing field or the other end's SIF.
    fn printed(case: &CaesarCase, a: usize, b: usize) -> Result<[[f64; 2]; 2], String> {
        let mut rows = case
            .stresses
            .iter()
            .filter(|s| (s.from, s.to) == (a, b) || (s.from, s.to) == (b, a));
        let row = rows
            .next()
            .ok_or_else(|| format!("missing stress row {a}-{b}"))?;
        if rows.next().is_some() {
            return Err(format!("ambiguous stress row {a}-{b}"));
        }
        let ends = [a, b].map(|node| {
            let i = usize::from(row.from != node);
            [row.sif_in[i], row.sif_out[i]]
        });
        if ends.iter().flatten().any(|x| !x.is_finite() || *x <= 0.) {
            return Err(format!("missing or invalid SIF on {a}-{b}"));
        }
        Ok(ends)
    }

    fn source_runs(
        net: &PipingNetwork,
        stations: &HashSet<usize>,
    ) -> BTreeMap<(usize, usize), Vec<usize>> {
        runs(
            &net.edges
                .iter()
                .map(|e| (e.from, e.to, e.id))
                .collect::<Vec<_>>(),
            stations,
        )
    }

    fn review(input: &str, raw: CiiRaw, mut out: CaesarOutput) -> Result<(), String> {
        let stations = raw.elements.iter().flat_map(|e| [e.from, e.to]).collect();
        let opts = StressOptions::default();
        let is_c = raw.elements.len() == 24;
        let candidates: Vec<_> = raw
            .format_warnings
            .iter()
            .flat_map(|w| &w.reducer_candidates)
            .cloned()
            .collect();
        if raw.sections.contains_key("REDUCER") {
            return Err("unrecognized REDUCER records require review".into());
        }
        let net = import_cii_raw(raw)?.network;
        let direct = source_runs(&net, &stations);
        let compile = |network: &PipingNetwork| {
            compile_network(
                network,
                network.conditions.first().ok_or("missing condition")?,
                &opts,
            )
        };
        let plain = compile(&net)?;
        if is_c {
            out.cases.retain(|case| matches!(case.number, Some(8 | 9)));
            let tee_nodes: BTreeSet<_> = plain
                .tees
                .iter()
                .filter_map(|t| match t {
                    crate::tees::Junction::Tee { node_id, .. } => Some(*node_id),
                    _ => None,
                })
                .collect();
            if tee_nodes != BTreeSet::from([35, 40]) {
                return Err("expected C tees at N35 and N40".into());
            }
            for node in [35, 40] {
                let legs: Vec<_> = direct
                    .keys()
                    .filter(|&&(a, b)| a == node || b == node)
                    .collect();
                if legs.len() != 3 || legs.iter().any(|key| direct[*key].len() != 1) {
                    return Err(format!("expected three legs at N{node}"));
                }
                for (n, expr) in [(8, "L8=L3-L5"), (9, "L9=L4-L5")] {
                    let case = expansion(&out, n, expr)?;
                    for &&(a, b) in &legs {
                        let ends = printed(case, a, b)?;
                        let at_tee = ends[usize::from(node == b)];
                        if at_tee != [1.0; 2] {
                            return Err(format!(
                                "C L{n} tee N{node} on {a}-{b} changed: {at_tee:?}"
                            ));
                        }
                    }
                }
            }
            return tee_ends::report(&net, &opts, &out, &stations, &direct);
        }
        let expected = BTreeSet::from([
            (20220, 20230),
            (20280, 20290),
            (22000, 22010),
            (22100, 22110),
        ]);
        if candidates.len() != expected.len()
            || candidates
                .iter()
                .map(|c| (c.from, c.to))
                .collect::<BTreeSet<_>>()
                != expected
        {
            return Err("D reducer candidates changed, review source pairs".into());
        }
        let inferred = import_cii_raw(parse_caesar_input_xml_with(
            input,
            CaesarXmlOptions {
                infer_b169_reducers: true,
                ..Default::default()
            },
        )?)?
        .network;
        let split = source_runs(&inferred, &stations);
        // Compare governing factors per plane across the whole source element.
        // In the split model the reducer SIF lives at the synthetic midpoint.
        let reduced = compile(&inferred)?;
        for c in candidates {
            let (a, b) = (c.from, c.to);
            let key = (a.min(b), a.max(b));
            trace!(
                "D {a}-{b} candidate eccentric={} H={:.3} mm, transition parameters unknown",
                c.eccentric,
                c.length_mm
            );
            let factors = |model: &crate::compiler::CompiledModel, id: usize| {
                let e = model
                    .edges
                    .iter()
                    .find(|e| e.edge_id == id)
                    .ok_or("missing compiled edge")?;
                Ok::<_, String>(([e.sif_in_plane, e.sif_out_plane], e.sif_source))
            };
            let (Some([pipe]), Some([left, right])) = (
                direct.get(&key).map(Vec::as_slice),
                split.get(&key).map(Vec::as_slice),
            ) else {
                return Err(format!(
                    "expected one pipe and two inferred halves for {a}-{b}"
                ));
            };
            let (baseline, source) = factors(&plain, *pipe)?;
            let (assumed, origin) = factors(&reduced, *left)?;
            let midpoints = &inferred.stress_data.cii_reducer_midpoints;
            if !matches!(origin, crate::SifSource::Reducer { node_id } if midpoints.contains(&node_id))
                || (assumed, origin) != factors(&reduced, *right)?
            {
                return Err(format!(
                    "no common governing midpoint reducer SIF on {a}-{b}"
                ));
            }
            trace!("  default={baseline:.6?} {source:?} inferred={assumed:.6?} {origin:?}");
            for (n, expr) in [(21, "L21=L20-L19"), (40, "L40=L2-L17")] {
                let ends = printed(expansion(&out, n, expr)?, a, b)?;
                // Freeze observations on the original exports, including mismatches.
                // These are regression checks, never inputs to the calculation.
                let (reported, inferred_sif) = match key {
                    (20220, 20230) => (1.452221, 1.534344),
                    (20280, 20290) => (1.673871, 1.673871),
                    (22000, 22010) | (22100, 22110) => (1.463127, 1.871941),
                    _ => return Err(format!("unexpected reducer {a}-{b}")),
                };
                if ends != [[reported; 2]; 2]
                    || baseline != [1.0; 2]
                    || assumed
                        .iter()
                        .any(|x| format!("{x:.6}") != format!("{inferred_sif:.6}"))
                {
                    return Err(format!(
                        "D L{n} reducer {a}-{b} changed: export {ends:?}, default {baseline:?}, inferred {assumed:?}"
                    ));
                }
                trace!(
                    "  L{n} EXP (in,out) from={:?} to={:?} max abs delta default={:.6} inferred={:.6}",
                    ends[0], ends[1], max_error(ends, baseline), max_error(ends, assumed)
                );
            }
        }
        Ok(())
    }

    fn max_error(ends: [[f64; 2]; 2], factors: [f64; 2]) -> f64 {
        ends.into_iter()
            .flat_map(|end| end.into_iter().zip(factors))
            .map(|(x, y)| (x - y).abs())
            .fold(0., f64::max)
    }

    fn synthetic() -> CaesarOutput {
        parse_caesar_output_xml(
            r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL>
        <STRESS_REPORT LOADCASE="CASE 7 (EXP) L7=L2-L1">
        <ELEMENT FROM_NODE="20" TO_NODE="10" STRESS_CNVCON="1">
        <SIF_IN_PLANE FROM="1.5" TO="1"/><SIF_OUT_PLANE FROM="3" TO="4"/>
        </ELEMENT></STRESS_REPORT></PIPINGMODEL></CAESARII>"#,
        )
        .unwrap()
    }

    #[test]
    fn factor_error_preserves_reversed_ends_and_planes() {
        let out = synthetic();
        let case = expansion(&out, 7, "L7=L2-L1").unwrap();
        let ends = printed(case, 10, 20).unwrap();
        assert_eq!(ends, [[1., 4.], [1.5, 3.]]);
        assert_eq!(max_error(ends, [1.5, 4.]), 1.);
        assert!(printed(case, 10, 30).is_err());
        assert!(expansion(&out, 7, "L7=L2-L3").is_err());
    }

    #[test]
    fn insufficient_and_ambiguous_evidence_is_rejected() {
        let mut out = synthetic();
        let case = &mut out.cases[0];
        let row = case.stresses[0].clone();
        case.stresses.push(row);
        assert!(printed(case, 10, 20).is_err());
        case.stresses.pop();
        case.stresses[0].sif_out[1] = 0.;
        assert!(printed(case, 10, 20).is_err());
        out.repeated_cases.push(case.label.clone());
        assert!(expansion(&out, 7, "L7=L2-L1").is_err());
    }

    #[test]
    #[ignore = "requires local paired exports C and D via CAESAR_XML_DIR"]
    fn caesar_xml_fittings() -> Result<(), String> {
        let dir =
            PathBuf::from(std::env::var_os("CAESAR_XML_DIR").ok_or("missing CAESAR_XML_DIR")?);
        let mut models = Vec::new();
        find_models(&dir, &dir, &mut models).map_err(|e| e.to_string())?;
        let read = |p: &Path| {
            fs::read(p)
                .map(|b| String::from_utf8_lossy(&b).into_owned())
                .map_err(|e| e.to_string())
        };
        let mut found = BTreeSet::new();
        for files in models {
            let input = read(&files.input)?;
            let raw = parse_caesar_input_xml_with(&input, CaesarXmlOptions::default())?;
            let count = raw.elements.len();
            if !matches!(count, 24 | 96) {
                continue;
            }
            if !found.insert(count) {
                return Err(format!("multiple inputs with {count} elements"));
            }
            review(&input, raw, parse_caesar_output_xml(&read(&files.output)?)?)?;
        }
        assert_eq!(found, BTreeSet::from([24, 96]));
        Ok(())
    }
}

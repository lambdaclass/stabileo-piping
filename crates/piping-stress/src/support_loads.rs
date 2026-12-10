//! Support load sheet for the structural design of pipe racks and supporting steel.
//!
//! The stress check solves combined operating (`OPE`: weight, pressure, thermal, imposed
//! displacements, forces) and sustained (`SUS`) states. A structural engineer needs the loads
//! that reach each support split by what causes them, in the style of the pipe rack load
//! categories of PIP STC01015 as described by Drake & Walter (AISC Engineering Journal, 4th
//! quarter 2010): operating, empty and test dead loads (`Do`, `De`, `Dt`), anchor and guide
//! loads from thermal and pressure (`Af`), friction (`Ff`), wind (`W`) and earthquake (`E`).
//! No clause of PIP STC01015 is quoted here: its text is not at hand.
//!
//! Every category is a solve (or a difference of two solves) of the same compiled model, with
//! the same contact algorithm as the stress check. Rests, guides and line stops lift off and
//! slide, so the problem is not linear: a category is computed in a stated support state (see
//! [`support_load_sheet`]) and categories from such a model are not strictly superposable.
//! Reactions are the raw solver reactions; ASME B31.3 §319.5.1 (`(1 − 2C/3)·Em/Ea`) is not
//! applied, and each support carries that factor separately.

use std::collections::{BTreeMap, HashMap};

use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{SolverInput3D, SolverLoad3D};
use piping_ir::{Fluid, NodeId, OperatingCondition, PipingNetwork, SupportKind, Vec3};
use serde::{Deserialize, Serialize};

use crate::check::aggregate_reactions;
use crate::compiler::{compile_network, CompiledModel};
use crate::occasional::{lifted_rests, occasional_solutions, OccasionalLoadCase};
use crate::support_contact::{
    solve_contact_3d, ContactInput3D, ContactState, GapContactInfo, GapElement, GapStateEntry,
};
use crate::StressOptions;

/// Schema tag of the serialized sheet (the JSON exchange form).
pub const SUPPORT_LOAD_SHEET_SCHEMA: &str = "piping-support-loads/1";

/// What a load case of the sheet is.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SheetCategory {
    /// `Do`: pipe, contents and insulation weight in operation.
    OperatingDead,
    /// `De`: the same with the pipe empty.
    EmptyDead,
    /// `Dt`: the same filled with the test medium.
    TestDead,
    /// `So`: sustained loads other than weight (external nodal forces, Bourdon pressure
    /// elongation). Present only when the model has them.
    OtherSustained,
    /// `Af`: anchor and guide loads from thermal expansion, pressure elongation, imposed
    /// displacements and operating-only forces, without friction.
    ThermalAnchor,
    /// `Ff`: what support friction adds to the operating loads.
    Friction,
    Wind,
    Seismic,
    /// An occasional case that is neither wind nor seismic (relief thrust, slug, ...).
    OtherOccasional,
    /// Reference total: the operating solve with friction, as the stress check solves it.
    OperatingTotal,
    /// Reference total: the sustained solve in the installed support state.
    SustainedTotal,
}

/// Kind of an occasional case handed to the sheet.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum OccasionalKind {
    Wind,
    Seismic,
    #[default]
    Other,
}

/// One occasional case for the sheet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetOccasionalCase {
    #[serde(default)]
    pub kind: OccasionalKind,
    pub load_case: OccasionalLoadCase,
}

/// Options of [`support_load_sheet`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SupportLoadSheetOptions {
    /// Density of the test medium (kg/m³) for `Dt`. Default: water at 20 °C. The network has
    /// no hydrotest data of its own, so this is the only source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub test_density_kg_m3: Option<f64>,
    /// Wind, seismic and other occasional cases, each solved on its own. None: no `W` or `E`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub occasional: Vec<SheetOccasionalCase>,
}

/// One load case (column) of the sheet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetLoadCase {
    /// Short label: `Do`, `De`, `Dt`, `So`, `Af`, `Ff`, `W1`, `E1`, `Occ1`, `OPE`, `SUS`.
    pub id: String,
    pub category: SheetCategory,
    pub name: String,
    /// How it was computed, in words.
    pub method: String,
    /// A reference total, not a category: do not add it to the others.
    pub reference: bool,
    /// Stabileo `ActionCategory` of the exported load case; `None` for reference totals.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_category: Option<String>,
}

/// Contact forces of one gap of a support in one solve.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GapForces {
    /// "open" or "closed".
    pub status: String,
    /// Normal force, kN, positive in compression (the gap pushes the pipe along `normal`).
    pub normal_kn: f64,
    /// Friction force along each friction axis, kN, as the solver reports it.
    pub friction_kn: [f64; 2],
    /// The solve did not settle this gap (see `GapContactInfo::frozen`).
    pub unsettled: bool,
}

/// One one-way (gap) restraint of a support, with its forces in OPE and SUS.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetGap {
    pub gap_id: usize,
    /// Direction the gap holds the pipe along (global, unit).
    pub normal: [f64; 3],
    /// Friction axes (global, unit), when the gap has friction.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub friction_axes: Vec<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub friction_coefficient: Option<f64>,
    /// Operating solve with friction (`OPE`).
    pub operating: GapForces,
    /// Sustained solve, installed support state (`SUS`).
    pub sustained: GapForces,
}

/// One supported pipe node (row group) of the sheet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetSupport {
    pub node_id: NodeId,
    /// Stable tag: the node name, else `N<id>`.
    pub tag: String,
    /// `anchor`, `rest`, `guide`, `lineStop`, `spring` or `flexible`.
    pub support_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub friction_coefficient: Option<f64>,
    /// Plant coordinates of the support point, m (global, Z up).
    pub position_m: Vec3,
    /// `[Fx, Fy, Fz, Mx, My, Mz]` per case, in the order of `SupportLoadSheet::cases`: kN and
    /// kN·m in global axes, exerted BY THE PIPE ON THE SUPPORT (the opposite of the restraint
    /// reaction on the pipe). A rest carrying weight has a negative `Fz`.
    pub loads: Vec<[f64; 6]>,
    /// `(1 − 2C/3)·Em/Ea` of ASME B31.3 §319.5.1 at this support. Not applied to any column.
    pub operating_reaction_factor: f64,
    /// Largest component of `Do + So + Af + Ff − OPE` (kN or kN·m): zero where the support
    /// state of the installed sustained solve is the operating one, nonzero where a support
    /// lifts off or seats between installation and operation.
    pub closure_residual: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gaps: Vec<SheetGap>,
}

/// Axis convention of the sheet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetAxes {
    /// Always `"Z"`: the network is Z up (CAESAR II Y-up models are converted on import).
    pub vertical_axis: String,
    /// Unit vector pointing up.
    pub up: [f64; 3],
    pub description: String,
}

/// Support load sheet of one operating condition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportLoadSheet {
    /// [`SUPPORT_LOAD_SHEET_SCHEMA`].
    pub schema: String,
    pub network_name: String,
    pub condition_id: String,
    pub condition_name: String,
    pub axes: SheetAxes,
    /// `{"force": "kN", "moment": "kN·m", "length": "m"}`.
    pub units: BTreeMap<String, String>,
    pub sign_convention: String,
    pub cases: Vec<SheetLoadCase>,
    pub supports: Vec<SheetSupport>,
    /// The model has one-way or friction supports.
    pub nonlinear_supports: bool,
    /// The categories add up exactly (linear model). False with nonlinear supports.
    pub superposable: bool,
    /// Every contact solve converged.
    pub converged: bool,
    pub test_density_kg_m3: f64,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
}

type RxnMap = BTreeMap<NodeId, ([f64; 3], [f64; 3])>;

/// One solve of the compiled model: aggregated reactions on the pipe, gap results and state.
struct Solved {
    rxn: RxnMap,
    gaps: Vec<GapContactInfo>,
    state: Option<ContactState>,
    converged: bool,
}

/// Initial support state of a contact solve.
enum Start {
    /// Vertical bearings seated (closed), every gap free to settle: the installed state.
    Seated,
    /// Held from another solve, except the gaps listed (horizontal guides and stops settle).
    Held(ContactState, Vec<usize>),
    /// Every gap held from another solve.
    Frozen(ContactState),
}

fn seated_state(gaps: &[GapElement]) -> ContactState {
    ContactState {
        gaps: gaps
            .iter()
            .map(|g| GapStateEntry {
                id: g.id,
                closed: g.direction == 2 && g.initial_gap == 0.0,
                ..Default::default()
            })
            .collect(),
    }
}

/// The operating support state held into a sustained solve: contact as in the operating
/// state, friction stuck at the installed position (as the stress check's held SUS).
fn held(state: &ContactState) -> ContactState {
    ContactState {
        gaps: state
            .gaps
            .iter()
            .map(|g| GapStateEntry {
                slip: 0.0,
                slip_offset: 0.0,
                slip_2: 0.0,
                slip_offset_2: 0.0,
                ..g.clone()
            })
            .collect(),
    }
}

fn frictionless(gaps: &[GapElement]) -> Vec<GapElement> {
    gaps.iter()
        .map(|g| GapElement {
            friction: None,
            friction_direction: None,
            friction_direction_2: None,
            friction_coefficient: None,
            ..g.clone()
        })
        .collect()
}

/// Whether reactions of this solve carry the spring hanger presets (all but OPE without them).
#[derive(Clone, Copy)]
enum Preset {
    Sustained,
    Operating,
}

fn solve(
    c: &CompiledModel,
    input: &SolverInput3D,
    gaps: &[GapElement],
    start: Start,
    preset: Preset,
    label: &str,
    warnings: &mut Vec<String>,
) -> Result<Solved, String> {
    let (results, gap_status, state, converged) = if c.use_nonlinear_contact {
        let (initial, freeze, settle) = match start {
            Start::Seated => (seated_state(gaps), false, Vec::new()),
            Start::Held(s, settle) => (s, true, settle),
            Start::Frozen(s) => (s, true, Vec::new()),
        };
        let r = solve_contact_3d(&ContactInput3D {
            solver: input.clone(),
            gap_elements: gaps.to_vec(),
            max_iter: Some(60),
            tolerance: Some(1e-7),
            max_flips: Some(6),
            initial_state: Some(initial),
            freeze_state: freeze,
            settle_gaps: settle,
            certify: false,
        })?;
        for d in &r.diagnostics {
            if d != "No contact oscillations detected." {
                warnings.push(format!("{label}: {d}"));
            }
        }
        if !r.converged {
            warnings.push(format!("{label}: the contact solve did not converge"));
        }
        (r.results, r.gap_status, Some(r.state), r.converged)
    } else {
        (solve_3d(input)?, Vec::new(), None, true)
    };
    let mut rxn = aggregate_reactions(&results.reactions, &c.ground_to_pipe);
    match preset {
        Preset::Sustained => c.add_spring_preloads(&mut rxn),
        Preset::Operating => c.add_ope_spring_preloads(&mut rxn),
    }
    Ok(Solved {
        rxn,
        gaps: gap_status,
        state,
        converged,
    })
}

fn with_loads(input: &SolverInput3D, loads: &[SolverLoad3D]) -> SolverInput3D {
    SolverInput3D {
        loads: loads.to_vec(),
        ..input.clone()
    }
}

fn at(map: &RxnMap, node: NodeId) -> [f64; 6] {
    let (f, m) = map.get(&node).copied().unwrap_or(([0.0; 3], [0.0; 3]));
    [f[0], f[1], f[2], m[0], m[1], m[2]]
}

fn minus(a: [f64; 6], b: [f64; 6]) -> [f64; 6] {
    std::array::from_fn(|i| a[i] - b[i])
}

fn neg(a: [f64; 6]) -> [f64; 6] {
    a.map(|v| -v)
}

/// The network with every edge's contents at `density` (kg/m³).
fn with_contents(net: &PipingNetwork, density: f64, name: &str) -> PipingNetwork {
    let mut copy = net.clone();
    copy.fluid = Fluid {
        name: name.into(),
        density_kg_m3: density,
        ..net.fluid.clone()
    };
    for s in copy.stress_data.sections.values_mut() {
        s.fluid_density_kg_m3 = density;
    }
    copy
}

fn support_type(kind: &SupportKind) -> (&'static str, Option<f64>) {
    match *kind {
        SupportKind::Free => ("free", None),
        SupportKind::Anchor => ("anchor", None),
        SupportKind::Rest { friction } => ("rest", (friction > 0.0).then_some(friction)),
        SupportKind::Guide { friction, .. } => ("guide", (friction > 0.0).then_some(friction)),
        SupportKind::LineStop { friction, .. } => {
            ("lineStop", (friction > 0.0).then_some(friction))
        }
        SupportKind::Spring { .. } => ("spring", None),
        SupportKind::Flexible { .. } => ("flexible", None),
    }
}

fn gap_axes(g: &GapElement) -> ([f64; 3], Vec<[f64; 3]>) {
    let axis =
        |d: usize| -> [f64; 3] { std::array::from_fn(|i| f64::from(u8::from(i == d.min(2)))) };
    let mu = g.friction.or(g.friction_coefficient).filter(|m| *m > 0.0);
    match g.frame {
        Some(f) => (
            f[0],
            if mu.is_some() {
                vec![f[1], f[2]]
            } else {
                Vec::new()
            },
        ),
        None => (
            axis(g.direction),
            if mu.is_some() {
                [g.friction_direction, g.friction_direction_2]
                    .into_iter()
                    .flatten()
                    .map(axis)
                    .collect()
            } else {
                Vec::new()
            },
        ),
    }
}

fn gap_forces(info: Option<&GapContactInfo>) -> GapForces {
    match info {
        Some(i) => GapForces {
            status: i.status.clone(),
            normal_kn: -i.force,
            friction_kn: [i.friction_force, i.friction_force_2],
            unsettled: i.frozen,
        },
        None => GapForces {
            status: "n/a".into(),
            normal_kn: 0.0,
            friction_kn: [0.0; 2],
            unsettled: false,
        },
    }
}

fn case(
    id: &str,
    category: SheetCategory,
    name: &str,
    method: &str,
    action: Option<&str>,
) -> SheetLoadCase {
    SheetLoadCase {
        id: id.into(),
        category,
        name: name.into(),
        method: method.into(),
        reference: action.is_none(),
        action_category: action.map(str::to_string),
    }
}

/// Builds the support load sheet of one operating condition.
///
/// With one-way or friction supports (`use_nonlinear_contact`), with `SUSi` the sustained solve
/// with the installed support state (vertical bearings seated, every gap free to settle):
/// - `Do` = weight and spring presets alone, in the support state of `SUSi` held fixed (so
///   `Do + So = SUSi` exactly); `Do = SUSi` when the model has no other sustained load.
/// - `De`, `Dt` = the weight with empty pipe and with the test medium, each solved like `SUSi`
///   (installed state, free to settle) on its own.
/// - `So` = `SUSi − Do`, only when there are external sustained forces or Bourdon elongation.
/// - `Af` = `OPE₀ − SUSh₀`: the operating solve without friction minus the sustained solve
///   without friction in the support state of `OPE₀` held (horizontal guides and stops free to
///   settle), the same held state the stress check uses for S_E. Thermal, pressure
///   elongation, imposed displacements and operating-only forces, frictionless.
/// - `Ff` = `OPE − OPE₀`: the operating solve with friction minus the one without.
/// - `W`, `E`, other occasional: the pure occasional solve with linear (bilateral) supports,
///   as `solve_occasional`; rests that would lift off are listed in `warnings`.
///
/// So `Do + So + Af + Ff = OPE + (SUSi − SUSh₀)`: the sum is the operating load wherever the
/// installed and the held operating support states agree (`closure_residual` says where not).
/// Without nonlinear supports every case is linear and the categories superpose exactly.
pub fn support_load_sheet(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    sheet: &SupportLoadSheetOptions,
) -> Result<SupportLoadSheet, String> {
    let test_density = sheet
        .test_density_kg_m3
        .unwrap_or_else(|| Fluid::water_20c().density_kg_m3);
    if !(test_density.is_finite() && test_density >= 0.0) {
        return Err(format!(
            "Test medium density must be finite and not negative, got {test_density}"
        ));
    }
    let c = compile_network(net, cond, opts)?;
    let mut warnings = c.warnings.clone();
    let mut notes = Vec::new();
    let gaps = c.gap_elements.clone();
    let has_friction = gaps.iter().any(|g| {
        g.friction
            .or(g.friction_coefficient)
            .is_some_and(|m| m > 0.0)
    });
    let zero = frictionless(&gaps);

    // Sustained, installed support state.
    let sus_i = solve(
        &c,
        &c.sus_input,
        &gaps,
        Start::Seated,
        Preset::Sustained,
        "SUS (installed)",
        &mut warnings,
    )?;
    let other_sustained = c.sus_input.loads.len() != c.dead_loads.len();
    let d_o = if other_sustained {
        let start = match &sus_i.state {
            Some(s) => Start::Frozen(s.clone()),
            None => Start::Seated,
        };
        Some(solve(
            &c,
            &with_loads(&c.sus_input, &c.dead_loads),
            &gaps,
            start,
            Preset::Sustained,
            "Do",
            &mut warnings,
        )?)
    } else {
        None
    };
    let d_o_rxn = d_o.as_ref().map_or(&sus_i.rxn, |s| &s.rxn);

    // Empty and test-filled weight, each in its own installed state.
    let dead_of = |density: f64,
                   name: &str,
                   label: &str,
                   warnings: &mut Vec<String>|
     -> Result<Solved, String> {
        let net_d = with_contents(net, density, name);
        let cd = compile_network(&net_d, cond, opts)?;
        solve(
            &cd,
            &with_loads(&cd.sus_input, &cd.dead_loads),
            &cd.gap_elements,
            Start::Seated,
            Preset::Sustained,
            label,
            warnings,
        )
    };
    let d_e = dead_of(0.0, "Empty", "De", &mut warnings)?;
    let d_t = dead_of(test_density, "Test medium", "Dt", &mut warnings)?;

    // Operating, with and without friction, and the frictionless sustained in the held state.
    let ope = solve(
        &c,
        &c.ope_input,
        &gaps,
        Start::Seated,
        Preset::Operating,
        "OPE",
        &mut warnings,
    )?;
    let ope0 = if has_friction {
        Some(solve(
            &c,
            &c.ope_input,
            &zero,
            Start::Seated,
            Preset::Operating,
            "OPE (mu = 0)",
            &mut warnings,
        )?)
    } else {
        None
    };
    let ope0_ref = ope0.as_ref().unwrap_or(&ope);
    let sus_h0 = match &ope0_ref.state {
        Some(state) if ope0_ref.converged && !ope0_ref.gaps.iter().any(|g| g.frozen) => {
            let settle = zero
                .iter()
                .filter(|g| g.direction != 2)
                .map(|g| g.id)
                .collect();
            Some(solve(
                &c,
                &c.sus_input,
                &zero,
                Start::Held(held(state), settle),
                Preset::Sustained,
                "SUS (operating supports held, mu = 0)",
                &mut warnings,
            )?)
        }
        Some(_) => {
            warnings.push("OPE (mu = 0) did not settle cleanly; Af is taken from the installed sustained state.".into());
            Some(solve(
                &c,
                &c.sus_input,
                &zero,
                Start::Seated,
                Preset::Sustained,
                "SUS (mu = 0)",
                &mut warnings,
            )?)
        }
        // Linear model: one sustained solve.
        None => None,
    };
    let sus_h0_rxn = sus_h0.as_ref().map_or(&sus_i.rxn, |s| &s.rxn);

    // Occasional cases.
    let mut occ = Vec::new();
    let (mut n_w, mut n_e, mut n_o) = (0, 0, 0);
    for oc in &sheet.occasional {
        let sol = occasional_solutions(net, cond, &oc.load_case, opts)?;
        for id in lifted_rests(net, &sol) {
            warnings.push(format!(
                "{}: the rest at node {id} lifts off under SUS ± OCC or OPE ± OCC; the linear occasional solve holds it both ways",
                oc.load_case.name
            ));
        }
        let rxn = aggregate_reactions(&sol.occ.reactions, &sol.compiled.ground_to_pipe);
        let (id, category, action) = match oc.kind {
            OccasionalKind::Wind => {
                n_w += 1;
                (format!("W{n_w}"), SheetCategory::Wind, "wind")
            }
            OccasionalKind::Seismic => {
                n_e += 1;
                (format!("E{n_e}"), SheetCategory::Seismic, "seismic")
            }
            OccasionalKind::Other => {
                n_o += 1;
                (format!("Occ{n_o}"), SheetCategory::OtherOccasional, "other")
            }
        };
        occ.push((
            case(
                &id,
                category,
                &oc.load_case.name,
                "Pure occasional solve (no weight) with linear, bilateral supports and no friction, as solveOccasional",
                Some(action),
            ),
            rxn,
        ));
    }

    let mut cases = vec![
        case(
            "Do",
            SheetCategory::OperatingDead,
            "Operating dead load (pipe + contents + insulation)",
            if other_sustained {
                "Weight and spring presets, in the installed sustained support state held fixed"
            } else {
                "Sustained solve (weight and spring presets), installed support state"
            },
            Some("permanent"),
        ),
        case(
            "De",
            SheetCategory::EmptyDead,
            "Empty dead load (pipe + insulation)",
            "Weight with empty pipe and spring presets, installed support state",
            Some("permanent"),
        ),
        case(
            "Dt",
            SheetCategory::TestDead,
            "Test dead load (pipe + test medium + insulation)",
            "Weight filled with the test medium and spring presets, installed support state; springs not locked",
            Some("other"),
        ),
    ];
    if other_sustained {
        cases.push(case(
            "So",
            SheetCategory::OtherSustained,
            "Other sustained loads (external forces, pressure elongation)",
            "SUS (installed) minus Do, same support state",
            Some("other"),
        ));
    }
    cases.push(case(
        "Af",
        SheetCategory::ThermalAnchor,
        "Anchor/guide loads from thermal and pressure, no friction",
        "OPE without friction minus SUS without friction in the operating support state held",
        Some("thermal"),
    ));
    cases.push(case(
        "Ff",
        SheetCategory::Friction,
        "Friction loads",
        "OPE with friction minus OPE without friction",
        Some("other"),
    ));
    cases.extend(occ.iter().map(|(c, _)| c.clone()));
    cases.push(case(
        "OPE",
        SheetCategory::OperatingTotal,
        "Operating total (reference)",
        "Operating solve with friction, as the stress check",
        None,
    ));
    cases.push(case(
        "SUS",
        SheetCategory::SustainedTotal,
        "Sustained total, installed supports (reference)",
        "Sustained solve, installed support state, as the stress check's primary SUS",
        None,
    ));

    let ope_gap: HashMap<usize, &GapContactInfo> = ope.gaps.iter().map(|g| (g.id, g)).collect();
    let sus_gap: HashMap<usize, &GapContactInfo> = sus_i.gaps.iter().map(|g| (g.id, g)).collect();
    let cold_spring = opts.cold_spring_fraction.clamp(0.0, 1.0);

    let mut supports = Vec::with_capacity(c.node_modulus_ratio.len());
    for (&node_id, &ratio) in &c.node_modulus_ratio {
        let node = net
            .node(node_id)
            .ok_or_else(|| format!("Missing node {node_id}"))?;
        let (kind, mu) = support_type(&node.support);
        let do_ = at(d_o_rxn, node_id);
        let so = minus(at(&sus_i.rxn, node_id), do_);
        let af = minus(at(&ope0_ref.rxn, node_id), at(sus_h0_rxn, node_id));
        let ff = minus(at(&ope.rxn, node_id), at(&ope0_ref.rxn, node_id));
        let total = at(&ope.rxn, node_id);
        let closure_residual = (0..6)
            .map(|k| (do_[k] + so[k] + af[k] + ff[k] - total[k]).abs())
            .fold(0.0, f64::max);
        let mut loads = vec![do_, at(&d_e.rxn, node_id), at(&d_t.rxn, node_id)];
        if other_sustained {
            loads.push(so);
        }
        loads.push(af);
        loads.push(ff);
        loads.extend(occ.iter().map(|(_, rxn)| at(rxn, node_id)));
        loads.push(total);
        loads.push(at(&sus_i.rxn, node_id));
        let mut node_gaps: Vec<SheetGap> = gaps
            .iter()
            .filter(|g| c.ground_to_pipe.get(&g.node_i) == Some(&node_id))
            .map(|g| {
                let (normal, friction_axes) = gap_axes(g);
                SheetGap {
                    gap_id: g.id,
                    normal,
                    friction_axes,
                    friction_coefficient: g
                        .friction
                        .or(g.friction_coefficient)
                        .filter(|m| *m > 0.0),
                    operating: gap_forces(ope_gap.get(&g.id).copied()),
                    sustained: gap_forces(sus_gap.get(&g.id).copied()),
                }
            })
            .collect();
        node_gaps.sort_by_key(|g| g.gap_id);
        supports.push(SheetSupport {
            node_id,
            tag: node
                .name
                .clone()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| format!("N{node_id}")),
            support_type: kind.into(),
            friction_coefficient: mu,
            position_m: node.position,
            // Reactions are on the pipe; the sheet gives the load on the support.
            loads: loads.into_iter().map(neg).collect(),
            operating_reaction_factor: (1.0 - 2.0 / 3.0 * cold_spring) * ratio,
            closure_residual,
            gaps: node_gaps,
        });
    }

    let nonlinear = c.use_nonlinear_contact;
    if nonlinear {
        notes.push(
            "The model has one-way (lift-off) or friction supports, so its response is not linear: each category is computed in a stated support state (see each case's method) and the categories are not strictly superposable. Do + So + Af + Ff equals OPE where closureResidual is zero; elsewhere a support changes state between installation and operation.".into(),
        );
    } else {
        notes.push(
            "Linear model (no one-way or friction supports): the categories superpose exactly."
                .into(),
        );
    }
    if !has_friction {
        notes.push("No support has friction: Ff is zero.".into());
    }
    if sheet.occasional.is_empty() {
        notes.push("No wind or seismic case was given: W and E are omitted. Pass occasional cases to add them.".into());
    }
    notes.push(format!(
        "Dt uses a test medium of {test_density} kg/m³ in every pipe (default: water at 20 °C); spring hangers are not locked for the test."
    ));
    notes.push(
        "Raw reactions: ASME B31.3 §319.5.1 (1 − 2C/3)·Em/Ea is not applied to any case; each support lists that factor as operatingReactionFactor.".into(),
    );
    if c.ope_without_preset {
        notes.push("This condition's operating state is solved without spring presets, so Af includes their removal at the springs.".into());
    }
    let converged = [
        Some(&sus_i),
        d_o.as_ref(),
        Some(&d_e),
        Some(&d_t),
        Some(&ope),
        ope0.as_ref(),
        sus_h0.as_ref(),
    ]
    .into_iter()
    .flatten()
    .all(|s| s.converged);

    Ok(SupportLoadSheet {
        schema: SUPPORT_LOAD_SHEET_SCHEMA.into(),
        network_name: net.name.clone(),
        condition_id: cond.id.clone(),
        condition_name: cond.name.clone(),
        axes: SheetAxes {
            vertical_axis: "Z".into(),
            up: [0.0, 0.0, 1.0],
            description: "Global right-handed axes of the network, Z up, gravity along -Z. Positions are the network's plant coordinates (m). CAESAR II models with Y up are converted to Z up on import (X, Y, Z)_caesar -> (X, -Z, Y)."
                .into(),
        },
        units: [("force", "kN"), ("moment", "kN·m"), ("length", "m")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        sign_convention: "Forces and moments exerted by the pipe on the support (load on the structure), the opposite of the restraint reaction on the pipe.".into(),
        cases,
        supports,
        nonlinear_supports: nonlinear,
        superposable: !nonlinear,
        converged,
        test_density_kg_m3: test_density,
        notes,
        warnings,
    })
}

/// Stabileo load case type written for a sheet case.
fn stabileo_case_type(case: &SheetLoadCase) -> &'static str {
    match case.category {
        SheetCategory::OperatingDead | SheetCategory::EmptyDead => "D",
        SheetCategory::TestDead => "Dt",
        SheetCategory::OtherSustained => "So",
        SheetCategory::ThermalAnchor => "T",
        SheetCategory::Friction => "Ff",
        SheetCategory::Wind => "W",
        SheetCategory::Seismic => "E",
        SheetCategory::OtherOccasional => "Occ",
        SheetCategory::OperatingTotal | SheetCategory::SustainedTotal => "",
    }
}

/// Smallest load component written to the Stabileo fragment (kN, kN·m).
const STABILEO_ZERO: f64 = 1e-9;

/// The sheet as a Stabileo model code fragment (`stabileo-model 1`), to paste into a Stabileo
/// model: one node per support at its coordinates minus `origin_m`, one load case per category
/// (not the reference totals) tagged with its `ActionCategory`, and one `nodal3d` load per
/// support and case. Stabileo's default frame is Z up, the sheet's too, so no axis change.
///
/// Syntax as read by Stabileo's `codeToModel` (`web/src/lib/model/code/format.ts`): `node id x
/// y z`, `case id type "name" field=json...`, `load nodal3d id nodeId=.. fx=.. ... caseId=..`;
/// `#` starts a comment. `Do` and `De` share an `alternatives` key, which Stabileo reads as
/// patterns of one action of which a combination takes one, not their sum.
pub fn stabileo_fragment(sheet: &SupportLoadSheet, origin_m: Option<Vec3>) -> String {
    let o = origin_m.unwrap_or([0.0; 3]);
    // Shortest round-trip form; components below `STABILEO_ZERO` (solver noise) are written 0.
    let num = |v: f64| -> String {
        if v.abs() < STABILEO_ZERO {
            "0".into()
        } else {
            format!("{v}")
        }
    };
    let q = |s: &str| serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into());
    let mut out = vec![
        "stabileo-model 1".to_string(),
        format!("# Support loads from a piping stress analysis ({SUPPORT_LOAD_SHEET_SCHEMA})"),
        format!(
            "# Model {}, condition {}",
            q(&sheet.network_name),
            q(&sheet.condition_id)
        ),
        "# Global axes, Z up (Stabileo's default frame). Forces kN, moments kN*m.".into(),
        "# Loads the pipe exerts on each support. A pasted node that lands on an existing node is welded to it.".into(),
    ];
    if o != [0.0; 3] {
        out.push(format!(
            "# Coordinates are plant coordinates minus the origin ({}, {}, {}) m.",
            o[0], o[1], o[2]
        ));
    }
    if !sheet.superposable {
        out.push(
            "# One-way or friction supports: the categories are not strictly superposable.".into(),
        );
    }
    out.push(String::new());
    out.push("# Nodes: id x y z".into());
    for (i, s) in sheet.supports.iter().enumerate() {
        out.push(format!(
            "node {} {} {} {} # {} {}",
            i + 1,
            num(s.position_m[0] - o[0]),
            num(s.position_m[1] - o[1]),
            num(s.position_m[2] - o[2]),
            s.tag.replace('#', ""),
            s.support_type
        ));
    }
    out.push(String::new());
    out.push("# Load cases: id type name".into());
    let exported: Vec<(usize, &SheetLoadCase)> = sheet
        .cases
        .iter()
        .enumerate()
        .filter(|(_, c)| !c.reference)
        .collect();
    for (n, (_, c)) in exported.iter().enumerate() {
        let alternatives = if matches!(
            c.category,
            SheetCategory::OperatingDead | SheetCategory::EmptyDead
        ) {
            " alternatives=\"piping-dead-load\""
        } else {
            ""
        };
        out.push(format!(
            "case {} {} {} category={}{}",
            n + 1,
            stabileo_case_type(c),
            q(&format!("{}: {}", c.id, c.name)),
            q(c.action_category.as_deref().unwrap_or("other")),
            alternatives
        ));
    }
    out.push(String::new());
    out.push("# Loads: type id fields".into());
    let mut load_id = 0;
    for (n, (col, _)) in exported.iter().enumerate() {
        for (i, s) in sheet.supports.iter().enumerate() {
            let l = s.loads[*col];
            if l.iter().all(|v| v.abs() < STABILEO_ZERO) {
                continue;
            }
            load_id += 1;
            out.push(format!(
                "load nodal3d {load_id} nodeId={} fx={} fy={} fz={} mx={} my={} mz={} caseId={}",
                i + 1,
                num(l[0]),
                num(l[1]),
                num(l[2]),
                num(l[3]),
                num(l[4]),
                num(l[5]),
                n + 1
            ));
        }
    }
    out.join("\n") + "\n"
}

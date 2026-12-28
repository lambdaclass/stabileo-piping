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

use std::collections::{BTreeMap, HashMap, HashSet};

use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{SolverInput3D, SolverLoad3D};
use piping_ir::{Fluid, NodeId, OperatingCondition, PipingNetwork, SupportKind, Vec3};
use serde::{Deserialize, Serialize};

use crate::check::aggregate_reactions;
use crate::compiler::{compile_network, CompiledModel};
use crate::springs::with_springs_locked;
use crate::occasional::{
    lifted_rests, occasional_solutions, OccasionalLoadCase, OccasionalStressResult,
};
use crate::support_contact::{
    solve_contact_3d, ContactInput3D, ContactState, GapContactInfo, GapElement, GapStateEntry,
};
use crate::StressOptions;

pub use crate::stabileo_export::stabileo_fragment;

/// Schema tag of the serialized sheet (the JSON exchange form).
pub const SUPPORT_LOAD_SHEET_SCHEMA: &str = "piping-support-loads/2";

/// Direction of the actions in the serialized support load sheet.
pub const SUPPORT_LOAD_SIGN: &str = "Forces and moments exerted by the pipe on the support (load on the structure), the opposite of the restraint reaction on the pipe.";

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

/// One occasional case for the sheet: a load case to solve, or the result of an occasional
/// command already run on the same network and condition (`solveOccasional`, `solveWindAsce7`,
/// `solveSeismicAsce7`, `solveCirsocWind`, `solveCirsocSeismic`). Give exactly one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetOccasionalCase {
    #[serde(default)]
    pub kind: OccasionalKind,
    /// Uniform acceleration and nodal forces, solved here like `solveOccasional`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_case: Option<OccasionalLoadCase>,
    /// A computed occasional result: its pure occasional reactions (`occForceKn`,
    /// `occMomentKnm`) are the column, as that command computed them (the same linear,
    /// bilateral model). The only way to bring in loads that are not a uniform acceleration or
    /// nodal forces, such as distributed wind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<OccasionalStressResult>,
}

impl SheetOccasionalCase {
    /// A load case to solve.
    pub fn solve(kind: OccasionalKind, load_case: OccasionalLoadCase) -> Self {
        Self { kind, load_case: Some(load_case), result: None }
    }

    /// The reactions of an occasional result already computed.
    pub fn from_result(kind: OccasionalKind, result: OccasionalStressResult) -> Self {
        Self { kind, load_case: None, result: Some(result) }
    }
}

/// Options of [`support_load_sheet`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SupportLoadSheetOptions {
    /// Density of the test medium (kg/m³) for `Dt`. Default: water at 20 °C. The network has
    /// no hydrotest data of its own, so this is the only source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub test_density_kg_m3: Option<f64>,
    /// Leave the spring hangers free in `Dt` (rate and preset, as in operation). Default
    /// `false`: each hanger is locked at its installed position for the test, as its travel
    /// stops are meant to be, so it carries the whole test weight that reaches it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub springs_free_in_test: bool,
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

/// State of a vertical bearing in one independently solved reference case.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SeatState {
    Open,
    Closed,
    Unknown,
}

/// The pipe's +Z bearing only. A guide or stop can engage another face while
/// the pipe is off its seat. Opening is measured relative to the moving base.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VerticalSeat {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap_id: Option<usize>,
    pub operating: SeatState,
    pub sustained: SeatState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operating_opening_m: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sustained_opening_m: Option<f64>,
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
    /// User-specified stiffness applied to both axial faces of this line stop, in kN/m.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_stop_stiffness_kn_m: Option<f64>,
    /// Largest component of `Do + So + Af + Ff − OPE` (kN or kN·m): zero where the support
    /// states of the installed and held frictionless sustained solves agree.
    /// Lift-off or seating can redistribute loads even to other supports.
    pub closure_residual: f64,
    /// Installed SUS and OPE, never a difference category or a component envelope.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical_seat: Option<VerticalSeat>,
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
    /// Bilinear reactions computed on the initial slope have diagnostic value only.
    /// Require an explicit value even when false. Older sheets lack this evidence.
    pub initial_stiffness_only: bool,
    pub test_density_kg_m3: f64,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
}

// The exporter writes categories and deliberately omits solved totals.
// Validate all three labels together before indexing a user-supplied sheet.
impl SheetLoadCase {
    fn consistent_column(&self) -> bool {
        use SheetCategory::*;
        let indexed = |prefix: &str| {
            self.id.strip_prefix(prefix).is_some_and(|suffix| {
                !suffix.is_empty() && !suffix.starts_with('0') && suffix.bytes().all(|b| b.is_ascii_digit())
            })
        };
        let (matches_id, action) = match self.category {
            OperatingDead => (self.id == "Do", Some("permanent")),
            EmptyDead => (self.id == "De", Some("permanent")),
            TestDead => (self.id == "Dt", Some("other")),
            OtherSustained => (self.id == "So", Some("other")),
            ThermalAnchor => (self.id == "Af", Some("thermal")),
            Friction => (self.id == "Ff", Some("other")),
            Wind => (indexed("W"), Some("wind")),
            Seismic => (indexed("E"), Some("seismic")),
            OtherOccasional => (indexed("Occ"), Some("other")),
            OperatingTotal => (self.id == "OPE", None),
            SustainedTotal => (self.id == "SUS", None),
        };
        matches_id && self.reference == action.is_none() && self.action_category.as_deref() == action
    }
}

impl SupportLoadSheet {
    /// An envelope or a structural load file cannot retain the diagnostic state.
    pub fn transfer_issue(&self) -> Option<&'static str> {
        if self.schema != SUPPORT_LOAD_SHEET_SCHEMA {
            Some("Unsupported support sheet schema. Recalculate before transferring loads.")
        } else if !self.converged {
            Some("Support contact did not converge. Recalculate before transferring loads.")
        } else if self.initial_stiffness_only {
            Some(crate::BILINEAR_LIMITATION)
        } else if self.axes.vertical_axis != "Z" || self.axes.up != [0.0, 0.0, 1.0]
            || self.sign_convention != SUPPORT_LOAD_SIGN
        {
            Some("Inconsistent support axes or load sign convention. Recalculate the sheet.")
        } else if [("force", "kN"), ("moment", "kN·m"), ("length", "m")]
            .iter().any(|(k, unit)| self.units.get(*k).map(String::as_str) != Some(*unit))
        {
            Some("Inconsistent support units. Expected kN, kN·m and m.")
        } else {
            let mut columns = HashSet::new();
            if self.cases.is_empty() || self.cases.iter().any(|c| !columns.insert(&c.id) || !c.consistent_column()) {
                return Some("Missing, duplicate or inconsistent load case or reference total.");
            }
            let mut nodes = HashSet::new();
            for row in &self.supports {
                if !nodes.insert(row.node_id) {
                    return Some("Duplicate support node in load sheet.");
                }
                if row.loads.len() != self.cases.len() {
                    return Some("Incorrect number of loads for the support sheet cases.");
                }
                if !row.position_m.iter().chain(row.loads.iter().flatten()).all(|v| v.is_finite()) {
                    return Some("Non-finite support position or load.");
                }
            }
            None
        }
    }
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
/// state, with no friction in this load category.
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
            max_iter: Some(crate::support_contact::contact_max_iter(gaps.len())),
            tolerance: Some(1e-7),
            max_flips: Some(6),
            initial_state: Some(initial),
            freeze_state: freeze,
            settle_gaps: settle,
            certify: false,
        })
        .map_err(|err| format!("{label}: {err}"))?;
        for d in &r.diagnostics {
            if d != "No contact oscillations detected." {
                warnings.push(format!("{label}: {d}"));
            }
        }
        if !r.converged {
            warnings.push(format!("{label}: the contact solve {}", r.refusal()));
        }
        (r.results, r.gap_status, Some(r.state), r.converged)
    } else {
        let result = solve_3d(input).or_else(|err| {
            let result = crate::relative_tee::retry(input, err)?;
            warnings.push(format!("{label}: {}", crate::relative_tee::NOTE));
            Ok(result)
        }).map_err(|err: String| format!("{label}: {err}"))?;
        (result, Vec::new(), None, true)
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

fn seat_sample(info: Option<&GapContactInfo>, settled: bool) -> (SeatState, Option<f64>) {
    let Some(g) = info.filter(|g| settled && !g.frozen && g.displacement.is_finite()) else {
        return (SeatState::Unknown, None);
    };
    // The seat always has zero initial clearance. Never infer contact from
    // the reaction, which can vanish at a closed, unloaded bearing.
    match g.status.as_str() {
        "closed" => (SeatState::Closed, Some(0.0)),
        "open" => (SeatState::Open, Some(g.displacement.max(0.0))),
        _ => (SeatState::Unknown, None),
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
/// - `SUSi₀` repeats the installed sustained solve without friction. The reference
///   column `SUS` and gap records still come from `SUSi` with actual friction.
/// - `Do` = weight and spring presets alone, with the normal states of `SUSi₀` held
///   and no friction. With no other sustained load, `Do = SUSi₀`.
/// - `De`, `Dt` = the weight with empty pipe and with the test medium, each solved like `SUSi`
///   (installed state, free to settle) on its own.
/// - `So` = `SUSi₀ − Do`, only when there are external sustained forces or Bourdon elongation.
/// - `Af` = `OPE₀ − SUSh₀`: the operating solve without friction minus the sustained solve
///   without friction in the support state of `OPE₀` held (horizontal guides and stops free to
///   settle), the same held state the stress check uses for S_E. Thermal, pressure
///   elongation, imposed displacements and operating-only forces, frictionless.
/// - `Ff` = `OPE − OPE₀`: the operating solve with friction minus the one without.
/// - `W`, `E`, other occasional: the pure occasional solve with linear (bilateral) supports,
///   as `solve_occasional`; rests that would lift off are listed in `warnings`.
///
/// So `Do + So + Af + Ff = OPE + (SUSi₀ − SUSh₀)`: the sum is the operating load wherever the
/// installed and the held operating support states agree (`closure_residual` says where not).
/// Without nonlinear supports every case is linear and the categories superpose exactly.
pub fn support_load_sheet(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    sheet: &SupportLoadSheetOptions,
) -> Result<SupportLoadSheet, String> {
    // The structural fragment contains loads without the originating verdict.
    // A verified overload still has usable reactions. A failed verification
    // (including a legacy result without a flag) must not cross that boundary.
    for result in sheet.occasional.iter().filter_map(|case| case.result.as_ref()) {
        if !result.verified || !result.unverified_sif_nodes.is_empty() || !result.ignored_bend_nodes.is_empty() {
            return Err(format!(
                "Unverified occasional result '{}'. Review the solver warnings and recalculate before transferring support loads.",
                result.case_name
            ));
        }
    }
    let test_density = sheet
        .test_density_kg_m3
        .unwrap_or_else(|| Fluid::water_20c().density_kg_m3);
    if !(test_density.is_finite() && test_density >= 0.0) {
        return Err(format!(
            "Test medium density must be finite and not negative, got {test_density}"
        ));
    }
    let c = compile_network(net, cond, opts)?;
    // Earlier engines could return verified=true with unresolved factors or ignored radii.
    // Check the receiving model before accepting a precomputed result.
    let precomputed = sheet.occasional.iter().any(|oc| oc.result.is_some());
    if precomputed && !c.ignored_bend_nodes.is_empty() {
        let nodes = c.ignored_bend_nodes.iter().map(|n| format!("N{n}")).collect::<Vec<_>>();
        return Err(format!(
            "Unverified occasional result. Review ignored bend radii at {} before transferring support loads.",
            nodes.join(", ")
        ));
    }
    if precomputed && !c.unverified_sif_nodes.is_empty() {
        let nodes = c.unverified_sif_nodes.iter().map(|n| format!("N{n}")).collect::<Vec<_>>();
        return Err(format!(
            "Unverified occasional result. Review stress intensification factors at {} before transferring support loads.",
            nodes.join(", ")
        ));
    }
    crate::compiler::check_operating_movements(net, &cond.id, &c)?;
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
    ).map_err(|err| crate::seat_balance::explain(&c, err))?;
    // Ff already includes the entire operating friction contribution. Using
    // SUSi here would add sustained friction a second time and could even
    // freeze a pressure-induced slip direction into the weight-only solve.
    let installed_zero = if has_friction {
        Some(solve(
            &c,
            &c.sus_input,
            &zero,
            Start::Seated,
            Preset::Sustained,
            "SUS (installed, mu = 0)",
            &mut warnings,
        ).map_err(|err| crate::seat_balance::explain(&c, err))?)
    } else {
        None
    };
    let sus_i0 = installed_zero.as_ref().unwrap_or(&sus_i);
    let other_sustained = c.sus_input.loads.len() != c.dead_loads.len();
    let d_o = if other_sustained {
        let start = match &sus_i0.state {
            Some(s) => Start::Frozen(s.clone()),
            None => Start::Seated,
        };
        Some(solve(
            &c,
            &with_loads(&c.sus_input, &c.dead_loads),
            &zero,
            start,
            Preset::Sustained,
            "Do",
            &mut warnings,
        )?)
    } else {
        None
    };
    let d_o_rxn = d_o.as_ref().map_or(&sus_i0.rxn, |s| &s.rxn);

    // Empty and test-filled weight, each in its own installed state.
    let lock_springs = !sheet.springs_free_in_test;
    let has_springs = net
        .nodes
        .iter()
        .any(|n| matches!(n.support, SupportKind::Spring { .. }));
    let dead_of = |density: f64,
                   name: &str,
                   label: &str,
                   locked: bool,
                   warnings: &mut Vec<String>|
     -> Result<Solved, String> {
        let mut net_d = with_contents(net, density, name);
        if locked {
            net_d = with_springs_locked(net_d);
        }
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
    let d_e = dead_of(0.0, "Empty", "De", false, &mut warnings)?;
    let d_t = dead_of(test_density, "Test medium", "Dt", lock_springs, &mut warnings)?;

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
            None
        }
        // Linear model: one sustained solve.
        None => None,
    };
    let sus_h0_rxn = sus_h0.as_ref().map_or(&sus_i0.rxn, |s| &s.rxn);

    // Occasional cases.
    let mut occ = Vec::new();
    let (mut n_w, mut n_e, mut n_o) = (0, 0, 0);
    for oc in &sheet.occasional {
        let (name, method, rxn) = match (&oc.load_case, &oc.result) {
            (Some(load_case), None) => {
                let sol = occasional_solutions(net, cond, load_case, opts)?;
                for id in lifted_rests(net, &sol) {
                    warnings.push(format!(
                        "{}: the rest at node {id} lifts off under SUS ± OCC or OPE ± OCC; the linear occasional solve holds it both ways",
                        load_case.name
                    ));
                }
                (
                    load_case.name.clone(),
                    "Pure occasional solve (no weight) with linear, bilateral supports and no friction, as solveOccasional".to_string(),
                    aggregate_reactions(&sol.occ.reactions, &sol.compiled.ground_to_pipe),
                )
            }
            (None, Some(result)) => {
                if !result.signed_reactions {
                    return Err(format!(
                        "Support transfer requires signed reactions for '{}'. Recalculate older cases. Spectrum amplitudes cannot be transferred as simultaneous loads.",
                        result.case_name
                    ));
                }
                match &result.network_fingerprint {
                    Some(fp) if *fp != crate::occasional::network_fingerprint(net) => {
                        return Err(format!(
                            "occasional result '{}' was computed on another model, or before this one was edited: solve it again on this network",
                            result.case_name
                        ));
                    }
                    Some(_) => {}
                    None => warnings.push(format!(
                        "{}: the occasional result carries no network fingerprint, so it cannot be confirmed to belong to this model; only its reaction nodes were checked",
                        result.case_name
                    )),
                }
                let rxn: RxnMap = result
                    .reactions
                    .iter()
                    .map(|r| (r.node_id, (r.occ_force_kn, r.occ_moment_knm)))
                    .collect();
                for (&id, (f, m)) in &rxn {
                    let carries = f.iter().chain(m).any(|v| v.abs() > 1e-9);
                    if net
                        .node(id)
                        .is_none_or(|n| n.support == SupportKind::Free && carries)
                    {
                        return Err(format!(
                            "occasional result '{}' has a reaction at node {id}, which is not a support of this network: was it computed on another model?",
                            result.case_name
                        ));
                    }
                }
                warnings.extend(
                    result
                        .warnings
                        .iter()
                        .map(|w| format!("{}: {w}", result.case_name)),
                );
                (
                    result.case_name.clone(),
                    "Pure occasional reactions of the given occasional result (linear, bilateral supports, no friction), taken as computed".to_string(),
                    rxn,
                )
            }
            _ => {
                return Err(
                    "each occasional case of the sheet takes either loadCase or result".into(),
                )
            }
        };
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
            case(&id, category, &name, &method, Some(action)),
            rxn,
        ));
    }

    let mut cases = vec![
        case(
            "Do",
            SheetCategory::OperatingDead,
            "Operating dead load (pipe + contents + insulation)",
            if other_sustained {
                "Weight and spring presets without friction, holding the installed frictionless sustained contact pattern"
            } else {
                "Sustained solve (weight and spring presets) without friction, installed support state"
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
            if !has_springs {
                "Weight filled with the test medium, installed support state"
            } else if lock_springs {
                "Weight filled with the test medium, installed support state; spring hangers locked at their installed position"
            } else {
                "Weight filled with the test medium and spring presets, installed support state; springs not locked"
            },
            Some("other"),
        ),
    ];
    if other_sustained {
        cases.push(case(
            "So",
            SheetCategory::OtherSustained,
            "Other sustained loads (external forces, pressure elongation)",
            "Installed sustained solve without friction minus Do, same contact pattern",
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

    // Weight and friction variants can seat an axial restraint that is open
    // in both reference totals. Use the face forces of each actual solve.
    for (label, state) in [
        ("OPE", Some(&ope)),
        ("SUS installed", Some(&sus_i)),
        ("De", Some(&d_e)),
        ("Dt", Some(&d_t)),
        ("Do", d_o.as_ref()),
        ("SUS installed, mu = 0", installed_zero.as_ref()),
        ("OPE, mu = 0", ope0.as_ref()),
        ("SUS held, mu = 0", sus_h0.as_ref()),
    ] {
        let Some(state) = state else { continue };
        for (node, entered) in c.loaded_line_stops(&state.gaps) {
            let case = format!("{} {label}", cond.id);
            warnings.push(crate::SolverDiagnostic::line_stop(net, node, entered, case).summary());
        }
    }
    let ope_gap: HashMap<usize, &GapContactInfo> = ope.gaps.iter().map(|g| (g.id, g)).collect();
    let sus_gap: HashMap<usize, &GapContactInfo> = sus_i.gaps.iter().map(|g| (g.id, g)).collect();
    let cold_spring = opts.cold_spring_fraction.clamp(0.0, 1.0);
    let initial_stiffness_only = crate::occasional::uses_initial_stop_stiffness(net);

    let mut supports = Vec::with_capacity(c.node_modulus_ratio.len());
    for (&node_id, &ratio) in &c.node_modulus_ratio {
        let node = net
            .node(node_id)
            .ok_or_else(|| format!("Missing node {node_id}"))?;
        let (kind, mu) = support_type(&node.support);
        let do_ = at(d_o_rxn, node_id);
        let so = minus(at(&sus_i0.rxn, node_id), do_);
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
        // The compiler's bearing inventory excludes vertical line stops,
        // even when one of their axial faces points along +Z.
        let vertical_seat = c.vertical_bearings.contains(&node_id).then(|| {
            let mut seats = node_gaps.iter().filter(|g| g.normal == [0., 0., 1.]);
            let gap_id = seats
                .next()
                .map(|g| g.gap_id)
                .filter(|_| seats.next().is_none());
            let (operating, operating_opening_m) = seat_sample(
                gap_id.and_then(|id| ope_gap.get(&id).copied()),
                ope.converged && !initial_stiffness_only,
            );
            let (sustained, sustained_opening_m) = seat_sample(
                gap_id.and_then(|id| sus_gap.get(&id).copied()),
                sus_i.converged && !initial_stiffness_only,
            );
            VerticalSeat {
                gap_id,
                operating,
                sustained,
                operating_opening_m,
                sustained_opening_m,
            }
        });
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
            line_stop_stiffness_kn_m: net.stress_data.line_stop_stiffness_kn_m.get(&node_id).copied(),
            operating_reaction_factor: (1.0 - 2.0 / 3.0 * cold_spring) * ratio,
            closure_residual,
            vertical_seat,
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
    if has_friction {
        notes.push("Do + So is the installed sustained load without friction. Ff includes all operating friction. The SUS reference includes sustained friction and can differ from Do + So.".into());
    } else {
        notes.push("No support has friction: Ff is zero.".into());
    }
    if sheet.occasional.is_empty() {
        notes.push("No wind or seismic case was given: W and E are omitted. Pass occasional cases (in the web, run a wind or seismic command) to add them.".into());
    }
    notes.push(format!(
        "Dt uses a test medium of {test_density} kg/m³ in every pipe (default: water at 20 °C)."
    ));
    if has_springs {
        notes.push(if lock_springs {
            "Dt: spring hangers are locked at their installed position (travel stops in), so each carries the whole test weight that reaches it. Remove the stops only after draining.".into()
        } else {
            "Dt: spring hangers are left free (rate and preset), as requested.".into()
        });
    }
    notes.push(
        "Raw reactions: ASME B31.3 §319.5.1 (1 − 2C/3)·Em/Ea is not applied to any case; each support lists that factor as operatingReactionFactor.".into(),
    );
    if c.ope_without_preset {
        notes.push("This condition's operating state is solved without spring presets, so Af includes their removal at the springs.".into());
    }
    let converged = [
        Some(&sus_i),
        installed_zero.as_ref(),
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

    if initial_stiffness_only {
        warnings.push(crate::BILINEAR_LIMITATION.into());
    }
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
        sign_convention: SUPPORT_LOAD_SIGN.into(),
        cases,
        supports,
        nonlinear_supports: nonlinear,
        superposable: !nonlinear,
        converged,
        initial_stiffness_only,
        test_density_kg_m3: test_density,
        notes,
        warnings,
    })
}

/// Schema tag of [`SupportLoadEnvelope`].
pub const SUPPORT_LOAD_ENVELOPE_SCHEMA: &str = "piping-support-load-envelope/1";

/// One case (column) of the envelope: the case of that id in every sheet that has it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeCase {
    pub id: String,
    pub name: String,
    pub reference: bool,
    /// Indices (into `SupportLoadEnvelope::conditions`) of the sheets that have this case.
    pub conditions: Vec<usize>,
}

/// Envelope of one support over the operating conditions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeSupport {
    pub node_id: NodeId,
    pub tag: String,
    pub support_type: String,
    /// Largest and smallest `[Fx, Fy, Fz, Mx, My, Mz]` per case, same order and sign as the
    /// sheets (by the pipe on the support).
    pub max: Vec<[f64; 6]>,
    pub min: Vec<[f64; 6]>,
    /// Condition index (into `SupportLoadEnvelope::conditions`) giving each `max` and `min`.
    pub max_condition: Vec<[usize; 6]>,
    pub min_condition: Vec<[usize; 6]>,
}

/// Support loads enveloped over the support load sheets of several operating conditions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportLoadEnvelope {
    /// [`SUPPORT_LOAD_ENVELOPE_SCHEMA`].
    pub schema: String,
    pub network_name: String,
    /// Condition ids, in the order of the sheets.
    pub conditions: Vec<String>,
    pub condition_names: Vec<String>,
    pub cases: Vec<EnvelopeCase>,
    pub supports: Vec<EnvelopeSupport>,
    pub notes: Vec<String>,
}

/// Envelopes support load sheets of the same network, one per operating condition: for each
/// support, case id and component, the largest and the smallest value over the sheets that
/// have that case, and which condition gives it.
///
/// The categories are enveloped one by one, so the max of `Af` and the max of `Ff` may come
/// from different conditions; to design for one state, read the `OPE` row, which is a solved
/// total. Nothing is added across cases.
pub fn support_load_envelope(sheets: &[SupportLoadSheet]) -> Result<SupportLoadEnvelope, String> {
    let first = sheets
        .first()
        .ok_or("the envelope needs at least one support load sheet")?;
    let mut ids = HashSet::new();
    for s in sheets {
        if let Some(issue) = s.transfer_issue() {
            return Err(format!("Cannot envelope {}. {issue}", s.condition_id));
        }
        if !ids.insert(&s.condition_id) {
            return Err(format!("Duplicate support sheet condition {}.", s.condition_id));
        }
        if s.network_name != first.network_name || s.supports.len() != first.supports.len()
            || s.supports.iter().zip(&first.supports).any(|(a, b)| {
                a.node_id != b.node_id || a.position_m != b.position_m || a.support_type != b.support_type
                    || a.line_stop_stiffness_kn_m != b.line_stop_stiffness_kn_m
            })
        {
            return Err(format!(
                "sheet of condition {} is not of the same network and supports as condition {}",
                s.condition_id, first.condition_id
            ));
        }
    }
    let mut cases: Vec<EnvelopeCase> = Vec::new();
    for (ci, s) in sheets.iter().enumerate() {
        for lc in &s.cases {
            match cases.iter_mut().find(|c| c.id == lc.id) {
                Some(c) => c.conditions.push(ci),
                None => cases.push(EnvelopeCase {
                    id: lc.id.clone(),
                    name: lc.name.clone(),
                    reference: lc.reference,
                    conditions: vec![ci],
                }),
            }
        }
    }
    let supports = first
        .supports
        .iter()
        .enumerate()
        .map(|(row, r)| {
            let mut e = EnvelopeSupport {
                node_id: r.node_id,
                tag: r.tag.clone(),
                support_type: r.support_type.clone(),
                max: vec![[f64::NEG_INFINITY; 6]; cases.len()],
                min: vec![[f64::INFINITY; 6]; cases.len()],
                max_condition: vec![[0; 6]; cases.len()],
                min_condition: vec![[0; 6]; cases.len()],
            };
            for (k, case) in cases.iter().enumerate() {
                for &ci in &case.conditions {
                    let s = &sheets[ci];
                    let col = s.cases.iter().position(|c| c.id == case.id).unwrap_or(0);
                    let v = s.supports[row].loads[col];
                    for (j, &x) in v.iter().enumerate() {
                        // A NaN load sticks (no comparison beats it) instead of leaving
                        // the ±∞ seeds behind.
                        if x.is_nan() {
                            e.max[k][j] = f64::NAN;
                            e.min[k][j] = f64::NAN;
                            e.max_condition[k][j] = ci;
                            e.min_condition[k][j] = ci;
                            continue;
                        }
                        if x > e.max[k][j] {
                            e.max[k][j] = x;
                            e.max_condition[k][j] = ci;
                        }
                        if x < e.min[k][j] {
                            e.min[k][j] = x;
                            e.min_condition[k][j] = ci;
                        }
                    }
                }
            }
            e
        })
        .collect();
    let mut notes = vec![
        "Each case is enveloped on its own over the conditions: maxima of different cases may come from different conditions. OPE is the solved operating total of each condition.".into(),
    ];
    if cases.iter().any(|c| c.conditions.len() != sheets.len()) {
        notes.push("Some cases appear in only some conditions; each is enveloped over the conditions that have it.".into());
    }
    Ok(SupportLoadEnvelope {
        schema: SUPPORT_LOAD_ENVELOPE_SCHEMA.into(),
        network_name: first.network_name.clone(),
        conditions: sheets.iter().map(|s| s.condition_id.clone()).collect(),
        condition_names: sheets.iter().map(|s| s.condition_name.clone()).collect(),
        cases,
        supports,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unloaded_closed_seat_is_distinct_from_a_missing_or_unsettled_solution() {
        let mut g = GapContactInfo {
            id: 1,
            status: "closed".into(),
            displacement: 0.,
            force: 0.,
            penetration: 0.,
            friction_force: 0.,
            friction_force_2: 0.,
            frozen: false,
        };
        assert_eq!(seat_sample(Some(&g), true), (SeatState::Closed, Some(0.)));
        let unknown = (SeatState::Unknown, None);
        assert_eq!(seat_sample(None, true), unknown);
        assert_eq!(seat_sample(Some(&g), false), unknown);
        g.frozen = true;
        g.status = "open".into();
        assert_eq!(seat_sample(Some(&g), true), unknown);
        g.frozen = false;
        g.displacement = f64::NAN;
        assert_eq!(seat_sample(Some(&g), true), unknown);
    }
}

//! ASME B31.3 / B31J piping stress analysis built on `dedaliano-engine`.

pub mod api610;
pub mod b31j;
pub mod cirsoc;
mod bilinear;
pub use bilinear::history::{review_load_path, History as LoadPathHistory};
mod check;
#[cfg(feature = "formal-bundle")]
pub mod formal_bundle;
pub mod recovery_bound;
mod compiler;
mod relative_tee;
mod seat_balance;
pub mod diagnostics;
pub mod diagrams;
pub mod dynamics;
pub mod external_pressure;
pub mod flange_design;
pub mod flanges;
pub mod hanger_design;
pub mod influence;
pub mod joints;
pub mod nozzles;
pub mod occasional;
pub mod pipeline_codes;
pub mod pressure_cycle;
pub mod rack_coupling;
pub mod screening;
pub mod rotation;
pub mod springs;
pub mod support_contact;
pub mod stabileo_export;
pub mod support_loads;
pub mod tee_comparison;
pub mod tee_direction;
pub mod tees;

#[cfg(any(test, feature = "commercial-review"))]
mod caesar_xml_bench;
#[cfg(feature = "commercial-review")]
pub use caesar_xml_bench::{compare_caesar_exports, compare_caesar_trial};
#[cfg(test)]
mod real_cii;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use piping_ir::{EdgeId, NodeId, OperatingCondition, PipingNetwork};

pub use b31j::b31j_bend_factors;
pub use hanger_design::{design_spring_hangers, HangerDesignResult, SizedHangerEntry};

/// Configuration options for ASME B31.3 piping stress analysis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressOptions {
    /// Retain the signed local inputs that attained each edge's S_L and S_E ratios.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub record_end_actions: bool,
    /// Corrosion, erosion, and mechanical wall allowance `c` (m).
    pub corrosion_allowance_m: f64,
    /// Mill under-tolerance fraction (e.g. `0.125` for 12.5%).
    pub mill_tolerance: f64,
    /// Quality factor `E` per ASME B31.3 Table A-1A (1.0 for seamless pipe).
    pub quality_factor_e: f64,
    /// Weld joint strength reduction factor `W` per ASME B31.3 para. 302.3.5.
    pub weld_factor_w: f64,
    /// ASME B31.3 §319.2.2(b)(4): when differences in elastic modulus within the system
    /// significantly affect the stress distribution, solve with each segment's modulus at its
    /// operating temperature and multiply the displacement stresses by E_a/E_m of the segment.
    /// Off (the default): every case at the reference modulus E_a (§319.4.4(a)).
    pub operating_moduli: bool,
    /// Override of the Table 304.1.1 `Y` coefficient. `-1.0` selects the material's
    /// value at the edge metal temperature. Custom grades default to `0.4`.
    pub y_coeff: f64,
    /// When the linear solver path is used, certify the 3D operating solve via interval Cholesky.
    pub certify_linear: bool,
    /// Model `Rest`, `Guide`, and `LineStop` supports as nonlinear gap/friction contact elements.
    pub use_nonlinear_contact: bool,
    /// Auto-detect ASME B31J tees at degree-3 nodes and inline reducers at OD transitions,
    /// applying per-end SIFs and the branch rotational flexibility on the run pipe surface, at the
    /// end of a rigid length from the run centerline (ASME B31J-2017 Figure 1-6).
    pub enable_tee_fittings: bool,
    /// Optional explicit ASME B31J branch connection declarations; undeclared tees default
    /// conservatively to `FabricatedTee` per B31J Table 1-1 Note (7).
    pub branch_specs: Vec<crate::tees::BranchSpec>,
    /// Isolated fitting assumptions for the paired XML review only.
    /// Never infer this from the target stresses or read it from ordinary solve options.
    #[serde(skip)]
    #[doc(hidden)]
    pub review_geometry: crate::tees::ReviewGeometry,
    /// Number of flanged or rigid ends (0, 1 or 2) of a bend, keyed by the edge that carries
    /// `bend_radius_m`, for the ASME B31J-2017 Table 1-1 Note (2) factor `c`. Overrides the
    /// count detected from adjacent valves and pumps. A positive count in an imported
    /// section must agree. Imported chords use their section's count even when zero.
    #[serde(deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub flanged_bend_ends: BTreeMap<EdgeId, u8>,
    /// Rigidize `EdgeKind::Valve` and `EdgeKind::Pump` sections by `100×` in the structural
    /// stiffness matrix while retaining nominal pipe dimensions for ASME B31.3 stress checks.
    pub rigidize_valves_and_pumps: bool,
    /// Include closed-end internal pressure (Bourdon) axial elongation strain in operating runs.
    pub enable_bourdon: bool,
    /// ASME B31.3 §319.5.1 cold spring fraction `C` in `[0.0, 1.0]`. Scales hot operating thermal
    /// reaction range by `(1 - 2/3 * C) * (Em / Ea)` without reducing expansion stress range `SE`.
    pub cold_spring_fraction: f64,
    /// When nonlinear friction contact supports exist, run both with friction and frictionless
    /// (`mu = 0`) and envelope governing edge stresses and support reactions.
    pub friction_envelope: bool,
    /// Optional per-edge internal pressure overrides (Pa), overriding `OperatingCondition::pressure_pa`.
    #[serde(deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub edge_pressures_pa: BTreeMap<EdgeId, f64>,
    /// Optional per-edge mean operating temperature overrides (°C), overriding `OperatingCondition::temperature_c`.
    #[serde(deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub edge_temperatures_c: BTreeMap<EdgeId, f64>,
    /// Per-edge pressure overrides (Pa) keyed by operating condition ID.
    /// Edges absent from a condition's map fall back to `edge_pressures_pa`.
    #[serde(
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_condition_edge_values"
    )]
    pub edge_pressures_pa_by_condition: BTreeMap<String, BTreeMap<EdgeId, f64>>,
    /// Per-edge metal temperature overrides (°C) keyed by operating condition ID.
    /// Edges absent from a condition's map fall back to `edge_temperatures_c`.
    #[serde(
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_condition_edge_values"
    )]
    pub edge_temperatures_c_by_condition: BTreeMap<String, BTreeMap<EdgeId, f64>>,
    /// Automatically evaluate API 610 Table 5 / Annex F nozzle checks on every `EdgeKind::Pump` edge.
    pub auto_check_api610: bool,
    /// Divide the straight pipes so that their vibration is resolved up to this frequency (Hz).
    /// The dynamic analyses set it from the modes they compute; it is not a user input.
    #[doc(hidden)]
    #[serde(skip)]
    pub span_mesh_hz: Option<f64>,
    /// Also check the pipe against a pipeline code (ASME B31.4 or B31.8).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pipeline_code: Option<pipeline_codes::PipelineCheckOptions>,
    /// Equation of ASME B31.3-2022 §302.3.5(d) for the allowable displacement stress range
    /// S_A. The default is eq. (1b), which adds `Sh − SL` to eq. (1a), as the Code allows.
    pub allowable_range_equation: AllowableRangeEquation,
    /// Sustained moment index of pipe bends and welding elbows. ASME B31.3-2022 §320.2 takes
    /// `max(0.75·i, 1)` "in the absence of more-applicable data"; its footnote 9 admits ASME
    /// B31J-2017 Table 1-1 General Note (d) as such data, which lets the index of a bend
    /// (Sketch 1.1) be its SIF. `true` uses the SIF for bends; other components keep
    /// `max(0.75·i, 1)`.
    pub bend_sustained_index_is_sif: bool,
    /// ASME B31J-2017 Table 1-1 Note (3): the in-plane and out-of-plane flexibility factors of
    /// a 90° bend as thick as its matching pipe "may be found from 1.3/h" instead of `1.65/h`.
    /// `false` keeps `1.65/h` for every bend.
    pub bend_k_90deg_note3: bool,
    /// ASME B31.3-2022 §302.3.6(a)(2): the line is in Elevated Temperature Fluid Service
    /// (metal temperature sustained at or above T_cr, para. 300.2) and its occasional loads are
    /// of short duration, no more than 10 h over the life of the system ((-c), the Appendix V
    /// creep usage limit for longer loads, is not evaluated). The occasional allowable of an
    /// edge at or above T_cr is then the lower of the strength reduction factor (1.0 for
    /// austenitic stainless, 0.8 otherwise) times 90 % of S_y(T) and four times S_h, in place of
    /// k·S_h. `false` keeps k·S_h everywhere.
    pub occasional_elevated_temperature_service: bool,
}

/// Allowable displacement stress range equation of ASME B31.3-2022 §302.3.5(d).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AllowableRangeEquation {
    /// Eq. (1a): `S_A = f·(1.25·Sc + 0.25·Sh)`.
    Eq1a,
    /// Eq. (1b): eq. (1a) plus `Sh − SL` when `Sh > SL`.
    #[default]
    Eq1b,
}

impl StressOptions {
    /// Whether the B31.3 checks solve at the segment operating moduli (`operating_moduli`).
    /// The pipeline codes rescale by their own segment modulus and always solve at E_a.
    pub fn uses_operating_moduli(&self) -> bool {
        self.operating_moduli && self.pipeline_code.is_none()
    }

    /// Allowable displacement stress range S_A (MPa) with the selected equation.
    pub(crate) fn allowable_range(&self, f: f64, sc_mpa: f64, sh_mpa: f64, sl_mpa: f64) -> f64 {
        match self.allowable_range_equation {
            // Eq. (1a) is eq. (1b) with no `Sh − SL` term, i.e. SL at Sh.
            AllowableRangeEquation::Eq1a => {
                b31j::allowable_displacement_range_mpa(f, sc_mpa, sh_mpa, f64::INFINITY)
            }
            AllowableRangeEquation::Eq1b => {
                b31j::allowable_displacement_range_mpa(f, sc_mpa, sh_mpa, sl_mpa)
            }
        }
    }

    /// Whether S_A takes the S_h − S_L credit of eq. (1b).
    pub(crate) fn allowable_credits_sustained(&self) -> bool {
        self.allowable_range_equation == AllowableRangeEquation::Eq1b
    }

    /// Sustained in-plane/out-of-plane moment index for a member end whose larger SIF is
    /// `i` (ASME B31.3-2022 §320.2); see [`Self::bend_sustained_index_is_sif`].
    pub(crate) fn sustained_index(&self, i: f64, is_bend: bool) -> f64 {
        if is_bend && self.bend_sustained_index_is_sif {
            i.max(1.0)
        } else {
            (0.75 * i).max(1.0)
        }
    }

    /// Flexibility factor of a bend after ASME B31J-2017 Table 1-1 Note (3), when selected:
    /// `k` computed from `1.65/h` becomes the one from `1.3/h` for a 90° bend. The factor
    /// `c` of Note (2) and the pressure divisor of Note (4) scale both alike.
    pub(crate) fn bend_flexibility(&self, k: f64, bend_angle_rad: Option<f64>) -> f64 {
        let right_angle = bend_angle_rad
            .is_some_and(|a| (a - std::f64::consts::FRAC_PI_2).abs() < 0.5_f64.to_radians());
        if self.bend_k_90deg_note3 && right_angle && k > 1.0 {
            (k * 1.3 / 1.65).max(1.0)
        } else {
            k
        }
    }
}

impl Default for StressOptions {
    fn default() -> Self {
        Self {
            record_end_actions: false,
            corrosion_allowance_m: 0.0,
            mill_tolerance: 0.125,
            quality_factor_e: 1.0,
            weld_factor_w: 1.0,
            operating_moduli: false,
            y_coeff: -1.0,
            certify_linear: true,
            use_nonlinear_contact: true,
            enable_tee_fittings: true,
            branch_specs: Vec::new(),
            review_geometry: Default::default(),
            flanged_bend_ends: BTreeMap::new(),
            rigidize_valves_and_pumps: true,
            enable_bourdon: false,
            cold_spring_fraction: 0.0,
            friction_envelope: false,
            edge_pressures_pa: BTreeMap::new(),
            edge_temperatures_c: BTreeMap::new(),
            edge_pressures_pa_by_condition: BTreeMap::new(),
            edge_temperatures_c_by_condition: BTreeMap::new(),
            auto_check_api610: true,
            span_mesh_hz: None,
            pipeline_code: None,
            allowable_range_equation: AllowableRangeEquation::Eq1b,
            bend_sustained_index_is_sif: false,
            bend_k_90deg_note3: false,
            occasional_elevated_temperature_service: false,
        }
    }
}

fn deserialize_condition_edge_values<'de, D>(
    deserializer: D,
) -> Result<BTreeMap<String, BTreeMap<EdgeId, f64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct EdgeValues(
        #[serde(deserialize_with = "piping_ir::model::deserialize_id_map")] BTreeMap<EdgeId, f64>,
    );

    Ok(piping_ir::model::deserialize_condition_map::<_, EdgeValues>(deserializer)?
        .into_iter()
        .map(|(id, values)| (id, values.0))
        .collect())
}

/// Component that gives the stress intensification factors reported for an edge
/// (`EdgeStressResult::sif_in_plane` / `sif_out_plane`, the largest over the edge).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SifSource {
    /// Straight pipe with no fitting at its ends: i = 1.
    #[default]
    StraightPipe,
    /// Pipe bend or welding elbow, ASME B31J-2017 Table 1-1 item 1.1, with the Note (2) factor
    /// c when `flanged_ends > 0`.
    Bend { flanged_ends: u8 },
    /// Miter bend of `joints` joints, ASME B31J-2017 Table 1-1 item 1.2 (`closely_spaced`) or
    /// 1.3, with the Note (2) factor c when `flanged_ends > 0` (item 1.2 only).
    Miter { joints: u32, closely_spaced: bool, flanged_ends: u8 },
    /// Branch connection at `node_id`, ASME B31J-2017 Table 1-1 items 2.1–2.6: the run legs
    /// (`branch == false`) or the branch leg. `branch_type` is `None` when undeclared (evaluated
    /// as item 2.3 per Note (7)).
    Tee {
        node_id: NodeId,
        branch: bool,
        branch_type: Option<piping_ir::BranchType>,
    },
    /// Concentric or eccentric reducer at `node_id`, ASME B31J-2017 Table 1-1 item 3.1.
    Reducer { node_id: NodeId },
    /// Flange joint at `node_id`, ASME B31J-2017 Table 1-1 items 4.3–5.1.
    Flange { node_id: NodeId },
}

/// Inputs at the solver member end selected by the stress ratio comparison.
/// Solver node numbers include generated stations and need not be piping node IDs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressEnd {
    pub element_id: usize,
    pub start: bool,
    pub solver_node_id: usize,
    pub condition_id: String,
    pub frictionless_repeat: bool,
    /// For a pair the input is the first displacement action minus this second one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtract_condition_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtract_frictionless_repeat: Option<bool>,
    /// Positive in tension, before adding any pressure thrust.
    pub axial_kn: f64,
    /// Signed local torsion, My and Mz.
    pub moments_knm: [f64; 3],
    /// Added to axial_kn in S_L only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pressure_thrust_kn: Option<f64>,
    pub area_m2: f64,
    pub section_modulus_m3: f64,
    /// Actual indices for axial, in-plane bending, out-of-plane bending and torsion.
    pub indices: [f64; 4],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_plane_yz: Option<[f64; 2]>,
    /// Final multiplier on stress. Paired ranges already include both modulus scales.
    pub stress_scale: f64,
}

/// Governing ASME B31.3 stress check results for one `PipingEdge`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStressResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sl_end: Option<Box<StressEnd>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub se_end: Option<Box<StressEnd>>,
    pub edge_id: EdgeId,
    pub sl_mpa: f64,
    pub sh_mpa: f64,
    pub sl_ratio: f64,
    pub se_mpa: f64,
    pub sa_mpa: f64,
    pub se_ratio: f64,
    pub pressure_thickness_ok: bool,
    pub flexibility_factor_k: f64,
    pub sif_in_plane: f64,
    pub sif_out_plane: f64,
    /// Component that gives `sif_in_plane` / `sif_out_plane`.
    #[serde(default)]
    pub sif_source: SifSource,
    /// ASME B31.3 §304.1.2 / §304.2.1 pressure design thickness check of the governing
    /// condition (`None` when the input lies outside the thin-wall equations).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure_design: Option<flanges::PressureDesign>,
    /// ASME B31.3 §304.2.3 pressure design of a miter bend on this edge, for the condition
    /// with the smallest margin P_m / P.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub miter_pressure: Option<flanges::MiterPressureDesign>,
    /// ASME B31.3 §304.1.3 / BPVC VIII-1 UG-28(c) check under negative gauge pressure, for
    /// the condition with the smallest margin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_pressure: Option<external_pressure::ExternalPressureCheck>,
    pub governing_ratio: f64,
    /// Whether the operating and installation metal temperatures lie within the material's
    /// ASME B31.3 Table A-1M limits. Outside them the tabulated allowables do not apply.
    #[serde(default = "default_true")]
    pub temperature_within_limits: bool,
    /// Certified upper bound on `governing_ratio` (see [`StressCertificate::max_ratio_upper_bound`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub governing_ratio_upper_bound: Option<f64>,
    /// With several operating conditions: the two states whose difference gives `se_mpa`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub se_range: Option<ExpansionRange>,
    /// Support state whose sustained case gives `sl_mpa`, when a support changes state between
    /// installation and operation (ASME B31.3 §302.3.5(d): S_L is the maximum over all support
    /// conditions). `None` when every support has the same state in both.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sl_support_state: Option<SustainedSupportState>,
    /// S_L (MPa) of the installed support state alone, when a support changes state between
    /// installation and operation (`None` otherwise, where it equals `sl_mpa`). It is the
    /// sustained stress of a sustained case solved on its own, as CAESAR II's SUS case
    /// reports it; `sl_mpa` is the larger of it and the held operating state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sl_installed_mpa: Option<f64>,
    /// Sustained state subtracted from the operating case in the range that gives `se_mpa`,
    /// when a support changes state between installation and operation: S_E is the larger of
    /// the ranges against the installed and against the held sustained state. `None` when
    /// every support has the same state in both.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub se_support_state: Option<SustainedSupportState>,
    /// With several operating conditions: the equivalent number of full displacement cycles
    /// N of ASME B31.3 eq. (1d) that gives the stress range factor f of `sa_mpa`, when the
    /// smaller ranges raise it above the cycles of the greatest range S_E. `None` otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub se_equivalent_cycles: Option<u64>,
    /// The S_L credited in `sa_mpa` by ASME B31.3 eq. (1b). It belongs to the point where S_E
    /// governs, so it can differ from `sl_mpa`, the largest of the edge. `None` with eq. (1a),
    /// which takes no credit, and in results saved before this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sa_sustained: Option<AllowableSustained>,
}

impl EdgeStressResult {
    /// A low utilization cannot compensate for inadequate wall or an inapplicable allowable.
    pub fn wall_and_temperature_ok(&self) -> bool {
        self.pressure_thickness_ok && self.temperature_within_limits
    }
}

/// The sustained stress S_L in the allowable displacement stress range S_A of ASME B31.3
/// eq. (1b): the largest at that point over every operating condition and support state
/// (§302.3.5(d)).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AllowableSustained {
    pub sl_mpa: f64,
    /// Operating condition whose sustained case gives it.
    pub condition_id: String,
    /// Support state of that case, when its supports change state (see
    /// [`EdgeStressResult::sl_support_state`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub support_state: Option<SustainedSupportState>,
}

/// Support scenario of a sustained case (ASME B31.3 Appendix S, Example 2, Table S302.6.2).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SustainedSupportState {
    /// The vertical support state of the operating case held into the sustained case
    /// (Sustained Condition 3: supports lifted off in operation are inactive).
    Operating,
    /// The installed state: every support as it settles under the sustained loads alone
    /// (Sustained Condition 2).
    Installed,
}

/// The two states between which a displacement stress range S_E is taken: an operating
/// condition against the installed state, or two operating conditions against each other.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExpansionRange {
    /// Operating condition id at one end of the range; `None` is the installed state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_condition: Option<String>,
    /// Operating condition id at the other end.
    pub to_condition: String,
}

/// B31.3 edge stresses of one operating condition on its own, before the envelope over
/// conditions: S_L of its sustained case and S_E of its range against the installed state.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionStresses {
    pub condition_id: String,
    pub edges: Vec<EdgeStressResult>,
}

/// A pressure difference requiring review. Normally the pair is the effective
/// pressure used in each stress solve. If a common hydraulic value masked
/// the change, the pair is the underlying input and the common value is explicit.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RangePressure {
    pub from_pa: f64,
    pub to_pa: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_hydraulic_pa: Option<f64>,
}

/// Displacement stress range S_E of one edge between two operating conditions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RangeEdgeStress {
    pub edge_id: EdgeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure_change: Option<RangePressure>,
    pub se_mpa: f64,
    pub sa_mpa: f64,
    pub se_ratio: f64,
    /// Sustained state of the range (see [`EdgeStressResult::se_support_state`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub se_support_state: Option<SustainedSupportState>,
    /// S_L in `sa_mpa` (see [`EdgeStressResult::sa_sustained`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sa_sustained: Option<AllowableSustained>,
}

/// The displacement stress ranges of every edge between two operating conditions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionRangeStresses {
    /// Older numerical ranges without explicit verification always need review.
    #[serde(default)]
    pub verified: bool,
    pub from_condition: String,
    pub to_condition: String,
    pub edges: Vec<RangeEdgeStress>,
}

/// Support reactions computed for one operating condition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionReactions {
    pub condition_id: String,
    pub reactions: Vec<SupportReactionResult>,
}

fn default_true() -> bool {
    true
}

/// Sustained and operating support reactions at a supported pipe node.
///
/// Forces are in kN and moments in kN·m in global coordinates (reaction exerted
/// by the support on the pipe). The sustained reactions are those of the installed support
/// state. Operating reactions scale the thermal range `(OPE - SUS)` by
/// `(1 - 2/3 * C) * (Em / Ea)` per ASME B31.3 §319.5.1, with SUS in the operating support
/// state (`sus_held_force_kn` when a support changes state), so that the scaled range holds
/// no change of support state.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportReactionResult {
    pub node_id: NodeId,
    pub sus_force_kn: [f64; 3],
    pub sus_moment_knm: [f64; 3],
    pub ope_force_kn: [f64; 3],
    pub ope_moment_knm: [f64; 3],
    pub reaction_modulus_ratio: f64,
    /// Cold (ambient shutdown) support force when cold spring `C > 0` is applied (kN).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cold_force_kn: Option<[f64; 3]>,
    /// Cold (ambient shutdown) support moment when cold spring `C > 0` is applied (kN·m).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cold_moment_knm: Option<[f64; 3]>,
    /// Sustained force with the operating support state held into the sustained case, when a
    /// support changes state between installation and operation and the force here differs
    /// from `sus_force_kn`, which is always the installed state (CAESAR II's sustained case).
    /// See [`SustainedSupportState`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sus_held_force_kn: Option<[f64; 3]>,
    /// Sustained moment with the operating support state held (see `sus_held_force_kn`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sus_held_moment_knm: Option<[f64; 3]>,
}

/// Displacement of one point of the pipe in global axes (the network's, Z up).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NodalDisplacement {
    /// Translations [dx, dy, dz], m.
    pub translation_m: [f64; 3],
    /// Rotations [rx, ry, rz] about the global axes, rad (right-hand rule).
    pub rotation_rad: [f64; 3],
}

impl NodalDisplacement {
    /// `self - other`, component by component.
    pub fn minus(&self, other: &Self) -> Self {
        Self {
            translation_m: std::array::from_fn(|i| self.translation_m[i] - other.translation_m[i]),
            rotation_rad: std::array::from_fn(|i| self.rotation_rad[i] - other.rotation_rad[i]),
        }
    }
}

/// Point of a bend at which a displacement is reported. The bend corner node itself is not
/// part of the frame model (the arc replaces it), so a node with a bend radius is reported at
/// these three points instead.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BendPoint {
    /// Tangent point on the edge that carries `bend_radius_m` (the edge entering the corner).
    Near,
    /// Midpoint of the arc.
    Mid,
    /// Tangent point on the edge leaving the corner.
    Far,
}

/// Displacements of one point for one operating condition.
///
/// `sus` is the installed sustained state (CAESAR II's SUS), `ope` the operating case, and
/// `exp = ope - sus` the displacement range between them (CAESAR II's EXP). When a support
/// changes state between installation and operation, the sustained case with the operating
/// support state held is in `sus_held` and the range from it in `exp_held`: S_E is the larger
/// of the stress ranges from either state (see [`EdgeStressResult::se_support_state`]). Cold
/// spring does not scale displacements (ASME B31.3 §319.5.1 scales reactions only).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeDisplacementResult {
    /// Network node; for a bend point, the bend's corner node.
    pub node_id: NodeId,
    /// Set for the three points standing in for a bend corner, `None` for a network node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_point: Option<BendPoint>,
    /// Undeformed position in the network's coordinates (plant coordinates, Z up), m.
    pub position_m: [f64; 3],
    pub sus: NodalDisplacement,
    pub ope: NodalDisplacement,
    pub exp: NodalDisplacement,
    /// Sustained case with the operating support state held, only where it differs from `sus`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sus_held: Option<NodalDisplacement>,
    /// `ope - sus_held`, only where `sus_held` is set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exp_held: Option<NodalDisplacement>,
}

/// Nodal displacements of one operating condition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionDisplacements {
    pub condition_id: String,
    pub displacements: Vec<NodeDisplacementResult>,
}

/// A posteriori interval certification summary for linear 3D operating solves.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressCertificate {
    pub linear_certified: bool,
    pub abs_disp_bound_m: Option<f64>,
    pub rel_disp_bound: Option<f64>,
    pub note: String,
    /// Certified upper bound on `max_ratio`: the code check evaluated with every member force
    /// widened by its certified bound (both SUS and OPE certified). Covers the solver's
    /// floating-point error only, not modeling error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_ratio_upper_bound: Option<f64>,
}

/// Magnitudes of the unscaled support reaction at a bilinear stop.
/// A nodal resultant may include other restraints. Even below Fy this is only a screen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BilinearScreen {
    pub node_id: NodeId,
    pub dof: usize,
    pub condition_id: String,
    pub frictionless_repeat: bool,
    /// Present only in a static backbone review. Signed motion in m or rad.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backbone: Option<BackboneMotion>,
    pub yield_load: Option<f64>,
    /// None if the threshold or either reaction is unavailable. A false value
    /// only covers the two sampled load states, not the path between them.
    pub at_or_above_yield: Option<bool>,
    pub sustained: Option<f64>,
    pub operating: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackboneMotion {
    pub sustained: f64,
    pub operating: f64,
    pub second_stiffness: f64,
}

pub const BILINEAR_LIMITATION: &str =
    "Bilinear restraints use initial stiffness only. Review nodal reactions against Fy and verify post-yield movement before sign-off.";

/// A warning or error that the structural solver attached to one of the solves behind a
/// result: conditioning, excessive displacement, equilibrium residual, or a limitation the
/// engine knows it has. Informational notes (solver path, timings) are left out.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SolverDiagnostic {
    /// The solves that reported it, e.g. `["OPE1 SUS", "OPE1 OPE"]`.
    pub cases: Vec<String>,
    /// The engine's stable code, e.g. `KnownIssue` or `ExcessiveDisplacement`.
    pub code: String,
    /// `warning` or `error`.
    pub severity: String,
    pub message: String,
}

impl SolverDiagnostic {
    /// `entered` is the user's axial stiffness (kN/m). Entering one changes the provenance,
    /// not the need for review.
    pub(crate) fn line_stop(net: &PipingNetwork, node: usize, entered: Option<f64>, case: String) -> Self {
        if let Some(k) = entered {
            return Self {
                cases: vec![case],
                code: "LineStopStiffnessInput".into(),
                severity: "warning".into(),
                message: format!(
                    "N{node} carries axial line-stop load calculated with the entered stiffness {k} kN/m (lineStopStiffnessKnM). The program has not verified this input. Check it against the stop, its attachment and the supporting structure, and review the stop and anchor reactions."
                ),
            };
        }
        let action = if net.stress_data.one_way_dofs.contains_key(&node) {
            "a one-way restraint load with an axial component"
        } else {
            "axial line-stop load"
        };
        Self {
            cases: vec![case],
            code: "LineStopStiffness".into(),
            severity: "warning".into(),
            message: format!(
                "N{node} carries {action}. The contact stiffness depends on support spacing and may understate the load compared with a rigid stop. Verify stop stiffness and anchor reactions independently."
            ),
        }
    }

    /// The engine's known-issue id, from the end of its message: `… (known issue #1446,
    /// LIN-SMALL-DISPLACEMENT)`.
    pub fn known_issue_id(&self) -> Option<&str> {
        let tail = self.message.trim_end().strip_suffix(')')?;
        let (_, rest) = tail.rsplit_once("(known issue #")?;
        Some(rest.split_once(", ")?.1.trim())
    }

    pub fn is_unverified_range(&self) -> bool {
        self.code == "UnverifiedOperatingRange"
    }

    /// Whether the numbers behind it may be wrong for this model, so that a passing check
    /// cannot be signed until someone reviews it: any solver error, a failed equilibrium or
    /// residual check, a stiffness that is not positive definite, displacements beyond the
    /// small-displacement range, and the modal basis and time-history issues the engine
    /// reports for every such run. Conditioning notes, local-axis notes and the like stay as
    /// notes: the interval certificate, when on, bounds the numerical error they warn about.
    /// Second-order amplification is a [`caution`](Self::is_caution), not a block: a hot
    /// straight run between anchors reaches it, and the program has no P-Delta solve to clear it.
    pub fn needs_review(&self) -> bool {
        if self.is_unverified_range()
            || matches!(self.code.as_str(), "LineStopStiffness" | "LineStopStiffnessInput")
        {
            return true;
        }
        self.severity == "error"
            || matches!(
                self.code.as_str(),
                "ExcessiveDisplacement" | "EquilibriumViolation" | "ResidualHigh" | "StiffnessNotPositiveDefinite"
            )
            || matches!(
                self.known_issue_id(),
                Some("LIN-SMALL-DISPLACEMENT" | "MD-ORTHOGONALITY" | "TH-RECIPROCITY")
            )
    }

    /// Axial compression above 7.5 % of the critical load: second-order effects may amplify the
    /// linear moments by more than 10 %. Shown to the engineer; it does not block sign-off.
    pub fn is_caution(&self) -> bool {
        self.known_issue_id() == Some("LIN-SECOND-ORDER")
    }

    /// One line for a list: the message and the solves it came from.
    pub fn summary(&self) -> String {
        format!("{} [{}]", self.message, self.cases.join(", "))
    }
}

/// Adds the warnings and errors of one solve to `into`, merging repeats of the same code and
/// message across solves into one entry that lists every case.
pub(crate) fn merge_solver_diagnostics(
    into: &mut Vec<SolverDiagnostic>,
    case: &str,
    diagnostics: &[dedaliano_engine::types::StructuredDiagnostic],
) {
    use dedaliano_engine::types::Severity;
    for d in diagnostics {
        let severity = match d.severity {
            Severity::Info => continue,
            Severity::Warning => "warning",
            Severity::Error => "error",
        };
        let code = format!("{:?}", d.code);
        match into.iter_mut().find(|e| e.code == code && e.message == d.message) {
            Some(e) if !e.cases.iter().any(|c| c == case) => e.cases.push(case.to_string()),
            Some(_) => {}
            None => into.push(SolverDiagnostic {
                cases: vec![case.to_string()],
                code,
                severity: severity.to_string(),
                message: d.message.clone(),
            }),
        }
    }
}

/// Adds `from` to `into`, merging entries with the same code and message.
pub(crate) fn absorb_solver_diagnostics(into: &mut Vec<SolverDiagnostic>, from: Vec<SolverDiagnostic>) {
    for d in from {
        match into.iter_mut().find(|e| e.code == d.code && e.message == d.message) {
            Some(e) => {
                for c in d.cases {
                    if !e.cases.contains(&c) {
                        e.cases.push(c);
                    }
                }
            }
            None => into.push(d),
        }
    }
}

/// Simultaneous global pipe-on-equipment vectors, kept before any envelopes.
/// A missing pump edge denotes an anchor/flexible reaction available for explicit
/// vessel assignment, never an inferred vessel.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLoad {
    pub node_id: NodeId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pump_edge_id: Option<EdgeId>,
    pub operating: bool,
    pub basis: NozzleBasis,
    pub load: api610::Load6,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum NozzleBasis {
    Common,
    Held,
    Installed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLoadSet {
    pub condition_id: String,
    pub frictionless_repeat: bool,
    pub split_support_state: bool,
    pub converged: bool,
    pub initial_stiffness_only: bool,
    pub loads: Vec<NozzleLoad>,
}

/// Complete piping stress analysis output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressResult {
    /// Identity of the input network, independent of the stress options derived
    /// by a coupled solve. Older results lack this evidence and need a fresh solve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_fingerprint: Option<String>,
    /// The effective stress options, including overrides supplied by coupled analysis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options_fingerprint: Option<String>,
    pub converged: bool,
    /// Diagnostic reactions, retained separately for every condition and friction variant.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bilinear_screens: Vec<BilinearScreen>,
    /// Junctions where the automatic SIF check was skipped or used factors outside its limits.
    /// A passing numerical check does not clear these nodes for engineering sign-off.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub unverified_sif_nodes: BTreeSet<NodeId>,
    /// Declared bends compiled as straight corners in any solved condition or friction case.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub ignored_bend_nodes: BTreeSet<NodeId>,
    pub passed: bool,
    pub max_sl_ratio: f64,
    pub max_se_ratio: f64,
    pub max_ratio: f64,
    pub max_displacement_m: f64,
    pub edges: Vec<EdgeStressResult>,
    pub reactions: Vec<SupportReactionResult>,
    pub used_nonlinear_contact: bool,
    pub certificate: StressCertificate,
    pub warnings: Vec<String>,
    /// Warnings and errors of the structural solver behind this result, which the engine
    /// reports apart from its numbers. They need review before sign-off.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub solver_diagnostics: Vec<SolverDiagnostic>,
    /// Automatic API 610 Table 5 / Annex F pump nozzle checks for `EdgeKind::Pump` edges.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pump_checks: Vec<crate::api610::Api610PumpCheckResult>,
    /// OPE and SUS equipment loads per condition and friction variant, in kN and kN·m.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nozzle_load_sets: Vec<NozzleLoadSet>,
    /// Number of B31J tee branch junctions automatically detected during compilation.
    #[serde(default)]
    pub detected_tees: usize,
    /// Inclined B31J branches solved in their local principal directions.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub directional_tee_nodes: Vec<usize>,
    /// True when results represent the governing envelope of friction and frictionless (`mu = 0`) cases.
    #[serde(default)]
    pub friction_enveloped: bool,
    /// ASME B31.4 / B31.8 pipeline code check, when `StressOptions::pipeline_code` is set.
    /// It does not change `passed`, which stays the B31.3 verdict.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<pipeline_codes::PipelineCodeResult>,
    /// With several operating conditions: the condition whose solve `reactions`,
    /// `pump_checks` and `certificate` come from (the failing one, else the highest ratio).
    /// `edges` and the ratios are enveloped over every condition and every range between them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub governing_condition_id: Option<String>,
    /// With several operating conditions: the support reactions of each one, in input order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub condition_reactions: Vec<ConditionReactions>,
    /// Nodal displacements of every network node (and of the near, mid and far points of each
    /// bend, in place of its corner node), in global axes. With several operating conditions,
    /// those of `governing_condition_id`; every condition's are in `condition_displacements`.
    /// Under the friction envelope, those of the case with friction.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub displacements: Vec<NodeDisplacementResult>,
    /// With several operating conditions: the nodal displacements of each one, in input order.
    /// The range between two conditions is the difference of their `ope`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub condition_displacements: Vec<ConditionDisplacements>,
    /// With several operating conditions: the edge stresses of each one on its own, in input
    /// order (`edges` holds their envelope).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub condition_stresses: Vec<ConditionStresses>,
    /// With several operating conditions: the displacement stress range of every edge between
    /// each pair of conditions whose structural models match, in input order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub condition_ranges: Vec<ConditionRangeStresses>,
}

// Stream the typed network in its entirety, including clearance obstacles and
// structural overrides. Its maps are ordered. This FNV-1a change detector is
// versioned separately from the narrower occasional-load fingerprint.
fn solve_input_fingerprint(input: &impl Serialize) -> Option<String> {
    struct Fingerprint(u64);
    impl std::io::Write for Fingerprint {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            for &byte in bytes {
                self.0 = (self.0 ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
            }
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    let mut hash = Fingerprint(0xcbf2_9ce4_8422_2325);
    serde_json::to_writer(&mut hash, input).ok()?;
    Some(format!("v1:{:016x}", hash.0))
}

fn options_fingerprint(opts: &StressOptions) -> Option<String> {
    // Include the internal fields serde deliberately skips in public requests.
    let geometry = &opts.review_geometry;
    solve_input_fingerprint(&(
        opts, opts.span_mesh_hz, &geometry.reducers, &geometry.run_only,
        &geometry.plain, &geometry.bilateral_guides,
    ))
}

impl StressResult {
    /// Exact typed network at solve time, including vector order and labels.
    /// This detects accidental edits. It does not authenticate results or options.
    pub fn matches_network(&self, net: &PipingNetwork) -> bool {
        self.network_fingerprint.is_some() && self.network_fingerprint == solve_input_fingerprint(net)
    }

    /// Use the effective stress options from the solve. For a coupled evaluation
    /// these include hydraulic and thermal overrides computed by the caller.
    pub fn matches_options(&self, opts: &StressOptions) -> bool {
        self.options_fingerprint.is_some() && self.options_fingerprint == options_fingerprint(opts)
    }

    /// Check the ranges against the conditions and runs recorded in this result.
    /// Use [`Self::ranges_verified_for`] when the original model is available.
    pub fn ranges_verified(&self) -> bool {
        let n = self.condition_stresses.len();
        let expected = n.saturating_mul(n.saturating_sub(1)) / 2;
        if self.condition_ranges.len() != expected
            || self.solver_diagnostics.iter().any(SolverDiagnostic::is_unverified_range)
        {
            return false;
        }
        if n < 2 {
            // Single-condition and ambient solves omit the per-condition tables.
            return self.governing_condition_id.is_none()
                && self.condition_reactions.len() <= 1
                && self.condition_displacements.len() <= 1;
        }

        let order: BTreeMap<_, _> = self.condition_stresses.iter().enumerate()
            .map(|(i, c)| (c.condition_id.as_str(), i))
            .collect();
        let runs: BTreeSet<_> = self.edges.iter().map(|e| e.edge_id).collect();
        if order.len() != n || runs.is_empty() || runs.len() != self.edges.len() {
            return false;
        }
        // The envelope can increase a ratio through equivalent cycles, never
        // decrease the largest constituent ratio. Reject a stale lower value.
        let covered = |ratio: f64| ratio.is_finite() && ratio >= 0.0 && ratio <= self.max_ratio;
        if !self.condition_stresses.iter().all(|c| {
            c.edges.len() == runs.len()
                && c.edges.iter().all(|e| covered(e.sl_ratio) && covered(e.se_ratio))
                && c.edges.iter().map(|e| e.edge_id).collect::<BTreeSet<_>>() == runs
        }) {
            return false;
        }

        // Equal counts alone allow duplicate pairs or runs to hide missing ones.
        let mut seen = BTreeSet::new();
        self.condition_ranges.iter().all(|r| {
            let Some(&a) = order.get(r.from_condition.as_str()) else { return false };
            let Some(&b) = order.get(r.to_condition.as_str()) else { return false };
            r.verified
                && a < b
                && seen.insert((a, b))
                && r.edges.len() == runs.len()
                && r.edges.iter().all(|e| {
                    e.pressure_change.is_none()
                        && e.sa_mpa.is_finite() && e.sa_mpa > 0.0
                        && covered(e.se_ratio) && e.se_ratio == e.se_mpa / e.sa_mpa
                })
                && r.edges.iter().map(|e| e.edge_id).collect::<BTreeSet<_>>() == runs
        })
    }

    /// A truncated result can be internally consistent but cover a smaller model.
    pub fn ranges_verified_for(&self, net: &PipingNetwork) -> bool {
        if net.conditions.len() < 2 {
            return self.condition_stresses.len() < 2 && self.ranges_verified();
        }
        self.condition_stresses.iter().map(|c| &c.condition_id).eq(net.conditions.iter().map(|c| &c.id))
            && self.edges.len() == net.edges.len()
            && self.ranges_verified()
            && self.edges.iter().map(|e| e.edge_id).collect::<BTreeSet<_>>()
                == net.edges.iter().map(|e| e.id).collect::<BTreeSet<_>>()
    }

    /// Include warnings from older serialized evaluations without typed bend evidence.
    pub fn ignored_bends_for_review(&self) -> BTreeSet<NodeId> {
        let mut nodes = self.ignored_bend_nodes.clone();
        nodes.extend(self.warnings.iter().filter_map(|w| diagnostics::ignored_bend_warning_node(w)));
        nodes
    }

    /// A failed ratio remains a failure; a passing ratio cannot validate a missing junction SIF.
    pub fn sif_check(&self, edge: &piping_ir::PipingEdge, passed: bool) -> Option<bool> {
        let pending = self.unverified_sif_nodes.contains(&edge.from)
            || self.unverified_sif_nodes.contains(&edge.to);
        (!passed || !pending).then_some(passed)
    }
}

/// Solves sustained (`SUS`) and operating (`OPE`) 3D structural cases for a
/// `PipingNetwork` and evaluates ASME B31.3 stresses and support reactions.
pub fn solve_stress(net: &PipingNetwork, opts: &StressOptions) -> Result<StressResult, String> {
    solve_static(net, opts, false)
}

/// Diagnostic static backbone only. This cannot provide a design pass or a
/// bound on the nonlinear solution. Other commands retain the initial slope.
pub fn solve_bilinear_stress(net: &PipingNetwork, opts: &StressOptions) -> Result<StressResult, String> {
    if net.stress_data.bilinear_stops.values().all(Vec::is_empty) {
        return Err("No bilinear stops in this model. Reimport the source if needed.".into());
    }
    solve_static(net, opts, true)
}

fn solve_static(net: &PipingNetwork, opts: &StressOptions, backbone: bool) -> Result<StressResult, String> {
    // Seal only the completed public result, once for all conditions and friction variants.
    let mut result = solve_observed(net, opts, backbone, &mut |_| {})?;
    // Apply the geometry hold after selection of the governing numerical case.
    result.passed &= result.ignored_bend_nodes.is_empty();
    result.network_fingerprint = solve_input_fingerprint(net);
    result.options_fingerprint = options_fingerprint(opts);
    Ok(result)
}

// The comparison needs the original element actions, before reducing them to stress maxima.
// Observe the same solutions as the design check without re-solving or retaining solver inputs.
fn solve_observed(
    net: &PipingNetwork,
    opts: &StressOptions,
    backbone: bool,
    observe: &mut dyn FnMut(&[check::ConditionSolution]),
) -> Result<StressResult, String> {
    if net.conditions.is_empty() {
        let fallback = OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: net.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        };
        let mut res = check::solve_and_check_condition(net, &fallback, opts, backbone)?;
        res.warnings.push(
            "No operating conditions defined; evaluated at install temperature with zero pressure."
                .into(),
        );
        return Ok(res);
    }

    if net.conditions.len() == 1 {
        let sol = check::solve_solution(net, &net.conditions[0], opts, backbone)?;
        observe(std::slice::from_ref(&sol));
        return check::evaluate_solution(net, opts, &sol, None);
    }

    // Evaluate all operating conditions and return the governing condition (highest stress ratio).
    // Pipeline checks envelope each edge over the conditions and the unrestrained
    // displacement ranges between them.
    // So are the API 610 nozzle checks, pump by pump: a pump can be overloaded in a condition
    // that does not govern the pipe stress. The B31.3 edge stresses are enveloped over every
    // condition and every displacement range between two conditions (`check::envelope_conditions`).
    let mut sols = Vec::with_capacity(net.conditions.len());
    for cond in &net.conditions {
        let sol = check::solve_solution(net, cond, opts, backbone)?;
        sols.push(sol);
    }
    observe(&sols);
    // §302.3.5(d): S_L in the eq. (1b) S_A is the largest of every support condition.
    let mut floor_warnings = Vec::new();
    let floors = check::SustainedFloors::collect(net, opts, &sols, &mut floor_warnings)?;
    let mut runs = Vec::with_capacity(sols.len());
    for sol in sols {
        let res = check::evaluate_solution(net, opts, &sol, Some(&floors))?;
        runs.push((res, sol));
    }
    let mut governing_idx = 0;
    let mut pipeline: Option<pipeline_codes::PipelineCodeResult> = None;
    let mut pumps: Vec<api610::Api610PumpCheckResult> = Vec::new();
    for idx in 0..runs.len() {
        let res = &mut runs[idx].0;
        pipeline = check::envelope_pipeline(pipeline, res.pipeline.clone());
        for check in &res.pump_checks {
            let key = |c: &api610::Api610PumpCheckResult| (c.edge_id, c.label.clone());
            match pumps.iter_mut().find(|p| key(p) == key(check)) {
                Some(prev) => prev.include(check.clone()),
                None => pumps.push(check.clone()),
            }
        }
        let (res, prev) = (&runs[idx].0, &runs[governing_idx].0);
        if (!res.passed && prev.passed) || (res.passed == prev.passed && res.max_ratio > prev.max_ratio) {
            governing_idx = idx;
        }
    }
    let mut governing = check::envelope_conditions(net, opts, &runs, governing_idx, Some(&floors))?;
    for w in floor_warnings {
        if !governing.warnings.contains(&w) {
            governing.warnings.push(w);
        }
    }
    if let Some((pipeline_opts, result)) = opts.pipeline_code.as_ref().zip(pipeline.as_mut()) {
        pipeline_codes::evaluate_pipeline_ranges(net, pipeline_opts, &runs, result)?;
    }
    governing.pipeline = pipeline;
    for check in &pumps {
        if check.passed == Some(false) && check.condition_id != governing.pump_checks.iter().find(|p| p.edge_id == check.edge_id).and_then(|p| p.condition_id.clone()) {
            governing.warnings.push(format!(
                "API 610 check failed for pump '{}' in condition '{}' (ratio {:.3}), which does not govern the pipe stress.",
                check.label,
                check.condition_id.as_deref().unwrap_or("?"),
                check.ratio.unwrap_or(f64::INFINITY)
            ));
        }
    }
    governing.pump_checks = pumps;
    // A pump that fails, or cannot be evaluated, in any condition fails the check.
    if governing.pump_checks.iter().any(|p| p.passed != Some(true)) {
        governing.passed = false;
    }
    Ok(governing)
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::units::GRAVITY;
    use piping_ir::{
        lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode,
        SupportKind,
    };
    use std::collections::BTreeMap;

    fn a106_materials() -> BTreeMap<String, MaterialSpec> {
        let mut m = BTreeMap::new();
        m.insert("a106".into(), MaterialSpec::a106_gr_b());
        m
    }

    fn pipe_edge(id: usize, from: usize, to: usize, dn: u32, bend_radius_m: Option<f64>) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("P{id}")),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "a106".into(),
        }
    }

    #[test]
    fn straight_anchored_pipe_heated_to_200c_matches_exact_thermal_reaction_and_certifies() {
        let mat = MaterialSpec::a106_gr_b();
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");
        let install_t = 21.0;
        let ope_t = 200.0;

        let net = PipingNetwork {
            version: 1,
            name: "straight-anchored".into(),
            install_temperature_c: install_t,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: ope_t,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("A1".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 20.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("MID".into()),
                    position: [5.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("A2".into()),
                    position: [10.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let opts = StressOptions::default();
        let res = solve_stress(&net, &opts).expect("straight anchored solve");

        assert!(res.converged);
        assert!(!res.used_nonlinear_contact);
        assert!(
            res.certificate.linear_certified,
            "linear solve should be certified: {:?}",
            res.certificate
        );
        assert!(res.certificate.abs_disp_bound_m.is_some());

        // Analytical axial thermal reaction scaled by Em/Ea per ASME B31.3 §319.5.1:
        // F_th = Em * A * eps_th (kN, with Em in MPa -> * 1000 kN/m^2).
        let eps_th = mat.thermal_strain(install_t, ope_t);
        let em = mat.modulus_mpa(ope_t);
        let ea = mat.e_ambient();
        let expected_fx_kn = em * 1000.0 * dims.area_metal_m2 * eps_th;

        assert_eq!(res.reactions.len(), 2);
        let r1 = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
        let r3 = res.reactions.iter().find(|r| r.node_id == 3).unwrap();

        assert!(
            (r1.reaction_modulus_ratio - em / ea).abs() < 1e-12,
            "modulus ratio mismatch"
        );
        assert!(
            (r1.ope_force_kn[0] - expected_fx_kn).abs() / expected_fx_kn < 1e-6,
            "Node 1 axial reaction {} kN vs expected {} kN",
            r1.ope_force_kn[0],
            expected_fx_kn
        );
        assert!(
            (r3.ope_force_kn[0] + expected_fx_kn).abs() / expected_fx_kn < 1e-6,
            "Node 3 axial reaction {} kN vs expected {} kN",
            r3.ope_force_kn[0],
            -expected_fx_kn
        );
        assert!(
            (r1.ope_force_kn[0] + r3.ope_force_kn[0]).abs() < 1e-6,
            "axial equilibrium violated"
        );

        // Expansion stress SE on a rigidly constrained straight pipe equals Ea * eps_th (MPa).
        let expected_se_mpa = ea * eps_th;
        assert!(
            (res.edges[0].se_mpa - expected_se_mpa).abs() / expected_se_mpa < 1e-5,
            "SE {} MPa vs expected {} MPa",
            res.edges[0].se_mpa,
            expected_se_mpa
        );
    }

    #[test]
    fn heated_l_bend_long_radius_has_k_gt_1_lower_se_and_global_equilibrium() {
        let dims = lookup_pipe(200, "40").expect("DN200 Sch 40");
        let mat = MaterialSpec::a106_gr_b();
        let fluid = Fluid::water_20c();
        let r_bend = dims.long_radius_m();

        let make_l_bend = |bend_r: Option<f64>| PipingNetwork {
            version: 1,
            name: "l-bend".into(),
            install_temperature_c: 21.0,
            fluid: fluid.clone(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 500_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("A1".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 20.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("ELBOW".into()),
                    position: [2.5, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("A2".into()),
                    position: [2.5, 2.5, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 200, bend_r), pipe_edge(2, 2, 3, 200, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let opts = StressOptions::default();
        let res_sharp = solve_stress(&make_l_bend(None), &opts).expect("sharp L-bend");
        let res_curved = solve_stress(&make_l_bend(Some(r_bend)), &opts).expect("curved L-bend");

        assert!(res_curved.converged);
        assert!(res_curved.certificate.linear_certified);
        let bend_edge = res_curved.edges.iter().find(|e| e.edge_id == 1).unwrap();
        assert!(
            bend_edge.flexibility_factor_k > 1.0,
            "expected B31J k > 1, got {}",
            bend_edge.flexibility_factor_k
        );

        let max_se_sharp = res_sharp
            .edges
            .iter()
            .map(|e| e.se_mpa)
            .fold(0.0_f64, f64::max);
        let max_se_curved = res_curved
            .edges
            .iter()
            .map(|e| e.se_mpa)
            .fold(0.0_f64, f64::max);
        assert!(
            max_se_curved < max_se_sharp,
            "long-radius bend SE ({max_se_curved:.2} MPa) should be lower than sharp corner SE ({max_se_sharp:.2} MPa)"
        );

        // Global reaction equilibrium: horizontal reactions cancel and vertical reactions equal total weight.
        let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3 + dims.area_bore_m2 * fluid.density_kg_m3)
            * GRAVITY
            / 1000.0;
        let chord_len = 2.0 * r_bend * (std::f64::consts::FRAC_PI_2 / 16.0).sin();
        let total_len_curved = (2.5 - r_bend) + (2.5 - r_bend) + 8.0 * chord_len;
        let expected_weight_kn = w_kn_m * total_len_curved;

        let sum_fx: f64 = res_curved.reactions.iter().map(|r| r.ope_force_kn[0]).sum();
        let sum_fy: f64 = res_curved.reactions.iter().map(|r| r.ope_force_kn[1]).sum();
        let sum_fz: f64 = res_curved.reactions.iter().map(|r| r.ope_force_kn[2]).sum();
        let sum_sus_fz: f64 = res_curved.reactions.iter().map(|r| r.sus_force_kn[2]).sum();

        assert!(sum_fx.abs() < 1e-5, "OPE Fx equilibrium imbalance: {sum_fx}");
        assert!(sum_fy.abs() < 1e-5, "OPE Fy equilibrium imbalance: {sum_fy}");
        assert!(
            (sum_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-5,
            "OPE Fz {sum_fz} vs weight {expected_weight_kn}"
        );
        assert!(
            (sum_sus_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-5,
            "SUS Fz {sum_sus_fz} vs weight {expected_weight_kn}"
        );
    }

    #[test]
    fn rest_support_with_friction_uses_nonlinear_contact_and_bears_vertical_load() {
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");
        let mat = MaterialSpec::a106_gr_b();
        let fluid = Fluid::water_20c();

        let net = PipingNetwork {
            version: 1,
            name: "rest-friction-line".into(),
            install_temperature_c: 21.0,
            fluid: fluid.clone(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 150C".into(),
                temperature_c: 150.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("A1".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 20.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("R1".into()),
                    position: [5.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("R2".into()),
                    position: [10.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let opts = StressOptions::default();
        let res = solve_stress(&net, &opts).expect("nonlinear rest solve");

        assert!(res.used_nonlinear_contact);
        assert!(res.converged, "contact solve did not converge: {:?}", res.warnings);
        // The final contact state is certified: its linear system, and each support state
        // with margin. The rests slide under thermal growth, and the frozen-load force bounds
        // do not cover the sliding friction, so no stress ratio bound is claimed.
        assert!(res.certificate.linear_certified, "{}", res.certificate.note);
        assert!(res.certificate.max_ratio_upper_bound.is_none());
        assert!(res.certificate.note.contains("no stress ratio bound"), "{}", res.certificate.note);

        let r2 = res.reactions.iter().find(|r| r.node_id == 2).unwrap();
        let r3 = res.reactions.iter().find(|r| r.node_id == 3).unwrap();

        // Both rest supports must carry positive upward vertical load.
        assert!(
            r2.sus_force_kn[2] > 0.0 && r2.ope_force_kn[2] > 0.0,
            "Rest 2 must bear vertical load: sus={:?} ope={:?}",
            r2.sus_force_kn,
            r2.ope_force_kn
        );
        assert!(
            r3.sus_force_kn[2] > 0.0 && r3.ope_force_kn[2] > 0.0,
            "Rest 3 must bear vertical load: sus={:?} ope={:?}",
            r3.sus_force_kn,
            r3.ope_force_kn
        );

        // Global vertical and horizontal equilibrium across anchor + both rests.
        let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3 + dims.area_bore_m2 * fluid.density_kg_m3)
            * GRAVITY
            / 1000.0;
        let expected_weight_kn = w_kn_m * 10.0;

        let sum_sus_fz: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
        let sum_ope_fz: f64 = res.reactions.iter().map(|r| r.ope_force_kn[2]).sum();
        let sum_ope_fx: f64 = res.reactions.iter().map(|r| r.ope_force_kn[0]).sum();

        assert!(
            (sum_sus_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-3,
            "SUS Fz {sum_sus_fz} vs weight {expected_weight_kn}"
        );
        assert!(
            (sum_ope_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-3,
            "OPE Fz {sum_ope_fz} vs weight {expected_weight_kn}"
        );
        assert!(
            sum_ope_fx.abs() < 1e-3 * expected_weight_kn,
            "OPE Fx equilibrium imbalance: {sum_ope_fx}"
        );
    }

    fn make_node(id: usize, pos: [f64; 3], support: SupportKind) -> PipingNode {
        PipingNode {
            id,
            name: Some(format!("N{id}")),
            position: pos,
            hydraulic: if id == 1 {
                HydraulicNodeKind::Reservoir { total_head_m: 30.0 }
            } else {
                HydraulicNodeKind::Junction { demand_m3_s: 0.0 }
            },
            support,
            imposed_displacement_m: None,
            external_load_kn: None,
        }
    }

    #[test]
    fn tee_auto_detection_applies_b31j_sifs_and_branch_rotational_connector() {
        // Degree-3 tee at node 2: run 1(-3,0,0) -> 2(0,0,0) -> 3(3,0,0), branch 2 -> 4(0,3,0),
        // all DN200 Sch 40 heated to 200 C with anchors at 1, 3, 4.
        let net = PipingNetwork {
            version: 1,
            name: "tee-network".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [-2.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [0.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [5.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(4, [0.0, 3.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![
                pipe_edge(1, 1, 2, 200, None),
                pipe_edge(2, 2, 3, 200, None),
                pipe_edge(3, 2, 4, 200, None),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let no_tee_opts = StressOptions {
            enable_tee_fittings: false,
            ..StressOptions::default()
        };
        let res_no_tee = solve_stress(&net, &no_tee_opts).expect("no-tee solve");
        assert_eq!(res_no_tee.detected_tees, 0);
        for e in &res_no_tee.edges {
            assert!((e.sif_in_plane - 1.0).abs() < 1e-12);
            assert!((e.sif_out_plane - 1.0).abs() < 1e-12);
        }

        // Undeclared tee -> conservatively evaluated as FabricatedTee with warning + connector.
        let res_fab = solve_stress(&net, &StressOptions::default()).expect("fabricated tee solve");
        assert_eq!(res_fab.detected_tees, 1);
        assert!(res_fab.unverified_sif_nodes.is_empty());

        // A lateral is not a normal tee. Preserve the affected node across operating conditions.
        let mut lateral = net.clone();
        lateral.nodes[3].position = [2.0, 3.0, 0.0];
        let mut second = lateral.conditions[0].clone();
        second.id = "OPE2".into();
        second.temperature_c = 80.0;
        lateral.conditions.push(second);
        let result = solve_stress(&lateral, &StressOptions::default()).unwrap();
        assert_eq!(result.unverified_sif_nodes, [2].into_iter().collect());
        assert_eq!(serde_json::to_value(&result).unwrap()["unverifiedSifNodes"], serde_json::json!([2]));
        assert!(
            res_fab.warnings.iter().any(|w| w.contains("fabricated tee")),
            "expected undeclared FabricatedTee warning: {:?}",
            res_fab.warnings
        );
        let branch_fab = res_fab.edges.iter().find(|e| e.edge_id == 3).unwrap();
        let branch_no = res_no_tee.edges.iter().find(|e| e.edge_id == 3).unwrap();
        assert!(
            branch_fab.sif_in_plane > 1.5 && branch_fab.sif_out_plane > 1.5,
            "expected elevated B31J tee SIFs on branch, got ({}, {})",
            branch_fab.sif_in_plane,
            branch_fab.sif_out_plane
        );
        assert!(
            branch_fab.flexibility_factor_k > 1.0,
            "expected branch flexibility factor k > 1.0, got {}",
            branch_fab.flexibility_factor_k
        );
        assert!(
            branch_fab.se_mpa > branch_no.se_mpa,
            "tee SIF should elevate branch SE ({:.2} vs {:.2} MPa)",
            branch_fab.se_mpa,
            branch_no.se_mpa
        );

        // Explicit WeldingTee spec eliminates undeclared warning and lowers SIFs vs FabricatedTee.
        let welding_opts = StressOptions {
            branch_specs: vec![tees::BranchSpec {
                node_id: 2,
                branch_type: tees::BranchType::WeldingTee,
                geometry: tees::BranchGeometry::default(),
            }],
            ..StressOptions::default()
        };
        let res_weld = solve_stress(&net, &welding_opts).expect("welding tee solve");
        assert_eq!(res_weld.detected_tees, 1);
        assert!(res_weld.warnings.is_empty());
        let branch_weld = res_weld.edges.iter().find(|e| e.edge_id == 3).unwrap();
        assert!(branch_weld.sif_out_plane < branch_fab.sif_out_plane);
        // The SIF source names the tee, its leg and its declared type (undeclared: `None`).
        let tee = |branch, branch_type| SifSource::Tee {
            node_id: 2,
            branch,
            branch_type,
        };
        assert_eq!(branch_weld.sif_source, tee(true, Some(tees::BranchType::WeldingTee)));
        assert_eq!(branch_fab.sif_source, tee(true, None));
        let run_weld = res_weld.edges.iter().find(|e| e.edge_id == 1).unwrap();
        assert_eq!(run_weld.sif_source, tee(false, Some(tees::BranchType::WeldingTee)));

        // Verify the zero-length rotational connector actually softens the branch vs rigid joint:
        // compile and check connector presence and reduced anchor bending moment at node 4.
        let compiled = compiler::compile_network(&net, &net.conditions[0], &welding_opts).unwrap();
        assert_eq!(compiled.sus_input.connectors.len(), 1);
        assert_eq!(compiled.ope_input.connectors.len(), 1);
    }

    #[test]
    fn tee_branch_connector_uses_the_b31j_factor_of_each_direction() {
        // B31.3-2022 §319.3.6 and B31J-2017 Table 1-2, General Note (c) and Figure C-2-6: the
        // branch leg takes k_ib in plane, k_ob out of plane and k_tb in torsion, each with
        // E·I_b/(k·d). Run along global X, branch along +Y: the in-plane bending axis is Z,
        // the out-of-plane axis is X (the run) and torsion is about Y.
        let net = PipingNetwork {
            version: 1,
            name: "tee-directions".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [-2.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [0.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [5.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(4, [0.0, 3.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![
                pipe_edge(1, 1, 2, 200, None),
                pipe_edge(2, 2, 3, 200, None),
                pipe_edge(3, 2, 4, 200, None),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        let opts = StressOptions {
            branch_specs: vec![tees::BranchSpec {
                node_id: 2,
                branch_type: tees::BranchType::WeldingTee,
                geometry: tees::BranchGeometry::default(),
            }],
            ..StressOptions::default()
        };
        let dims = lookup_pipe(200, "40").unwrap();
        let pipe = tees::PipeDims {
            od: dims.od_m,
            wall: dims.wall_m,
        };
        let k = tees::branch_factors(tees::BranchType::WeldingTee, pipe, pipe, tees::BranchGeometry::default(), 0)
            .unwrap()
            .branch;
        assert!(k.k_in > 1.0 && k.k_out > 1.0 && k.k_t > 1.0, "{k:?}");
        assert!((k.k_in - k.k_out).abs() > 0.1 && (k.k_in - k.k_t).abs() > 0.1, "{k:?}");
        let stiffness = |factor| {
            tees::fitting_stiffness(
                factor,
                tees::FittingPipe {
                    e_mpa: MaterialSpec::a106_gr_b().e_ambient(),
                    i_m4: dims.moment_of_inertia_m4,
                    d_mean_m: dims.od_m - dims.wall_m,
                },
            )
        };
        let compiled = compiler::compile_network(&net, &net.conditions[0], &opts).unwrap();
        let c = compiled.ope_input.connectors.values().next().unwrap();
        // A zero-length connector acts in global axes: torsion spring about X, local y = -Z,
        // local z = +Y (engine `connector_axes_3d` for the [1, 0, 0] fallback direction).
        let rel = |a: f64, b: f64| (a - b).abs() / b;
        assert!(rel(c.k_moment, stiffness(k.k_out)) < 1e-9, "about X: {} vs k_ob {}", c.k_moment, stiffness(k.k_out));
        assert!(rel(c.k_bend_y, stiffness(k.k_in)) < 1e-9, "about Z: {} vs k_ib {}", c.k_bend_y, stiffness(k.k_in));
        assert!(rel(c.k_bend_z, stiffness(k.k_t)) < 1e-9, "about Y: {} vs k_tb {}", c.k_bend_z, stiffness(k.k_t));
    }

    #[test]
    fn rigidize_valve_reduces_bending_deflection_while_preserving_nominal_pipe_dims() {
        // Cantilever beam with a heavy inline valve in the middle, loaded vertically at tip.
        let mut tip = make_node(4, [3.0, 0.0, 0.0], SupportKind::Free);
        tip.external_load_kn = Some([0.0, 0.0, -20.0, 0.0, 0.0, 0.0]);

        let net = PipingNetwork {
            version: 1,
            name: "valve-cantilever".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 500_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [1.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [2.0, 0.0, 0.0], SupportKind::Free),
                tip,
            ],
            edges: vec![
                pipe_edge(1, 1, 2, 150, None),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("V1".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Valve {
                        dn: 150,
                        schedule: "40".into(),
                        minor_loss_k: 2.0,
                        open: true,
                        mass_kg: 120.0,
                        control: None,
                    },
                    material: "a106".into(),
                },
                pipe_edge(3, 3, 4, 150, None),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let opts_flex = StressOptions {
            rigidize_valves_and_pumps: false,
            ..StressOptions::default()
        };
        let opts_rigid = StressOptions {
            rigidize_valves_and_pumps: true,
            ..StressOptions::default()
        };

        let res_flex = solve_stress(&net, &opts_flex).expect("flexible valve solve");
        let res_rigid = solve_stress(&net, &opts_rigid).expect("rigidized valve solve");

        assert!(
            res_rigid.max_displacement_m < res_flex.max_displacement_m * 0.85,
            "100x rigidized valve should significantly reduce cantilever tip deflection ({:.6} m vs {:.6} m)",
            res_rigid.max_displacement_m,
            res_flex.max_displacement_m
        );

        // Statically determinate cantilever: bending moment at valve start is identical,
        // and B31.3 SL check still uses original nominal PipeDimensions -> identical SL on valve!
        let v_flex = res_flex.edges.iter().find(|e| e.edge_id == 2).unwrap();
        let v_rigid = res_rigid.edges.iter().find(|e| e.edge_id == 2).unwrap();
        assert!(
            (v_rigid.sl_mpa - v_flex.sl_mpa).abs() / v_flex.sl_mpa < 1e-6,
            "Valve SL should still use nominal PipeDimensions ({:.3} vs {:.3} MPa)",
            v_rigid.sl_mpa,
            v_flex.sl_mpa
        );
    }

    #[test]
    fn bourdon_pressure_elongation_adds_exact_analytical_axial_reaction() {
        let mat = MaterialSpec::a106_gr_b();
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");
        let pressure_pa = 10_000_000.0; // 10 MPa
        let install_t = 21.0;
        let ope_t = 200.0;

        let net = PipingNetwork {
            version: 1,
            name: "bourdon-straight".into(),
            install_temperature_c: install_t,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "10 MPa / 200 C".into(),
                temperature_c: ope_t,
                pressure_pa,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [10.0, 0.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let res_no_b = solve_stress(&net, &StressOptions::default()).expect("no bourdon");
        let res_b = solve_stress(
            &net,
            &StressOptions {
                enable_bourdon: true,
                ..StressOptions::default()
            },
        )
        .expect("with bourdon");

        let fx_no = res_no_b.reactions.iter().find(|r| r.node_id == 1).unwrap().ope_force_kn[0];
        let fx_b = res_b.reactions.iter().find(|r| r.node_id == 1).unwrap().ope_force_kn[0];
        let delta_fx = fx_b - fx_no;

        let eps_bourdon = compiler::bourdon_axial_strain(
            pressure_pa,
            dims.od_m,
            dims.wall_m,
            mat.e_ambient(),
            mat.nu,
        );
        // The pressure elongation is in the sustained state too, so it is not part of the
        // displacement range that ASME B31.3 §319.5.1 scales by Em/Ea ("R = range of reaction
        // forces ... corresponding to the full displacement stress range and based on Ea"):
        // the restrained elongation reacts with the ambient modulus.
        let expected_delta_fx_kn = mat.e_ambient() * 1000.0 * dims.area_metal_m2 * eps_bourdon;

        assert!(expected_delta_fx_kn > 10.0);
        assert!(
            (delta_fx - expected_delta_fx_kn).abs() / expected_delta_fx_kn < 1e-6,
            "Bourdon axial reaction delta {delta_fx:.6} kN vs analytical {expected_delta_fx_kn:.6} kN"
        );
    }

    /// Bourdon strain is the exact closed-cylinder (Lamé) axial strain, not the thin-wall
    /// approximation: at D/t = 15 the two differ by `(D − t)²/d²` ≈ 16 %.
    #[test]
    fn bourdon_strain_is_the_thick_wall_closed_cylinder_strain() {
        let (p, od, t, e, nu) = (11.6e6, 0.273, 0.01826, 203_395.0, 0.292);
        let (ro, ri) = (od / 2.0, od / 2.0 - t);
        // Lamé: σ_z = P r_i²/(r_o² − r_i²); σ_r + σ_θ = 2 σ_z at every radius.
        let sz = 11.6 * ri * ri / (ro * ro - ri * ri);
        let lame = (sz - nu * 2.0 * sz) / e;
        let eps = compiler::bourdon_axial_strain(p, od, t, e, nu);
        assert!((eps - lame).abs() < 1e-12 * lame, "{eps} vs {lame}");
        let thin = 11.6 * (od - t) / (4.0 * t * e) * (1.0 - 2.0 * nu);
        assert!((eps / thin - (ri / (ro - t / 2.0)).powi(2)).abs() < 1e-9);
    }

    /// With Bourdon elongation on, the sustained state (same pressure) stretches too, so the
    /// pressure elongation stays out of the range OPE − SUS: pressure is a sustained load
    /// (ASME B31.3 §319.2.3(a)), not one of the displacement strains of §319.2.1(d).
    #[test]
    fn bourdon_elongation_is_in_the_sustained_state_and_out_of_the_range() {
        let mat = MaterialSpec::a106_gr_b();
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");
        let pressure_pa = 10_000_000.0;
        let net = PipingNetwork {
            version: 1,
            name: "bourdon-cantilever".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "10 MPa / 200 C".into(),
                temperature_c: 200.0,
                pressure_pa,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [10.0, 0.0, 0.0], SupportKind::Free),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        let tip = |bourdon: bool| {
            let opts = StressOptions { enable_bourdon: bourdon, ..StressOptions::default() };
            let r = solve_stress(&net, &opts).expect("solve");
            let d = r.displacements.iter().find(|d| d.node_id == 2 && d.bend_point.is_none()).unwrap();
            (d.sus.translation_m[0], d.ope.translation_m[0])
        };
        let (sus_plain, ope_plain) = tip(false);
        let (sus_b, ope_b) = tip(true);
        let stretch = 10.0
            * compiler::bourdon_axial_strain(pressure_pa, dims.od_m, dims.wall_m, mat.e_ambient(), mat.nu);
        assert!(stretch > 1e-4, "{stretch}");
        assert!(sus_plain.abs() < 1e-9);
        assert!((sus_b - stretch).abs() < 1e-6 * stretch, "sustained tip {sus_b} vs {stretch}");
        assert!((ope_b - ope_plain - stretch).abs() < 1e-6 * stretch);
        let range = (ope_b - sus_b) - (ope_plain - sus_plain);
        assert!(range.abs() < 1e-6 * stretch, "pressure elongation left in the range: {range}");
    }

    #[test]
    fn cold_spring_b313_319_5_1_preserves_se_and_scales_hot_reaction_by_one_minus_two_thirds_c() {
        let net = PipingNetwork {
            version: 1,
            name: "cold-spring-l".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [4.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [4.0, 4.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let c = 0.75; // 75% cold spring -> hot thermal reaction factor = 1 - 2/3 * 0.75 = 0.50
        let res_0 = solve_stress(&net, &StressOptions::default()).expect("no cold spring");
        let res_cs = solve_stress(
            &net,
            &StressOptions {
                cold_spring_fraction: c,
                ..StressOptions::default()
            },
        )
        .expect("75% cold spring");

        // SE MUST be unchanged by cold spring per ASME B31.3 §319.5.1.
        for (e0, ecs) in res_0.edges.iter().zip(res_cs.edges.iter()) {
            assert!(
                (e0.se_mpa - ecs.se_mpa).abs() < 1e-9,
                "Cold spring must not alter SE: {} vs {}",
                e0.se_mpa,
                ecs.se_mpa
            );
        }

        // Hot thermal reaction delta (OPE - SUS) must scale by (1 - 2/3 * C) = 0.50.
        let r0 = res_0.reactions.iter().find(|r| r.node_id == 1).unwrap();
        let rcs = res_cs.reactions.iter().find(|r| r.node_id == 1).unwrap();
        assert!(r0.cold_force_kn.is_none());
        assert!(rcs.cold_force_kn.is_some());
        assert!(rcs.cold_moment_knm.is_some());

        for axis in 0..3 {
            let d_f0 = r0.ope_force_kn[axis] - r0.sus_force_kn[axis];
            let d_fcs = rcs.ope_force_kn[axis] - rcs.sus_force_kn[axis];
            assert!(
                (d_fcs - (1.0 - (2.0 / 3.0) * c) * d_f0).abs() < 1e-6,
                "Axis {axis} force delta {d_fcs} vs expected {}",
                (1.0 - (2.0 / 3.0) * c) * d_f0
            );
            let d_m0 = r0.ope_moment_knm[axis] - r0.sus_moment_knm[axis];
            let d_mcs = rcs.ope_moment_knm[axis] - rcs.sus_moment_knm[axis];
            assert!(
                (d_mcs - (1.0 - (2.0 / 3.0) * c) * d_m0).abs() < 1e-6,
                "Axis {axis} moment delta {d_mcs} vs expected {}",
                (1.0 - (2.0 / 3.0) * c) * d_m0
            );
        }
    }

    #[test]
    fn friction_envelope_envelopes_friction_and_frictionless_cases() {
        let net = PipingNetwork {
            version: 1,
            name: "friction-env-line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [5.0, 0.0, 0.0], SupportKind::Rest { friction: 0.35 }),
                make_node(3, [10.0, 0.0, 0.0], SupportKind::Rest { friction: 0.35 }),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let mut net_zero = net.clone();
        for n in &mut net_zero.nodes {
            if let SupportKind::Rest { friction } = &mut n.support {
                *friction = 0.0;
            }
        }

        let res_fric = solve_stress(&net, &StressOptions::default()).expect("friction solve");
        let res_zero = solve_stress(&net_zero, &StressOptions::default()).expect("zero-friction solve");
        let res_env = solve_stress(
            &net,
            &StressOptions {
                friction_envelope: true,
                ..StressOptions::default()
            },
        )
        .expect("enveloped solve");

        assert!(!res_fric.friction_enveloped);
        assert!(res_env.friction_enveloped);
        assert!(res_env.converged);

        // Friction adds horizontal drag at rest nodes while frictionless has higher tip displacement.
        assert!(res_env.max_displacement_m + 1e-12 >= res_fric.max_displacement_m);
        assert!(res_env.max_displacement_m + 1e-12 >= res_zero.max_displacement_m);

        for e_env in &res_env.edges {
            let ef = res_fric.edges.iter().find(|e| e.edge_id == e_env.edge_id).unwrap();
            let ez = res_zero.edges.iter().find(|e| e.edge_id == e_env.edge_id).unwrap();
            assert!(e_env.sl_ratio + 1e-12 >= ef.sl_ratio.max(ez.sl_ratio));
            assert!(e_env.se_ratio + 1e-12 >= ef.se_ratio.max(ez.se_ratio));
            assert!(e_env.governing_ratio + 1e-12 >= ef.governing_ratio.max(ez.governing_ratio));
        }

        for r_env in &res_env.reactions {
            let rf = res_fric.reactions.iter().find(|r| r.node_id == r_env.node_id).unwrap();
            let rz = res_zero.reactions.iter().find(|r| r.node_id == r_env.node_id).unwrap();
            for axis in 0..3 {
                assert!(
                    r_env.ope_force_kn[axis].abs() + 1e-9
                        >= rf.ope_force_kn[axis].abs().max(rz.ope_force_kn[axis].abs())
                );
            }
        }
    }

    /// The sustained case holds the operating support state, but not the operating friction:
    /// the thermal growth slides the line over its rests, and that drag is a thermal effect,
    /// which ASME B31.3 Appendix S (para. S302.6.3) excludes from every sustained condition.
    #[test]
    fn sustained_case_does_not_hold_operating_friction() {
        let net = PipingNetwork {
            version: 1,
            name: "sliding-line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [5.0, 0.0, 0.0], SupportKind::Rest { friction: 0.35 }),
                make_node(3, [10.0, 0.0, 0.0], SupportKind::Rest { friction: 0.35 }),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        let mut frictionless = net.clone();
        for n in &mut frictionless.nodes {
            if let SupportKind::Rest { friction } = &mut n.support {
                *friction = 0.0;
            }
        }
        let res = solve_stress(&net, &StressOptions::default()).expect("solve");
        let free = solve_stress(&frictionless, &StressOptions::default()).expect("solve");
        let anchor = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
        let rests: f64 = res.reactions.iter().filter(|r| r.node_id != 1).map(|r| r.sus_force_kn[2]).sum();
        // In operation the rests slide and drag the anchor axially by about μ·N.
        let drag = anchor.ope_force_kn[0].abs();
        assert!(drag > 0.3 * 0.35 * rests, "operating drag {drag} kN, rest load {rests} kN");
        // The sustained case has none of it.
        assert!(anchor.sus_force_kn[0].abs() < 1e-3 * drag, "sustained axial {:?}", anchor.sus_force_kn);
        assert!(anchor.sus_held_force_kn.is_none_or(|f| f[0].abs() < 1e-3 * drag));
        for (e, f) in res.edges.iter().zip(&free.edges) {
            assert!((e.sl_mpa - f.sl_mpa).abs() < 1e-3 * f.sl_mpa, "edge {}: S_L {} vs {}", e.edge_id, e.sl_mpa, f.sl_mpa);
        }
    }

    /// A condition's friction multiplier (CAESAR II's per-case "Friction Mult.") scales every
    /// support coefficient in its states: 0 is the frictionless model, 2 doubles μ, and None
    /// leaves the model as given.
    #[test]
    fn condition_friction_multiplier_scales_support_friction() {
        let line = |mu: f64, multiplier: Option<f64>| {
            let mut net = PipingNetwork {
                version: 1,
                name: "sliding-line".into(),
                install_temperature_c: 21.0,
                fluid: Fluid::water_20c(),
                materials: a106_materials(),
                conditions: vec![OperatingCondition {
                    id: "OPE1".into(),
                    name: "Hot 200C".into(),
                    temperature_c: 200.0,
                    pressure_pa: 0.0,
                    cycles: 7_000,
                }],
                nodes: vec![
                    make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                    make_node(2, [5.0, 0.0, 0.0], SupportKind::Rest { friction: mu }),
                    make_node(3, [10.0, 0.0, 0.0], SupportKind::Rest { friction: mu }),
                ],
                edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
                stress_data: Default::default(),
                obstacles: vec![],
            };
            if multiplier.is_some() {
                net.stress_data.cases.insert(
                    "OPE1".into(),
                    piping_ir::StressCase { friction_multiplier: multiplier, ..Default::default() },
                );
            }
            let r = solve_stress(&net, &StressOptions::default()).expect("solve");
            let anchor = r.reactions.iter().find(|x| x.node_id == 1).unwrap().ope_force_kn[0];
            let tip = r.displacements.iter().find(|d| d.node_id == 3 && d.bend_point.is_none()).unwrap();
            (anchor, tip.ope.translation_m[0])
        };
        let close = |a: (f64, f64), b: (f64, f64)| {
            (a.0 - b.0).abs() <= 1e-6 * (1.0 + b.0.abs()) && (a.1 - b.1).abs() <= 1e-9 + 1e-6 * b.1.abs()
        };
        let given = line(0.3, None);
        let frictionless = line(0.0, None);
        assert!(given.0.abs() > 0.1, "the rests drag the anchor: {given:?}");
        assert!(close(line(0.3, Some(0.0)), frictionless), "{:?} vs {frictionless:?}", line(0.3, Some(0.0)));
        assert!(close(line(0.3, Some(1.0)), given));
        assert!(close(line(0.15, Some(2.0)), given), "{:?} vs {given:?}", line(0.15, Some(2.0)));
    }

    /// A node link joins two coincident pipe ends: held in all six DOFs it is the continuous
    /// pipe; with the rotation about Y free it is a hinge, and a 10 m line fixed at both ends and
    /// hinged at mid-span sags under its weight as two 5 m cantilevers, w·a⁴/(8EI), three times
    /// the continuous beam's w·L⁴/(384EI).
    #[test]
    fn node_link_is_a_rigid_joint_or_a_hinge() {
        let sag = |link: Option<[bool; 6]>| {
            let mut nodes = vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [5.0, 0.0, 0.0], SupportKind::Free),
                make_node(4, [10.0, 0.0, 0.0], SupportKind::Anchor),
            ];
            let mut edges = vec![pipe_edge(1, 1, 2, 150, None)];
            let mut stress_data = piping_ir::StressModelData::default();
            if let Some(dofs) = link {
                nodes.push(make_node(3, [5.0, 0.0, 0.0], SupportKind::Free));
                edges.push(pipe_edge(2, 3, 4, 150, None));
                stress_data
                    .node_links
                    .push(piping_ir::NodeLink { a: 2, b: 3, dofs });
            } else {
                edges.push(pipe_edge(2, 2, 4, 150, None));
            }
            let net = PipingNetwork {
                version: 1,
                name: "linked".into(),
                install_temperature_c: 21.0,
                fluid: Fluid::water_20c(),
                materials: a106_materials(),
                conditions: vec![OperatingCondition {
                    id: "OPE1".into(),
                    name: "Ambient".into(),
                    temperature_c: 21.0,
                    pressure_pa: 0.0,
                    cycles: 7_000,
                }],
                nodes,
                edges,
                stress_data,
                obstacles: vec![],
            };
            assert!(piping_ir::validate_network(&net).is_ok() || link.is_none());
            let r = solve_stress(&net, &StressOptions::default()).expect("solve");
            let at = |id| {
                r.displacements
                    .iter()
                    .find(|d| d.node_id == id)
                    .unwrap()
                    .sus
                    .translation_m
            };
            if link.is_some() {
                let (a, b) = (at(2), at(3));
                assert!((0..3).all(|i| (a[i] - b[i]).abs() < 1e-9), "{a:?} vs {b:?}");
            }
            at(2)[2]
        };
        let continuous = sag(None);
        assert!(continuous < 0.0);
        let joined = sag(Some([true; 6]));
        assert!(
            (joined / continuous - 1.0).abs() < 1e-6,
            "{joined} vs {continuous}"
        );
        let hinged = sag(Some([true, true, true, true, false, true]));
        assert!(
            (hinged / continuous - 3.0).abs() < 0.03,
            "{hinged} vs {continuous}"
        );
    }

    /// A flexibility factor entered on a bend's section replaces the B31J one: k = 1 makes the
    /// L between two anchors stiffer, so its thermal reactions grow.
    #[test]
    fn entered_bend_flexibility_factor_replaces_b31j() {
        let mut net = PipingNetwork {
            version: 1,
            name: "l-bend".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [5.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [5.0, 5.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, Some(0.2286)), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        let section = |k| piping_ir::StressSection {
            od_m: 0.1683,
            wall_m: 0.00711,
            corrosion_allowance_m: None,
            fluid_density_kg_m3: 0.0,
            rigid_mass_kg: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
            bend_arc: None,
            bend_flanged_ends: 0,
            bend_flexibility_factor: k,
        };
        net.stress_data.sections.insert(1, section(None));
        let b31j = solve_stress(&net, &StressOptions::default()).expect("B31J bend");
        net.stress_data.sections.insert(1, section(Some(1.0)));
        let entered = solve_stress(&net, &StressOptions::default()).expect("entered k");
        assert!(!b31j.warnings.iter().any(|w| w.contains("entered on the bend")));
        assert!(entered.warnings.iter().any(|w| w.contains("flexibility factor k = 1 entered on the bend")), "{:?}", entered.warnings);
        let thermal = |r: &StressResult| {
            let a = r.reactions.iter().find(|x| x.node_id == 1).unwrap();
            (0..3).map(|i| (a.ope_force_kn[i] - a.sus_force_kn[i]).powi(2)).sum::<f64>().sqrt()
        };
        assert!(thermal(&entered) > 1.2 * thermal(&b31j), "{} vs {}", thermal(&entered), thermal(&b31j));
    }

    /// Anchored at one end and free at the other, so temperature adds no stress.
    /// A 6 m DN15 cantilever turns about 0.4 rad at its tip under its own weight: the engine
    /// says the small-displacement theory no longer holds, and the audit must not sign it.
    #[test]
    fn solver_warnings_that_put_the_numbers_in_doubt_block_sign_off() {
        let mut net = straight_anchored(15);
        net.nodes[1].position = [6.0, 0.0, 0.0];
        let opts = StressOptions::default();
        let res = solve_stress(&net, &opts).expect("solves");
        let small = res
            .solver_diagnostics
            .iter()
            .find(|d| d.known_issue_id() == Some("LIN-SMALL-DISPLACEMENT"))
            .unwrap_or_else(|| panic!("{:#?}", res.solver_diagnostics));
        assert!(small.needs_review());
        assert!(small.cases.iter().any(|c| c.starts_with("OPE1")), "{:?}", small.cases);
        let audit = diagnostics::audit_stress_result(&net, &res, &opts);
        assert!(!audit.signable);
        assert!(audit.issues.iter().any(|i| i.kind == diagnostics::PipingIssueKind::SolverReview), "{:#?}", audit.issues);
        // The short line is fine: no review, and the audit says nothing about the solver.
        let short = straight_anchored(15);
        let res = solve_stress(&short, &opts).expect("solves");
        assert!(res.solver_diagnostics.iter().all(|d| !d.needs_review()), "{:#?}", res.solver_diagnostics);
        let audit = diagnostics::audit_stress_result(&short, &res, &opts);
        assert!(!audit.issues.iter().any(|i| i.kind == diagnostics::PipingIssueKind::SolverReview));
    }

    #[test]
    fn solver_diagnostics_read_the_known_issue_id() {
        let d = |code: &str, severity: &str, message: &str| SolverDiagnostic {
            cases: vec!["OPE1 SUS".into()],
            code: code.into(),
            severity: severity.into(),
            message: message.into(),
        };
        let second = d("KnownIssue", "warning", "Axial compression is near the limit (N/Ncr > 0.075, CIRSOC 301 Appendix 7). Run a P-Delta analysis (known issue #1551, LIN-SECOND-ORDER)");
        assert_eq!(second.known_issue_id(), Some("LIN-SECOND-ORDER"));
        assert!(!second.needs_review() && second.is_caution());
        let unbounded = d("KnownIssue", "warning", "Members are in compression (known issue #1551, LIN-SECOND-ORDER-UNBOUNDED)");
        assert!(!unbounded.needs_review());
        assert!(!d("HighDiagonalRatio", "warning", "High diagonal ratio 1.20e9").needs_review());
        assert_eq!(d("HighDiagonalRatio", "warning", "High diagonal ratio 1.20e9").known_issue_id(), None);
        assert!(d("ExcessiveDisplacement", "warning", "Displacement 3 m").needs_review());
        assert!(d("Anything", "error", "Solve failed").needs_review());
    }

    #[test]
    fn initial_slope_is_unverified_even_below_yield_and_keeps_each_condition() {
        let mut n = straight_anchored(100);
        let opts = StressOptions::default();
        let original = solve_stress(&n, &opts).unwrap();
        assert!(original.passed);
        let mut second = n.conditions[0].clone();
        second.id = "OPE2".into();
        n.conditions.push(second);
        n.stress_data.bilinear_stops.insert(1, vec![piping_ir::BilinearStop {
            dof: 4,
            yield_load: Some(1e6),
            second_stiffness: 0.1,
        }]);
        let result = solve_stress(&n, &opts).unwrap();
        assert!(result.converged && !result.passed);
        assert!(!diagnostics::audit_stress_result(&n, &result, &opts).signable);
        assert_eq!(result.bilinear_screens.len(), 2);
        for (row, cond) in result.bilinear_screens.iter().zip(&n.conditions) {
            assert_eq!(row.condition_id, cond.id);
            assert_eq!(row.at_or_above_yield, Some(false));
            assert!(row.sustained.unwrap() > 0.0 && row.operating.unwrap() < row.yield_load.unwrap());
            assert!((row.sustained.unwrap() - original.reactions[0].sus_moment_knm[1].abs()).abs() < 1e-8);
        }
        assert!(result.warnings.iter().any(|w| w == BILINEAR_LIMITATION));
    }

    #[test]
    fn swivel_screen_uses_raw_torque_and_does_not_invent_missing_thresholds() {
        let mut n = straight_anchored(100);
        // A 2 kN m end torque is reacted in full by the single fixed root.
        n.stress_data.cases.entry("OPE1".into()).or_default().loads
            .insert(2, [0.0, 0.0, 0.0, -2.0, 0.0, 0.0]);
        let stop = piping_ir::BilinearStop { dof: 3, yield_load: Some(1.5), second_stiffness: 0.1 };
        n.stress_data.bilinear_stops.insert(1, vec![stop]);
        let opts = StressOptions { cold_spring_fraction: 0.6, ..Default::default() };
        let result = solve_stress(&n, &opts).unwrap();
        let row = &result.bilinear_screens[0];
        assert!(row.sustained.unwrap() < 1e-8);
        assert!((row.operating.unwrap() - 2.0).abs() < 1e-8);
        assert!(result.reactions[0].ope_moment_knm[0].abs() < 1.5);
        assert_eq!(row.at_or_above_yield, Some(true));
        n.stress_data.bilinear_stops.get_mut(&1).unwrap()[0].yield_load = None;
        let unknown = solve_stress(&n, &opts).unwrap();
        assert_eq!(unknown.bilinear_screens[0].at_or_above_yield, None);
        assert!(!unknown.passed);
    }

    fn restrained_axis(dof: usize, initial: Option<f64>, k2: f64, load: f64) -> PipingNetwork {
        let mut net = straight_anchored(100);
        let mut stiffness = [0.0; 6];
        stiffness[dof] = initial.unwrap_or(0.0);
        net.nodes[0].support = SupportKind::Flexible {
            k_trans_kn_m: [stiffness[0], stiffness[1], stiffness[2]],
            k_rot_knm_rad: [stiffness[3], stiffness[4], stiffness[5]],
        };
        let mut fixed = [true; 6];
        fixed[dof] = initial.is_none();
        net.stress_data.fixed_dofs.insert(1, fixed);
        net.stress_data.bilinear_stops.insert(1, vec![piping_ir::BilinearStop {
            dof, yield_load: Some(1.0), second_stiffness: k2,
        }]);
        let mut forces = [0.0; 6];
        forces[dof] = load;
        net.stress_data.cases.entry("OPE1".into()).or_default().loads.insert(2, forces);
        net
    }

    #[test]
    fn backbone_and_cycles_refuse_motion_on_a_stop_before_yield() {
        for initial in [Some(1e5), None] {
            let mut net = restrained_axis(1, initial, 10., 0.);
            net.nodes[1].support = SupportKind::Anchor;
            for dy in [0.02, 0.1] {
                net.nodes[0].imposed_displacement_m = Some([0., dy, 0.]);
                for err in [
                    solve_bilinear_stress(&net, &StressOptions::default()).unwrap_err(),
                    review_load_path(&net, "OPE1", 4, 2).unwrap_err(),
                ] {
                    assert!(err.contains("N1 Y") && err.contains("prescribed movements"), "{err}");
                }
            }
        }
    }

    #[test]
    fn backbone_reproduces_signed_two_slope_response_and_reaction_balance() {
        // Single supported end, so the prescribed load goes entirely through
        // the stop. Self-weight does not act in X, Y or torsion about X.
        for dof in [0, 1, 3] {
            for initial in [Some(2000.0), None] {
                for load in [-2.0_f64, -1.0, -0.75, 0.0, 0.75, 1.0, 2.0] {
                    let net = restrained_axis(dof, initial, 100.0, load);
                    let r = solve_bilinear_stress(&net, &StressOptions::default()).unwrap();
                    assert!(r.converged && !r.passed && !r.certificate.linear_certified);
                    assert!(r.certificate.max_ratio_upper_bound.is_none());
                    let row = &r.bilinear_screens[0];
                    let u = row.backbone.as_ref().unwrap();
                    let expected = load.signum() * (initial.map_or(0.0, |k| load.abs().min(1.0) / k)
                        + (load.abs() - 1.0).max(0.0) / 100.0);
                    assert!((u.operating - expected).abs() < 1e-9, "{load}, {dof}: {row:?}");
                    assert!(u.sustained.abs() < 1e-9);
                    assert!((row.operating.unwrap() - load.abs()).abs() < 1e-7, "{load}, {dof}: {row:?}");
                    assert_eq!(row.at_or_above_yield, Some(load.abs() >= 1.0), "{row:?}");
                }
            }
        }
    }

    #[test]
    fn backbone_flat_branch_transfers_excess_to_the_other_anchor() {
        let mut net = restrained_axis(3, None, 0.0, 0.0);
        net.nodes[1].support = SupportKind::Anchor;
        net.nodes[0].external_load_kn = Some([0.0,0.0,0.0,3.0,0.0,0.0]);
        let r = solve_bilinear_stress(&net, &StressOptions::default()).unwrap();
        let mx = |id| r.reactions.iter().find(|r| r.node_id == id).unwrap().sus_moment_knm[0];
        assert!((mx(1) + 1.0).abs() < 1e-7);
        assert!((mx(2) + 2.0).abs() < 1e-7);
        assert!(r.bilinear_screens[0].backbone.as_ref().unwrap().sustained > 0.0);
    }

    #[test]
    fn backbone_rejects_unstable_or_ambiguous_stops_without_a_linear_retry() {
        let mut net = restrained_axis(3, None, 0.0, 2.0);
        let run = |net: &PipingNetwork| solve_bilinear_stress(net, &StressOptions::default());
        assert!(run(&net).is_err()); // no torsion restraint after release
        let stops = |n: &mut PipingNetwork| n.stress_data.bilinear_stops.remove(&1).unwrap();
        let mut row = stops(&mut net).remove(0);
        for k2 in [-1.0, f64::NAN] {
            row.second_stiffness = k2;
            net.stress_data.bilinear_stops.insert(1, vec![row.clone()]);
            assert!(run(&net).is_err());
        }
        row.second_stiffness = 1.0;
        net.stress_data.bilinear_stops.insert(1, vec![row.clone(), row.clone()]);
        assert!(run(&net).unwrap_err().contains("duplicate"));
        row.yield_load = None;
        net.stress_data.bilinear_stops.insert(1, vec![row]);
        assert!(run(&net).unwrap_err().contains("yield load"));
    }

    #[test]
    fn backbone_resolves_contact_and_friction_for_each_trial_and_envelope_case() {
        let mut net = restrained_axis(0, Some(2000.0), 100.0, 2.0);
        net.nodes[1].support = SupportKind::Rest { friction: 0.3 };
        net.conditions[0].temperature_c = net.install_temperature_c;
        let opts = StressOptions { friction_envelope: true, ..Default::default() };
        let r = solve_bilinear_stress(&net, &opts).unwrap();
        assert!(r.used_nonlinear_contact && r.friction_enveloped && !r.passed);
        let [sliding, free] = &r.bilinear_screens[..] else { panic!("expected two friction cases") };
        assert!(!sliding.frictionless_repeat && free.frictionless_repeat);
        assert!((free.operating.unwrap() - 2.0).abs() < 1e-6);
        let sliding_force = sliding.operating.unwrap();
        assert!((1.0..2.0).contains(&sliding_force), "{sliding:?}");
        let travel = sliding.backbone.as_ref().unwrap().operating;
        assert!((sliding_force - 1.0 - 100.0 * (travel - 0.0005)).abs() < 1e-6);
        assert!(travel < free.backbone.as_ref().unwrap().operating);
    }

    #[test]
    fn path_stop_reversal_retains_slip_and_dissipates_only_while_sliding() {
        for dof in [0, 3] {
            for initial in [Some(2000.0), None] {
                for sign in [-1.0, 1.0] {
                    let net = restrained_axis(dof, initial, 100.0, 3.0 * sign);
                    let h = review_load_path(&net, "OPE1", 6, 2).unwrap();
                    assert_eq!(h.steps.len(), 25);
                    let knee = initial.map_or(0., |k| 1. / k);
                    let q = 1. - 100. * knee;
                    let row = |i: usize| &h.steps[i].stops[0];
                    let close = |a: f64, b: f64| {
                        assert!((a - b).abs() < 1e-7, "{a} vs {b}, {dof} {initial:?}")
                    };
                    for (i, step) in h.steps.iter().enumerate() {
                        close(row(i).reaction, -sign * 3. * step.factor);
                        if i > 0 {
                            assert!(row(i).dissipation_kj >= row(i - 1).dissipation_kj);
                        }
                    }
                    for peak in [6, 18] {
                        close(row(peak).travel, sign * (0.02 + knee));
                        close(row(peak).slip, sign * 0.02);
                        close(row(peak + 1).travel, sign * (0.02 + 0.5 * knee));
                        close(row(peak + 1).dissipation_kj, row(peak).dissipation_kj);
                        close(row(peak + 6).travel, sign * (0.01 - knee));
                        assert_eq!(row(peak + 6).branch, -sign as i8);
                    }
                    close(row(12).dissipation_kj, 0.03 * q);
                    close(row(24).dissipation_kj, 0.05 * q);
                }
            }
        }
    }

    #[test]
    fn path_friction_returns_with_a_residual_even_without_bilinear_stops() {
        let mut net = straight_anchored(100);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.conditions[0].pressure_pa = 0.;
        net.nodes[1].support = SupportKind::Rest { friction: 0.35 };
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .loads
            .insert(2, [50., 0., 0., 0., 0., 0.]);
        let path = review_load_path(&net, "OPE1", 4, 2).unwrap();
        assert_eq!(path.steps[4].sliding_gaps, 1);
        let residual = path.steps[8].max_shift_m;
        assert!(residual > 1e-10 && residual < path.steps[4].max_shift_m);
        assert!((residual - path.steps[16].max_shift_m).abs() < 1e-10);
        net.nodes[1].support = SupportKind::Rest { friction: 0. };
        let free = review_load_path(&net, "OPE1", 4, 1).unwrap();
        assert!(free.steps[8].max_shift_m < 1e-12);
        assert!(rotation::review_large_rotation(&net, "OPE1", 8, 4)
            .unwrap_err()
            .contains("gap"));
    }

    #[test]
    fn path_reseating_friction_opposes_return_after_lift_off() {
        let mut net = straight_anchored(100);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.conditions[0].pressure_pa = 0.;
        net.stress_data.cases.entry("OPE1".into()).or_default().loads
            .insert(2, [0., 1., 0.5, 0., 0., 0.]);
        net.nodes[1].support = SupportKind::Rest { friction: 0. };
        let free = review_load_path(&net, "OPE1", 4, 1).unwrap().steps[1].max_shift_m;
        net.nodes[1].support = SupportKind::Rest { friction: 0.35 };
        for n in [4, 8, 16] {
            let path = review_load_path(&net, "OPE1", n, 1).unwrap();
            let back = &path.steps[2 * n - n / 4];
            assert_eq!(path.steps[n].closed_gaps, 0);
            let lifted = &path.steps[n].contacts[0];
            assert_eq!(lifted.node_id, 2);
            assert!(!lifted.closed && !lifted.sliding && lifted.opening_m > 0.);
            let seated = &back.contacts[0];
            assert_eq!(seated.gap_id, lifted.gap_id);
            assert!(seated.closed && seated.sliding && seated.opening_m == 0.);
            assert!(path.steps[n / 4].max_shift_m < free);
            assert_eq!(back.sliding_gaps, 1);
            assert!(back.max_shift_m > free);
        }
    }

    #[test]
    fn path_guide_first_contact_does_not_recover_free_tangential_travel() {
        let mut net = straight_anchored(100);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.conditions[0].pressure_pa = 0.;
        net.nodes[1].position = [0., 0., 2.];
        net.nodes[1].support = SupportKind::Guide { clearance_m: 0.022, friction: 0.3 };
        net.stress_data.cases.entry("OPE1".into()).or_default().loads
            .insert(2, [10., 2., 0., 0., 0., 0.]);
        let h = review_load_path(&net, "OPE1", 4, 1).unwrap();
        assert_eq!(h.steps[0].contacts.len(), 4);
        for sample in &h.steps[0].contacts {
            assert_eq!(sample.node_id, 2);
            assert!(!sample.closed && (sample.opening_m - 0.022).abs() < 1e-9);
        }
        for step in &h.steps {
            let faces = &step.contacts;
            for pair in faces.chunks_exact(2) {
                assert_eq!(pair[0].normal, pair[1].normal.map(|v| -v));
                assert!((pair[0].relative_m + pair[1].relative_m).abs() < 1e-12);
                for gap in pair {
                    assert_eq!(gap.initial_gap_m, 0.022);
                    assert!((gap.opening_m - (0.022 + gap.relative_m).max(0.)).abs() < 1e-9);
                }
            }
        }
        assert_eq!(h.steps[2].closed_gaps, 0);
        assert_eq!(h.steps[3].closed_gaps, 1);
        // At half load the free travel ratio y/x is 2/10.
        let free_y = h.steps[2].max_shift_m / 26f64.sqrt();
        assert!(h.steps[3].max_shift_m >= 0.022_f64.hypot(free_y) - 1e-6);
    }

    #[test]
    fn path_very_stiff_stops_do_not_chatter_on_reversal() {
        for dof in [0, 3] {
            let net = restrained_axis(dof, Some(1e12), 100., 3.);
            let h = review_load_path(&net, "OPE1", 6, 2).unwrap();
            for step in h.steps {
                assert!((step.stops[0].reaction + 3. * step.factor).abs() < 1e-4);
            }
        }
    }

    #[test]
    fn path_stop_linear_limit_imposed_travel_and_invalid_inputs() {
        let mut net = restrained_axis(3, Some(49.), 49., 3.);
        let h = review_load_path(&net, "OPE1", 2, 1).unwrap();
        assert!(h
            .steps
            .iter()
            .all(|s| s.stops[0].slip == 0. && s.stops[0].dissipation_kj == 0.));
        assert!(review_load_path(&net, "OPE1", 0, 1).is_err());
        assert!(review_load_path(&net, "OPE1", 4, 5).is_err());
        assert!(review_load_path(&net, "other", 4, 1).is_err());
        net = straight_anchored(100);
        net.nodes[0].imposed_displacement_m = Some([0., 0.1, 0.]);
        let h = review_load_path(&net, "OPE1", 4, 1).unwrap();
        for step in &h.steps {
            assert!((step.max_shift_m - step.factor * 0.1).abs() < 1e-4);
        }
        let err = rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap_err();
        assert!(err.contains("pressure strain"), "{err}");
        let mut net = restrained_axis(3, None, 0., 2.);
        assert!(review_load_path(&net, "OPE1", 1, 1).is_err());
        net.conditions.push(net.conditions[0].clone());
        assert!(review_load_path(&net, "OPE1", 1, 1).is_err());
    }

    #[test]
    fn path_rotation_cantilever_approaches_circular_arc() {
        let mut net = straight_anchored(100);
        net.conditions[0].temperature_c = net.install_temperature_c;
        assert!(rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap_err().contains("pressure strain"));
        net.conditions[0].pressure_pa = 0.;
        let model =
            compiler::compile_network(&net, &net.conditions[0], &StressOptions::default()).unwrap();
        let frame = &model.ope_input;
        let section = frame.sections.values().next().unwrap();
        let ei = frame.materials.values().next().unwrap().e * 1000. * section.iz;
        // End moment M = EI/L imposes one radian of bending over two metres.
        // Gravity also acts out of plane. Compare in-plane motion only.
        net.nodes[1].external_load_kn = Some([0., 0., 0., 0., 0., ei / 2.]);
        let mut last = f64::INFINITY;
        for divisions in [4, 8, 16, 32] {
            let r = rotation::review_large_rotation(&net, "OPE1", 16, divisions).unwrap();
            if divisions == 32 {
                assert!(r.warnings.iter().all(|m| !m.contains("NL-3") && !m.contains("Sparse Cholesky solver")));
            }
            let tip = r.nodes.iter().find(|n| n.node_id == Some(2)).unwrap();
            let [x, y, _] = tip.translation_m;
            let err = (x - 2. * (1f64.sin() - 1.)).hypot(y - 2. * (1. - 1f64.cos()));
            assert!(err < last, "{tip:?}, err={err} last={last}");
            assert!((tip.linear_m[1] - 1.).abs() < 1e-5 && tip.difference_m > 0.3);
            last = err;
        }
        assert!(last < 0.001, "{last}");
    }

    fn cold_frame() -> PipingNetwork {
        let mut net = straight_anchored(100);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.conditions[0].pressure_pa = 0.;
        net
    }

    #[test]
    fn rotation_review_rejects_mixed_hard_rotation_axes() {
        let mut net = cold_frame();
        net.nodes[1].support = SupportKind::Flexible {
            k_trans_kn_m: [0.; 3],
            k_rot_knm_rad: [0.; 3],
        };
        for mask in 1..7 {
            let fixed = std::array::from_fn(|i| (mask << 3) & (1 << i) != 0);
            net.stress_data.fixed_dofs.insert(2, fixed);
            let err = rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap_err();
            assert!(err.contains("partial rotational"), "{err}");
        }
        net.stress_data.fixed_dofs.clear();
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .movements
            .insert(2, [None, None, None, Some(0.), None, None]);
        let err = rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap_err();
        assert!(err.contains("partial rotational"), "{err}");
        net.stress_data.cases.clear();
        net.stress_data
            .fixed_dofs
            .insert(2, [false, false, false, true, true, true]);
        rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap();
    }

    #[test]
    fn static_rotation_and_cycles_never_drop_prescribed_axes() {
        for support in [
            SupportKind::Free,
            SupportKind::Spring {
                rate_kn_m: 10.,
                cold_load_kn: None,
            },
            SupportKind::Rest { friction: 0. },
            SupportKind::Guide {
                clearance_m: 0.,
                friction: 0.,
            },
            SupportKind::LineStop {
                clearance_m: 0.,
                friction: 0.,
            },
        ] {
            let mut net = cold_frame();
            net.nodes[1].support = support;
            for value in [0., 0.025] {
                net.stress_data
                    .cases
                    .entry("OPE1".into())
                    .or_default()
                    .movements
                    .insert(2, [None, Some(value), None, None, None, None]);
                let err = solve_stress(&net, &StressOptions::default()).unwrap_err();
                assert!(err.contains("OPE1 N2 Y") && err.contains("prescribed movements"), "{err}");
                let err = review_load_path(&net, "OPE1", 2, 1).unwrap_err();
                assert!(
                    err.contains("N2 Y") && err.contains("prescribed movements"),
                    "{err}"
                );
                assert!(rotation::review_large_rotation(&net, "OPE1", 8, 4).is_err());
            }
        }
        let mut net = cold_frame();
        net.nodes.push(make_node(3, [2., 2., 0.], SupportKind::Anchor));
        net.edges = vec![pipe_edge(1, 1, 2, 100, Some(0.25)), pipe_edge(2, 2, 3, 100, None)];
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .movements
            .insert(2, [Some(0.), None, None, None, None, None]);
        assert!(solve_stress(&net, &StressOptions::default()).unwrap_err().contains("N2 X"));
        assert!(review_load_path(&net, "OPE1", 2, 1).unwrap_err().contains("N2 X"));
        assert!(rotation::review_large_rotation(&net, "OPE1", 8, 4)
            .unwrap_err()
            .contains("N2 X"));
    }

    #[test]
    fn path_flexible_fixed_axis_follows_imposed_travel_and_case_zero_overrides() {
        let mut net = cold_frame();
        net.nodes[1].support = SupportKind::Flexible {
            k_trans_kn_m: [0.; 3],
            k_rot_knm_rad: [0.; 3],
        };
        net.nodes[1].imposed_displacement_m = Some([0., 0.02, 0.]);
        assert!(review_load_path(&net, "OPE1", 2, 1).unwrap_err().contains("N2 Y"));
        net.stress_data
            .fixed_dofs
            .insert(2, [false, true, true, false, false, false]);
        let h = review_load_path(&net, "OPE1", 2, 1).unwrap();
        for step in h.steps {
            assert!((step.max_shift_m - step.factor * 0.02).abs() < 1e-9);
        }
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .movements
            .insert(2, [None, Some(0.), None, None, None, None]);
        let h = review_load_path(&net, "OPE1", 2, 1).unwrap();
        assert!(h.steps.iter().all(|step| step.max_shift_m < 1e-9));
        rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap();
    }

    #[test]
    fn rotation_rounded_oblique_bend_stays_on_the_oriented_side() {
        let mut net = cold_frame();
        // First eighth of a 150 mm bend turning (80,60,50) toward (-30,90,70).
        net.nodes[1].position = [0.013206, 0.011333, 0.009381];
        let normal = [-0.026161243211816815, -0.6191494226796652, 0.7848372963545052];
        net.stress_data.sections.insert(
            1,
            piping_ir::StressSection {
                od_m: 0.1143,
                wall_m: 0.00602,
                corrosion_allowance_m: None,
                fluid_density_kg_m3: 998.,
                rigid_mass_kg: None,
                insulation_thickness_m: 0.,
                insulation_density_kg_m3: 0.,
                bend_flanged_ends: 0,
                bend_flexibility_factor: None,
                bend_arc: Some(piping_ir::StressBendArc {
                    radius_m: 0.15,
                    normal,
                    angle_rad: Some(1.0551260134364382),
                }),
            },
        );
        let compile = |net: &PipingNetwork| {
            compiler::compile_frame(net, &net.conditions[0], &StressOptions::default(), compiler::FrameMode::LargeRotation(8))
        };
        let frame = compile(&net).unwrap();
        let mid = &frame.ope_input.nodes["3"];
        assert!(mid.x > net.nodes[1].position[0] * 0.5);
        let arc = net
            .stress_data
            .sections
            .get_mut(&1)
            .unwrap()
            .bend_arc
            .as_mut()
            .unwrap();
        arc.angle_rad = Some(0.13189075167955477); // rounded chord exceeds ideal by 0.36 μm
        compile(&net).unwrap();
        net.stress_data
            .sections
            .get_mut(&1)
            .unwrap()
            .bend_arc
            .as_mut()
            .unwrap()
            .angle_rad = Some(0.12);
        assert!(compile(&net).unwrap_err().contains("inconsistent bend angle"));
        net.nodes[1].position[2] += 0.00001;
        assert!(compile(&net).unwrap_err().contains("oriented normal"));
    }

    #[test]
    fn rotation_gravity_does_not_turn_at_the_local_axis_switch() {
        let mut net = cold_frame();
        net.nodes[1].position = [0., 0.13413053343664805, 2.997];
        let frame =
            compiler::compile_frame(&net, &net.conditions[0], &StressOptions::default(), compiler::FrameMode::LargeRotation(7)).unwrap();
        let mut dead = frame.sus_input.clone();
        dead.loads = frame.dead_loads;
        for mut input in [frame.sus_input, frame.ope_input, dead] {
            rotation::lump_gravity(&mut input).unwrap();
            let mut total = 0.;
            for f in input.loads {
                let dedaliano_engine::types::SolverLoad3D::Nodal(f) = f else {
                    panic!()
                };
                assert!(f.fx.abs() < 1e-12 && f.fy.abs() < 1e-12, "{f:?}");
                total += f.fz;
            }
            assert!((total + 3. * frame.edges[0].weight_kn_m).abs() < 1e-10);
        }
        let r = rotation::review_large_rotation(&net, "OPE1", 8, 7).unwrap();
        assert!(r.nodes.iter().all(|n| n.translation_m[0].abs() < 1e-10));
    }

    #[test]
    fn rotation_refuses_unrepresented_inputs_node_links_and_short_branches() {
        let reject = |net: &PipingNetwork, why: &str| {
            let err = rotation::review_large_rotation(net, "OPE1", 16, 4).unwrap_err();
            assert!(err.contains(why), "{err}");
        };
        let mut net = cold_frame();
        net.conditions[0].pressure_pa = -100000.;
        reject(&net, "pressure");
        net = cold_frame();
        net.nodes[1].imposed_displacement_m = Some([0., 0.25, -0.15]);
        reject(&net, "prescribed movements");
        net = cold_frame();
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .movements
            .insert(2, [Some(0.2), None, None, None, None, None]);
        reject(&net, "prescribed movements");
        net = cold_frame();
        net.nodes[1].support = SupportKind::Flexible {
            k_trans_kn_m: [0.; 3],
            k_rot_knm_rad: [100.; 3],
        };
        reject(&net, "rotational springs");
        net = cold_frame();
        net.nodes
            .push(make_node(3, [2., 0., 0.], SupportKind::Free));
        net.nodes
            .push(make_node(4, [4., 0., 0.], SupportKind::Anchor));
        net.edges.push(pipe_edge(2, 3, 4, 100, None));
        net.stress_data.node_links.push(piping_ir::NodeLink {
            a: 2,
            b: 3,
            dofs: [true; 6],
        });
        reject(&net, "node links");
        net = cold_frame();
        net.nodes
            .push(make_node(3, [4., 0., 0.], SupportKind::Anchor));
        net.nodes
            .push(make_node(4, [2., 0.06, 0.], SupportKind::Free));
        net.edges.push(pipe_edge(2, 2, 3, 100, None));
        net.edges.push(pipe_edge(3, 2, 4, 50, None));
        reject(&net, "run surface");
    }

    /// A cold tee in the XY plane turned by `yaw`: run 1-2-3 along X, branch 2-4 to `branch`
    /// (relative to node 2). Only node 1 is anchored.
    fn cantilevered_tee(half_run: f64, branch: [f64; 3], yaw: f64) -> PipingNetwork {
        let (s, c) = yaw.sin_cos();
        let turn = |p: [f64; 3]| [c * p[0] - s * p[1], s * p[0] + c * p[1], p[2]];
        let mut net = cold_frame();
        net.nodes[1] = make_node(2, turn([half_run, 0., 0.]), SupportKind::Free);
        net.nodes.push(make_node(3, turn([2. * half_run, 0., 0.]), SupportKind::Free));
        net.nodes.push(make_node(
            4,
            turn([half_run + branch[0], branch[1], branch[2]]),
            SupportKind::Free,
        ));
        net.edges = vec![
            pipe_edge(1, 1, 2, 50, None),
            pipe_edge(2, 2, 3, 50, None),
            pipe_edge(3, 2, 4, 50, None),
        ];
        net
    }

    fn motion_at(r: &rotation::RotationReview, id: usize) -> [f64; 3] {
        r.nodes.iter().find(|n| n.node_id == Some(id)).unwrap().translation_m
    }

    #[test]
    fn mechanical_rotation_review_rejects_heated_tee() {
        let mut net = cantilevered_tee(0.5, [0., 1., 0.], 0.);
        net.conditions[0].temperature_c = 180.;
        let err = rotation::review_large_rotation(&net, "OPE1", 8, 4).unwrap_err();
        assert!(err.contains("thermal or pressure strain"), "{err}");
    }

    #[test]
    fn rotation_tee_reaches_full_load_for_every_increment_count() {
        // The joint turns about 3° and 43°. The connector model stalled in most of these runs.
        for (half_run, branch) in [(3., 2.), (8., 4.)] {
            let net = cantilevered_tee(half_run, [0., branch, 0.], 0.);
            let mut tips = vec![];
            for n in [1, 2, 4, 8, 16, 32, 64] {
                let r = rotation::review_large_rotation(&net, "OPE1", n, 4)
                    .unwrap_or_else(|e| panic!("{half_run} m, {n} increments: {e}"));
                assert!(!r.warnings.iter().any(|w| w.contains("is nearly vertical")));
                assert!(r.warnings.iter().filter(|w| w.contains("near global Y")).count() <= 1);
                tips.push(motion_at(&r, 4));
            }
            for tip in &tips {
                assert!((0..3).all(|i| (tip[i] - tips[0][i]).abs() < 1e-7), "{tips:?}");
            }
        }
    }

    #[test]
    fn rotation_tee_does_not_depend_on_the_global_axes() {
        let yaw = 30_f64.to_radians();
        let solve = |yaw| {
            rotation::review_large_rotation(&cantilevered_tee(5., [0., 8., 0.], yaw), "OPE1", 8, 4).unwrap()
        };
        let (plain, turned) = (solve(0.), solve(yaw));
        assert!(!turned.warnings.iter().any(|w| w.contains("not aligned with the global axes")));
        let (s, c) = yaw.sin_cos();
        for id in [2, 3, 4] {
            let [x, y, z] = motion_at(&plain, id);
            let got = motion_at(&turned, id);
            for (g, want) in got.iter().zip([c * x - s * y, s * x + c * y, z]) {
                assert!((g - want).abs() < 1e-7, "node {id}: {got:?}");
            }
        }
        assert!(motion_at(&plain, 4)[2] < -3.);
    }

    #[test]
    fn rotation_tee_agrees_with_the_linear_connector_model() {
        use dedaliano_engine::solver::linear::solve_3d;
        let net = cantilevered_tee(3., [0., 2., 0.], 0.);
        let tip = |model: compiler::CompiledModel| {
            let r = solve_3d(&model.ope_input).unwrap();
            let d = r.displacements.iter().find(|d| d.node_id == 4).unwrap();
            [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz]
        };
        let opts = StressOptions::default();
        let connector = tip(compiler::compile_network(&net, &net.conditions[0], &opts).unwrap());
        let member = tip(compiler::compile_frame(&net, &net.conditions[0], &opts, compiler::FrameMode::LargeRotation(4)).unwrap());
        for dof in [2, 3, 4] {
            let error = (member[dof] / connector[dof] - 1.).abs();
            assert!(error < 1e-4, "DOF {dof}: {member:?} vs {connector:?}");
        }
    }

    /// The relative rotation across the tee must follow the B31J stiffness in axes that turned
    /// with the joint. The moment comes from the loads beyond it in their deformed positions, not
    /// from solver end forces.
    #[test]
    fn rotation_tee_follows_b31j_stiffness_in_axes_that_turn_with_the_joint() {
        use dedaliano_engine::{solver::solve_corotational_3d, types::SolverLoad3D};
        type V = [f64; 3];
        let dot = |a: V, b: V| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let cross = |a: V, b: V| {
            [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
        };
        // Rodrigues' formula for the rotation vector `t`.
        let turn = |t: V, v: V| -> V {
            let angle = dot(t, t).sqrt();
            let k = t.map(|c| c / angle);
            let (s, c) = angle.sin_cos();
            let (kxv, kv) = (cross(k, v), dot(k, v));
            std::array::from_fn(|i| v[i] * c + kxv[i] * s + k[i] * kv * (1. - c))
        };
        let yaw = 20_f64.to_radians();
        let mut net = cantilevered_tee(8., [0., 4., 0.], yaw);
        // An offset end loads the branch in torsion as well.
        let end = net.nodes[3].position;
        net.nodes.push(make_node(5, [end[0] + 1., end[1], end[2] + 0.5], SupportKind::Free));
        net.edges.push(pipe_edge(4, 4, 5, 50, None));
        let mut model =
            compiler::compile_frame(&net, &net.conditions[0], &StressOptions::default(), compiler::FrameMode::LargeRotation(8)).unwrap();
        rotation::lump_gravity(&mut model.ope_input).unwrap();
        let frame = &model.ope_input;
        assert!(frame.connectors.is_empty());
        let result = solve_corotational_3d(frame, 60, 1e-7, 8, false).unwrap();
        assert!(result.converged && result.load_factor == 1.);

        let branch: Vec<_> = model.elements.iter().filter(|m| m.edge_id >= 3).collect();
        let outer: std::collections::BTreeSet<usize> = branch
            .iter()
            .map(|m| &frame.elements[&m.solver_element_id.to_string()])
            .flat_map(|e| [e.node_i, e.node_j])
            .collect();
        let joint = frame
            .elements
            .values()
            .find(|e| e.node_i == 2 && outer.contains(&e.node_j))
            .unwrap();
        let disp = |id| result.results.displacements.iter().find(|d| d.node_id == id).unwrap();
        let place = |id: usize| -> V {
            let (n, d) = (&frame.nodes[&id.to_string()], disp(id));
            [n.x + d.ux, n.y + d.uy, n.z + d.uz]
        };
        let (a, b) = (place(joint.node_i), place(joint.node_j));
        let middle: V = std::array::from_fn(|i| 0.5 * (a[i] + b[i]));
        let mut moment = [0.; 3];
        for load in &frame.loads {
            let SolverLoad3D::Nodal(f) = load else { panic!("expected nodal gravity") };
            if outer.contains(&f.node_id) {
                let p = place(f.node_id);
                let m = cross(std::array::from_fn(|i| p[i] - middle[i]), [f.fx, f.fy, f.fz]);
                moment = std::array::from_fn(|i| moment[i] + m[i]);
            }
        }

        // Branch, in-plane and out-of-plane axes of the undeformed tee.
        let (s, c) = yaw.sin_cos();
        let along = [-s, c, 0.];
        let normal = [0., 0., 1.];
        let axes = [along, normal, cross(along, normal)];
        let spin = |id| [disp(id).rx, disp(id).ry, disp(id).rz];
        let (near, far) = (spin(joint.node_i), spin(joint.node_j));
        assert!(dot(near, near).sqrt() > 0.7, "the joint turns by {near:?} rad");
        let (p, q) = (axes.map(|v| turn(near, v)), axes.map(|v| turn(far, v)));
        // Small relative rotation about each turned axis.
        let relative = [
            0.5 * (dot(q[1], p[2]) - dot(q[2], p[1])),
            0.5 * (dot(q[2], p[0]) - dot(q[0], p[2])),
            0.5 * (dot(q[0], p[1]) - dot(q[1], p[0])),
        ];
        let pipe = &frame.sections[&frame.elements[&branch[0].solver_element_id.to_string()].section_id.to_string()];
        let material = &frame.materials[&joint.material_id.to_string()];
        let e = material.e * 1000.;
        let g = e / (2. * (1. + material.nu));
        let half = 0.5 * 0.0603;
        // Torsion, in-plane and out-of-plane stiffness from the connector of the linear model,
        // whose branch lies on global Y before the yaw.
        let straight = cantilevered_tee(8., [0., 4., 0.], 0.);
        let linear =
            compiler::compile_network(&straight, &straight.conditions[0], &StressOptions::default()).unwrap();
        let connector = linear.ope_input.connectors.values().next().unwrap();
        let k = [connector.k_bend_z, connector.k_bend_y, connector.k_moment];
        for i in 0..3 {
            let rigidity = [g * pipe.j, e * pipe.iy, e * pipe.iz][i];
            let want = dot(moment, p[i]) * (1. / k[i] + half / rigidity);
            assert!(want.abs() > 1e-5, "axis {i} carries no moment: {want}");
            assert!((relative[i] - want).abs() < 0.01 * want.abs(), "axis {i}: {} vs {want}", relative[i]);
        }
    }

    #[test]
    fn rotation_fixed_span_includes_midspan_and_keeps_snubber_ids_separate() {
        let mut net = cold_frame();
        net.nodes[1].position = [12., 0., 0.];
        net.nodes[1].support = SupportKind::Anchor;
        net.edges[0] = pipe_edge(1, 1, 2, 25, None);
        net.stress_data.snubbers.insert(
            2,
            vec![piping_ir::Snubber {
                direction: [0., 1., 0.],
                stiffness_kn_m: None,
            }],
        );
        let frame =
            compiler::compile_frame(&net, &net.conditions[0], &StressOptions::default(), compiler::FrameMode::LargeRotation(8))
                .unwrap();
        let snubber = &frame.snubbers[0];
        assert!(!frame
            .ope_input
            .nodes
            .contains_key(&snubber.ground.to_string()));
        assert!(!frame
            .ope_input
            .elements
            .contains_key(&snubber.connector.to_string()));
        assert!(rotation::review_large_rotation(&net, "OPE1", 16, 1).is_err());
        let r = rotation::review_large_rotation(&net, "OPE1", 16, 8).unwrap();
        assert_eq!(r.nodes.len(), 9);
        let peak = &r.nodes[0];
        assert_eq!(peak.node_id, None);
        assert_eq!(peak.edge_id, Some(1));
        assert_eq!(peak.position_m, [6., 0., 0.]);
        assert!(peak.difference_m > 1e-4);
        assert!(peak.translation_m[2] < 0.);
        assert_eq!(r.geometry.unwrap().original_length_m, 1.5);
    }

    #[test]
    fn rotation_and_history_track_the_trimmed_corner_and_refine_the_bend() {
        let mut net = cold_frame();
        net.nodes[1].position = [4., 0., 0.];
        net.nodes
            .push(make_node(3, [4., 4., 0.], SupportKind::Anchor));
        net.edges = vec![
            pipe_edge(1, 1, 2, 50, Some(0.25)),
            pipe_edge(2, 2, 3, 50, None),
        ];
        net.stress_data
            .cases
            .entry("OPE1".into())
            .or_default()
            .loads
            .insert(1, [0.; 6]);
        let mut first = 0;
        for divisions in [8, 16] {
            let r = rotation::review_large_rotation(&net, "OPE1", 16, divisions).unwrap();
            assert_eq!(r.bend_elements, divisions);
            assert!(r.nodes.len() > first);
            first = r.nodes.len();
            assert!(r.nodes[0].difference_m > 0.);
            assert_eq!(
                r.nodes
                    .iter()
                    .filter(|x| x.node_id == Some(2) && x.bend_point.is_some())
                    .count(),
                3
            );
        }
        net.conditions[0].temperature_c = 80.;
        let h = review_load_path(&net, "OPE1", 2, 1).unwrap();
        let peak = &h.steps[2];
        assert!(peak.max_shift_m > 0.001);
        assert!(peak.shift_node == Some(2) || peak.shift_edge == Some(1));
        assert!(h.steps[4].max_shift_m < 1e-9);
    }

    #[test]
    fn rotation_refines_an_imported_chord_on_its_circle() {
        let mut net = cold_frame();
        net.nodes[1].position = [1., 1., 0.];
        net.stress_data.sections.insert(
            1,
            piping_ir::StressSection {
                od_m: 0.1143,
                wall_m: 0.00602,
                corrosion_allowance_m: None,
                fluid_density_kg_m3: 998.,
                rigid_mass_kg: None,
                insulation_thickness_m: 0.,
                insulation_density_kg_m3: 0.,
                bend_arc: Some(piping_ir::StressBendArc {
                    radius_m: 1.,
                    normal: [0., 0., 1.],
                    angle_rad: Some(std::f64::consts::FRAC_PI_2),
                }),
                bend_flanged_ends: 0,
                bend_flexibility_factor: None,
            },
        );
        let mut first = None;
        for divisions in [8, 16] {
            let r = rotation::review_large_rotation(&net, "OPE1", 8, divisions).unwrap();
            assert_eq!(r.bend_elements, divisions);
            assert!(r.geometry.unwrap().is_bend);
            for n in &r.nodes {
                let [x, y, z] = n.position_m;
                assert!((x.hypot(y - 1.) - 1.).abs() < 1e-10 && z == 0.);
            }
            let tip = r
                .nodes
                .iter()
                .find(|x| x.node_id == Some(2))
                .unwrap()
                .translation_m;
            assert_ne!(first, Some(tip));
            first = Some(tip);
        }
    }

    #[test]
    fn rotation_gravity_is_vertical_and_preserves_total_weight() {
        let mut net = cold_frame();
        net.nodes[1].position = [2., 3., 4.];
        let mut frame =
            compiler::compile_frame(&net, &net.conditions[0], &StressOptions::default(), compiler::FrameMode::LargeRotation(8))
                .unwrap();
        rotation::lump_gravity(&mut frame.ope_input).unwrap();
        let mut fz = 0.;
        let mut moment = 0.;
        for f in frame.ope_input.loads {
            let dedaliano_engine::types::SolverLoad3D::Nodal(f) = f else {
                panic!()
            };
            assert!(f.fx.abs() < 1e-12 && f.fy.abs() < 1e-12);
            assert_eq!([f.mx, f.my, f.mz], [0.; 3]);
            fz += f.fz;
            moment += frame.ope_input.nodes[&f.node_id.to_string()].x * f.fz;
        }
        assert!((fz + 29f64.sqrt() * frame.edges[0].weight_kn_m).abs() < 1e-10);
        assert!((moment - fz).abs() < 1e-10);
    }

    fn straight_anchored(dn: u32) -> PipingNetwork {
        PipingNetwork {
            version: 1,
            name: "cantilever".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Condition".into(),
                temperature_c: 80.0,
                pressure_pa: 500_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [2.0, 0.0, 0.0], SupportKind::Free),
            ],
            edges: vec![pipe_edge(1, 1, 2, dn, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn competing_bend_requests_do_not_pick_a_pipe_by_id_or_order() {
        let mut net = straight_anchored(150);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.nodes.push(make_node(3, [2.0, 3.0, 0.0], SupportKind::Anchor));
        net.edges = vec![pipe_edge(8, 3, 2, 150, None), pipe_edge(4, 1, 2, 150, Some(0.25))];
        let opts = StressOptions::default();
        let original = solve_stress(&net, &opts).unwrap();
        assert!(original.passed && original.ignored_bend_nodes.is_empty());
        for r in [5.0, 0.25] {
            net.edges[0] = pipe_edge(8, 3, 2, 150, Some(r));
            if r == 0.25 {
                net.stress_data.miter_bends.insert(8, piping_ir::MiterBend { joints: 2 });
            }
            for _ in 0..2 {
                let err = solve_stress(&net, &opts).unwrap_err();
                assert!(err.contains("N2: E4 and E8 both declare a bend"), "{err}");
                net.edges.reverse();
            }
        }
        // With E4 cleared, E8's miter joints must reach the compiled bend.
        net.edges[1] = pipe_edge(4, 1, 2, 150, None);
        let single = solve_stress(&net, &opts).unwrap();
        assert!(single.passed && single.ignored_bend_nodes.is_empty());
        assert!(single.warnings.iter().any(|w| w.contains("Miter bend at node 2 (edge 8)")));
    }

    #[test]
    fn condition_envelope_matches_by_id_even_when_row_order_differs() {
        let mut net = straight_anchored(100);
        net.edges[0].id = 41;
        net.nodes.push(make_node(3, [4.0, 0.0, 0.0], SupportKind::Free));
        net.edges.push(pipe_edge(7, 2, 3, 100, None));
        net.conditions.push(OperatingCondition {
            id: "OPE2".into(),
            temperature_c: 120.0,
            ..net.conditions[0].clone()
        });
        let opts = StressOptions::default();
        let mut runs: Vec<_> = net.conditions.iter()
            .map(|cond| check::solve_condition(&net, cond, &opts).unwrap())
            .collect();
        assert_eq!(runs[0].0.edges.len(), 2);
        let second = runs[0].0.edges[1].edge_id;
        assert_eq!(runs[1].0.edges[1].edge_id, second);
        runs[1].0.edges[1].temperature_within_limits = false;
        let aligned = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        assert!(aligned.edges[0].temperature_within_limits);
        assert!(!aligned.edges[1].temperature_within_limits);

        runs[1].0.edges.reverse();
        let mut reordered = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        // Each condition retains its own order in the source tables.
        reordered.condition_stresses[1].edges.reverse();
        assert_eq!(aligned, reordered);

        // A second occurrence at the matching index cannot override the first.
        let mut duplicate = runs[1].0.edges[0].clone();
        duplicate.temperature_within_limits = true;
        runs[1].0.edges[1] = duplicate;
        let repeated = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        assert!(repeated.edges[0].temperature_within_limits);
        assert!(!repeated.edges[1].temperature_within_limits);
        assert!(repeated.edges[0].governing_ratio_upper_bound.is_none());
    }

    #[test]
    fn operating_range_keeps_disjoint_bend_members_and_source_order() {
        let mut net = straight_anchored(100);
        net.nodes.push(make_node(3, [2.0, 2.0, 0.0], SupportKind::Anchor));
        net.edges = vec![pipe_edge(41, 1, 2, 100, Some(0.20)), pipe_edge(7, 2, 3, 100, None)];
        for i in 1..=2 {
            net.conditions.push(OperatingCondition {
                id: format!("EXTRA{i}"),
                temperature_c: 80.0 + 20.0 * i as f64,
                pressure_pa: 500_000.0 + 50_000.0 * i as f64,
                ..net.conditions[0].clone()
            });
        }
        let opts = StressOptions { record_end_actions: true, ..Default::default() };
        let mut runs: Vec<_> = net.conditions.iter()
            .map(|cond| check::solve_condition(&net, cond, &opts).unwrap())
            .collect();
        // Establish a contiguous control in stable edge order.
        for (_, sol) in &mut runs {
            sol.compiled.elements.sort_by_key(|em| em.edge_id);
        }
        let baseline = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        assert_eq!(baseline.condition_ranges.len(), 3);
        assert!(baseline.condition_ranges.iter().all(|c| !c.verified && c.edges.len() == 2));
        for (_, sol) in &mut runs {
            // Change only the ordering across edges. The end selected on a
            // tie must still refer to the same solver member and end.
            let elements = &mut sol.compiled.elements;
            let mut bends = elements.iter().filter(|e| e.edge_id == 41).cloned().collect::<Vec<_>>();
            let other = elements.iter().filter(|e| e.edge_id == 7).cloned().collect::<Vec<_>>();
            assert!(bends.len() >= 2 && !other.is_empty());
            bends.splice(1..1, other);
            assert_eq!(bends.len(), elements.len());
            *elements = bends;
            for case in &mut sol.cases {
                case.sus.element_forces.reverse();
                case.ope.element_forces.reverse();
                if let Some(installed) = &mut case.sus_installed {
                    installed.element_forces.reverse();
                }
            }
        }
        let actual = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        assert_eq!(actual, baseline);
    }

    #[test]
    fn incompatible_condition_frames_cannot_pass_with_a_missing_range() {
        let mut net = straight_anchored(100);
        net.conditions.push(OperatingCondition { id: "OPE2".into(), ..net.conditions[0].clone() });
        let opts = StressOptions::default();
        let mut runs: Vec<_> = net.conditions.iter()
            .map(|cond| check::solve_condition(&net, cond, &opts).unwrap())
            .collect();
        assert!(runs.iter().all(|(r, _)| r.passed));
        // Simulate a different structural discretization after both solves succeeded.
        runs[1].1.compiled.elements[0].solver_element_id += 1;
        let result = check::envelope_conditions(&net, &opts, &runs, 0, None).unwrap();
        assert!(result.condition_ranges.is_empty());
        assert!(!result.ranges_verified() && !result.passed);
        assert!(result.solver_diagnostics.iter().any(|d| d.is_unverified_range()
            && d.cases == ["OPE1", "OPE2"] && d.message.contains("could not be evaluated")));
    }

    // Mirror web/tests/pressure-wall-models.mjs line(n, 8) and its extra cases.
    // This is a stress solve with prescribed conditions, without hydraulic or thermal coupling.
    fn benchmark_line(n: usize, count: usize) -> PipingNetwork {
        let raw: serde_json::Value =
            serde_json::from_str(include_str!("../../../docs/examples/pressure-tee.json")).unwrap();
        let mut net: PipingNetwork = serde_json::from_value(raw["network"].clone()).unwrap();
        let junction = net.nodes[1].clone();
        let outlet = net.nodes[2].hydraulic.clone();
        let pipe = net.edges[0].clone();
        net.name = "Straight DN150".into();
        net.nodes.truncate(1);
        net.edges.clear();
        let mut x = 0.0;
        for i in 1..=n {
            x += 5.5 * 0.1683 / 4.0;
            let mut node = junction.clone();
            node.id = i + 1;
            node.name = Some(format!("N{}", i + 1));
            node.position = [x, 0.0, 0.0];
            if i * 8 / n > (i - 1) * 8 / n {
                node.support = SupportKind::Rest { friction: 0.25 };
            }
            if i == n {
                node.hydraulic = outlet.clone();
            }
            net.nodes.push(node);
            net.edges.push(PipingEdge {
                id: i, from: i, to: i + 1, name: Some(format!("E{i}")), ..pipe.clone()
            });
        }
        for i in net.conditions.len()..count {
            net.conditions.push(OperatingCondition {
                id: format!("S{i}"), name: format!("Step {i}"),
                temperature_c: 21.0 + 10.0 * i as f64,
                pressure_pa: 100_000.0 + 20_000.0 * i as f64,
                ..net.conditions[0].clone()
            });
        }
        net
    }

    // Complete native solve including compilation, OPE, held and installed SUS,
    // certification and envelope. The design verdict is not a benchmark gate.
    // cargo test --offline -p piping-stress --release --lib bench_sus_ -- --ignored --nocapture --test-threads=1
    // For per-size RSS on macOS, run the executable printed by cargo test --no-run:
    // /usr/bin/time -l "$BIN" tests::bench_sus_640 --exact --ignored --nocapture --test-threads=1
    fn time_stress_line(n: usize) {
        use std::hint::black_box;
        use std::time::Instant;

        let net = benchmark_line(n, 2);
        assert_eq!(net.conditions.len(), 2);
        assert_eq!(net.conditions[0].pressure_pa, 100_000.0);
        assert_eq!(net.conditions[1].pressure_pa, 8_000_000.0);
        assert!(net.conditions.iter().all(|cond| cond.temperature_c == 21.0));
        let opts = StressOptions::default();
        let expected = solve_stress(&net, &opts).unwrap(); // Untimed warm-up.
        assert!(expected.converged && expected.used_nonlinear_contact);
        assert_eq!(expected.edges.len(), n);
        assert_eq!(expected.condition_stresses.len(), 2);
        assert_eq!(expected.condition_reactions.len(), 2);
        assert_eq!(expected.condition_displacements.len(), 2);
        assert_eq!(expected.condition_ranges.len(), 1);
        assert_eq!(expected.condition_ranges[0].edges.len(), n);
        for (i, cond) in net.conditions.iter().enumerate() {
            let stresses = &expected.condition_stresses[i];
            let reactions = &expected.condition_reactions[i];
            let motion = &expected.condition_displacements[i];
            assert_eq!(stresses.condition_id, cond.id);
            assert_eq!(reactions.condition_id, cond.id);
            assert_eq!(motion.condition_id, cond.id);
            assert_eq!(stresses.edges.len(), n);
            assert_eq!(reactions.reactions.len(), 9); // Anchor and eight frictional rests.
            assert_eq!(motion.displacements.len(), n + 1);
        }
        let fingerprint = solve_input_fingerprint(&expected).unwrap();
        let mut samples = [0_u128; 5];
        for ns in &mut samples {
            let start = Instant::now();
            let result = black_box(solve_stress(black_box(&net), black_box(&opts)));
            *ns = start.elapsed().as_nanos();
            let actual = result.unwrap();
            assert!(actual == expected, "different complete stress result for {n} runs");
            assert_eq!(solve_input_fingerprint(&actual).unwrap(), fingerprint);
        }
        let mut sorted = samples;
        sorted.sort_unstable();
        println!("solve_stress runs={n} cases=2 result={fingerprint} passed={} median_ns={} samples_ns={samples:?}",
            expected.passed, sorted[sorted.len() / 2]);

        // For exact cross-build comparison, use a fresh directory per binary
        // and cmp the corresponding files. Keep this outside the solve clock.
        if let Some(dir) = std::env::var_os("STRESS_BENCH_DIR") {
            use std::io::{BufWriter, Write};
            let path = std::path::PathBuf::from(dir).join(format!("stress-{n}.json"));
            let mut out = BufWriter::new(std::fs::File::create_new(path).unwrap());
            serde_json::to_writer(&mut out, &expected).unwrap();
            out.flush().unwrap();
        }
    }

    #[test]
    #[ignore = "manual release benchmark"]
    fn bench_sus_640() {
        time_stress_line(640);
    }

    #[test]
    #[ignore = "manual release benchmark"]
    fn bench_sus_1800() {
        time_stress_line(1800);
    }

    /// Native timing of envelope_conditions only. Use the same file on both revisions.
    /// cargo test -p piping-stress --release --lib bench_condition_envelope -- --ignored --nocapture --test-threads=1
    #[test]
    #[ignore = "manual release benchmark"]
    fn bench_condition_envelope() {
        use std::hint::black_box;
        use std::time::Instant;

        const REPETITIONS: usize = 21;
        for (n, count) in [(120, 5), (640, 2), (640, 5), (1800, 2)] {
            let net = benchmark_line(n, count);
            let opts = StressOptions::default();
            let sols: Vec<_> = net.conditions.iter()
                .map(|c| check::solve_solution(&net, c, &opts, false).unwrap())
                .collect();
            let floors = check::SustainedFloors::collect(&net, &opts, &sols, &mut Vec::new()).unwrap();
            let mut runs: Vec<_> = sols.into_iter().map(|sol| {
                let res = check::evaluate_solution(&net, &opts, &sol, Some(&floors)).unwrap();
                (res, sol)
            }).collect();
            let mut governing = 0;
            for (i, (r, _)) in runs.iter().enumerate() {
                assert!(r.converged && r.edges.len() == n);
                assert!(r.edges.iter().map(|e| e.edge_id).eq(runs[0].0.edges.iter().map(|e| e.edge_id)));
                let best = &runs[governing].0;
                if (!r.passed && best.passed) || (r.passed == best.passed && r.max_ratio > best.max_ratio) {
                    governing = i;
                }
            }
            // Counts come from the compiled models, outside both clocks.
            let mut scans = 0usize;
            let mut indexed_members = 0usize;
            let mut pair_visits = 0usize;
            for (i, (_, sol)) in runs.iter().enumerate() {
                let edges = sol.compiled.edges.len();
                let members = sol.compiled.elements.len();
                let pairs = runs.len() - 1 - i;
                assert_eq!(edges, n);
                assert_eq!(members, n);
                scans += pairs * edges * members;
                pair_visits += pairs * members;
                if pairs > 0 {
                    indexed_members += members;
                }
            }
            println!("members runs={n} cases={count} old_comparisons={scans} grouped={indexed_members} visited={pair_visits}");
            let expected = check::envelope_conditions(&net, &opts, &runs, governing, Some(&floors)).unwrap();
            assert_eq!(expected.edges.iter().map(|e| e.edge_id).collect::<BTreeSet<_>>().len(), n);
            assert_eq!(expected.condition_ranges.len(), count * (count - 1) / 2);
            assert!(expected.condition_ranges.iter().all(|pair| pair.edges.len() == n));
            let fingerprint = solve_input_fingerprint(&expected).unwrap();
            let mut samples = [Vec::new(), Vec::new()];
            let mut reversed = false;
            // Alternate order within each pair. Validate both layouts before taking any samples.
            for round in 0..REPETITIONS + 2 {
                for reverse in [round % 2 != 0, round % 2 == 0] {
                    if reversed != reverse {
                        for (i, (r, _)) in runs.iter_mut().enumerate() {
                            if i != governing {
                                r.edges.reverse();
                            }
                        }
                        reversed = reverse;
                    }
                    let input = black_box(runs.as_slice());
                    let start = (round >= 2).then(Instant::now);
                    let result = black_box(check::envelope_conditions(&net, &opts, input, governing, Some(&floors)));
                    let elapsed = start.map(|t| t.elapsed().as_nanos());
                    // Source tables retain their input order. Restore it for the full equality check.
                    let mut actual = result.unwrap();
                    if reverse {
                        for (i, table) in actual.condition_stresses.iter_mut().enumerate() {
                            if i != governing {
                                table.edges.reverse();
                            }
                        }
                    }
                    assert!(actual == expected, "different envelope for {n} x {count}, reversed={reverse}");
                    if let Some(ns) = elapsed {
                        samples[reverse as usize].push(ns);
                    }
                }
            }
            for (order, values) in ["aligned", "reversed"].into_iter().zip(samples) {
                assert_eq!(values.len(), REPETITIONS);
                let mut sorted = values.clone();
                sorted.sort_unstable();
                println!("envelope_conditions runs={n} cases={count} order={order} result={fingerprint} median_ns={} samples_ns={values:?}",
                    sorted[REPETITIONS / 2]);
            }
        }
    }

    fn pump_line(pump_from_rest: bool) -> PipingNetwork {
        PipingNetwork {
            version: 1,
            name: "single-pump-line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 200C".into(),
                temperature_c: 200.0,
                pressure_pa: 800_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(
                    2,
                    [3.0, 0.0, 0.0],
                    if pump_from_rest { SupportKind::Rest { friction: 0.0 } } else { SupportKind::Anchor },
                ),
                make_node(3, [4.5, 0.0, 0.0], SupportKind::Anchor),
                make_node(4, [4.5, 0.0, 3.0], SupportKind::Free),
                make_node(5, [8.5, 0.0, 3.0], SupportKind::Anchor),
            ],
            edges: vec![
                pipe_edge(1, 1, 2, 150, None),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("P-101A".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve: piping_ir::PumpCurve {
                            shutoff_head_m: 60.0,
                            design_flow_m3_s: 0.02,
                            design_head_m: 45.0,
                            npsh_required_m: 3.0,
                        },
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                pipe_edge(3, 3, 4, 150, Some(0.2525)),
                pipe_edge(4, 4, 5, 150, None),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    /// A pump whose nozzle loads fail API 610 must fail the stress verdict, even when the
    /// pipe stresses are within the B31.3 allowables.
    #[test]
    fn a_failing_pump_nozzle_fails_the_stress_verdict() {
        let mut net = pump_line(false);
        net.conditions[0].temperature_c = 80.0;
        let res = solve_stress(&net, &StressOptions::default()).expect("pump line solve");
        assert!(res.max_ratio < 1.0, "test premise: pipe stresses must pass (ratio {})", res.max_ratio);
        let pump = &res.pump_checks[0];
        assert_eq!(pump.passed, Some(false), "test premise: the pump must fail API 610 (ratio {:?})", pump.ratio);
        assert!(!res.passed, "stress verdict passed with API 610 ratio {:?}", pump.ratio);
    }

    /// B31.3 §320.1: S_L uses the section "less allowances". An allowance entered on an edge's
    /// section (as a CAESAR II import carries per element) counts like the global option.
    #[test]
    fn a_section_corrosion_allowance_reduces_the_sustained_section() {
        let mut net = straight_anchored(150);
        let sl = |r: &StressResult| r.edges.iter().map(|e| e.sl_mpa).fold(0.0, f64::max);
        let bare = solve_stress(&net, &StressOptions::default()).expect("no allowance");
        let global = solve_stress(&net, &StressOptions { corrosion_allowance_m: 0.003, ..Default::default() })
            .expect("global allowance");
        net.stress_data.sections.insert(
            1,
            piping_ir::StressSection {
                od_m: 0.1683,
                wall_m: 0.00711,
                corrosion_allowance_m: Some(0.003),
                fluid_density_kg_m3: 998.0,
                rigid_mass_kg: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
                bend_arc: None,
                bend_flanged_ends: 0,
                bend_flexibility_factor: None,
            },
        );
        let per_edge = solve_stress(&net, &StressOptions::default()).expect("section allowance");
        assert!(sl(&global) > 1.2 * sl(&bare), "{} vs {}", sl(&global), sl(&bare));
        assert!((sl(&per_edge) - sl(&global)).abs() < 0.02 * sl(&global), "{} vs {}", sl(&per_edge), sl(&global));
        // The section's own value wins over the global option, also when it is smaller.
        net.stress_data.sections.get_mut(&1).unwrap().corrosion_allowance_m = Some(0.0);
        let zero = solve_stress(&net, &StressOptions { corrosion_allowance_m: 0.003, ..Default::default() })
            .expect("section zero");
        assert!((sl(&zero) - sl(&bare)).abs() < 0.02 * sl(&bare), "{} vs {}", sl(&zero), sl(&bare));
        // A negative or non-finite section value is refused, as at line level, not taken as 0.
        for bad in [-0.001, f64::NAN] {
            net.stress_data.sections.get_mut(&1).unwrap().corrosion_allowance_m = Some(bad);
            let err = solve_stress(&net, &StressOptions::default()).unwrap_err();
            assert!(err.contains("Run E1 corrosion allowance"), "{err}");
        }
    }

    /// The line's allowance applies to every edge without one of its own, over the option.
    #[test]
    fn the_line_corrosion_allowance_applies_to_its_runs() {
        let sl = |r: &StressResult| r.edges.iter().map(|e| e.sl_mpa).fold(0.0, f64::max);
        let mut net = straight_anchored(150);
        let bare = solve_stress(&net, &StressOptions::default()).expect("no allowance");
        let global = solve_stress(&net, &StressOptions { corrosion_allowance_m: 0.003, ..Default::default() })
            .expect("global allowance");
        net.stress_data.corrosion_allowance_m = Some(0.003);
        let line = solve_stress(&net, &StressOptions::default()).expect("line allowance");
        assert!((sl(&line) - sl(&global)).abs() < 1e-9 * sl(&global).max(1.0), "{} vs {}", sl(&line), sl(&global));
        net.stress_data.corrosion_allowance_m = Some(0.0);
        let zero = solve_stress(&net, &StressOptions { corrosion_allowance_m: 0.003, ..Default::default() })
            .expect("line zero");
        assert!((sl(&zero) - sl(&bare)).abs() < 1e-9 * sl(&bare).max(1.0));
        net.stress_data.corrosion_allowance_m = Some(-0.001);
        assert!(solve_stress(&net, &StressOptions::default()).is_err());
    }

    /// Below the Table A-1M minimum the allowable is not granted: the verdict cannot pass.
    #[test]
    fn metal_temperature_outside_table_a1m_limits_fails_the_verdict() {
        let mut net = straight_anchored(150);
        net.conditions[0].temperature_c = -100.0;
        let res = solve_stress(&net, &StressOptions::default()).expect("cold solve");
        assert!(res.edges.iter().all(|e| !e.temperature_within_limits));
        assert!(!res.passed, "A106 B at -100 C passed");
        assert!(res.warnings.iter().any(|w| w.contains("Table A-1M")));

        net.conditions[0].temperature_c = 80.0;
        let res = solve_stress(&net, &StressOptions::default()).expect("warm solve");
        assert!(res.edges.iter().all(|e| e.temperature_within_limits));
    }

    #[test]
    fn auto_api610_populates_pump_checks_for_pump_edges() {
        let net = PipingNetwork {
            version: 1,
            name: "single-pump-line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Warm 80C".into(),
                temperature_c: 80.0,
                pressure_pa: 800_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [3.0, 0.0, 0.0], SupportKind::Rest { friction: 0.0 }),
                make_node(3, [4.5, 0.0, 0.0], SupportKind::Anchor),
                make_node(4, [4.5, 0.0, 3.0], SupportKind::Free),
                make_node(5, [8.5, 0.0, 3.0], SupportKind::Anchor),
            ],
            edges: vec![
                pipe_edge(1, 1, 2, 150, None),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("P-101A".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve: piping_ir::PumpCurve {
                            shutoff_head_m: 60.0,
                            design_flow_m3_s: 0.02,
                            design_head_m: 45.0,
                            npsh_required_m: 3.0,
                        },
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                pipe_edge(3, 3, 4, 150, Some(0.2525)),
                pipe_edge(4, 4, 5, 150, None),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let res = solve_stress(&net, &StressOptions::default()).expect("pump line solve");
        assert_eq!(res.pump_checks.len(), 1);
        let p = &res.pump_checks[0];
        assert_eq!(p.label, "P-101A");
        assert_eq!(p.nozzles.len(), 2);
        assert_eq!(p.nozzles[0].name, "Suction");
        assert_eq!(p.nozzles[1].name, "Discharge");
        assert_eq!(p.nozzles[0].face, api610::Api610Face::End);
        assert_eq!(p.nozzles[1].face, api610::Api610Face::Top);
        assert!(p.centre.is_some());
        assert!(p.ratio.is_some());

        let res_disabled = solve_stress(
            &net,
            &StressOptions {
                auto_check_api610: false,
                ..StressOptions::default()
            },
        )
        .expect("api610 disabled solve");
        assert!(res_disabled.pump_checks.is_empty());
    }

    #[test]
    fn per_edge_temperature_and_pressure_overrides_control_stress_and_wall_check() {
        // Two independent anchored DN150 Sch 40 segments:
        // Edge 1: overridden to 300 C and 5 MPa.
        // Edge 2: overridden to 80 C and 45 MPa (exceeds Sch 40 pressure thickness limit!).
        let net = PipingNetwork {
            version: 1,
            name: "per-edge-pt".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Nominal 150C / 1 MPa".into(),
                temperature_c: 150.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [5.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(3, [10.0, 0.0, 0.0], SupportKind::Anchor),
            ],
            edges: vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 2, 3, 150, None)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let mut edge_temperatures_c = BTreeMap::new();
        edge_temperatures_c.insert(1, 300.0);
        edge_temperatures_c.insert(2, 80.0);
        let mut edge_pressures_pa = BTreeMap::new();
        edge_pressures_pa.insert(1, 5_000_000.0);
        edge_pressures_pa.insert(2, 45_000_000.0);

        let opts = StressOptions {
            edge_temperatures_c,
            edge_pressures_pa,
            ..StressOptions::default()
        };
        let res = solve_stress(&net, &opts).expect("per-edge PT solve");
        let e1 = res.edges.iter().find(|e| e.edge_id == 1).unwrap();
        let e2 = res.edges.iter().find(|e| e.edge_id == 2).unwrap();

        let mat = MaterialSpec::a106_gr_b();
        let expected_se_1 = mat.e_ambient() * mat.thermal_strain(21.0, 300.0);
        let expected_se_2 = mat.e_ambient() * mat.thermal_strain(21.0, 80.0);
        assert!((e1.se_mpa - expected_se_1).abs() / expected_se_1 < 1e-4);
        assert!((e2.se_mpa - expected_se_2).abs() / expected_se_2 < 1e-4);
        assert!(e1.se_mpa > 4.0 * e2.se_mpa);
        assert!(e1.pressure_thickness_ok);
        assert!(!e2.pressure_thickness_ok);
        assert!(!res.passed);
    }

    fn ambient_line(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
        PipingNetwork {
            version: 1,
            name: "line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    fn sus_rotation(r: &StressResult, node: usize) -> [f64; 3] {
        r.displacements
            .iter()
            .find(|d| d.node_id == node && d.bend_point.is_none())
            .unwrap()
            .sus
            .rotation_rad
    }

    /// CAESAR II's rigid element keeps the bore and takes ten times the wall (its printed
    /// moments and rotations on a rigid fix it): a weightless imported rigid cantilever under
    /// a tip load turns by P L² / (2 E I) of that section. The previous section, capped at the
    /// solid one of the same OD, turned 2.5 times as much here.
    #[test]
    fn imported_rigid_keeps_bore_with_ten_times_wall() {
        let mut tip = make_node(2, [1.0, 0.0, 0.0], SupportKind::Free);
        tip.external_load_kn = Some([0.0, 0.0, -50.0, 0.0, 0.0, 0.0]);
        let mut net = ambient_line(
            vec![make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor), tip],
            vec![pipe_edge(1, 1, 2, 150, None)],
        );
        let (od, wall) = (0.1683, 0.00711);
        net.stress_data.sections.insert(
            1,
            piping_ir::StressSection {
                od_m: od,
                wall_m: wall,
                corrosion_allowance_m: None,
                fluid_density_kg_m3: 0.0,
                rigid_mass_kg: Some(0.0),
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
                bend_arc: None,
                bend_flanged_ends: 0,
                bend_flexibility_factor: None,
            },
        );
        let r = solve_stress(&net, &StressOptions::default()).unwrap();
        let bore = od - 2.0 * wall;
        let outer = bore + 20.0 * wall;
        let i = std::f64::consts::PI / 64.0 * (outer.powi(4) - bore.powi(4));
        let ei = net.materials["a106"].e_ambient() * 1000.0 * i;
        let theta = 50.0 / (2.0 * ei);
        let turned = sus_rotation(&r, 2)[1].abs();
        assert!((turned - theta).abs() < 1e-6 * theta, "{turned} vs {theta}");
    }

    /// Independent rack benchmark: parallel axial pipe and lateral rack springs.
    /// Their common translation follows from F = (EA/L + k_rack) u.
    #[test]
    fn rack_flexibility_matches_axial_equilibrium() {
        let (od, wall, length, force) = (0.1683_f64, 0.00711_f64, 3.0, 30.0);
        for k in [5_000.0, 200_000.0, 10_000_000.0] {
            let mut end = make_node(
                2,
                [length, 0.0, 0.0],
                SupportKind::Flexible {
                    k_trans_kn_m: [k, 0.0, 0.0],
                    k_rot_knm_rad: [0.0; 3],
                },
            );
            end.external_load_kn = Some([force, 0.0, 0.0, 0.0, 0.0, 0.0]);
            let net = ambient_line(
                vec![make_node(1, [0.0; 3], SupportKind::Anchor), end],
                vec![pipe_edge(1, 1, 2, 150, None)],
            );
            let area = std::f64::consts::PI * wall * (od - wall);
            let expected = force / (net.materials["a106"].e_ambient() * 1000.0 * area / length + k);
            let result = solve_stress(&net, &StressOptions::default()).unwrap();
            let ux = result
                .displacements
                .iter()
                .find(|d| d.node_id == 2)
                .unwrap()
                .sus
                .translation_m[0];
            let reaction = result
                .reactions
                .iter()
                .find(|r| r.node_id == 2)
                .unwrap()
                .sus_force_kn[0];
            assert!((ux - expected).abs() < expected * 1e-6, "{ux} vs {expected}");
            assert!((reaction + k * expected).abs() < k * expected * 1e-6);
        }
    }

    /// Independent compliance check for a straight, inclined cantilever with
    /// six unequal global support springs. Start with a free-end wrench (F,M).
    /// Add K*q to that wrench to reproduce its free response q with the springs
    /// attached. Subtract the zero-wrench run to cancel distributed weight.
    #[test]
    fn rack_flexibility_matches_inclined_cantilever_in_six_dofs() {
        let (od, wall, l) = (0.1683_f64, 0.00711_f64, 3.0_f64);
        let area = std::f64::consts::PI * wall * (od - wall);
        let i = std::f64::consts::PI / 64.0 * (od.powi(4) - (od - 2.0 * wall).powi(4));
        let mat = MaterialSpec::a106_gr_b();
        let e = mat.e_ambient() * 1000.0;
        let g = e / (2.0 * (1.0 + mat.nu));
        let k = [1800.0, 4100.0, 9300.0, 750.0, 1200.0, 3300.0];
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ]
        };
        for n in [[2.0 / 3.0, -1.0 / 3.0, 2.0 / 3.0], [-0.6, 0.0, 0.8]] {
            let solve = |load| {
                let mut tip = make_node(
                    2,
                    n.map(|x| l * x),
                    SupportKind::Flexible {
                        k_trans_kn_m: [k[0], k[1], k[2]],
                        k_rot_knm_rad: [k[3], k[4], k[5]],
                    },
                );
                tip.external_load_kn = Some(load);
                let net = ambient_line(
                    vec![make_node(1, [0.0; 3], SupportKind::Anchor), tip],
                    vec![pipe_edge(1, 1, 2, 150, None)],
                );
                let result = solve_stress(&net, &StressOptions::default()).unwrap();
                let d = &result
                    .displacements
                    .iter()
                    .find(|d| d.node_id == 2)
                    .unwrap()
                    .sus;
                let r = result.reactions.iter().find(|r| r.node_id == 2).unwrap();
                (
                    [
                        d.translation_m[0],
                        d.translation_m[1],
                        d.translation_m[2],
                        d.rotation_rad[0],
                        d.rotation_rad[1],
                        d.rotation_rad[2],
                    ],
                    [
                        r.sus_force_kn[0],
                        r.sus_force_kn[1],
                        r.sus_force_kn[2],
                        r.sus_moment_knm[0],
                        r.sus_moment_knm[1],
                        r.sus_moment_knm[2],
                    ],
                )
            };
            let (zero, preload) = solve([0.0; 6]);
            for axis in 0..6 {
                let mut wrench = [0.0; 6];
                wrench[axis] = if axis < 3 { 1.0 } else { -0.7 };
                let f = [wrench[0], wrench[1], wrench[2]];
                let m = [wrench[3], wrench[4], wrench[5]];
                let mut q = [0.0; 6];
                for j in 0..3 {
                    let axial = n[j] * dot(n, f);
                    let twist = n[j] * dot(n, m);
                    q[j] = axial * l / (e * area)
                        + (f[j] - axial) * l.powi(3) / (3.0 * e * i)
                        + cross(m, n)[j] * l * l / (2.0 * e * i);
                    q[j + 3] = twist * l / (2.0 * g * i)
                        + (m[j] - twist) * l / (e * i)
                        + cross(n, f)[j] * l * l / (2.0 * e * i);
                }
                let load = std::array::from_fn(|j| wrench[j] + k[j] * q[j]);
                let (d, r) = solve(load);
                for j in 0..6 {
                    let tol = 1e-11 + 1e-6 * q[j].abs();
                    let actual = d[j] - zero[j];
                    assert!(
                        (actual - q[j]).abs() < tol,
                        "load {axis}, dof {j}: {actual} vs {}",
                        q[j]
                    );
                    assert!(
                        (r[j] - preload[j] + k[j] * q[j]).abs() < k[j] * tol,
                        "reaction {axis}, dof {j}"
                    );
                }
            }
        }
    }

    /// A second cantilever acts as an inclined rack strut at the pipe end. Its
    /// condensed tip stiffness couples translations and rotations in plant axes.
    /// Manufacture the load for each independent joint displacement and compare
    /// the solver's motion on both sides of the link and both anchor wrenches.
    #[test]
    fn rack_frame_transfers_the_full_joint_wrench() {
        let (od, wall) = (0.1683_f64, 0.00711_f64);
        let mat = MaterialSpec::a106_gr_b();
        let e = mat.e_ambient() * 1000.0;
        let ea = e * std::f64::consts::PI * wall * (od - wall);
        let ei = e * std::f64::consts::PI / 64.0 * (od.powi(4) - (od - 2.0 * wall).powi(4));
        let gj = ei / (1.0 + mat.nu);
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ]
        };
        // Tip stiffness from the cubic bending field of a clamped circular beam.
        let wrench = |n: [f64; 3], l: f64, q: [f64; 6]| {
            let u = [q[0], q[1], q[2]];
            let r = [q[3], q[4], q[5]];
            let mut p = [0.0; 6];
            for j in 0..3 {
                let axial = n[j] * dot(u, n);
                let twist = n[j] * dot(r, n);
                p[j] = ea / l * axial + 12.0 * ei / l.powi(3) * (u[j] - axial)
                    - 6.0 * ei / l.powi(2) * cross(r, n)[j];
                p[j + 3] = gj / l * twist + 4.0 * ei / l * (r[j] - twist)
                    - 6.0 * ei / l.powi(2) * cross(n, u)[j];
            }
            p
        };
        let pipe = [1.0, 0.0, 0.0];
        let strut = [-1.0 / 3.0, 2.0 / 3.0, 2.0 / 3.0];
        let solve = |load| {
            let mut joint = make_node(2, [0.0; 3], SupportKind::Free);
            joint.external_load_kn = Some(load);
            let mut net = ambient_line(
                vec![
                    make_node(1, [-4.0, 0.0, 0.0], SupportKind::Anchor),
                    joint,
                    make_node(3, [0.0; 3], SupportKind::Free),
                    make_node(4, [1.0, -2.0, -2.0], SupportKind::Anchor),
                ],
                vec![pipe_edge(1, 1, 2, 150, None), pipe_edge(2, 4, 3, 150, None)],
            );
            net.stress_data.node_links.push(piping_ir::NodeLink {
                a: 2,
                b: 3,
                dofs: [true; 6],
            });
            solve_stress(&net, &StressOptions::default()).unwrap()
        };
        let zero = solve([0.0; 6]);
        for axis in 0..6 {
            let mut q = [0.0; 6];
            q[axis] = 1e-4;
            let b = wrench(strut, 3.0, q);
            // The link is a finite penalty in all six directions.
            let pipe_q = std::array::from_fn(|j| q[j] + b[j] / 1e12);
            let a = wrench(pipe, 4.0, pipe_q);
            let loaded = solve(std::array::from_fn(|j| a[j] + b[j]));
            for (id, expected) in [(2, pipe_q), (3, q)] {
                let response = |result: &StressResult| {
                    let d = &result
                        .displacements
                        .iter()
                        .find(|d| d.node_id == id)
                        .unwrap()
                        .sus;
                    [
                        d.translation_m[0],
                        d.translation_m[1],
                        d.translation_m[2],
                        d.rotation_rad[0],
                        d.rotation_rad[1],
                        d.rotation_rad[2],
                    ]
                };
                for j in 0..6 {
                    let delta = response(&loaded)[j] - response(&zero)[j];
                    assert!(
                        (delta - expected[j]).abs() < 1e-9,
                        "axis {axis}, joint {id}, dof {j}: {delta} vs {}",
                        expected[j]
                    );
                }
            }
            for (id, p, arm) in [(1, a, [4.0, 0.0, 0.0]), (4, b, [-1.0, 2.0, 2.0])] {
                let anchor = |result: &StressResult| {
                    let r = result.reactions.iter().find(|r| r.node_id == id).unwrap();
                    (r.sus_force_kn, r.sus_moment_knm)
                };
                let (f, m) = anchor(&loaded);
                let (f0, m0) = anchor(&zero);
                let lever = cross(arm, [p[0], p[1], p[2]]);
                for j in 0..3 {
                    assert!(
                        (f[j] - f0[j] + p[j]).abs() < 1e-5,
                        "axis {axis}, anchor {id}, force {j}"
                    );
                    assert!(
                        (m[j] - m0[j] + p[3 + j] + lever[j]).abs() < 1e-5,
                        "axis {axis}, anchor {id}, moment {j}"
                    );
                }
            }
        }
    }

    /// A one-way translation of a flexible support (a CAESAR II `+Z`) holds the pipe pushed
    /// toward −Z and lets it lift off toward +Z; the same support without it holds both ways.
    #[test]
    fn one_way_flexible_translation_lifts_off() {
        let solve = |load_kn: f64, one_way: bool| {
            let mut end = make_node(
                2,
                [3.0, 0.0, 0.0],
                SupportKind::Flexible {
                    k_trans_kn_m: [0.0, 0.0, 1.0e9],
                    k_rot_knm_rad: [0.0; 3],
                },
            );
            end.external_load_kn = Some([0.0, 0.0, load_kn, 0.0, 0.0, 0.0]);
            let mut net = ambient_line(
                vec![make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor), end],
                vec![pipe_edge(1, 1, 2, 150, None)],
            );
            if one_way {
                net.stress_data.one_way_dofs.insert(2, [0, 0, 1]);
            }
            let r = solve_stress(&net, &StressOptions::default()).unwrap();
            let uz = r
                .displacements
                .iter()
                .find(|d| d.node_id == 2 && d.bend_point.is_none())
                .unwrap()
                .sus
                .translation_m[2];
            let rz = r
                .reactions
                .iter()
                .find(|x| x.node_id == 2)
                .map_or(0.0, |x| x.sus_force_kn[2]);
            (uz, rz)
        };
        // Pushed up well past the pipe's weight: lifts off.
        let (uz, rz) = solve(20.0, true);
        assert!(uz > 1e-3, "lifts off: uz = {uz}");
        assert!(rz.abs() < 1e-6, "no reaction once lifted: {rz}");
        // Held both ways without the one-way entry.
        let (uz, rz) = solve(20.0, false);
        assert!(uz.abs() < 1e-6 && rz.abs() > 10.0, "two-way: uz = {uz}, rz = {rz}");
        // Pushed down: the one-way support bears it (its contact penalty yields microns).
        let (uz, rz) = solve(-20.0, true);
        assert!(uz.abs() < 1e-4 && rz.abs() > 10.0, "bearing: uz = {uz}, rz = {rz}");
    }

    /// A threaded joint at a node puts ASME B31J-2017 Table 1-1 item 5.1's SIF, 2.3, on the
    /// pipe ends meeting there and on no other edge.
    #[test]
    fn threaded_joint_sif_applies_to_pipe_ends_at_its_node() {
        let mut net = ambient_line(
            vec![
                make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                make_node(2, [1.0, 0.0, 0.0], SupportKind::Free),
                make_node(3, [2.0, 0.0, 0.0], SupportKind::Free),
                make_node(4, [3.0, 0.0, 0.0], SupportKind::Anchor),
            ],
            vec![
                pipe_edge(1, 1, 2, 50, None),
                pipe_edge(2, 2, 3, 50, None),
                pipe_edge(3, 3, 4, 50, None),
            ],
        );
        net.stress_data.joints.insert(3, piping_ir::PipeJoint::Threaded);
        let r = solve_stress(&net, &StressOptions::default()).unwrap();
        let edge = |id| r.edges.iter().find(|e| e.edge_id == id).unwrap();
        for id in [2, 3] {
            assert_eq!((edge(id).sif_in_plane, edge(id).sif_out_plane), (2.3, 2.3));
            assert_eq!(edge(id).sif_source, SifSource::Flange { node_id: 3 });
        }
        assert_eq!(edge(1).sif_in_plane, 1.0);
        assert_eq!(edge(1).sif_source, SifSource::StraightPipe);
    }

    /// An operating state without the hanger preset (CAESAR II's case without `H`) is the
    /// operating state of the same model with no preset, and the sustained state keeps it.
    #[test]
    fn operating_state_without_hanger_preset() {
        let solve = |cold_load: Option<f64>, without_preset: bool| {
            let mut net = ambient_line(
                vec![
                    make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                    make_node(
                        2,
                        [4.0, 0.0, 0.0],
                        SupportKind::Spring {
                            rate_kn_m: 200.0,
                            cold_load_kn: cold_load,
                        },
                    ),
                ],
                vec![pipe_edge(1, 1, 2, 150, None)],
            );
            net.stress_data.cases.insert(
                "OPE1".into(),
                piping_ir::StressCase {
                    without_hanger_preset: without_preset,
                    ..Default::default()
                },
            );
            solve_stress(&net, &StressOptions::default()).unwrap()
        };
        let at = |r: &StressResult| {
            let d = r
                .displacements
                .iter()
                .find(|d| d.node_id == 2 && d.bend_point.is_none())
                .unwrap();
            let x = r.reactions.iter().find(|x| x.node_id == 2).unwrap();
            (
                d.sus.translation_m[2],
                d.ope.translation_m[2],
                x.sus_force_kn[2],
                x.ope_force_kn[2],
            )
        };
        let without = at(&solve(Some(1.5), true));
        let no_preset = at(&solve(None, false));
        let preset = at(&solve(Some(1.5), false));
        let close = |a: f64, b: f64| (a - b).abs() < 1e-9 * (1.0 + b.abs());
        assert!(close(without.1, no_preset.1) && close(without.3, no_preset.3), "{without:?} vs {no_preset:?}");
        assert!(close(without.0, preset.0) && close(without.2, preset.2), "{without:?} vs {preset:?}");
        assert!(!close(preset.1, no_preset.1), "the preset moves the operating state");
    }

    /// The Code choices CAESAR II makes where ASME B31.3 / B31J leave one, as options.
    #[test]
    fn code_choice_options() {
        let base = StressOptions::default();
        // B31.3-2022 eq. (1b) adds Sh − SL; eq. (1a) does not.
        let eq1a = StressOptions {
            allowable_range_equation: AllowableRangeEquation::Eq1a,
            ..StressOptions::default()
        };
        assert!((eq1a.allowable_range(1.0, 137.9, 137.9, 40.0) - 1.5 * 137.9).abs() < 1e-9);
        assert!((base.allowable_range(1.0, 137.9, 137.9, 40.0) - (1.5 * 137.9 + 97.9)).abs() < 1e-9);
        // §320.2: max(0.75 i, 1); B31J General Note (d) allows i itself on a bend.
        let sif = StressOptions {
            bend_sustained_index_is_sif: true,
            ..StressOptions::default()
        };
        assert_eq!(base.sustained_index(2.0, true), 1.5);
        assert_eq!(sif.sustained_index(2.0, true), 2.0);
        assert_eq!(sif.sustained_index(2.0, false), 1.5);
        // B31J Table 1-1 Note (3): 1.3/h instead of 1.65/h on a 90° bend only.
        let note3 = StressOptions {
            bend_k_90deg_note3: true,
            ..StressOptions::default()
        };
        let right = Some(std::f64::consts::FRAC_PI_2);
        assert_eq!(base.bend_flexibility(5.28, right), 5.28);
        assert!((note3.bend_flexibility(5.28, right) - 5.28 * 1.3 / 1.65).abs() < 1e-12);
        assert_eq!(note3.bend_flexibility(5.28, Some(std::f64::consts::FRAC_PI_4)), 5.28);
        assert_eq!(note3.bend_flexibility(5.28, None), 5.28);
    }
}

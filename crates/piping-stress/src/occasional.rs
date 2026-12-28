//! ASME B31.3 §302.3.6 occasional load-case checking (uniform seismic/wind,
//! ASCE 7-16 / 7-22 Chapter 13 nonstructural seismic, ASCE 7-16 Chapter 26 wind
//! velocity pressure profile, liquid slug bend momentum, relief/PSV thrust) and
//! ASME B31.3 §302.3.5 / §345 hydrostatic test verification.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::element::compute_local_axes_3d;
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{
    AnalysisResults3D, Displacement3D, ElementForces3D, Reaction3D, SolverDistributedLoad3D,
    SolverLoad3D, SolverNodalLoad3D,
};
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, Fluid, NodeId, OperatingCondition, PipeDimensions, PipingEdge,
    PipingNetwork,
};
use serde::{Deserialize, Serialize};

use crate::check::edge_section;
use crate::compiler::{compile_network, CompiledElementMeta, CompiledModel};
use crate::StressOptions;

/// Default ASME B31.3 §302.3.6(a)(1) occasional allowable stress multiplier `k`.
pub const DEFAULT_OCCASIONAL_K_FACTOR: f64 = 1.33;

/// Hydrostatic test longitudinal stress screen as a fraction of `Sy`. This is a conservative
/// project choice, not a B31.3 limit: B31.3-2022 §302.3.6(b) exempts test stresses from
/// §302.3, and §345.2.1(a) screens both stresses against the yield strength itself.
pub const DEFAULT_HYDRO_LONGITUDINAL_FACTOR: f64 = 0.90;

/// ASME B31.3 §345.2.1(a) hydrostatic test hoop stress ceiling as a fraction of `Sy`.
pub const DEFAULT_HYDRO_HOOP_FACTOR: f64 = 1.00;

/// ASME B31.3 §302.3.6 occasional load case specification.
///
/// Supports uniform seismic/wind acceleration `[gx, gy, gz]` (in multiples of `g`),
/// discrete nodal thrust/PSV forces `(NodeId, [fx, fy, fz])` in Newtons (N), or both
/// acting together, with an optional allowable stress multiplier `k_factor` defaulting
/// to `1.33`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalLoadCase {
    /// Human-readable case label (e.g., `"Seismic +X"`, `"PSV Relief Thrust"`).
    pub name: String,
    /// Optional uniform acceleration vector `[gx, gy, gz]` in g's applied to total
    /// pipe + contents + insulation + valve mass along every element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceleration_g: Option<[f64; 3]>,
    /// Optional nodal thrust / relief forces `(node_id, [fx, fy, fz])` in Newtons (N).
    #[serde(default)]
    pub nodal_forces_n: Vec<(NodeId, [f64; 3])>,
    /// ASME B31.3 §302.3.6 occasional stress multiplier `k` (defaults to `1.33`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k_factor: Option<f64>,
}

impl OccasionalLoadCase {
    /// Constructs a uniform seismic/wind acceleration occasional load case (`[gx, gy, gz]` in g's).
    pub fn seismic(name: impl Into<String>, acceleration_g: [f64; 3]) -> Self {
        Self {
            name: name.into(),
            acceleration_g: Some(acceleration_g),
            nodal_forces_n: Vec::new(),
            k_factor: None,
        }
    }

    /// Constructs a single nodal thrust / PSV relief force occasional load case (force in Newtons).
    pub fn nodal_thrust(name: impl Into<String>, node_id: NodeId, force_n: [f64; 3]) -> Self {
        Self {
            name: name.into(),
            acceleration_g: None,
            nodal_forces_n: vec![(node_id, force_n)],
            k_factor: None,
        }
    }

    /// Overrides the occasional allowable multiplier `k` (default `1.33`).
    pub fn with_k_factor(mut self, k_factor: f64) -> Self {
        self.k_factor = Some(k_factor);
        self
    }

    /// Effective occasional allowable multiplier `k` (defaults to `1.33`).
    pub fn effective_k_factor(&self) -> f64 {
        self.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR)
    }
}

/// Per-edge ASME B31.3 §302.3.6 occasional stress check result (`S_L + S_occ <= k * S_h`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalEdgeResult {
    pub edge_id: EdgeId,
    /// Sustained longitudinal stress `S_L` (MPa).
    pub sl_mpa: f64,
    /// Pure occasional longitudinal stress `S_occ` (MPa).
    pub s_occ_mpa: f64,
    /// Combined sustained + occasional longitudinal stress `S_L + S_occ` (MPa).
    pub total_stress_mpa: f64,
    /// Occasional allowable stress `k * S_h` (MPa), or the §302.3.6(a)(2) alternative under
    /// [`StressOptions::occasional_elevated_temperature_service`].
    pub allowable_mpa: f64,
    /// Governing utilization ratio `(S_L + S_occ) / allowable`.
    pub ratio: f64,
    pub passed: bool,
}

/// Support reactions at a supported pipe node for sustained, pure occasional, and
/// combined (`SUS + OCC`) load states (forces in kN, moments in kN·m).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalReactionResult {
    pub node_id: NodeId,
    pub sus_force_kn: [f64; 3],
    pub sus_moment_knm: [f64; 3],
    pub occ_force_kn: [f64; 3],
    pub occ_moment_knm: [f64; 3],
    pub combined_force_kn: [f64; 3],
    pub combined_moment_knm: [f64; 3],
}

/// Displacements of one point under the sustained, pure occasional and combined (`SUS + OCC`)
/// states. Where the occasional case was also solved with one-way supports free to lift
/// (SUS and OPE bases, both signs), `occ` is the solve giving the point its largest combined
/// translation. For a response spectrum `occ` holds magnitudes without sign and `combined`
/// adds each to the sustained value in the sustained value's direction, as the reactions do.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalDisplacementResult {
    /// Network node; for a bend point, the bend's corner node.
    pub node_id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_point: Option<crate::BendPoint>,
    /// Undeformed position in the network's coordinates (plant coordinates, Z up), m.
    pub position_m: [f64; 3],
    pub sus: crate::NodalDisplacement,
    pub occ: crate::NodalDisplacement,
    pub combined: crate::NodalDisplacement,
}

/// Complete ASME B31.3 §302.3.6 occasional stress analysis output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalStressResult {
    pub case_name: String,
    pub k_factor: f64,
    /// Every edge within its allowable and the case [`Self::verified`].
    pub passed: bool,
    /// False for unresolved junction SIFs, ignored bends, contact fallback, initial-stiffness-only
    /// bilinear stops or a dynamic mesh that missed the target for these occasional forces.
    /// An older result without this field carries no evidence of verification.
    #[serde(default)]
    pub verified: bool,
    /// Junctions with unresolved stress factors in this case's compiled model.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub unverified_sif_nodes: BTreeSet<NodeId>,
    /// Requested bend radii replaced by straight corners in this case's compiled model.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub ignored_bend_nodes: BTreeSet<NodeId>,
    pub governing_ratio: f64,
    /// Maximum nodal displacement magnitude under combined `SUS + OCC` loading (m).
    pub max_displacement_m: f64,
    /// Maximum nodal displacement magnitude under pure `OCC` loading (m).
    pub max_occ_displacement_m: f64,
    pub edges: Vec<OccasionalEdgeResult>,
    /// Only a signed load case can supply a simultaneous structural load.
    /// Spectrum envelopes and older records without this evidence are excluded.
    #[serde(default)]
    pub signed_reactions: bool,
    pub reactions: Vec<OccasionalReactionResult>,
    /// Displacements of every network node (bend corners at their near, mid and far points).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub displacements: Vec<OccasionalDisplacementResult>,
    pub warnings: Vec<String>,
    /// [`network_fingerprint`] of the model the case was solved on, so a consumer such as
    /// the support load sheet can refuse a result from another (or an edited) model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_fingerprint: Option<String>,
}

// The occasional solves and modal histories all use K1. A small ratio
// cannot establish that no stop yielded during the load excursion.
pub(crate) fn uses_initial_stop_stiffness(net: &PipingNetwork) -> bool {
    net.stress_data.bilinear_stops.values().any(|stops| !stops.is_empty())
}

impl OccasionalStressResult {
    /// Keep stresses, reactions and ratios for diagnosis, but never present an
    /// edge as passing when its loading or sustained baseline is unverified.
    fn invalidate(&mut self) {
        self.verified = false;
        self.passed = false;
        for edge in &mut self.edges {
            edge.passed = false;
        }
    }

    /// Applies only to loads that depend on the limited modal basis.
    pub fn invalidate_for_mesh_limit(&mut self) {
        self.invalidate();
        self.warnings.push(
            "The modal mesh reached its refinement limit. Verify the frequencies before accepting these occasional loads.".into(),
        );
    }
}

/// Stable fingerprint (FNV-1a 64, hex) of everything in a network that changes a solve:
/// temperatures, fluid, materials, conditions, nodes, edges and stress data. The name and
/// obstacles are left out.
pub fn network_fingerprint(net: &PipingNetwork) -> String {
    let bytes = serde_json::to_vec(&(
        net.install_temperature_c,
        &net.fluid,
        &net.materials,
        &net.conditions,
        &net.nodes,
        &net.edges,
        &net.stress_data,
    ))
    .unwrap_or_default();
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// Per-edge ASME B31.3 §302.3.5 / §345 hydrostatic test stress check result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydrotestEdgeResult {
    pub edge_id: EdgeId,
    /// Ambient water-filled longitudinal stress with test-pressure end thrust (MPa).
    pub sl_hydro_mpa: f64,
    /// Longitudinal allowable `0.90 * Sy` (MPa).
    pub sl_allowable_mpa: f64,
    /// Longitudinal utilization ratio `sl_hydro_mpa / (0.90 * Sy)`.
    pub sl_ratio: f64,
    /// Barlow hoop stress `P_test * D / (2 * t)` (MPa).
    pub hoop_mpa: f64,
    /// Hoop allowable `Sy` (MPa).
    pub hoop_allowable_mpa: f64,
    /// Hoop utilization ratio `hoop_mpa / Sy`.
    pub hoop_ratio: f64,
    /// Governing ratio `max(sl_ratio, hoop_ratio)`.
    pub governing_ratio: f64,
    /// The hydrotest model supports the longitudinal check on this run.
    /// Hoop stress uses pressure and minimum wall independently of the beam model.
    #[serde(default)]
    pub longitudinal_verified: bool,
    /// Both ratios within limit and the longitudinal check verified.
    pub passed: bool,
}

/// Support reactions at a supported pipe node under cold water-filled hydrostatic test
/// (forces in kN, moments in kN·m).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydrotestReactionResult {
    pub node_id: NodeId,
    pub force_kn: [f64; 3],
    pub moment_knm: [f64; 3],
}

/// Complete ASME B31.3 §302.3.5 / §345 hydrostatic test verification output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydrotestResult {
    pub test_pressure_pa: f64,
    /// Both checks within limit on every run and this case verified.
    pub passed: bool,
    /// Geometry evidence for the longitudinal screen. Older results lack this evidence.
    #[serde(default)]
    pub verified: bool,
    /// Radii replaced with straight corners in the water-filled model.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub ignored_bend_nodes: BTreeSet<NodeId>,
    /// Pending junction factors in this solve, independent of the operating cases.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub unverified_sif_nodes: BTreeSet<NodeId>,
    pub max_sl_ratio: f64,
    pub max_hoop_ratio: f64,
    pub governing_ratio: f64,
    pub max_displacement_m: f64,
    pub edges: Vec<HydrotestEdgeResult>,
    pub reactions: Vec<HydrotestReactionResult>,
    /// Displacements of every network node (bend corners at their near, mid and far points).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub displacements: Vec<HydrotestDisplacementResult>,
    pub warnings: Vec<String>,
}

/// Displacement of one point in the hydrotest state.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydrotestDisplacementResult {
    /// Network node; for a bend point, the bend's corner node.
    pub node_id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_point: Option<crate::BendPoint>,
    /// Undeformed position in the network's coordinates (plant coordinates, Z up), m.
    pub position_m: [f64; 3],
    pub displacement: crate::NodalDisplacement,
}

/// Computes the minimum ASME B31.3-2022 §345.4.2 hydrostatic test pressure (Pa):
/// `P_T = 1.5 * P * max(S_T / S, 1)`. Eq. (24) has no upper cap on `S_T / S` (some
/// earlier editions capped it at 6.5); (a) keeps `P_T >= 1.5 * P`.
pub fn recommended_hydrotest_pressure_pa(
    design_pressure_pa: f64,
    sc_mpa: f64,
    sh_mpa: f64,
) -> f64 {
    let p = design_pressure_pa.max(0.0);
    if !(p.is_finite() && sc_mpa.is_finite() && sh_mpa.is_finite() && sh_mpa > 0.0) {
        return 0.0;
    }
    let temp_ratio = (sc_mpa / sh_mpa).max(1.0);
    1.5 * p * temp_ratio
}

/// Solves sustained (`SUS`) and occasional (`OCC`) mechanical load cases via 3D linear
/// FEA (`dedaliano_engine::solver::linear::solve_3d`) and evaluates ASME B31.3 §302.3.6
/// `S_L + S_occ <= k * S_h` per edge.
pub fn solve_occasional(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    occ: &OccasionalLoadCase,
    opts: &StressOptions,
) -> Result<OccasionalStressResult, String> {
    let k_factor = occ.effective_k_factor();
    if !(k_factor.is_finite() && k_factor > 0.0) {
        return Err(format!(
            "Occasional k_factor must be positive and finite, got {}",
            k_factor
        ));
    }
    if let Some(accel) = occ.acceleration_g {
        if !accel.iter().all(|v| v.is_finite()) {
            return Err("Occasional acceleration_g contains non-finite values".into());
        }
    }
    for &(node_id, force_n) in &occ.nodal_forces_n {
        if !force_n.iter().all(|v| v.is_finite()) {
            return Err(format!(
                "Occasional nodal force at node {} contains non-finite values",
                node_id
            ));
        }
        if net.node(node_id).is_none() {
            return Err(format!(
                "Occasional nodal force references unknown node id {}",
                node_id
            ));
        }
    }

    // Compile with linear supports so both SUS and OCC solve cleanly with `solve_3d`.
    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    };
    let compiled = compile_network(net, cond, &linear_opts)?;
    let mut warnings = compiled.warnings.clone();
    let occ_loads = occasional_loads(&compiled, net, occ, &mut warnings)?;
    let sus_results = solve_3d(&compiled.sus_input)?;
    let contact_sus = contact_sustained_cases(net, cond, opts, &compiled, &mut warnings)?;
    let contact = ContactOccasional::prepare(net, cond, opts, &compiled, &mut warnings)?;
    evaluate_occasional_with_sus(
        &compiled,
        contact.as_ref(),
        &sus_results,
        &contact_sus,
        net,
        opts,
        occ.name.clone(),
        k_factor,
        occ_loads,
        warnings,
    )
}

/// The linear model of one condition with its sustained, operating and pure occasional
/// solutions (rests and guides as bilateral supports).
pub(crate) struct OccasionalSolutions {
    pub compiled: CompiledModel,
    pub sus: AnalysisResults3D,
    pub ope: AnalysisResults3D,
    pub occ: AnalysisResults3D,
    /// The occasional load vector of `occ`.
    pub loads: Vec<SolverLoad3D>,
    pub warnings: Vec<String>,
}

pub(crate) fn occasional_solutions(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    occ: &OccasionalLoadCase,
    opts: &StressOptions,
) -> Result<OccasionalSolutions, String> {
    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        pipeline_code: None,
        ..opts.clone()
    };
    let compiled = compile_network(net, cond, &linear_opts)?;
    let mut warnings = compiled.warnings.clone();
    let loads = occasional_loads(&compiled, net, occ, &mut warnings)?;
    let sus = solve_3d(&compiled.sus_input)?;
    let ope = solve_3d(&compiled.ope_input)?;
    let mut occ_input = compiled.sus_input.clone();
    occ_input.loads = loads.clone();
    let occ = compiled.solve_with_snubbers(&occ_input)?;
    Ok(OccasionalSolutions { compiled, sus, ope, occ, loads, warnings })
}

/// Pipe nodes on a one-way vertical bearing (rests, and guides and line stops on horizontal
/// runs) whose reaction reverses under SUS ± OCC or OPE ± OCC: the support lifts off, so the
/// linear occasional solve, which holds it bilaterally, is not valid there.
pub(crate) fn lifted_rests(_net: &PipingNetwork, sol: &OccasionalSolutions) -> Vec<NodeId> {
    let mut sus = aggregate_reactions(&sol.sus.reactions, &sol.compiled.ground_to_pipe);
    let mut ope = aggregate_reactions(&sol.ope.reactions, &sol.compiled.ground_to_pipe);
    sol.compiled.add_spring_preloads(&mut sus);
    sol.compiled.add_ope_spring_preloads(&mut ope);
    // A snubber at the same node holds the pipe, not the bearing.
    let bearing_occ: Vec<Reaction3D> = sol
        .occ
        .reactions
        .iter()
        .filter(|r| !sol.compiled.snubbers.iter().any(|s| s.ground == r.node_id))
        .cloned()
        .collect();
    let occ = aggregate_reactions(&bearing_occ, &sol.compiled.ground_to_pipe);
    sol.compiled
        .vertical_bearings
        .iter()
        .copied()
        .filter(|id| {
            let fz_occ = occ.get(id).map_or(0.0, |r| r.0[2]).abs();
            [&sus, &ope].iter().any(|base| {
                let fz = base.get(id).map_or(0.0, |r| r.0[2]);
                fz - fz_occ < -1e-9 * (1.0 + fz.abs())
            })
        })
        .collect()
}

/// Assembles the pure occasional load vector on the compiled structural mesh.
fn occasional_loads(
    compiled: &CompiledModel,
    net: &PipingNetwork,
    occ: &OccasionalLoadCase,
    warnings: &mut Vec<String>,
) -> Result<Vec<SolverLoad3D>, String> {
    // Map each edge_id to its distributed total mass weight (kN/m) for seismic/wind acceleration.
    let mut edge_weights_kn_m: HashMap<EdgeId, f64> = HashMap::with_capacity(compiled.edges.len());
    for edge_meta in &compiled.edges {
        let edge = net
            .edge(edge_meta.edge_id)
            .ok_or_else(|| format!("Missing edge id {}", edge_meta.edge_id))?;
        let w = edge_weight_kn_m(net, edge, &edge_meta.dims)?;
        edge_weights_kn_m.insert(edge_meta.edge_id, w);
    }

    // Assemble the pure occasional load vector on the same structural mesh/supports as SUS.
    let mut occ_loads: Vec<SolverLoad3D> = Vec::new();
    if let Some([gx, gy, gz]) = occ.acceleration_g {
        if gx != 0.0 || gy != 0.0 || gz != 0.0 {
            for em in &compiled.elements {
                let weight_kn_m = edge_weights_kn_m.get(&em.edge_id).copied().unwrap_or(0.0);
                if weight_kn_m.abs() == 0.0 || compiled.is_rigid_length(em.solver_element_id) {
                    continue;
                }
                if let Some(dload) = global_element_distributed_load(
                    compiled,
                    em.solver_element_id,
                    [weight_kn_m * gx, weight_kn_m * gy, weight_kn_m * gz],
                ) {
                    occ_loads.push(dload);
                }
            }
        }
    }

    for &(node_id, force_n) in &occ.nodal_forces_n {
        if let Some(nload) = nodal_force_load_n(compiled, net, node_id, force_n, warnings)? {
            occ_loads.push(nload);
        }
    }
    Ok(occ_loads)
}

// ============================================================================
// ASCE 7-16 & ASCE 7-22 Chapter 13 Nonstructural Component Seismic
// ============================================================================

/// ASCE 7 standard edition for Chapter 13 nonstructural component seismic design.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[derive(Default)]
pub enum Asce7Edition {
    /// ASCE 7-16 §13.3.1 eq. (13.3-1..3).
    #[serde(rename = "7-16", alias = "Asce7_16", alias = "asce7_16")]
    #[default]
    Asce7_16,
    /// ASCE 7-22 §13.3.1 eq. (13.3-1..5).
    #[serde(rename = "7-22", alias = "Asce7_22", alias = "asce7_22")]
    Asce7_22,
}


/// ASCE 7-16 / 7-22 Chapter 13 nonstructural component seismic load specification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Asce7SeismicSpec {
    /// Standard edition (`7-16` or `7-22`).
    pub edition: Asce7Edition,
    /// Design short-period spectral response acceleration parameter `S_DS` (in `g`).
    pub sds: f64,
    /// Component importance factor `I_p` (typically `1.0` or `1.5`).
    pub ip: f64,
    /// ASCE 7-16 component amplification factor `a_p` (Table 13.6-1, typically `2.5`).
    pub ap: f64,
    /// ASCE 7-16 component response modification factor `R_p` (Table 13.6-1, e.g. `6.0` or `12.0`).
    pub rp: f64,
    /// ASCE 7-22 component resonance ductility factor `C_AR` (Table 13.6-1).
    pub car: f64,
    /// ASCE 7-22 component strength factor `R_po` (Table 13.6-1).
    pub rpo: f64,
    /// ASCE 7-22 structure ductility reduction factor `R_mu` (eq. 13.3-6, default `1.3`).
    pub rmu: f64,
    /// Optional ASCE 7-22 supporting structure fundamental period `T_a` (s) for `H_f` eq. (13.3-4);
    /// when `None`, eq. (13.3-5) `H_f = 1 + 2.5 * (z / h)` is used.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ta_s: Option<f64>,
    /// Average roof height `h` of the supporting structure above `base_z_m` (m).
    pub roof_height_m: f64,
    /// Global Z elevation `z_base` of the supporting structure's base (m).
    pub base_z_m: f64,
    /// Strength-to-ASD factor (ASCE 7 §2.4.1 default `0.7`).
    pub asd_factor: f64,
    /// Whether to include concurrent vertical seismic acceleration `±0.2 * S_DS * asd_factor`.
    pub include_vertical: bool,
    /// Vertical acceleration sign/multiplier (`+1.0` or `-1.0`) when `include_vertical` is true.
    pub vertical_sign: f64,
    /// Optional ASME B31.3 §302.3.6 occasional allowable stress multiplier `k` (defaults to `1.33`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub k_factor: Option<f64>,
}

impl Default for Asce7SeismicSpec {
    fn default() -> Self {
        Self {
            edition: Asce7Edition::Asce7_16,
            sds: 1.0,
            ip: 1.0,
            ap: 2.5,
            rp: 6.0,
            car: 1.0,
            rpo: 1.5,
            rmu: 1.3,
            ta_s: None,
            roof_height_m: 15.0,
            base_z_m: 0.0,
            asd_factor: 0.7,
            include_vertical: false,
            vertical_sign: 1.0,
            k_factor: None,
        }
    }
}

impl Asce7SeismicSpec {
    /// Constructs an ASCE 7-16 Chapter 13 nonstructural seismic specification (with `asd_factor = 0.7`).
    pub fn asce7_16(sds: f64, ip: f64, ap: f64, rp: f64, roof_height_m: f64, base_z_m: f64) -> Self {
        Self {
            edition: Asce7Edition::Asce7_16,
            sds,
            ip,
            ap,
            rp,
            roof_height_m,
            base_z_m,
            ..Self::default()
        }
    }

    /// Constructs an ASCE 7-22 Chapter 13 nonstructural seismic specification (with `asd_factor = 0.7`).
    #[allow(clippy::too_many_arguments)]
    pub fn asce7_22(
        sds: f64,
        ip: f64,
        car: f64,
        rpo: f64,
        rmu: f64,
        ta_s: Option<f64>,
        roof_height_m: f64,
        base_z_m: f64,
    ) -> Self {
        Self {
            edition: Asce7Edition::Asce7_22,
            sds,
            ip,
            car,
            rpo,
            rmu,
            ta_s,
            roof_height_m,
            base_z_m,
            ..Self::default()
        }
    }

    /// Effective occasional allowable stress multiplier `k` (defaults to `1.33`).
    pub fn effective_k_factor(&self) -> f64 {
        self.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR)
    }

    fn validate(&self) -> Result<(), String> {
        if !(self.sds.is_finite() && self.sds >= 0.0) {
            return Err(format!("ASCE 7 sds must be finite and >= 0, got {}", self.sds));
        }
        if !(self.ip.is_finite() && self.ip > 0.0) {
            return Err(format!("ASCE 7 ip must be finite and > 0, got {}", self.ip));
        }
        if !(self.roof_height_m.is_finite() && self.roof_height_m >= 0.0) {
            return Err(format!(
                "ASCE 7 roof_height_m must be finite and >= 0, got {}",
                self.roof_height_m
            ));
        }
        if !self.base_z_m.is_finite() {
            return Err("ASCE 7 base_z_m must be finite".into());
        }
        if !(self.asd_factor.is_finite() && self.asd_factor > 0.0) {
            return Err(format!(
                "ASCE 7 asd_factor must be finite and > 0, got {}",
                self.asd_factor
            ));
        }
        if self.include_vertical && !self.vertical_sign.is_finite() {
            return Err("ASCE 7 vertical_sign must be finite".into());
        }
        let k = self.effective_k_factor();
        if !(k.is_finite() && k > 0.0) {
            return Err(format!("ASCE 7 k_factor must be finite and > 0, got {}", k));
        }
        match self.edition {
            Asce7Edition::Asce7_16 => {
                if !(self.ap.is_finite() && self.ap > 0.0) {
                    return Err(format!("ASCE 7-16 ap must be finite and > 0, got {}", self.ap));
                }
                if !(self.rp.is_finite() && self.rp > 0.0) {
                    return Err(format!("ASCE 7-16 rp must be finite and > 0, got {}", self.rp));
                }
            }
            Asce7Edition::Asce7_22 => {
                if !(self.car.is_finite() && self.car > 0.0) {
                    return Err(format!("ASCE 7-22 car must be finite and > 0, got {}", self.car));
                }
                if !(self.rpo.is_finite() && self.rpo > 0.0) {
                    return Err(format!("ASCE 7-22 rpo must be finite and > 0, got {}", self.rpo));
                }
                if !(self.rmu.is_finite() && self.rmu > 0.0) {
                    return Err(format!("ASCE 7-22 rmu must be finite and > 0, got {}", self.rmu));
                }
                if let Some(ta) = self.ta_s {
                    if !(ta.is_finite() && ta > 0.0) {
                        return Err(format!("ASCE 7-22 ta_s must be finite and > 0, got {}", ta));
                    }
                }
            }
        }
        Ok(())
    }
}

/// Computes the horizontal seismic force coefficient `F_p / W_p` (in `g`, factored by `asd_factor`)
/// at global element elevation `z_elem_m` per ASCE 7-16 eq. (13.3-1..3) or ASCE 7-22 eq. (13.3-1..5).
pub fn asce7_horizontal_fp_wp(spec: &Asce7SeismicSpec, z_elem_m: f64) -> f64 {
    if spec.sds <= 0.0 {
        return 0.0;
    }
    let ratio = if spec.roof_height_m > 0.0 {
        let z = (z_elem_m - spec.base_z_m).clamp(0.0, spec.roof_height_m);
        z / spec.roof_height_m
    } else {
        0.0
    };
    let fp_raw = match spec.edition {
        Asce7Edition::Asce7_16 => {
            (0.4 * spec.ap * spec.sds * spec.ip / spec.rp) * (1.0 + 2.0 * ratio)
        }
        Asce7Edition::Asce7_22 => {
            let hf = match spec.ta_s {
                Some(ta) if ta > 0.0 => {
                    let a1 = (1.0 / ta).min(2.5);
                    let a2 = (1.0 - (0.4 / ta).powi(2)).max(0.0);
                    1.0 + a1 * ratio + a2 * ratio.powi(10)
                }
                _ => 1.0 + 2.5 * ratio,
            };
            0.4 * spec.sds * spec.ip * (hf / spec.rmu) * (spec.car / spec.rpo)
        }
    };
    let fp_min = 0.3 * spec.sds * spec.ip;
    let fp_max = 1.6 * spec.sds * spec.ip;
    fp_raw.clamp(fp_min, fp_max) * spec.asd_factor
}

/// Computes the concurrent vertical seismic force coefficient (in `g`, factored by `asd_factor`)
/// per ASCE 7 §13.3.1.2 (`vertical_sign * 0.2 * S_DS * asd_factor` when `include_vertical` is enabled).
pub fn asce7_vertical_fp_wp(spec: &Asce7SeismicSpec) -> f64 {
    if spec.include_vertical && spec.sds > 0.0 {
        spec.vertical_sign * 0.2 * spec.sds * spec.asd_factor
    } else {
        0.0
    }
}

/// Solves an ASCE 7-16 / 7-22 Chapter 13 nonstructural component seismic occasional case,
/// applying elevation-dependent inertia loads element-by-element at each element's midpoint height.
pub fn solve_asce7_seismic(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    spec: &Asce7SeismicSpec,
    direction_xy: [f64; 2],
    opts: &StressOptions,
) -> Result<OccasionalStressResult, String> {
    spec.validate()?;
    if !direction_xy.iter().all(|v| v.is_finite()) {
        return Err("ASCE 7 direction_xy contains non-finite values".into());
    }
    // `direction_xy` gives the direction of F_p only: its length must not scale the force.
    let norm = direction_xy[0].hypot(direction_xy[1]);
    if norm <= 0.0 {
        return Err("ASCE 7 direction_xy must not be the zero vector".into());
    }
    let direction_xy = direction_xy.map(|component| component / norm);

    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    };
    let compiled = compile_network(net, cond, &linear_opts)?;
    let mut warnings = compiled.warnings.clone();
    let edge_weights_kn_m = compute_edge_weights_map(net, &compiled)?;

    let gz = asce7_vertical_fp_wp(spec);
    let mut occ_loads: Vec<SolverLoad3D> = Vec::new();

    for em in &compiled.elements {
        let weight_kn_m = edge_weights_kn_m.get(&em.edge_id).copied().unwrap_or(0.0);
        if weight_kn_m.abs() == 0.0 || compiled.is_rigid_length(em.solver_element_id) {
            continue;
        }
        let Some(z_mid) = element_midpoint_z(&compiled, em.solver_element_id) else {
            continue;
        };
        let gh = asce7_horizontal_fp_wp(spec, z_mid);
        let gx = gh * direction_xy[0];
        let gy = gh * direction_xy[1];
        if gx == 0.0 && gy == 0.0 && gz == 0.0 {
            continue;
        }
        if let Some(dload) = global_element_distributed_load(
            &compiled,
            em.solver_element_id,
            [weight_kn_m * gx, weight_kn_m * gy, weight_kn_m * gz],
        ) {
            occ_loads.push(dload);
        }
    }

    let edition_str = match spec.edition {
        Asce7Edition::Asce7_16 => "ASCE 7-16",
        Asce7Edition::Asce7_22 => "ASCE 7-22",
    };
    let case_name = format!(
        "Seismic {} (SDS={:.2}, dir=[{:.2}, {:.2}])",
        edition_str, spec.sds, direction_xy[0], direction_xy[1]
    );

    let sus_results = solve_3d(&compiled.sus_input)?;
    let contact_sus = contact_sustained_cases(net, cond, opts, &compiled, &mut warnings)?;
    let contact = ContactOccasional::prepare(net, cond, opts, &compiled, &mut warnings)?;
    evaluate_occasional_with_sus(
        &compiled,
        contact.as_ref(),
        &sus_results,
        &contact_sus,
        net,
        opts,
        case_name,
        spec.effective_k_factor(),
        occ_loads,
        warnings,
    )
}

// ============================================================================
// ASCE 7-16 Chapter 26 Wind Velocity Pressure Profile
// ============================================================================

/// ASCE 7-16 §26.7 terrain exposure category.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[derive(Default)]
pub enum WindExposure {
    /// Urban/suburban areas (`alpha = 7.0`, `z_g = 365.76 m`).
    B,
    /// Open terrain with scattered obstructions (`alpha = 9.5`, `z_g = 274.32 m`).
    #[default]
    C,
    /// Flat, unobstructed coastal/water surfaces (`alpha = 11.5`, `z_g = 213.36 m`).
    D,
}


impl WindExposure {
    /// Returns `(alpha, z_g_m)` from ASCE 7-16 Table 26.11-1.
    pub fn power_law_params(self) -> (f64, f64) {
        match self {
            Self::B => (7.0, 365.76),
            Self::C => (9.5, 274.32),
            Self::D => (11.5, 213.36),
        }
    }
}

/// Global horizontal wind direction.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[derive(Default)]
pub enum WindDirection {
    #[serde(rename = "+X", alias = "PlusX", alias = "plusX")]
    #[default]
    PlusX,
    #[serde(rename = "-X", alias = "MinusX", alias = "minusX")]
    MinusX,
    #[serde(rename = "+Y", alias = "PlusY", alias = "plusY")]
    PlusY,
    #[serde(rename = "-Y", alias = "MinusY", alias = "minusY")]
    MinusY,
}


impl WindDirection {
    /// Unit vector in global coordinates `[x, y, z]`.
    pub fn unit_vector(self) -> [f64; 3] {
        match self {
            Self::PlusX => [1.0, 0.0, 0.0],
            Self::MinusX => [-1.0, 0.0, 0.0],
            Self::PlusY => [0.0, 1.0, 0.0],
            Self::MinusY => [0.0, -1.0, 0.0],
        }
    }

    /// Short display label (`"+X"`, `"-X"`, `"+Y"`, `"-Y"`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PlusX => "+X",
            Self::MinusX => "-X",
            Self::PlusY => "+Y",
            Self::MinusY => "-Y",
        }
    }
}

/// ASCE 7-16 Chapter 26 wind profile specification for exposed piping.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Asce7WindSpec {
    /// Basic wind speed `V` (m/s).
    pub speed_m_s: f64,
    /// Terrain exposure category (`B`, `C`, or `D`).
    pub exposure: WindExposure,
    /// Horizontal wind direction (`+X`, `-X`, `+Y`, or `-Y`).
    pub direction: WindDirection,
    /// Wind directionality factor `K_d` (ASCE 7-16 Table 26.6-1, default `0.95` for round pipes).
    pub kd: f64,
    /// Topographic factor `K_zt` (ASCE 7-16 §26.8, default `1.0`).
    pub kzt: f64,
    /// Gust-effect factor `G` (ASCE 7-16 §26.11, default `0.85`).
    pub gust_factor_g: f64,
    /// Force / shape drag coefficient `C_f` on exposed pipe outer diameter (default `0.7`).
    pub force_coeff_cf: f64,
    /// Global Z coordinate of ground elevation `ground_z` (m).
    pub ground_z_m: f64,
    /// Optional load factor (e.g. `0.6` for ASD `0.6 W`, defaults to `1.0`).
    pub load_factor: f64,
    /// Optional ASME B31.3 §302.3.6 occasional allowable stress multiplier `k` (defaults to `1.33`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub k_factor: Option<f64>,
}

impl Default for Asce7WindSpec {
    fn default() -> Self {
        Self {
            speed_m_s: 45.0,
            exposure: WindExposure::C,
            direction: WindDirection::PlusY,
            kd: 0.95,
            kzt: 1.0,
            gust_factor_g: 0.85,
            force_coeff_cf: 0.7,
            ground_z_m: 0.0,
            load_factor: 1.0,
            k_factor: None,
        }
    }
}

impl Asce7WindSpec {
    /// Effective occasional allowable stress multiplier `k` (defaults to `1.33`).
    pub fn effective_k_factor(&self) -> f64 {
        self.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR)
    }

    fn validate(&self) -> Result<(), String> {
        if !(self.speed_m_s.is_finite() && self.speed_m_s >= 0.0) {
            return Err(format!(
                "ASCE 7 wind speed_m_s must be finite and >= 0, got {}",
                self.speed_m_s
            ));
        }
        for (name, val) in [
            ("kd", self.kd),
            ("kzt", self.kzt),
            ("gust_factor_g", self.gust_factor_g),
            ("force_coeff_cf", self.force_coeff_cf),
            ("load_factor", self.load_factor),
            ("k_factor", self.effective_k_factor()),
        ] {
            if !(val.is_finite() && val > 0.0) {
                return Err(format!(
                    "ASCE 7 wind {name} must be finite and > 0, got {val}"
                ));
            }
        }
        if !self.ground_z_m.is_finite() {
            return Err("ASCE 7 wind ground_z_m must be finite".into());
        }
        Ok(())
    }
}

/// Computes the ASCE 7-16 Table 26.10-1 velocity pressure exposure coefficient `K_z`
/// at `height_above_ground_m` (clamped between `4.572 m` [15 ft] and `z_g`).
pub fn asce7_kz(exposure: WindExposure, height_above_ground_m: f64) -> f64 {
    let (alpha, zg) = exposure.power_law_params();
    let h = height_above_ground_m.clamp(4.572, zg);
    2.01 * (h / zg).powf(2.0 / alpha)
}

/// Computes the ASCE 7-16 eq. (26.10-1) velocity pressure `q_z = 0.613 * K_z * K_zt * K_d * V^2`
/// in Pascals (`N/m^2`) at global elevation `z_elem_m`.
pub fn asce7_velocity_pressure_pa(wind: &Asce7WindSpec, z_elem_m: f64) -> f64 {
    if wind.speed_m_s <= 0.0 {
        return 0.0;
    }
    let kz = asce7_kz(wind.exposure, z_elem_m - wind.ground_z_m);
    0.613 * kz * wind.kzt * wind.kd * wind.speed_m_s * wind.speed_m_s
}

/// Solves an ASCE 7-16 Chapter 26 wind occasional load case, applying transverse wind line loads
/// `w_wind = q_z * G * C_f * D_outer` (where `D_outer = OD + 2 * t_ins`) perpendicular to each
/// pipe element axis at its midpoint height above `ground_z_m`.
pub fn solve_asce7_wind(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    wind: &Asce7WindSpec,
    opts: &StressOptions,
) -> Result<OccasionalStressResult, String> {
    wind.validate()?;

    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    };
    let compiled = compile_network(net, cond, &linear_opts)?;
    let mut warnings = compiled.warnings.clone();

    let mut exposed_diameters_m: HashMap<EdgeId, f64> = HashMap::with_capacity(compiled.edges.len());
    for edge_meta in &compiled.edges {
        let edge = net
            .edge(edge_meta.edge_id)
            .ok_or_else(|| format!("Missing edge id {}", edge_meta.edge_id))?;
        let ins_thick = match &edge.kind {
            EdgeKind::Pipe {
                insulation_thickness_m,
                ..
            } => insulation_thickness_m.max(0.0),
            EdgeKind::Pump { .. } | EdgeKind::Valve { .. } => 0.0,
        };
        exposed_diameters_m.insert(edge_meta.edge_id, edge_meta.dims.od_m + 2.0 * ins_thick);
    }

    let wind_dir = wind.direction.unit_vector();
    let mut occ_loads: Vec<SolverLoad3D> = Vec::new();

    if wind.speed_m_s > 0.0 {
        for em in &compiled.elements {
            let d_outer = exposed_diameters_m.get(&em.edge_id).copied().unwrap_or(0.0);
            if d_outer <= 0.0 || compiled.is_rigid_length(em.solver_element_id) {
                continue;
            }
            let Some(elem) = compiled
                .sus_input
                .elements
                .get(&em.solver_element_id.to_string())
            else {
                continue;
            };
            let Some(ni) = compiled.sus_input.nodes.get(&elem.node_i.to_string()) else {
                continue;
            };
            let Some(nj) = compiled.sus_input.nodes.get(&elem.node_j.to_string()) else {
                continue;
            };
            let z_mid = 0.5 * (ni.z + nj.z);
            let qz_pa = asce7_velocity_pressure_pa(wind, z_mid);
            // w_wind in N/m -> divide by 1000 for kN/m in SolverDistributedLoad3D.
            let w_wind_kn_m = (qz_pa
                * wind.gust_factor_g
                * wind.force_coeff_cf
                * d_outer
                * wind.load_factor)
                * 1e-3;
            if w_wind_kn_m.abs() == 0.0 {
                continue;
            }

            if let Some(load) = transverse_wind_load(
                em.solver_element_id,
                [ni.x, ni.y, ni.z],
                [nj.x, nj.y, nj.z],
                wind_dir,
                w_wind_kn_m,
            ) {
                occ_loads.push(load);
            }
        }
    }

    let case_name = format!(
        "Wind {} ({:.1} m/s, Exp {:?})",
        wind.direction.as_str(),
        wind.speed_m_s,
        wind.exposure
    );
    let sus_results = solve_3d(&compiled.sus_input)?;
    let contact_sus = contact_sustained_cases(net, cond, opts, &compiled, &mut warnings)?;
    let contact = ContactOccasional::prepare(net, cond, opts, &compiled, &mut warnings)?;
    evaluate_occasional_with_sus(
        &compiled,
        contact.as_ref(),
        &sus_results,
        &contact_sus,
        net,
        opts,
        case_name,
        wind.effective_k_factor(),
        occ_loads,
        warnings,
    )
}

/// Project cross-flow drag onto the pipe axes, including the transverse
/// projected-length factor sine(theta) for a wind angle theta to the axis.
pub(crate) fn transverse_wind_load(
    element_id: usize,
    ni: [f64; 3],
    nj: [f64; 3],
    wind_dir: [f64; 3],
    line_load_kn_m: f64,
) -> Option<SolverLoad3D> {
    let (ex, ey, ez) = compute_local_axes_3d(
        ni[0], ni[1], ni[2], nj[0], nj[1], nj[2], None, None, None, None, false,
    );
    let axial_proj = dot3(wind_dir, ex);
    let d_perp = [
        wind_dir[0] - axial_proj * ex[0],
        wind_dir[1] - axial_proj * ex[1],
        wind_dir[2] - axial_proj * ex[2],
    ];
    let q_global = d_perp.map(|component| line_load_kn_m * component);
    let qy = dot3(q_global, ey);
    let qz = dot3(q_global, ez);
    if qy.abs() <= 1e-18 && qz.abs() <= 1e-18 {
        return None;
    }
    Some(SolverLoad3D::Distributed(SolverDistributedLoad3D {
        element_id,
        q_xi: 0.0,
        q_xj: 0.0,
        q_yi: qy,
        q_yj: qy,
        q_zi: qz,
        q_zj: qz,
        a: None,
        b: None,
    }))
}

// ============================================================================
// Liquid Slug Momentum Bend Forces & Sequential Occasional Envelope
// ============================================================================

/// Velocity input for liquid slug bend momentum evaluation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum SlugVelocityInput {
    /// Uniform flow velocity (m/s) along each pipe edge (`from -> to` when positive).
    Uniform { velocity_m_s: f64 },
    /// Per-edge signed hydraulic velocities (m/s) from `piping-hydraulics` (`from -> to` positive).
    PerEdge {
        edge_velocities_m_s: BTreeMap<EdgeId, f64>,
    },
}

/// Liquid slug impact specification for pipe bend checking.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlugSpec {
    /// Optional liquid slug density `rho` (kg/m³). When `None`, uses `net.fluid.density_kg_m3`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug_density_kg_m3: Option<f64>,
    /// Uniform or per-edge velocity source (m/s).
    pub velocity: SlugVelocityInput,
    /// Dynamic load factor `dlf` (typically `1.0` to `2.0`).
    pub dlf: f64,
    /// Optional ASME B31.3 §302.3.6 occasional allowable stress multiplier `k` (defaults to `1.33`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k_factor: Option<f64>,
}

impl SlugSpec {
    /// Constructs a slug specification with uniform velocity `velocity_m_s` and dynamic load factor `dlf`.
    pub fn uniform(velocity_m_s: f64, dlf: f64) -> Self {
        Self {
            slug_density_kg_m3: None,
            velocity: SlugVelocityInput::Uniform { velocity_m_s },
            dlf,
            k_factor: None,
        }
    }

    /// Constructs a slug specification from hydraulic per-edge velocities `edge_velocities_m_s` and `dlf`.
    pub fn from_edge_velocities(edge_velocities_m_s: &BTreeMap<EdgeId, f64>, dlf: f64) -> Self {
        Self {
            slug_density_kg_m3: None,
            velocity: SlugVelocityInput::PerEdge {
                edge_velocities_m_s: edge_velocities_m_s.clone(),
            },
            dlf,
            k_factor: None,
        }
    }

    /// Overrides the liquid slug density `rho` (kg/m³), useful for two-phase / gas lines carrying liquid slugs.
    pub fn with_slug_density(mut self, density_kg_m3: f64) -> Self {
        self.slug_density_kg_m3 = Some(density_kg_m3);
        self
    }

    /// Overrides the ASME B31.3 §302.3.6 occasional stress multiplier `k` (defaults to `1.33`).
    pub fn with_k_factor(mut self, k_factor: f64) -> Self {
        self.k_factor = Some(k_factor);
        self
    }

    /// Effective occasional allowable stress multiplier `k` (defaults to `1.33`).
    pub fn effective_k_factor(&self) -> f64 {
        self.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR)
    }
}

/// Momentum thrust vector exerted by a liquid slug turning through a pipe bend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlugBendForce {
    /// Bend corner `NodeId`.
    pub node_id: NodeId,
    /// Incoming pipe `EdgeId` bringing the slug into `node_id`.
    pub incoming_edge_id: EdgeId,
    /// Outgoing pipe `EdgeId` leaving `node_id`.
    pub outgoing_edge_id: EdgeId,
    /// Incoming pipe internal bore area `A_bore` (m²).
    pub bore_area_m2: f64,
    /// Flow speed `|v|` entering the bend (m/s).
    pub velocity_m_s: f64,
    /// Dynamic load factor `dlf` applied.
    pub dlf: f64,
    /// Unit flow vector `u_in` entering the bend.
    pub u_in: [f64; 3],
    /// Unit flow vector `u_out` leaving the bend.
    pub u_out: [f64; 3],
    /// Global slug thrust force `F_slug = dlf * rho * A_bore * v^2 * (u_in - u_out)` in Newtons (N).
    pub force_n: [f64; 3],
    /// Resultant slug force magnitude `||F_slug||` in Newtons (N).
    pub force_magnitude_n: f64,
}

/// Envelope across sequential one-bend-at-a-time liquid slug occasional load cases.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlugEnvelopeResult {
    /// Momentum thrust vectors at each detected bend corner.
    pub bend_forces: Vec<SlugBendForce>,
    /// Per-bend ASME B31.3 §302.3.6 occasional stress results (one load case per bend).
    pub bend_cases: Vec<OccasionalStressResult>,
    /// Corner `NodeId` of the worst (governing) bend, or `None` if no bends exist.
    pub governing_bend_node: Option<NodeId>,
    /// Maximum `(S_L + S_occ) / (k * S_h)` utilization ratio across all bends (`0.0` if no bends).
    pub governing_ratio: f64,
    /// True when every bend's occasional stress check passes.
    pub passed: bool,
}

/// Computes liquid slug momentum thrust vectors `F_slug = dlf * rho * A_bore * v^2 * (u_in - u_out)`
/// (in Newtons) at every 2-pipe bend corner in `net`.
pub fn slug_bend_forces(net: &PipingNetwork, spec: &SlugSpec) -> Result<Vec<SlugBendForce>, String> {
    if !(spec.dlf.is_finite() && spec.dlf >= 0.0) {
        return Err(format!(
            "Slug dlf must be finite and non-negative, got {}",
            spec.dlf
        ));
    }
    let rho = spec
        .slug_density_kg_m3
        .unwrap_or(net.fluid.density_kg_m3);
    if !(rho.is_finite() && rho >= 0.0) {
        return Err(format!(
            "Slug density must be finite and non-negative, got {}",
            rho
        ));
    }
    match &spec.velocity {
        SlugVelocityInput::Uniform { velocity_m_s } => {
            if !velocity_m_s.is_finite() {
                return Err("Slug uniform velocity_m_s must be finite".into());
            }
        }
        SlugVelocityInput::PerEdge {
            edge_velocities_m_s,
        } => {
            for (&eid, &v) in edge_velocities_m_s {
                if !v.is_finite() {
                    return Err(format!(
                        "Slug velocity for edge {} must be finite, got {}",
                        eid, v
                    ));
                }
            }
        }
    }

    let mut node_pos: BTreeMap<NodeId, [f64; 3]> = BTreeMap::new();
    for n in &net.nodes {
        node_pos.insert(n.id, n.position);
    }

    let mut node_incident: BTreeMap<NodeId, Vec<&PipingEdge>> = BTreeMap::new();
    for e in &net.edges {
        if !node_pos.contains_key(&e.from) || !node_pos.contains_key(&e.to) {
            return Err(format!(
                "Edge {} references unknown endpoint ({} -> {})",
                e.id, e.from, e.to
            ));
        }
        node_incident.entry(e.from).or_default().push(e);
        node_incident.entry(e.to).or_default().push(e);
    }

    let signed_vel = |edge_id: EdgeId| -> f64 {
        match &spec.velocity {
            SlugVelocityInput::Uniform { velocity_m_s } => *velocity_m_s,
            SlugVelocityInput::PerEdge {
                edge_velocities_m_s,
            } => edge_velocities_m_s.get(&edge_id).copied().unwrap_or(0.0),
        }
    };

    let mut out = Vec::new();
    for (&corner_id, connected) in &node_incident {
        if connected.len() != 2 {
            continue;
        }
        let (e0, e1) = (connected[0], connected[1]);
        let (EdgeKind::Pipe {
            dn: dn0,
            schedule: ref sch0,
            ..
        }, EdgeKind::Pipe {
            dn: dn1,
            schedule: ref sch1,
            ..
        }) = (&e0.kind, &e1.kind)
        else {
            continue;
        };

        // Determine which pipe flows into `corner_id` and which flows out of `corner_id`.
        let v0 = signed_vel(e0.id);
        let v1 = signed_vel(e1.id);

        let e0_enters = (v0 > 0.0 && e0.to == corner_id) || (v0 < 0.0 && e0.from == corner_id);
        let e1_enters = (v1 > 0.0 && e1.to == corner_id) || (v1 < 0.0 && e1.from == corner_id);
        let e0_leaves = (v0 >= 0.0 && e0.from == corner_id) || (v0 <= 0.0 && e0.to == corner_id);
        let e1_leaves = (v1 >= 0.0 && e1.from == corner_id) || (v1 <= 0.0 && e1.to == corner_id);

        let (in_edge, in_dn, in_sch, v_speed, out_edge) = if e0_enters && e1_leaves {
            (e0, *dn0, sch0.as_str(), v0.abs(), e1)
        } else if e1_enters && e0_leaves {
            (e1, *dn1, sch1.as_str(), v1.abs(), e0)
        } else {
            // Zero velocity or opposing/diverging flows at this node.
            continue;
        };

        let dims_in = lookup_pipe(in_dn, in_sch).ok_or_else(|| {
            format!(
                "Edge {} references unknown pipe size DN{} Sch '{}'",
                in_edge.id, in_dn, in_sch
            )
        })?;
        // verify outgoing pipe catalog lookup too
        let (out_dn, out_sch) = match &out_edge.kind {
            EdgeKind::Pipe { dn, schedule, .. } => (*dn, schedule.as_str()),
            _ => unreachable!(),
        };
        if lookup_pipe(out_dn, out_sch).is_none() {
            return Err(format!(
                "Edge {} references unknown pipe size DN{} Sch '{}'",
                out_edge.id, out_dn, out_sch
            ));
        }

        let p_corner = node_pos[&corner_id];
        let p_in_start = if in_edge.to == corner_id {
            node_pos[&in_edge.from]
        } else {
            node_pos[&in_edge.to]
        };
        let p_out_end = if out_edge.from == corner_id {
            node_pos[&out_edge.to]
        } else {
            node_pos[&out_edge.from]
        };

        let Some(u_in) = unit_vec(sub_vec(p_corner, p_in_start)) else {
            continue;
        };
        let Some(u_out) = unit_vec(sub_vec(p_out_end, p_corner)) else {
            continue;
        };

        let du = sub_vec(u_in, u_out);
        let du_norm = (du[0] * du[0] + du[1] * du[1] + du[2] * du[2]).sqrt();
        // Skip collinear straight continuations.
        if du_norm <= 1e-3 {
            continue;
        }

        let flux_n = spec.dlf * rho * dims_in.area_bore_m2 * v_speed * v_speed;
        let force_n = [flux_n * du[0], flux_n * du[1], flux_n * du[2]];
        let force_magnitude_n = flux_n * du_norm;

        out.push(SlugBendForce {
            node_id: corner_id,
            incoming_edge_id: in_edge.id,
            outgoing_edge_id: out_edge.id,
            bore_area_m2: dims_in.area_bore_m2,
            velocity_m_s: v_speed,
            dlf: spec.dlf,
            u_in,
            u_out,
            force_n,
            force_magnitude_n,
        });
    }

    Ok(out)
}

/// Evaluates liquid slug impact at each bend sequentially (one occasional load case per bend,
/// mirroring `addSlugCases` in Stabileo v1) and returns all bend results plus the worst-bend envelope.
pub fn solve_slug_occasional(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    spec: &SlugSpec,
    opts: &StressOptions,
) -> Result<SlugEnvelopeResult, String> {
    let k_factor = spec.effective_k_factor();
    if !(k_factor.is_finite() && k_factor > 0.0) {
        return Err(format!(
            "Slug k_factor must be positive and finite, got {}",
            k_factor
        ));
    }

    // Before the early return below, so a line without bends does not pass unseen.
    net.reject_line_stop_stiffness("Slug analysis")?;
    let bend_forces = slug_bend_forces(net, spec)?;
    if bend_forces.is_empty() {
        return Ok(SlugEnvelopeResult {
            bend_forces,
            bend_cases: Vec::new(),
            governing_bend_node: None,
            governing_ratio: 0.0,
            passed: !uses_initial_stop_stiffness(net),
        });
    }

    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    };
    let compiled = compile_network(net, cond, &linear_opts)?;
    let sus_results = solve_3d(&compiled.sus_input)?;
    let mut contact_warnings = Vec::new();
    let contact_sus = contact_sustained_cases(net, cond, opts, &compiled, &mut contact_warnings)?;
    let contact = ContactOccasional::prepare(net, cond, opts, &compiled, &mut contact_warnings)?;

    let mut bend_cases = Vec::with_capacity(bend_forces.len());
    let mut governing_bend_node: Option<NodeId> = None;
    let mut governing_ratio = -1.0_f64;
    let mut all_passed = true;

    for bf in &bend_forces {
        let mut warnings = compiled.warnings.clone();
        warnings.extend(contact_warnings.iter().cloned());
        let mut occ_loads = Vec::new();
        if let Some(nload) =
            nodal_force_load_n(&compiled, net, bf.node_id, bf.force_n, &mut warnings)?
        {
            occ_loads.push(nload);
        }
        let case_name = format!("Liquid Slug @ Node {} (DLF={:.2})", bf.node_id, bf.dlf);
        let res = evaluate_occasional_with_sus(
            &compiled,
            contact.as_ref(),
            &sus_results,
            &contact_sus,
            net,
            opts,
            case_name,
            k_factor,
            occ_loads,
            warnings,
        )?;
        all_passed &= res.passed;
        if res.governing_ratio > governing_ratio {
            governing_ratio = res.governing_ratio;
            governing_bend_node = Some(bf.node_id);
        }
        bend_cases.push(res);
    }

    Ok(SlugEnvelopeResult {
        bend_forces,
        bend_cases,
        governing_bend_node,
        governing_ratio: governing_ratio.max(0.0),
        passed: all_passed,
    })
}

/// Evaluates the ambient water-filled hydrostatic test case per ASME B31.3 §302.3.5 / §345.
///
/// Replaces the process fluid with ambient water (`Fluid::water_20c()`), solves the cold
/// sustained structural case via `dedaliano_engine::solver::linear::solve_3d`, and checks:
/// - Longitudinal stress (weight + water + test pressure end thrust):
///   `S_L_hydro <= 0.90 * Sy` (see `DEFAULT_HYDRO_LONGITUDINAL_FACTOR`)
/// - Circumferential (hoop) stress: `P_test * D / (2 * t_min) <= Sy`
///
/// Both stresses use the minimum wall `t_min = t_nom * (1 - mill_tolerance)` of new,
/// uncorroded pipe, as B31.3-2022 §345.2.1(a) requires.
pub fn solve_hydrotest(
    net: &PipingNetwork,
    test_pressure_pa: f64,
    opts: &StressOptions,
) -> Result<HydrotestResult, String> {
    if !(test_pressure_pa.is_finite() && test_pressure_pa >= 0.0) {
        return Err(format!(
            "Hydrotest pressure must be non-negative and finite, got {}",
            test_pressure_pa
        ));
    }

    // Spring hangers are locked at their installed position for the test (travel stops in),
    // as the support load sheet's `Dt` does.
    let has_springs = net
        .nodes
        .iter()
        .any(|n| matches!(n.support, piping_ir::SupportKind::Spring { .. }));
    let mut hydro_net = crate::springs::with_springs_locked(net.clone());
    hydro_net.fluid = Fluid::water_20c();
    // Imported sections override the network fluid. Fill them just as the
    // support sheet does for Dt. The compiler still excludes weightless rigids.
    for section in hydro_net.stress_data.sections.values_mut() {
        section.fluid_density_kg_m3 = hydro_net.fluid.density_kg_m3;
    }

    let hydro_cond = OperatingCondition {
        id: "HYDRO".into(),
        name: "Hydrostatic Test".into(),
        temperature_c: net.install_temperature_c,
        pressure_pa: test_pressure_pa,
        cycles: 1,
    };

    let linear_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    };
    let compiled = compile_network(&hydro_net, &hydro_cond, &linear_opts)?;
    let mut warnings = compiled.warnings.clone();
    if has_springs {
        warnings.push("Spring hangers are locked at their installed position for the hydrotest (rigid vertically, no preset).".into());
    }

    let hydro_results = solve_3d(&compiled.sus_input)?;

    let hydro_ef: HashMap<usize, &ElementForces3D> = hydro_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
        .collect();

    let mut elems_by_edge: HashMap<EdgeId, Vec<&CompiledElementMeta>> = HashMap::new();
    for em in &compiled.elements {
        elems_by_edge.entry(em.edge_id).or_default().push(em);
    }

    let p_mpa = test_pressure_pa * 1e-6;
    let mut edge_results = Vec::with_capacity(compiled.edges.len());
    let mut max_sl_ratio = 0.0_f64;
    let mut max_hoop_ratio = 0.0_f64;

    // Straightening a requested bend can redistribute the forces in the whole model.
    // The sustained bending index uses the compiled SIFs of the member being checked.
    let pending_sif: BTreeSet<EdgeId> = hydro_net.edges.iter()
        .filter(|e| compiled.unverified_sif_nodes.contains(&e.from)
            || compiled.unverified_sif_nodes.contains(&e.to))
        .map(|e| e.id)
        .collect();
    for edge_meta in &compiled.edges {
        let mat = hydro_net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;
        let sy = mat.sy_mpa;
        if !(sy.is_finite() && sy > 0.0) {
            return Err(format!(
                "Material '{}' must specify positive yield strength sy_mpa for hydrotest check",
                edge_meta.material_key
            ));
        }

        // New, uncorroded pipe at its minimum wall (§345.2.1(a)): nominal less mill tolerance.
        let od = edge_meta.dims.od_m;
        let t_min = edge_meta.dims.wall_m * (1.0 - opts.mill_tolerance);
        let id_min = od - 2.0 * t_min;
        let a_min = std::f64::consts::FRAC_PI_4 * (od * od - id_min * id_min);
        let a_bore_min = std::f64::consts::FRAC_PI_4 * id_min * id_min;
        let z_min = std::f64::consts::PI * (od.powi(4) - id_min.powi(4)) / (32.0 * od);

        let sl_allowable = DEFAULT_HYDRO_LONGITUDINAL_FACTOR * sy;
        let hoop_allowable = DEFAULT_HYDRO_HOOP_FACTOR * sy;
        let hoop_mpa = (p_mpa * od) / (2.0 * t_min);
        let hoop_ratio = hoop_mpa / hoop_allowable;

        let thrust_kn = (test_pressure_pa * 1e-3) * a_bore_min;

        let mut best_sl = 0.0_f64;
        let elem_list = elems_by_edge
            .get(&edge_meta.edge_id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        for em in elem_list {
            let Some(fh) = hydro_ef.get(&em.solver_element_id) else {
                continue;
            };
            let i_max = em.i_in.max(em.i_out);
            let i_sus = opts.sustained_index(i_max, em.is_bend);

            let ends = [
                (fh.n_start, fh.mx_start, fh.my_start, fh.mz_start),
                (fh.n_end, fh.mx_end, fh.my_end, fh.mz_end),
            ];
            for (n_h, mt_h, my_h, mz_h) in ends {
                // F_a includes the pressure force with its sign (§320.2), as in S_L.
                let s_a = (n_h + thrust_kn).abs() / a_min / 1000.0;
                let s_b = (i_sus * my_h.hypot(mz_h)) / z_min / 1000.0;
                let s_t = mt_h.abs() / (2.0 * z_min) / 1000.0;
                let sl_hydro = (s_a + s_b).hypot(2.0 * s_t);
                if sl_hydro > best_sl {
                    best_sl = sl_hydro;
                }
            }
        }

        let sl_ratio = best_sl / sl_allowable;
        let edge_gov = sl_ratio.max(hoop_ratio);
        max_sl_ratio = max_sl_ratio.max(sl_ratio);
        max_hoop_ratio = max_hoop_ratio.max(hoop_ratio);

        let longitudinal_verified = compiled.ignored_bend_nodes.is_empty()
            && !pending_sif.contains(&edge_meta.edge_id);
        edge_results.push(HydrotestEdgeResult {
            edge_id: edge_meta.edge_id,
            sl_hydro_mpa: best_sl,
            sl_allowable_mpa: sl_allowable,
            sl_ratio,
            hoop_mpa,
            hoop_allowable_mpa: hoop_allowable,
            hoop_ratio,
            governing_ratio: edge_gov,
            longitudinal_verified,
            passed: longitudinal_verified && sl_ratio <= 1.0 && hoop_ratio <= 1.0,
        });
    }

    let mut rxn_map = aggregate_reactions(&hydro_results.reactions, &compiled.ground_to_pipe);
    compiled.add_spring_preloads(&mut rxn_map);
    let mut reactions = Vec::with_capacity(compiled.node_modulus_ratio.len());
    for &node_id in compiled.node_modulus_ratio.keys() {
        let (force_kn, moment_knm) = rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        reactions.push(HydrotestReactionResult {
            node_id,
            force_kn,
            moment_knm,
        });
    }

    let max_displacement_m = max_disp_magnitude(&hydro_results.displacements);
    let hydro_d = crate::check::displacement_index(&hydro_results);
    let displacements = crate::check::report_points(net, &compiled)
        .into_iter()
        .filter_map(|(solver_id, node_id, bend_point, position_m)| {
            let displacement = *hydro_d.get(&solver_id)?;
            Some(HydrotestDisplacementResult { node_id, bend_point, position_m, displacement })
        })
        .collect();
    let governing_ratio = max_sl_ratio.max(max_hoop_ratio);
    let verified = compiled.ignored_bend_nodes.is_empty() && compiled.unverified_sif_nodes.is_empty();
    let passed = verified && edge_results.iter().all(|e| e.passed);

    Ok(HydrotestResult {
        test_pressure_pa,
        passed,
        verified,
        ignored_bend_nodes: compiled.ignored_bend_nodes,
        unverified_sif_nodes: compiled.unverified_sif_nodes,
        max_sl_ratio,
        max_hoop_ratio,
        governing_ratio,
        max_displacement_m,
        edges: edge_results,
        reactions,
        displacements,
        warnings,
    })
}

fn compute_edge_weights_map(
    net: &PipingNetwork,
    compiled: &CompiledModel,
) -> Result<HashMap<EdgeId, f64>, String> {
    let mut edge_weights_kn_m: HashMap<EdgeId, f64> = HashMap::with_capacity(compiled.edges.len());
    for edge_meta in &compiled.edges {
        let edge = net
            .edge(edge_meta.edge_id)
            .ok_or_else(|| format!("Missing edge id {}", edge_meta.edge_id))?;
        let w = edge_weight_kn_m(net, edge, &edge_meta.dims)?;
        edge_weights_kn_m.insert(edge_meta.edge_id, w);
    }
    Ok(edge_weights_kn_m)
}

pub(crate) fn element_midpoint_z(compiled: &CompiledModel, solver_element_id: usize) -> Option<f64> {
    let elem = compiled
        .sus_input
        .elements
        .get(&solver_element_id.to_string())?;
    let ni = compiled.sus_input.nodes.get(&elem.node_i.to_string())?;
    let nj = compiled.sus_input.nodes.get(&elem.node_j.to_string())?;
    Some(0.5 * (ni.z + nj.z))
}

pub(crate) fn global_element_distributed_load(
    compiled: &CompiledModel,
    solver_element_id: usize,
    q_global_kn_m: [f64; 3],
) -> Option<SolverLoad3D> {
    let elem = compiled
        .sus_input
        .elements
        .get(&solver_element_id.to_string())?;
    let ni = compiled.sus_input.nodes.get(&elem.node_i.to_string())?;
    let nj = compiled.sus_input.nodes.get(&elem.node_j.to_string())?;
    let (ex, ey, ez) = compute_local_axes_3d(
        ni.x, ni.y, ni.z, nj.x, nj.y, nj.z, None, None, None, None, false,
    );
    let qx = dot3(q_global_kn_m, ex);
    let qy = dot3(q_global_kn_m, ey);
    let qz = dot3(q_global_kn_m, ez);
    Some(SolverLoad3D::Distributed(SolverDistributedLoad3D {
        element_id: solver_element_id,
        q_xi: qx,
        q_xj: qx,
        q_yi: qy,
        q_yj: qy,
        q_zi: qz,
        q_zj: qz,
        a: None,
        b: None,
    }))
}

fn nodal_force_load_n(
    compiled: &CompiledModel,
    net: &PipingNetwork,
    node_id: NodeId,
    [fx_n, fy_n, fz_n]: [f64; 3],
    warnings: &mut Vec<String>,
) -> Result<Option<SolverLoad3D>, String> {
    if fx_n == 0.0 && fy_n == 0.0 && fz_n == 0.0 {
        return Ok(None);
    }
    let target_node_id = if compiled.sus_input.nodes.contains_key(&node_id.to_string()) {
        node_id
    } else {
        // If a corner node was trimmed into a curved bend arc, apply force to nearest arc node.
        let p = net
            .node(node_id)
            .ok_or_else(|| format!("Unknown node id {}", node_id))?
            .position;
        // Solver nodes are about the plan centre when the plant coordinates are far out.
        let orig_pos = [p[0] - compiled.plan_offset[0], p[1] - compiled.plan_offset[1], p[2]];
        let nearest = compiled
            .sus_input
            .nodes
            .values()
            .min_by(|a, b| {
                let da = dist_sq([a.x, a.y, a.z], orig_pos);
                let db = dist_sq([b.x, b.y, b.z], orig_pos);
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|n| n.id)
            .ok_or_else(|| {
                format!(
                    "Could not locate solver node for occasional force at node {}",
                    node_id
                )
            })?;
        warnings.push(format!(
            "Node {} was replaced by bend arc discretization; applied occasional force to nearest arc node {}.",
            node_id, nearest
        ));
        nearest
    };

    Ok(Some(SolverLoad3D::Nodal(SolverNodalLoad3D {
        node_id: target_node_id,
        fx: fx_n * 1e-3,
        fy: fy_n * 1e-3,
        fz: fz_n * 1e-3,
        mx: 0.0,
        my: 0.0,
        mz: 0.0,
        bw: None,
    })))
}

/// The sustained cases of `cond` solved with its one-way supports (rests and guides that can
/// lift off), as the B31.3 sustained check solves them: the installed support state and, when
/// a support changes state in operation, the operating one held (ASME B31.3 §302.3.5(d): "the
/// maximum value of sustained stress, considering all support conditions, shall be used").
/// The occasional check takes S_L as the larger of these and its own linear sustained case,
/// element end by element end. Empty when the model has no one-way support or
/// `use_nonlinear_contact` is off; with a warning when the contact solve does not converge or
/// its members differ from `compiled`'s.
pub(crate) fn contact_sustained_cases(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    compiled: &CompiledModel,
    warnings: &mut Vec<String>,
) -> Result<Vec<AnalysisResults3D>, String> {
    Ok(sustained_contact_outcome(net, cond, opts, compiled, warnings)?.unwrap_or_default())
}

/// None means that the requested contact solve failed. Some(empty) means no
/// contact solve was needed. Keep these distinct for time-history verdicts.
pub(crate) fn sustained_contact_outcome(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    compiled: &CompiledModel,
    warnings: &mut Vec<String>,
) -> Result<Option<Vec<AnalysisResults3D>>, String> {
    if !opts.use_nonlinear_contact {
        return Ok(Some(Vec::new()));
    }
    let contact_opts = StressOptions {
        use_nonlinear_contact: true,
        certify_linear: false,
        span_mesh_hz: compiled.span_mesh_hz,
        ..opts.clone()
    };
    let (res, sol) = crate::check::solve_condition(net, cond, &contact_opts)?;
    if !sol.compiled.use_nonlinear_contact {
        return Ok(Some(Vec::new()));
    }
    let members = |c: &CompiledModel| -> Vec<(usize, EdgeId)> {
        let mut m: Vec<_> = c.elements.iter().map(|e| (e.solver_element_id, e.edge_id)).collect();
        m.sort_unstable();
        m
    };
    if !res.converged || members(&sol.compiled) != members(compiled) {
        let msg = format!("{SUSTAINED_FALLBACK}; S_L of the occasional check is from the linear sustained case only (supports held bilaterally).");
        if !warnings.contains(&msg) {
            warnings.push(msg);
        }
        return Ok(None);
    }
    Ok(Some(sol
        .cases
        .into_iter()
        .flat_map(|c| std::iter::once(c.sus).chain(c.sus_installed))
        .collect()))
}

/// The occasional load with its sign reversed, or `None` for a load kind the occasional
/// cases do not build.
fn reversed_load(load: &SolverLoad3D) -> Option<SolverLoad3D> {
    match load {
        SolverLoad3D::Nodal(l) => Some(SolverLoad3D::Nodal(SolverNodalLoad3D {
            fx: -l.fx,
            fy: -l.fy,
            fz: -l.fz,
            mx: -l.mx,
            my: -l.my,
            mz: -l.mz,
            bw: l.bw.map(|b| -b),
            ..l.clone()
        })),
        SolverLoad3D::Distributed(l) => Some(SolverLoad3D::Distributed(SolverDistributedLoad3D {
            q_xi: -l.q_xi,
            q_xj: -l.q_xj,
            q_yi: -l.q_yi,
            q_yj: -l.q_yj,
            q_zi: -l.q_zi,
            q_zj: -l.q_zj,
            ..l.clone()
        })),
        _ => None,
    }
}

/// `a − b` for two solves of the same model: displacements and member forces node by node
/// and member by member, reactions summed onto pipe nodes through `ground_to_pipe` first.
fn response_difference(
    a: &AnalysisResults3D,
    b: &AnalysisResults3D,
    ground_to_pipe: &HashMap<usize, NodeId>,
) -> Result<AnalysisResults3D, String> {
    let b_disp: HashMap<usize, &Displacement3D> = b.displacements.iter().map(|d| (d.node_id, d)).collect();
    let b_forces: HashMap<usize, &ElementForces3D> = b.element_forces.iter().map(|f| (f.element_id, f)).collect();
    let mut out = a.clone();
    for d in &mut out.displacements {
        let o = b_disp
            .get(&d.node_id)
            .ok_or_else(|| format!("node {} missing from the base solve", d.node_id))?;
        d.ux -= o.ux;
        d.uy -= o.uy;
        d.uz -= o.uz;
        d.rx -= o.rx;
        d.ry -= o.ry;
        d.rz -= o.rz;
        d.warping = None;
    }
    for f in &mut out.element_forces {
        let o = b_forces
            .get(&f.element_id)
            .ok_or_else(|| format!("element {} missing from the base solve", f.element_id))?;
        f.n_start -= o.n_start;
        f.n_end -= o.n_end;
        f.vy_start -= o.vy_start;
        f.vy_end -= o.vy_end;
        f.vz_start -= o.vz_start;
        f.vz_end -= o.vz_end;
        f.mx_start -= o.mx_start;
        f.mx_end -= o.mx_end;
        f.my_start -= o.my_start;
        f.my_end -= o.my_end;
        f.mz_start -= o.mz_start;
        f.mz_end -= o.mz_end;
    }
    let (ra, rb) = (
        aggregate_reactions(&a.reactions, ground_to_pipe),
        aggregate_reactions(&b.reactions, ground_to_pipe),
    );
    let zero = ([0.0; 3], [0.0; 3]);
    let nodes: std::collections::BTreeSet<NodeId> = ra.keys().chain(rb.keys()).copied().collect();
    out.reactions = nodes
        .into_iter()
        .map(|id| {
            let (fa, ma) = ra.get(&id).copied().unwrap_or(zero);
            let (fb, mb) = rb.get(&id).copied().unwrap_or(zero);
            Reaction3D {
                node_id: id,
                fx: fa[0] - fb[0],
                fy: fa[1] - fb[1],
                fz: fa[2] - fb[2],
                mx: ma[0] - mb[0],
                my: ma[1] - mb[1],
                mz: ma[2] - mb[2],
                bimoment: None,
            }
        })
        .collect();
    Ok(out)
}

/// The model with its one-way supports and its two base solves, the sustained case with the
/// supports settled (installed) and the operating case, for the occasional cases of one
/// condition. ASME B31.3 §302.3.6(a)(1) adds "the stresses produced by occasional loads" to
/// S_L; a rest that the occasional load lifts carries nothing, which a linear solve with the
/// rest held both ways does not show.
pub(crate) struct ContactOccasional {
    compiled: CompiledModel,
    bases: Vec<(&'static str, crate::support_contact::ContactResult3D)>,
}

impl ContactOccasional {
    /// `None` when the occasional cases keep the linear solve: nonlinear contact off, no
    /// one-way supports, a mesh that does not map onto `linear`, or a base solve that did not
    /// converge (the last two with a warning).
    pub(crate) fn prepare(
        net: &PipingNetwork,
        cond: &OperatingCondition,
        opts: &StressOptions,
        linear: &CompiledModel,
        warnings: &mut Vec<String>,
    ) -> Result<Option<Self>, String> {
        if !opts.use_nonlinear_contact {
            return Ok(None);
        }
        let contact_opts = StressOptions {
            use_nonlinear_contact: true,
            certify_linear: false,
            pipeline_code: None,
            ..opts.clone()
        };
        let compiled = compile_network(net, cond, &contact_opts)?;
        if !compiled.use_nonlinear_contact || compiled.gap_elements.is_empty() {
            return Ok(None);
        }
        if crate::check::member_list(&compiled) != crate::check::member_list(linear) {
            linear_fallback(warnings, "the model with one-way supports does not map onto the linear one");
            return Ok(None);
        }
        let seated = crate::check::seated_state(&compiled.gap_elements);
        let mut bases = Vec::with_capacity(2);
        for (label, input) in [("SUS", &compiled.sus_input), ("OPE", &compiled.ope_input)] {
            let base = contact_solve(&compiled, input, seated.clone())?;
            if !base.converged {
                linear_fallback(warnings, &format!("the {label} contact solve {}", base.refusal()));
                return Ok(None);
            }
            bases.push((label, base));
        }
        Ok(Some(Self { compiled, bases }))
    }

    /// For each base and each sign of the load, the contact solve of base ± OCC minus the
    /// base, with the one-way supports free to lift off. `None` (with a warning) when one of
    /// them does not converge or the load cannot be reversed.
    pub(crate) fn responses(
        &self,
        occ_loads: &[SolverLoad3D],
        warnings: &mut Vec<String>,
    ) -> Result<Option<Vec<AnalysisResults3D>>, String> {
        if occ_loads.is_empty() {
            return Ok(None);
        }
        let Some(reversed) = occ_loads.iter().map(reversed_load).collect::<Option<Vec<_>>>() else {
            linear_fallback(warnings, "the occasional load has a kind that cannot be reversed");
            return Ok(None);
        };
        let closed = |r: &crate::support_contact::ContactResult3D, id: usize| {
            r.gap_status.iter().any(|g| g.id == id && g.status == "closed")
        };
        let mut out = Vec::with_capacity(2 * self.bases.len());
        let mut lifted: Vec<NodeId> = Vec::new();
        for (label, base) in &self.bases {
            let input = if *label == "SUS" { &self.compiled.sus_input } else { &self.compiled.ope_input };
            for (sign, loads) in [("+", occ_loads), ("−", reversed.as_slice())] {
                // The snubbers hold the pipe where the base state left it.
                let mut with_occ = self.compiled.with_snubbers(input, Some(&base.results));
                with_occ.loads.extend(loads.iter().cloned());
                let mut r = contact_solve(&self.compiled, &with_occ, base.state.clone())?;
                self.compiled.drop_snubber_nodes(&mut r.results);
                if !r.converged {
                    linear_fallback(warnings, &format!("the {label} {sign} OCC contact solve {}", r.refusal()));
                    return Ok(None);
                }
                for g in self.compiled.gap_elements.iter().filter(|g| g.direction == 2) {
                    if closed(base, g.id) && !closed(&r, g.id) && !lifted.contains(&g.node_j) {
                        lifted.push(g.node_j);
                    }
                }
                out.push(response_difference(&r.results, &base.results, &self.compiled.ground_to_pipe)?);
            }
        }
        if !lifted.is_empty() {
            lifted.sort_unstable();
            let msg = format!(
                "Vertical support(s) at node(s) {lifted:?} lift off under the occasional load; S_occ is the largest of the linear solve and the solves with the one-way supports free to lift (SUS and OPE, both signs)."
            );
            if !warnings.contains(&msg) {
                warnings.push(msg);
            }
        }
        Ok(Some(out))
    }
}

fn contact_solve(
    compiled: &CompiledModel,
    input: &dedaliano_engine::types::SolverInput3D,
    state: crate::support_contact::ContactState,
) -> Result<crate::support_contact::ContactResult3D, String> {
    crate::support_contact::solve_contact_3d(&crate::support_contact::ContactInput3D {
        solver: input.clone(),
        gap_elements: compiled.gap_elements.clone(),
        max_iter: Some(crate::support_contact::contact_max_iter(compiled.gap_elements.len())),
        tolerance: Some(1e-7),
        max_flips: Some(6),
        initial_state: Some(state),
        freeze_state: false,
        settle_gaps: Vec::new(),
        certify: false,
    })
}

/// Openings of the warnings of a case whose contact solves could not be made. Its linear
/// solve holds every rest down, which can understate S_L or S_occ, so the case is not
/// verified ([`OccasionalStressResult::verified`]).
const LINEAR_FALLBACK: &str =
    "The occasional case was solved with the one-way supports held both ways (linear)";
const SUSTAINED_FALLBACK: &str =
    "The sustained case with one-way supports did not converge or does not map onto the occasional model";

fn linear_fallback(warnings: &mut Vec<String>, why: &str) {
    let msg = format!("{LINEAR_FALLBACK}: {why}.");
    if !warnings.contains(&msg) {
        warnings.push(msg);
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_occasional_with_sus(
    compiled: &CompiledModel,
    contact: Option<&ContactOccasional>,
    sus_results: &AnalysisResults3D,
    contact_sus: &[AnalysisResults3D],
    net: &PipingNetwork,
    opts: &StressOptions,
    case_name: String,
    k_factor: f64,
    occ_loads: Vec<SolverLoad3D>,
    mut warnings: Vec<String>,
) -> Result<OccasionalStressResult, String> {
    let mut occ_input = compiled.sus_input.clone();
    occ_input.loads = occ_loads;
    let mut occ_results = vec![compiled.solve_with_snubbers(&occ_input)?];
    if let Some(responses) = match contact {
        Some(c) => c.responses(&occ_input.loads, &mut warnings)?,
        None => None,
    } {
        occ_results.extend(responses);
    }
    evaluate_occasional_results(
        compiled,
        sus_results,
        contact_sus,
        &occ_results,
        net,
        opts,
        case_name,
        k_factor,
        warnings,
        false,
    )
}

/// The occasional allowable of an edge: k·S_h (§302.3.6(a)(1)), or, under
/// [`StressOptions::occasional_elevated_temperature_service`] and at or above T_cr, the
/// §302.3.6(a)(2) alternative: the lower of (-a) the strength reduction factor (1.0 for
/// austenitic stainless steel, 0.8 for other materials, in the absence of more applicable
/// data) times 90 % of S_y(T) of BPVC II-D Table Y-1, and (-b) four times S_h, both after
/// the (3) modifications already applied to `sh`.
fn occasional_allowable(
    mat: &piping_ir::MaterialSpec,
    edge_meta: &crate::compiler::CompiledEdgeMeta,
    sh: f64,
    k_factor: f64,
    opts: &StressOptions,
    warnings: &mut Vec<String>,
) -> f64 {
    let basic = k_factor * sh;
    if !opts.occasional_elevated_temperature_service {
        return basic;
    }
    let t = edge_meta.temperature_c;
    let mut note = |msg: String| {
        if !warnings.contains(&msg) {
            warnings.push(msg);
        }
    };
    let Some(tcr) = mat.creep_onset_tcr_c() else {
        note(format!(
            "Material '{}': no T_cr on record (BPVC II-D Table 1A), so the §302.3.6(a)(2) elevated temperature occasional allowable is not used; k·S_h applies.",
            edge_meta.material_key
        ));
        return basic;
    };
    if t < tcr {
        note(format!(
            "Material '{}' at {t:.0} °C: below T_cr = {tcr:.0} °C, not Elevated Temperature Fluid Service; the occasional allowable stays k·S_h (§302.3.6(a)(1)).",
            edge_meta.material_key
        ));
        return basic;
    }
    let Some(sy) = mat.try_yield_strength_mpa(t, edge_meta.dims.wall_m) else {
        note(format!(
            "Material '{}' at {t:.0} °C: BPVC II-D Table Y-1 gives no yield strength, so the §302.3.6(a)(2) alternative is not used; k·S_h applies.",
            edge_meta.material_key
        ));
        return basic;
    };
    let srf = if mat.is_austenitic() { 1.0 } else { 0.8 };
    let alternative = (srf * 0.9 * sy).min(4.0 * sh);
    note(format!(
        "Material '{}' at {t:.0} °C (T_cr = {tcr:.0} °C): occasional allowable {alternative:.1} MPa by §302.3.6(a)(2), the lower of {srf}·0.9·S_y = {:.1} MPa and 4·S_h = {:.1} MPa, in place of k·S_h = {basic:.1} MPa; valid for occasional loads of no more than 10 h over the life of the system.",
        edge_meta.material_key,
        srf * 0.9 * sy,
        4.0 * sh
    ));
    alternative
}

/// Stress and allowable of every edge for an occasional case whose results are already solved,
/// with the governing ratio: the edge part of [`evaluate_occasional_results`], also evaluated
/// at each instant of a time history.
#[allow(clippy::too_many_arguments)]
pub(crate) fn occasional_edges(
    compiled: &CompiledModel,
    sus_results: &AnalysisResults3D,
    contact_sus: &[AnalysisResults3D],
    occ_list: &[AnalysisResults3D],
    net: &PipingNetwork,
    opts: &StressOptions,
    k_factor: f64,
    warnings: &mut Vec<String>,
) -> Result<(Vec<OccasionalEdgeResult>, f64), String> {
    let sus_ef: HashMap<usize, &ElementForces3D> = sus_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
        .collect();
    let occ_ef: Vec<HashMap<usize, &ElementForces3D>> = occ_list
        .iter()
        .map(|r| r.element_forces.iter().map(|ef| (ef.element_id, ef)).collect())
        .collect();
    let contact_ef: Vec<HashMap<usize, &ElementForces3D>> = contact_sus
        .iter()
        .map(|r| r.element_forces.iter().map(|ef| (ef.element_id, ef)).collect())
        .collect();

    let mut elems_by_edge: HashMap<EdgeId, Vec<&CompiledElementMeta>> = HashMap::new();
    for em in &compiled.elements {
        elems_by_edge.entry(em.edge_id).or_default().push(em);
    }

    let mut edge_results = Vec::with_capacity(compiled.edges.len());
    let mut governing_ratio = 0.0_f64;

    for edge_meta in &compiled.edges {
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;
        // §302.3.6(a)(1): k times S_h at the metal temperature of this edge in the condition,
        // with S_h reduced to two-thirds of the yield strength at temperature where it exceeds
        // it (§302.3.6(a)(3)(-a), §302.3.2(e)(2): Table A-1M values set by the 90%-of-yield
        // criterion of (d)(3), typically austenitic stainless above about 100 °C). S_y(T) is
        // that of BPVC II-D Table Y-1; without it (`Custom` grades, grades Y-1 does not list,
        // above its last column) the reduction is not evaluated.
        let wall = edge_meta.dims.wall_m;
        let sh_table = mat.allowable_mpa_for_wall(edge_meta.temperature_c, wall);
        let sy_limit = mat
            .try_yield_strength_mpa(edge_meta.temperature_c, wall)
            .map(|sy| 2.0 / 3.0 * sy);
        if sy_limit.is_none() && mat.grade != piping_ir::MaterialGrade::Custom {
            let msg = format!(
                "Material '{}' at {:.0} °C: BPVC II-D Table Y-1 gives no yield strength, so the two-thirds-of-yield reduction of the occasional allowable (ASME B31.3 §302.3.6(a)(3)(-a)) is not evaluated.",
                edge_meta.material_key, edge_meta.temperature_c
            );
            if !warnings.contains(&msg) {
                warnings.push(msg);
            }
        }
        let sh = match sy_limit {
            Some(l) if l < sh_table => {
                let msg = format!(
                    "Material '{}' at {:.0} °C: S_h {:.1} MPa exceeds two-thirds of the yield strength ({:.1} MPa); the occasional allowable starts from the latter (ASME B31.3 §302.3.6(a)(3)(-a), §302.3.2(e)(2)).",
                    edge_meta.material_key, edge_meta.temperature_c, sh_table, l
                );
                if !warnings.contains(&msg) {
                    warnings.push(msg);
                }
                l
            }
            _ => sh_table,
        };
        let allowable = occasional_allowable(mat, edge_meta, sh, k_factor, opts, warnings);
        // Same section, pressure thrust and eqs. (23a)–(23d) as the sustained check.
        let sec = edge_section(net, opts, edge_meta)?;

        let mut best_sl = 0.0_f64;
        let mut best_s_occ = 0.0_f64;
        let mut best_total = 0.0_f64;
        let mut best_ratio = 0.0_f64;

        let elem_list = elems_by_edge
            .get(&edge_meta.edge_id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        for em in elem_list {
            let Some(fs) = sus_ef.get(&em.solver_element_id) else {
                continue;
            };
            let fo: Vec<&ElementForces3D> =
                occ_ef.iter().filter_map(|m| m.get(&em.solver_element_id).copied()).collect();
            if fo.is_empty() {
                continue;
            }

            let ends = [
                (
                    (fs.n_start, fs.mx_start, fs.my_start, fs.mz_start),
                    (em.i_in_start, em.i_out_start, em.i_t_start),
                ),
                (
                    (fs.n_end, fs.mx_end, fs.my_end, fs.mz_end),
                    (em.i_in_end, em.i_out_end, em.i_t_end),
                ),
            ];

            for (k, ((n_s, mt_s, my_s, mz_s), (i_in_e, i_out_e, i_t_e))) in ends.into_iter().enumerate() {
                let i_sus = opts.sustained_index(i_in_e.max(i_out_e), em.is_bend);
                let i_t_sus = (0.75 * i_t_e).max(1.0);
                // Sustained longitudinal stress S_L (ASME B31.3 §302.3.5(c) / §320.2), the
                // maximum over the support conditions (§302.3.5(d)): the linear case and the
                // sustained cases solved with the one-way supports.
                let sl = contact_ef
                    .iter()
                    .filter_map(|m| m.get(&em.solver_element_id))
                    .map(|f| {
                        let x = if k == 0 {
                            [f.n_start, f.mx_start, f.my_start, f.mz_start]
                        } else {
                            [f.n_end, f.mx_end, f.my_end, f.mz_end]
                        };
                        sec.sustained(x[0], x[1], x[2], x[3], i_sus, i_t_sus)
                    })
                    .fold(sec.sustained(n_s, mt_s, my_s, mz_s, i_sus, i_t_sus), f64::max);
                // Occasional longitudinal stress S_occ (§302.3.6(a); no pressure thrust), the
                // largest over the occasional solves.
                let s_occ = fo
                    .iter()
                    .map(|f| {
                        if k == 0 {
                            sec.occasional(f.n_start, f.mx_start, f.my_start, f.mz_start, i_sus, i_t_sus)
                        } else {
                            sec.occasional(f.n_end, f.mx_end, f.my_end, f.mz_end, i_sus, i_t_sus)
                        }
                    })
                    .fold(0.0_f64, f64::max);

                let total = sl + s_occ;
                let ratio = if allowable > 0.0 {
                    total / allowable
                } else {
                    f64::INFINITY
                };

                if ratio >= best_ratio {
                    best_sl = sl;
                    best_s_occ = s_occ;
                    best_total = total;
                    best_ratio = ratio;
                }
            }
        }

        governing_ratio = governing_ratio.max(best_ratio);
        edge_results.push(OccasionalEdgeResult {
            edge_id: edge_meta.edge_id,
            sl_mpa: best_sl,
            s_occ_mpa: best_s_occ,
            total_stress_mpa: best_total,
            allowable_mpa: allowable,
            ratio: best_ratio,
            passed: best_ratio <= 1.0,
        });
    }

    Ok((edge_results, governing_ratio))
}

/// B31.3 §302.3.6 check of an occasional case whose results are already solved. S_occ at
/// each member end is the largest over `occ_results` (the linear solve first, then those with
/// the one-way supports free to lift); reactions are those of the first. With `unsigned_occ`
/// (a response-spectrum envelope, whose combined values carry no sign) the combined reactions
/// add the occasional magnitude in the direction of the sustained one.
#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_occasional_results(
    compiled: &CompiledModel,
    sus_results: &AnalysisResults3D,
    contact_sus: &[AnalysisResults3D],
    occ_list: &[AnalysisResults3D],
    net: &PipingNetwork,
    opts: &StressOptions,
    case_name: String,
    k_factor: f64,
    mut warnings: Vec<String>,
    unsigned_occ: bool,
) -> Result<OccasionalStressResult, String> {
    let occ_results = occ_list.first().ok_or("no occasional solve to evaluate")?;
    let (edge_results, governing_ratio) =
        occasional_edges(compiled, sus_results, contact_sus, occ_list, net, opts, k_factor, &mut warnings)?;

    let mut sus_rxn_map = aggregate_reactions(&sus_results.reactions, &compiled.ground_to_pipe);
    compiled.add_spring_preloads(&mut sus_rxn_map);
    let occ_rxn_map = aggregate_reactions(&occ_results.reactions, &compiled.ground_to_pipe);

    let add_occ = |sus: f64, occ: f64| {
        if unsigned_occ {
            sus + occ.abs().copysign(if sus == 0.0 { 1.0 } else { sus })
        } else {
            sus + occ
        }
    };
    let mut reaction_nodes: std::collections::BTreeSet<NodeId> =
        compiled.node_modulus_ratio.keys().copied().collect();
    reaction_nodes.extend(compiled.snubber_nodes());
    let mut reactions = Vec::with_capacity(reaction_nodes.len());
    for node_id in reaction_nodes {
        let (sus_f, sus_m) = sus_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        let (occ_f, occ_m) = occ_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        reactions.push(OccasionalReactionResult {
            node_id,
            sus_force_kn: sus_f,
            sus_moment_knm: sus_m,
            occ_force_kn: occ_f,
            occ_moment_knm: occ_m,
            combined_force_kn: std::array::from_fn(|k| add_occ(sus_f[k], occ_f[k])),
            combined_moment_knm: std::array::from_fn(|k| add_occ(sus_m[k], occ_m[k])),
        });
    }

    let max_occ_displacement_m =
        occ_list.iter().map(|r| max_disp_magnitude(&r.displacements)).fold(0.0_f64, f64::max);
    // A spectrum envelope has no sign: the combined displacement bound adds magnitudes.
    let max_displacement_m = if unsigned_occ {
        max_disp_magnitude(&sus_results.displacements) + max_occ_displacement_m
    } else {
        occ_list
            .iter()
            .map(|r| max_combined_disp_magnitude(&sus_results.displacements, &r.displacements))
            .fold(0.0_f64, f64::max)
    };
    let displacements = occasional_displacements(net, compiled, sus_results, occ_list, unsigned_occ);
    let initial_only = uses_initial_stop_stiffness(net);
    if initial_only {
        warnings.push(crate::BILINEAR_LIMITATION.into());
    }
    let verified = compiled.unverified_sif_nodes.is_empty()
        && compiled.ignored_bend_nodes.is_empty()
        && !initial_only
        && !warnings
            .iter()
            .any(|w| w.starts_with(LINEAR_FALLBACK) || w.starts_with(SUSTAINED_FALLBACK));
    let passed = edge_results.iter().all(|e| e.passed);

    let mut result = OccasionalStressResult {
        signed_reactions: !unsigned_occ,
        case_name,
        k_factor,
        passed,
        verified,
        unverified_sif_nodes: compiled.unverified_sif_nodes.clone(),
        ignored_bend_nodes: compiled.ignored_bend_nodes.clone(),
        governing_ratio,
        max_displacement_m,
        max_occ_displacement_m,
        edges: edge_results,
        reactions,
        displacements,
        warnings,
        network_fingerprint: Some(network_fingerprint(net)),
    };
    if !verified {
        result.invalidate();
    }
    Ok(result)
}

/// [`OccasionalDisplacementResult`] of every report point: `sus` plus, of the solves in
/// `occ_list`, the one giving the point its largest combined translation. With `unsigned`
/// (a spectrum envelope) each occasional magnitude is added in the sustained direction.
pub(crate) fn occasional_displacements(
    net: &PipingNetwork,
    compiled: &CompiledModel,
    sus_results: &AnalysisResults3D,
    occ_list: &[AnalysisResults3D],
    unsigned: bool,
) -> Vec<OccasionalDisplacementResult> {
    let add = |sus: f64, occ: f64| {
        if unsigned {
            sus + occ.abs().copysign(if sus == 0.0 { 1.0 } else { sus })
        } else {
            sus + occ
        }
    };
    let sus_d = crate::check::displacement_index(sus_results);
    let occ_d: Vec<_> = occ_list.iter().map(crate::check::displacement_index).collect();
    let combine = |sus: &crate::NodalDisplacement, occ: &crate::NodalDisplacement| crate::NodalDisplacement {
        translation_m: std::array::from_fn(|k| add(sus.translation_m[k], occ.translation_m[k])),
        rotation_rad: std::array::from_fn(|k| add(sus.rotation_rad[k], occ.rotation_rad[k])),
    };
    let norm = |d: &crate::NodalDisplacement| d.translation_m.iter().map(|c| c * c).sum::<f64>();
    crate::check::report_points(net, compiled)
        .into_iter()
        .filter_map(|(solver_id, node_id, bend_point, position_m)| {
            let sus = *sus_d.get(&solver_id)?;
            let (occ, combined) = occ_d
                .iter()
                .filter_map(|m| m.get(&solver_id))
                .map(|occ| (*occ, combine(&sus, occ)))
                .fold(None, |best: Option<(crate::NodalDisplacement, crate::NodalDisplacement)>, c| match best {
                    Some(b) if norm(&b.1) >= norm(&c.1) => Some(b),
                    _ => Some(c),
                })?;
            Some(OccasionalDisplacementResult { node_id, bend_point, position_m, sus, occ, combined })
        })
        .collect()
}

fn sub_vec(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn unit_vec(v: [f64; 3]) -> Option<[f64; 3]> {
    let n = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if n > 1e-12 && n.is_finite() {
        Some([v[0] / n, v[1] / n, v[2] / n])
    } else {
        None
    }
}

fn edge_weight_kn_m(
    net: &PipingNetwork,
    edge: &PipingEdge,
    dims: &PipeDimensions,
) -> Result<f64, String> {
    let mat = net.materials.get(&edge.material).ok_or_else(|| {
        format!(
            "Edge {} references unknown material '{}'",
            edge.id, edge.material
        )
    })?;
    let len = net
        .edge_length(edge)
        .ok_or_else(|| format!("Cannot compute length for edge {}", edge.id))?;
    let (ins_thick, ins_dens, valve_mass_kg) = match &edge.kind {
        EdgeKind::Pipe {
            insulation_thickness_m,
            insulation_density_kg_m3,
            ..
        } => (*insulation_thickness_m, *insulation_density_kg_m3, 0.0),
        EdgeKind::Pump { .. } => (0.0, 0.0, 0.0),
        EdgeKind::Valve { mass_kg, .. } => (0.0, 0.0, *mass_kg),
    };

    let mass_metal = net.stress_data.inline_components.get(&edge.id)
        .map_or(dims.area_metal_m2 * mat.density_kg_m3, |span| span.mass_kg / len);
    let mass_fluid = dims.area_bore_m2 * net.fluid.density_kg_m3.max(0.0);
    let mass_ins = if ins_thick > 0.0 && ins_dens > 0.0 {
        let od_ins = dims.od_m + 2.0 * ins_thick;
        0.25 * PI * (od_ins * od_ins - dims.od_m * dims.od_m) * ins_dens
    } else {
        0.0
    };
    let mass_valve_per_m = if valve_mass_kg > 0.0 && len > 1e-6 {
        valve_mass_kg / len
    } else {
        0.0
    };
    Ok((mass_metal + mass_fluid + mass_ins + mass_valve_per_m) * GRAVITY / 1000.0)
}

pub(crate) fn aggregate_reactions(
    reactions: &[Reaction3D],
    ground_to_pipe: &HashMap<usize, NodeId>,
) -> BTreeMap<NodeId, ([f64; 3], [f64; 3])> {
    let mut out: BTreeMap<NodeId, ([f64; 3], [f64; 3])> = BTreeMap::new();
    for r in reactions {
        let nid = ground_to_pipe.get(&r.node_id).copied().unwrap_or(r.node_id);
        let entry = out.entry(nid).or_insert(([0.0; 3], [0.0; 3]));
        entry.0[0] += r.fx;
        entry.0[1] += r.fy;
        entry.0[2] += r.fz;
        entry.1[0] += r.mx;
        entry.1[1] += r.my;
        entry.1[2] += r.mz;
    }
    out
}

fn max_disp_magnitude(disps: &[Displacement3D]) -> f64 {
    disps
        .iter()
        .map(|d| (d.ux * d.ux + d.uy * d.uy + d.uz * d.uz).sqrt())
        .fold(0.0_f64, f64::max)
}

fn max_combined_disp_magnitude(sus: &[Displacement3D], occ: &[Displacement3D]) -> f64 {
    let occ_map: HashMap<usize, &Displacement3D> = occ.iter().map(|d| (d.node_id, d)).collect();
    let mut max_mag = 0.0_f64;
    for ds in sus {
        let (ox, oy, oz) = occ_map
            .get(&ds.node_id)
            .map(|d| (d.ux, d.uy, d.uz))
            .unwrap_or((0.0, 0.0, 0.0));
        let ux = ds.ux + ox;
        let uy = ds.uy + oy;
        let uz = ds.uz + oz;
        let mag = (ux * ux + uy * uy + uz * uz).sqrt();
        if mag > max_mag {
            max_mag = mag;
        }
    }
    max_mag
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn dist_sq(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    dx * dx + dy * dy + dz * dz
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::units::WATER_DENSITY_20C;
    use piping_ir::{lookup_pipe, HydraulicNodeKind, MaterialSpec, PipingNode, SupportKind};

    fn a106_materials() -> BTreeMap<String, MaterialSpec> {
        let mut m = BTreeMap::new();
        m.insert("a106".into(), MaterialSpec::a106_gr_b());
        m
    }

    fn pipe_edge(id: usize, from: usize, to: usize, dn: u32, schedule: &str) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("P{id}")),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn,
                schedule: schedule.into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "a106".into(),
        }
    }

    fn cantilever_network(length_m: f64, dn: u32, fluid: Fluid) -> PipingNetwork {
        PipingNetwork {
            version: 1,
            name: "cantilever".into(),
            install_temperature_c: 21.0,
            fluid,
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("ANCHOR".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 10.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("TIP".into()),
                    position: [length_m, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, dn, "40")],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    /// Pipe between anchors 12 m apart with a rest at mid-length, at the installation
    /// temperature, so that the operating case equals the sustained one.
    fn anchored_span_with_mid_rest() -> PipingNetwork {
        let mut net = cantilever_network(12.0, 200, Fluid::water_20c());
        net.nodes[1].support = SupportKind::Anchor;
        net.nodes.push(PipingNode {
            id: 3,
            name: Some("REST".into()),
            position: [6.0, 0.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.0 },
            imposed_displacement_m: None,
            external_load_kn: None,
        });
        net.edges = vec![pipe_edge(1, 1, 3, 200, "40"), pipe_edge(2, 3, 2, 200, "40")];
        net
    }

    #[test]
    fn an_occasional_load_that_lifts_a_rest_is_taken_with_the_rest_lifted() {
        // 1.5 g upward. Held both ways, the rest pulls the pipe down and each 6 m span is a
        // fixed-fixed beam: the occasional moment at the anchors is 1.5·w·6²/12 = 4.5·w.
        // Free to lift, the rest opens: the 12 m span carries 0.5·w upward, 0.5·w·12²/12 =
        // 6·w at the anchors against −w·6²/12 = −3·w sustained, so the occasional moment is 9·w.
        let net = anchored_span_with_mid_rest();
        let cond = &net.conditions[0];
        let occ = OccasionalLoadCase::seismic("Vertical 1.5 g", [0.0, 0.0, 1.5]);
        let contact = solve_occasional(&net, cond, &occ, &StressOptions::default()).unwrap();
        let linear_opts = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
        let linear = solve_occasional(&net, cond, &occ, &linear_opts).unwrap();

        let w = contact.reactions.iter().map(|r| r.sus_force_kn[2]).sum::<f64>() / 12.0;
        let z = lookup_pipe(200, "40").unwrap().section_modulus_m3;
        let at_anchor = |r: &OccasionalStressResult| {
            r.edges.iter().find(|e| e.edge_id == 1).unwrap().s_occ_mpa
        };
        let expect = |m: f64| m / z / 1000.0;
        assert!(
            (at_anchor(&linear) / expect(4.5 * w) - 1.0).abs() < 0.01,
            "linear: {} MPa against {}",
            at_anchor(&linear),
            expect(4.5 * w)
        );
        assert!(
            (at_anchor(&contact) / expect(9.0 * w) - 1.0).abs() < 0.01,
            "with the rest free to lift: {} MPa against {}",
            at_anchor(&contact),
            expect(9.0 * w)
        );
        assert!(contact.warnings.iter().any(|m| m.contains("node(s) [3] lift off")), "{:?}", contact.warnings);
    }

    #[test]
    fn sustained_contact_distinguishes_disabled_from_unmapped() {
        let net = anchored_span_with_mid_rest();
        let cond = &net.conditions[0];
        let linear = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
        let mut model = compile_network(&net, cond, &linear).unwrap();
        let mut warnings = Vec::new();
        let disabled = sustained_contact_outcome(&net, cond, &linear, &model, &mut warnings).unwrap();
        assert!(disabled.unwrap().is_empty());
        let opts = StressOptions { use_nonlinear_contact: true, ..linear };
        let solved = sustained_contact_outcome(&net, cond, &opts, &model, &mut warnings).unwrap();
        assert!(!solved.unwrap().is_empty());
        model.elements.pop();
        assert!(sustained_contact_outcome(&net, cond, &opts, &model, &mut warnings).unwrap().is_none());
        assert!(warnings.iter().any(|w| w.starts_with(SUSTAINED_FALLBACK)));
    }

    #[test]
    fn span_mesh_limit_is_reported_only_when_needed() {
        let net = cantilever_network(12.0, 150, Fluid::water_20c());
        for (hz, capped) in [(10.0, false), (10000.0, true)] {
            let opts = StressOptions { span_mesh_hz: Some(hz), ..StressOptions::default() };
            let model = compile_network(&net, &net.conditions[0], &opts).unwrap();
            assert_eq!(model.span_mesh_limited, capped);
            assert_eq!(model.warnings.iter().any(|w| w.contains("64 divisions")), capped);
        }
    }

    #[test]
    fn a_case_whose_contact_solves_fail_is_not_verified() {
        let net = anchored_span_with_mid_rest();
        let opts = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
        let compiled = compile_network(&net, &net.conditions[0], &opts).unwrap();
        let sus = solve_3d(&compiled.sus_input).unwrap();
        let mut warnings = Vec::new();
        let occ = OccasionalLoadCase::seismic("Vertical 0.1 g", [0.0, 0.0, 0.1]);
        let loads = occasional_loads(&compiled, &net, &occ, &mut warnings).unwrap();
        let eval = |w: Vec<String>| {
            evaluate_occasional_with_sus(&compiled, None, &sus, &[], &net, &opts, "c".into(), 1.33, loads.clone(), w)
                .unwrap()
        };
        let plain = eval(warnings.clone());
        assert!(plain.verified && plain.passed);
        linear_fallback(&mut warnings, "the SUS + OCC contact solve did not converge");
        let fallback = eval(warnings);
        assert!(fallback.edges.iter().all(|e| e.ratio <= 1.0 && !e.passed));
        assert!(!fallback.verified && !fallback.passed);
    }

    #[test]
    fn inline_dry_mass_and_contents_follow_the_same_seismic_acceleration() {
        use piping_ir::model::{InlineComponent, InlineKind};
        let mut net = cantilever_network(2., 100, Fluid::water_20c());
        net.stress_data.inline_components.insert(1, InlineComponent { kind: InlineKind::Inline, mass_kg: 50. });
        let load = OccasionalLoadCase::seismic("Seismic", [0., 0.5, 0.]);
        let result = solve_occasional(&net, &net.conditions[0], &load, &StressOptions::default()).unwrap();
        let mass = 50. + 2. * lookup_pipe(100, "40").unwrap().area_bore_m2 * net.fluid.density_kg_m3;
        let weight = mass * GRAVITY / 1000.;
        let r = &result.reactions[0];
        assert!((r.sus_force_kn[2] - weight).abs() < 1e-8);
        assert!((r.occ_force_kn[1] + 0.5 * weight).abs() < 1e-8);
        assert!((r.occ_moment_knm[2].abs() - 0.5 * weight).abs() < 1e-8);
    }

    #[test]
    fn cantilever_seismic_acceleration_matches_closed_form_reactions_and_stress() {
        let length_m = 6.0;
        let g_lat = 0.5;
        let net = cantilever_network(length_m, 200, Fluid::water_20c());
        let cond = &net.conditions[0];
        let opts = StressOptions::default();

        let occ = OccasionalLoadCase::seismic("Seismic +Y 0.5g", [0.0, g_lat, 0.0]);
        let res = solve_occasional(&net, cond, &occ, &opts).expect("seismic solve must succeed");

        let dims = lookup_pipe(200, "40").unwrap();
        let mat = MaterialSpec::a106_gr_b();
        let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3
            + dims.area_bore_m2 * net.fluid.density_kg_m3)
            * GRAVITY
            / 1000.0;
        let q_lat = g_lat * w_kn_m;
        let expected_shear_kn = q_lat * length_m;
        let expected_moment_knm = 0.5 * q_lat * length_m * length_m;
        let expected_s_occ_mpa = expected_moment_knm / dims.section_modulus_m3 / 1000.0;

        assert_eq!(res.reactions.len(), 1);
        let r1 = &res.reactions[0];
        assert!(
            (r1.occ_force_kn[1] + expected_shear_kn).abs() / expected_shear_kn < 1e-6,
            "Occasional Fy {} vs expected {}",
            r1.occ_force_kn[1],
            -expected_shear_kn
        );
        assert!(
            (r1.occ_moment_knm[2].abs() - expected_moment_knm).abs() / expected_moment_knm < 1e-6,
            "Occasional Mz {} vs expected {}",
            r1.occ_moment_knm[2],
            expected_moment_knm
        );

        let e1 = &res.edges[0];
        assert!(
            (e1.s_occ_mpa - expected_s_occ_mpa).abs() / expected_s_occ_mpa < 1e-6,
            "S_occ {} MPa vs expected {} MPa",
            e1.s_occ_mpa,
            expected_s_occ_mpa
        );
        assert!(
            (e1.allowable_mpa - DEFAULT_OCCASIONAL_K_FACTOR * mat.allowable_mpa(21.0)).abs() < 1e-9
        );
        assert!(res.passed);
    }

    #[test]
    fn occasional_zero_load_is_zero_and_linear_scaling_doubles_stress() {
        let net = cantilever_network(5.0, 150, Fluid::water_20c());
        let cond = OperatingCondition {
            id: "OPE1".into(),
            name: "Hot 200C".into(),
            temperature_c: 200.0,
            pressure_pa: 2_000_000.0,
            cycles: 7_000,
        };
        let opts = StressOptions::default();

        let zero = OccasionalLoadCase::seismic("Zero", [0.0, 0.0, 0.0]);
        let res_zero = solve_occasional(&net, &cond, &zero, &opts).unwrap();
        assert!(res_zero.edges[0].s_occ_mpa < 1e-12);
        assert!(res_zero.edges[0].sl_mpa > 1.0);
        assert!(res_zero.max_occ_displacement_m < 1e-12);

        let once = OccasionalLoadCase::seismic("0.3g +Y", [0.0, 0.3, 0.0]);
        let twice = OccasionalLoadCase::seismic("0.6g +Y", [0.0, 0.6, 0.0]);
        let res_1 = solve_occasional(&net, &cond, &once, &opts).unwrap();
        let res_2 = solve_occasional(&net, &cond, &twice, &opts).unwrap();

        assert!(
            (res_2.edges[0].s_occ_mpa / res_1.edges[0].s_occ_mpa - 2.0).abs() < 1e-9,
            "Doubling acceleration must double S_occ"
        );
        assert!(
            (res_2.max_occ_displacement_m / res_1.max_occ_displacement_m - 2.0).abs() < 1e-9,
            "Doubling acceleration must double occasional displacement"
        );
    }

    #[test]
    fn occasional_psv_nodal_thrust_matches_cantilever_closed_form() {
        let length_m = 4.0;
        let force_n = 10_000.0; // 10 kN upward PSV relief reaction
        let net = cantilever_network(length_m, 150, Fluid::water_20c());
        let cond = &net.conditions[0];
        let opts = StressOptions::default();

        let psv = OccasionalLoadCase::nodal_thrust("PSV Pop", 2, [0.0, 0.0, force_n]);
        let res = solve_occasional(&net, cond, &psv, &opts).unwrap();

        let dims = lookup_pipe(150, "40").unwrap();
        let expected_moment_knm = (force_n * 1e-3) * length_m;
        let expected_s_occ_mpa = expected_moment_knm / dims.section_modulus_m3 / 1000.0;

        let r1 = &res.reactions[0];
        assert!((r1.occ_force_kn[2] + 10.0).abs() < 1e-6);
        assert!((r1.occ_moment_knm[1].abs() - expected_moment_knm).abs() < 1e-6);
        assert!(
            (res.edges[0].s_occ_mpa - expected_s_occ_mpa).abs() / expected_s_occ_mpa < 1e-6,
            "PSV S_occ {} vs expected {}",
            res.edges[0].s_occ_mpa,
            expected_s_occ_mpa
        );
    }

    #[test]
    fn hydrotest_replaces_imported_gas_density_without_changing_the_process_case() {
        let mut net = cantilever_network(10.0, 200, Fluid::water_20c());
        net.nodes[1].support = SupportKind::Anchor;
        let dims = lookup_pipe(200, "40").unwrap();
        let id = net.edges[0].id;
        net.stress_data.sections.insert(id, piping_ir::StressSection {
            od_m: dims.od_m,
            wall_m: dims.wall_m,
            corrosion_allowance_m: None,
            fluid_density_kg_m3: 1.2,
            rigid_mass_kg: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
            bend_arc: None,
            bend_flanged_ends: 0,
            bend_flexibility_factor: None,
        });
        let res = solve_hydrotest(&net, 4_500_000.0, &StressOptions::default()).unwrap();
        let expected = (dims.area_metal_m2 * MaterialSpec::a106_gr_b().density_kg_m3
            + dims.area_bore_m2 * WATER_DENSITY_20C) * GRAVITY * 10.0 / 1000.0;
        let weight: f64 = res.reactions.iter().map(|r| r.force_kn[2]).sum();
        assert!((weight - expected).abs() < 1e-5 * expected, "{weight} vs {expected} kN");
        assert_eq!(net.stress_data.sections[&id].fluid_density_kg_m3, 1.2);
    }

    #[test]
    fn hydrotest_water_weight_pressure_thrust_and_hoop_check_match_b313() {
        let gas = Fluid {
            property_model: None,
            specific_heat_j_kg_k: None,
            name: "Natural Gas".into(),
            density_kg_m3: 1.2,
            dynamic_viscosity_pa_s: 1.1e-5,
            vapor_pressure_pa: 0.0,
        };
        let mut net = cantilever_network(10.0, 200, gas);
        // Anchor both ends for a standard 10 m pipe span under test.
        net.nodes[1].support = SupportKind::Anchor;

        let dims = lookup_pipe(200, "40").unwrap();
        let mat = MaterialSpec::a106_gr_b();
        let opts = StressOptions::default();

        let p_test = recommended_hydrotest_pressure_pa(3_000_000.0, 138.0, 138.0);
        assert!((p_test - 4_500_000.0).abs() < 1e-6);

        let res = solve_hydrotest(&net, p_test, &opts).expect("hydrotest solve must succeed");
        assert!(res.passed);

        // Total vertical reaction must include water (998.2 kg/m^3), not the 1.2 kg/m^3 gas.
        let expected_w_kn = (dims.area_metal_m2 * mat.density_kg_m3
            + dims.area_bore_m2 * WATER_DENSITY_20C)
            * GRAVITY
            * 10.0
            / 1000.0;
        let sum_fz: f64 = res.reactions.iter().map(|r| r.force_kn[2]).sum();
        assert!(
            (sum_fz - expected_w_kn).abs() / expected_w_kn < 1e-5,
            "Hydrotest Fz {} kN vs expected water-filled weight {} kN",
            sum_fz,
            expected_w_kn
        );

        let e = &res.edges[0];
        // §345.2.1(a): the yield screen is on the minimum wall, nominal less mill tolerance.
        let t_min = dims.wall_m * (1.0 - opts.mill_tolerance);
        let expected_hoop_mpa = (p_test * 1e-6) * dims.od_m / (2.0 * t_min);
        assert!((e.hoop_mpa - expected_hoop_mpa).abs() < 1e-9);
        assert!((e.sl_allowable_mpa - 0.90 * mat.sy_mpa).abs() < 1e-9);
        assert!((e.hoop_allowable_mpa - mat.sy_mpa).abs() < 1e-9);
        assert!(e.sl_hydro_mpa > (p_test * 1e-6) * dims.area_bore_m2 / dims.area_metal_m2);

        // Excessive test pressure exceeding Sy in hoop must fail.
        let overpress = solve_hydrotest(&net, 25_000_000.0, &opts).unwrap();
        assert!(!overpress.passed);
        assert!(overpress.max_hoop_ratio > 1.0);
    }

    /// B31.3-2022 §345.4.2(b), eq. (24): P_T = 1.5·P·S_T/S with no upper cap on S_T/S;
    /// (a) keeps P_T at least 1.5·P when S_T/S < 1.
    #[test]
    fn recommended_hydrotest_pressure_has_no_cap_on_the_stress_ratio() {
        assert!((recommended_hydrotest_pressure_pa(1.0e6, 138.0, 13.8) - 15.0e6).abs() < 1e-6);
        assert!((recommended_hydrotest_pressure_pa(1.0e6, 100.0, 120.0) - 1.5e6).abs() < 1e-6);
    }

    /// §345.2.1(a) screens both stresses on the minimum wall: a test pressure that keeps the
    /// nominal-wall hoop stress just under Sy must fail once the mill tolerance is taken off.
    #[test]
    fn hydrotest_hoop_screen_uses_the_minimum_wall() {
        let mut net = cantilever_network(10.0, 200, Fluid::water_20c());
        net.nodes[1].support = SupportKind::Anchor;
        let dims = lookup_pipe(200, "40").unwrap();
        let sy = MaterialSpec::a106_gr_b().sy_mpa;
        let opts = StressOptions::default();
        let p_nominal_yield = 2.0 * sy * dims.wall_m / dims.od_m * 1e6;
        let res = solve_hydrotest(&net, 0.95 * p_nominal_yield, &opts).unwrap();
        assert!(res.max_hoop_ratio > 1.0, "hoop ratio {}", res.max_hoop_ratio);
        assert!(!res.passed);
    }

    #[test]
    fn asce7_16_and_7_22_seismic_coefficients_and_elevation_solve_match_chapter_13() {
        // ASCE 7-16: SDS = 1.0, Ip = 1.5, ap = 2.5, Rp = 6.0, h = 20 m, base = 0 m, ASD = 0.7
        // At z = 0: raw = (0.4 * 2.5 * 1.0 * 1.5 / 6.0) * 1 = 0.25 -> clamped to min 0.3 * 1.0 * 1.5 = 0.45 -> * 0.7 = 0.315
        // At z = 10: raw = 0.25 * (1 + 2 * 0.5) = 0.50 -> in [0.45, 2.40] -> * 0.7 = 0.350
        // At z = 25 (> h): z/h clamped to 1.0 -> raw = 0.25 * 3 = 0.75 -> * 0.7 = 0.525
        let mut s16 = Asce7SeismicSpec::asce7_16(1.0, 1.5, 2.5, 6.0, 20.0, 0.0);
        assert!((asce7_horizontal_fp_wp(&s16, 0.0) - 0.315).abs() < 1e-12);
        assert!((asce7_horizontal_fp_wp(&s16, 10.0) - 0.350).abs() < 1e-12);
        assert!((asce7_horizontal_fp_wp(&s16, 25.0) - 0.525).abs() < 1e-12);
        assert_eq!(asce7_vertical_fp_wp(&s16), 0.0);

        s16.include_vertical = true;
        s16.vertical_sign = -1.0;
        assert!((asce7_vertical_fp_wp(&s16) - (-0.14)).abs() < 1e-12);

        // ASCE 7-22 without Ta (eq. 13.3-5): Hf = 1 + 2.5 * (z/h)
        // SDS = 1.0, Ip = 1.0, CAR = 1.4, Rpo = 1.5, Rmu = 1.3, z/h = 1.0 -> Hf = 3.5
        // raw = 0.4 * 1.0 * 1.0 * (3.5 / 1.3) * (1.4 / 1.5) = 1.0051282... * 0.7
        let s22_no_ta = Asce7SeismicSpec::asce7_22(1.0, 1.0, 1.4, 1.5, 1.3, None, 20.0, 0.0);
        let expected_22 = 0.4 * (3.5 / 1.3) * (1.4 / 1.5) * 0.7;
        assert!((asce7_horizontal_fp_wp(&s22_no_ta, 20.0) - expected_22).abs() < 1e-12);

        // ASCE 7-22 with Ta = 0.8 s (eq. 13.3-4) at z/h = 1.0:
        // a1 = min(1/0.8, 2.5) = 1.25; a2 = max(0, 1 - (0.4/0.8)^2) = 0.75 -> Hf = 1 + 1.25 + 0.75 = 3.0
        let s22_ta = Asce7SeismicSpec::asce7_22(1.0, 1.0, 1.4, 1.5, 1.3, Some(0.8), 20.0, 0.0);
        let expected_22_ta = 0.4 * (3.0 / 1.3) * (1.4 / 1.5) * 0.7;
        assert!((asce7_horizontal_fp_wp(&s22_ta, 20.0) - expected_22_ta).abs() < 1e-12);

        // Horizontal cantilever at z = 10 m must match uniform `solve_occasional` at g = 0.350.
        let mut net_low = cantilever_network(6.0, 150, Fluid::water_20c());
        let mut net_high = net_low.clone();
        for n in &mut net_high.nodes {
            n.position[2] = 20.0;
        }
        for n in &mut net_low.nodes {
            n.position[2] = 10.0;
        }
        let cond = net_low.conditions[0].clone();
        let opts = StressOptions::default();

        let s16_horiz = Asce7SeismicSpec::asce7_16(1.0, 1.5, 2.5, 6.0, 20.0, 0.0);
        let res_low = solve_asce7_seismic(&net_low, &cond, &s16_horiz, [0.0, 1.0], &opts).unwrap();
        let res_high =
            solve_asce7_seismic(&net_high, &cond, &s16_horiz, [0.0, 1.0], &opts).unwrap();
        let res_uniform = solve_occasional(
            &net_low,
            &cond,
            &OccasionalLoadCase::seismic("Ref", [0.0, 0.350, 0.0]),
            &opts,
        )
        .unwrap();

        assert!(
            (res_low.edges[0].s_occ_mpa - res_uniform.edges[0].s_occ_mpa).abs() < 1e-9,
            "Constant-elevation ASCE 7 solve must match uniform seismic solve"
        );
        // Roof-level pipe (0.525 g) has 1.5x the occasional stress of mid-height pipe (0.350 g).
        assert!(
            (res_high.edges[0].s_occ_mpa / res_low.edges[0].s_occ_mpa - 1.5).abs() < 1e-9,
            "Roof-level seismic S_occ should be 1.5x mid-height S_occ"
        );

        // The direction only orients F_p: [0, 3] gives the same force as [0, 1], and the zero
        // vector is rejected.
        let res_long =
            solve_asce7_seismic(&net_low, &cond, &s16_horiz, [0.0, 3.0], &opts).unwrap();
        assert!(
            (res_long.edges[0].s_occ_mpa - res_low.edges[0].s_occ_mpa).abs() < 1e-9,
            "the length of direction_xy must not scale the seismic force"
        );
        assert!(solve_asce7_seismic(&net_low, &cond, &s16_horiz, [0.0, 0.0], &opts).is_err());
    }

    #[test]
    fn asce7_wind_profile_transverse_projection_and_insulation_diameter_match_closed_form() {
        // Cantilever along +X at z = 10 m with 50 mm insulation; wind in +Y vs wind in +X.
        let length_m = 5.0;
        let ins_t = 0.050;
        let mut net = cantilever_network(length_m, 200, Fluid::water_20c());
        for n in &mut net.nodes {
            n.position[2] = 10.0;
        }
        if let EdgeKind::Pipe {
            insulation_thickness_m,
            ..
        } = &mut net.edges[0].kind
        {
            *insulation_thickness_m = ins_t;
        }
        let cond = &net.conditions[0];
        let opts = StressOptions::default();

        let wind_y = Asce7WindSpec {
            speed_m_s: 50.0,
            exposure: WindExposure::C,
            direction: WindDirection::PlusY,
            kd: 0.95,
            kzt: 1.0,
            gust_factor_g: 0.85,
            force_coeff_cf: 0.8,
            ground_z_m: 0.0,
            load_factor: 1.0,
            k_factor: None,
        };
        let res_y = solve_asce7_wind(&net, cond, &wind_y, &opts).unwrap();

        let dims = lookup_pipe(200, "40").unwrap();
        let d_outer = dims.od_m + 2.0 * ins_t;
        let qz = asce7_velocity_pressure_pa(&wind_y, 10.0);
        let w_kn_m = qz * 0.85 * 0.8 * d_outer * 1e-3;
        let expected_fy_kn = -w_kn_m * length_m;
        let expected_mz_knm = 0.5 * w_kn_m * length_m * length_m;
        let expected_s_occ = expected_mz_knm / dims.section_modulus_m3 / 1000.0;

        assert!((res_y.reactions[0].occ_force_kn[1] - expected_fy_kn).abs() < 1e-6);
        assert!((res_y.edges[0].s_occ_mpa - expected_s_occ).abs() / expected_s_occ < 1e-6);

        // Wind parallel to pipe axis (+X on an X-directed pipe) must produce zero wind load!
        let wind_x = Asce7WindSpec {
            direction: WindDirection::PlusX,
            ..wind_y
        };
        let res_x = solve_asce7_wind(&net, cond, &wind_x, &opts).unwrap();
        assert!(res_x.edges[0].s_occ_mpa < 1e-12);
        assert!(res_x.max_occ_displacement_m < 1e-12);
    }

    /// The frame model is built about the plan centre far from the origin. A point load on a
    /// bend corner (trimmed into arc nodes) must land on the same arc node whatever the plant
    /// coordinates, so the occasional stress is translation invariant.
    #[test]
    fn a_bend_corner_load_is_translation_invariant_in_plant_coordinates() {
        let dims = lookup_pipe(150, "40").unwrap();
        let mut net = cantilever_network(4.0, 150, Fluid::water_20c());
        net.nodes.push(PipingNode {
            id: 3,
            name: Some("TIP".into()),
            position: [4.0, 3.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
        if let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[0].kind {
            *bend_radius_m = Some(dims.long_radius_m());
        }
        net.edges.push(pipe_edge(2, 2, 3, 150, "40"));
        let opts = StressOptions::default();
        let load = OccasionalLoadCase::nodal_thrust("Thrust at bend", 2, [0.0, 0.0, 30_000.0]);

        let local = solve_occasional(&net, &net.conditions[0], &load, &opts).unwrap();
        let mut far = net.clone();
        for n in &mut far.nodes {
            n.position[0] += 500_000.0;
            n.position[1] += 6_000_000.0;
        }
        let utm = solve_occasional(&far, &far.conditions[0], &load, &opts).unwrap();

        let worst = |r: &OccasionalStressResult| r.edges.iter().map(|e| e.s_occ_mpa).fold(0.0, f64::max);
        assert!(worst(&local) > 1.0, "test premise: the load must stress the line");
        assert!(
            (worst(&utm) - worst(&local)).abs() < 1e-6 * worst(&local),
            "S_occ {} in plant coordinates vs {} near the origin",
            worst(&utm),
            worst(&local)
        );
    }

    #[test]
    fn liquid_slug_bend_forces_and_sequential_envelope_match_momentum_formula() {
        let dims = lookup_pipe(150, "40").unwrap();
        // Z-shaped 2-bend line: 1(0,0,0) -> 2(4,0,0) -> 3(4,3,0) -> 4(8,3,0)
        // Anchor at 1, Free at 2 and 3, Rest at 4 so Bend 2 has a longer lever arm to Anchor 1 or vice-versa.
        let net = PipingNetwork {
            version: 1,
            name: "z-slug".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: a106_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Normal".into(),
                temperature_c: 80.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("A1".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("BEND1".into()),
                    position: [4.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("BEND2".into()),
                    position: [4.0, 3.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 4,
                    name: Some("A2".into()),
                    position: [6.0, 3.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 1,
                    name: Some("P1".into()),
                    from: 1,
                    to: 2,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".into(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: Some(dims.long_radius_m()),
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".into(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("P2".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".into(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: Some(dims.long_radius_m()),
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".into(),
                },
                pipe_edge(3, 3, 4, 150, "40"),
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let v = 8.0; // 8 m/s liquid slug
        let dlf = 2.0;
        let spec = SlugSpec::uniform(v, dlf);
        let forces = slug_bend_forces(&net, &spec).unwrap();
        assert_eq!(forces.len(), 2);

        let flux = dlf * WATER_DENSITY_20C * dims.area_bore_m2 * v * v;
        // Bend at node 2: u_in = +X [1,0,0], u_out = +Y [0,1,0] -> F = flux * [1, -1, 0]
        assert_eq!(forces[0].node_id, 2);
        assert!((forces[0].force_n[0] - flux).abs() < 1e-6);
        assert!((forces[0].force_n[1] + flux).abs() < 1e-6);
        assert!(forces[0].force_n[2].abs() < 1e-12);
        assert!((forces[0].force_magnitude_n - flux * 2.0_f64.sqrt()).abs() < 1e-6);

        // Bend at node 3: u_in = +Y [0,1,0], u_out = +X [1,0,0] -> F = flux * [-1, 1, 0]
        assert_eq!(forces[1].node_id, 3);
        assert!((forces[1].force_n[0] + flux).abs() < 1e-6);
        assert!((forces[1].force_n[1] - flux).abs() < 1e-6);

        // Per-edge velocity map with identical speed produces identical forces.
        let mut vel_map = BTreeMap::new();
        vel_map.insert(1, v);
        vel_map.insert(2, v);
        vel_map.insert(3, v);
        let forces_map =
            slug_bend_forces(&net, &SlugSpec::from_edge_velocities(&vel_map, dlf)).unwrap();
        assert_eq!(forces, forces_map);

        // Sequential occasional envelope solves 2 separate bend cases and selects governing bend.
        let env =
            solve_slug_occasional(&net, &net.conditions[0], &spec, &StressOptions::default())
                .unwrap();
        assert_eq!(env.bend_cases.len(), 2);
        assert!(env.governing_bend_node == Some(2) || env.governing_bend_node == Some(3));
        let max_case_ratio = env
            .bend_cases
            .iter()
            .map(|c| c.governing_ratio)
            .fold(0.0_f64, f64::max);
        assert!((env.governing_ratio - max_case_ratio).abs() < 1e-12);
    }
}

//! ASME B31.3 §302.3.6 occasional load-case checking (seismic, wind, relief/PSV
//! thrust) and ASME B31.3 §302.3.5 / §345 hydrostatic test verification.

use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::element::compute_local_axes_3d;
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{
    Displacement3D, ElementForces3D, Reaction3D, SolverDistributedLoad3D, SolverLoad3D,
    SolverNodalLoad3D,
};
use piping_ir::units::GRAVITY;
use piping_ir::{
    EdgeId, EdgeKind, Fluid, NodeId, OperatingCondition, PipeDimensions, PipingEdge, PipingNetwork,
};
use serde::{Deserialize, Serialize};

use crate::compiler::{compile_network, CompiledElementMeta};
use crate::StressOptions;

/// Default ASME B31.3 §302.3.6(a)(1) occasional allowable stress multiplier `k`.
pub const DEFAULT_OCCASIONAL_K_FACTOR: f64 = 1.33;

/// Default ASME B31.3 §302.3.5 / §345 hydrostatic test longitudinal stress limit
/// as a fraction of specified minimum yield strength `Sy`.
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
    /// Occasional allowable stress `k * S_h` (MPa).
    pub allowable_mpa: f64,
    /// Governing utilization ratio `(S_L + S_occ) / (k * S_h)`.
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

/// Complete ASME B31.3 §302.3.6 occasional stress analysis output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OccasionalStressResult {
    pub case_name: String,
    pub k_factor: f64,
    pub passed: bool,
    pub governing_ratio: f64,
    /// Maximum nodal displacement magnitude under combined `SUS + OCC` loading (m).
    pub max_displacement_m: f64,
    /// Maximum nodal displacement magnitude under pure `OCC` loading (m).
    pub max_occ_displacement_m: f64,
    pub edges: Vec<OccasionalEdgeResult>,
    pub reactions: Vec<OccasionalReactionResult>,
    pub warnings: Vec<String>,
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
    pub passed: bool,
    pub max_sl_ratio: f64,
    pub max_hoop_ratio: f64,
    pub governing_ratio: f64,
    pub max_displacement_m: f64,
    pub edges: Vec<HydrotestEdgeResult>,
    pub reactions: Vec<HydrotestReactionResult>,
    pub warnings: Vec<String>,
}

/// Computes the minimum ASME B31.3 §345.4.2 hydrostatic test pressure (Pa):
/// `P_T = 1.5 * P * clamp(S_c / S_h, 1.0, 6.5)`.
pub fn recommended_hydrotest_pressure_pa(
    design_pressure_pa: f64,
    sc_mpa: f64,
    sh_mpa: f64,
) -> f64 {
    let p = design_pressure_pa.max(0.0);
    if !(p.is_finite() && sc_mpa.is_finite() && sh_mpa.is_finite() && sh_mpa > 0.0) {
        return 0.0;
    }
    let temp_ratio = (sc_mpa / sh_mpa).clamp(1.0, 6.5);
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
                if weight_kn_m.abs() == 0.0 {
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
                let (ex, ey, ez) = compute_local_axes_3d(
                    ni.x, ni.y, ni.z, nj.x, nj.y, nj.z, None, None, None, None, false,
                );
                let q_global = [weight_kn_m * gx, weight_kn_m * gy, weight_kn_m * gz];
                let qx = dot3(q_global, ex);
                let qy = dot3(q_global, ey);
                let qz = dot3(q_global, ez);
                occ_loads.push(SolverLoad3D::Distributed(SolverDistributedLoad3D {
                    element_id: em.solver_element_id,
                    q_xi: qx,
                    q_xj: qx,
                    q_yi: qy,
                    q_yj: qy,
                    q_zi: qz,
                    q_zj: qz,
                    a: None,
                    b: None,
                }));
            }
        }
    }

    for &(node_id, [fx_n, fy_n, fz_n]) in &occ.nodal_forces_n {
        if fx_n == 0.0 && fy_n == 0.0 && fz_n == 0.0 {
            continue;
        }
        let target_node_id = if compiled.sus_input.nodes.contains_key(&node_id.to_string()) {
            node_id
        } else {
            // If a corner node was trimmed into a curved bend arc, apply force to nearest arc node.
            let orig_pos = net.node(node_id).unwrap().position;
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

        occ_loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id: target_node_id,
            fx: fx_n * 1e-3,
            fy: fy_n * 1e-3,
            fz: fz_n * 1e-3,
            mx: 0.0,
            my: 0.0,
            mz: 0.0,
            bw: None,
        }));
    }

    let mut occ_input = compiled.sus_input.clone();
    occ_input.loads = occ_loads;

    let sus_results = solve_3d(&compiled.sus_input)?;
    let occ_results = solve_3d(&occ_input)?;

    let sus_ef: HashMap<usize, &ElementForces3D> = sus_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
        .collect();
    let occ_ef: HashMap<usize, &ElementForces3D> = occ_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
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
        let sh = mat.allowable_mpa(cond.temperature_c);
        let allowable = k_factor * sh;

        let od = edge_meta.dims.od_m;
        let t_nom = edge_meta.dims.wall_m;
        let t_corr = t_nom - opts.corrosion_allowance_m.max(0.0);
        if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
            return Err(format!(
                "Edge {}: corrosion allowance ({:.4} m) exceeds usable wall thickness ({:.4} m)",
                edge_meta.edge_id, opts.corrosion_allowance_m, t_nom
            ));
        }
        let id_corr = od - 2.0 * t_corr;
        let a_corr = 0.25 * PI * (od * od - id_corr * id_corr);
        let a_bore_corr = 0.25 * PI * id_corr * id_corr;
        let z_corr = (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od;

        // Pressure axial end thrust P * A_bore in kN (included in SL, not in S_occ).
        let thrust_kn = (cond.pressure_pa.max(0.0) * 1e-3) * a_bore_corr;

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
            let Some(fo) = occ_ef.get(&em.solver_element_id) else {
                continue;
            };

            let i_max = em.i_in.max(em.i_out);
            let i_sus = (0.75 * i_max).max(1.0);

            let ends = [
                (
                    (fs.n_start, fs.mx_start, fs.my_start, fs.mz_start),
                    (fo.n_start, fo.mx_start, fo.my_start, fo.mz_start),
                ),
                (
                    (fs.n_end, fs.mx_end, fs.my_end, fs.mz_end),
                    (fo.n_end, fo.mx_end, fo.my_end, fo.mz_end),
                ),
            ];

            for ((n_s, mt_s, my_s, mz_s), (n_o, mt_o, my_o, mz_o)) in ends {
                // Sustained longitudinal stress S_L (ASME B31.3 §302.3.5 / §320.2).
                let s_a_sus = (n_s.abs() + thrust_kn) / a_corr / 1000.0;
                let s_b_sus = (i_sus * my_s.hypot(mz_s)) / z_corr / 1000.0;
                let s_t_sus = mt_s.abs() / (2.0 * z_corr) / 1000.0;
                let sl = (s_a_sus + s_b_sus).hypot(2.0 * s_t_sus);

                // Occasional longitudinal stress S_occ (ASME B31.3 §302.3.6; no pressure thrust).
                let s_a_occ = n_o.abs() / a_corr / 1000.0;
                let s_b_occ = (i_sus * my_o.hypot(mz_o)) / z_corr / 1000.0;
                let s_t_occ = mt_o.abs() / (2.0 * z_corr) / 1000.0;
                let s_occ = (s_a_occ + s_b_occ).hypot(2.0 * s_t_occ);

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

    let sus_rxn_map = aggregate_reactions(&sus_results.reactions, &compiled.ground_to_pipe);
    let occ_rxn_map = aggregate_reactions(&occ_results.reactions, &compiled.ground_to_pipe);

    let mut reactions = Vec::with_capacity(compiled.node_modulus_ratio.len());
    for &node_id in compiled.node_modulus_ratio.keys() {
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
            combined_force_kn: [
                sus_f[0] + occ_f[0],
                sus_f[1] + occ_f[1],
                sus_f[2] + occ_f[2],
            ],
            combined_moment_knm: [
                sus_m[0] + occ_m[0],
                sus_m[1] + occ_m[1],
                sus_m[2] + occ_m[2],
            ],
        });
    }

    let max_occ_displacement_m = max_disp_magnitude(&occ_results.displacements);
    let max_displacement_m =
        max_combined_disp_magnitude(&sus_results.displacements, &occ_results.displacements);
    let passed = edge_results.iter().all(|e| e.passed);

    Ok(OccasionalStressResult {
        case_name: occ.name.clone(),
        k_factor,
        passed,
        governing_ratio,
        max_displacement_m,
        max_occ_displacement_m,
        edges: edge_results,
        reactions,
        warnings,
    })
}

/// Evaluates the ambient water-filled hydrostatic test case per ASME B31.3 §302.3.5 / §345.
///
/// Replaces the process fluid with ambient water (`Fluid::water_20c()`), solves the cold
/// sustained structural case via `dedaliano_engine::solver::linear::solve_3d`, and checks:
/// - Longitudinal stress (weight + water + test pressure end thrust on nominal wall):
///   `S_L_hydro <= 0.90 * Sy`
/// - Circumferential (hoop) stress: `P_test * D / (2 * t) <= Sy`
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

    let mut hydro_net = net.clone();
    hydro_net.fluid = Fluid::water_20c();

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
    let warnings = compiled.warnings.clone();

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

        // Hydrotest is performed on new (uncorroded) pipe using nominal wall thickness.
        let od = edge_meta.dims.od_m;
        let t_nom = edge_meta.dims.wall_m;
        let a_nom = edge_meta.dims.area_metal_m2;
        let a_bore_nom = edge_meta.dims.area_bore_m2;
        let z_nom = edge_meta.dims.section_modulus_m3;

        let sl_allowable = DEFAULT_HYDRO_LONGITUDINAL_FACTOR * sy;
        let hoop_allowable = DEFAULT_HYDRO_HOOP_FACTOR * sy;
        let hoop_mpa = (p_mpa * od) / (2.0 * t_nom);
        let hoop_ratio = hoop_mpa / hoop_allowable;

        let thrust_kn = (test_pressure_pa * 1e-3) * a_bore_nom;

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
            let i_sus = (0.75 * i_max).max(1.0);

            let ends = [
                (fh.n_start, fh.mx_start, fh.my_start, fh.mz_start),
                (fh.n_end, fh.mx_end, fh.my_end, fh.mz_end),
            ];
            for (n_h, mt_h, my_h, mz_h) in ends {
                let s_a = (n_h.abs() + thrust_kn) / a_nom / 1000.0;
                let s_b = (i_sus * my_h.hypot(mz_h)) / z_nom / 1000.0;
                let s_t = mt_h.abs() / (2.0 * z_nom) / 1000.0;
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

        edge_results.push(HydrotestEdgeResult {
            edge_id: edge_meta.edge_id,
            sl_hydro_mpa: best_sl,
            sl_allowable_mpa: sl_allowable,
            sl_ratio,
            hoop_mpa,
            hoop_allowable_mpa: hoop_allowable,
            hoop_ratio,
            governing_ratio: edge_gov,
            passed: sl_ratio <= 1.0 && hoop_ratio <= 1.0,
        });
    }

    let rxn_map = aggregate_reactions(&hydro_results.reactions, &compiled.ground_to_pipe);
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
    let governing_ratio = max_sl_ratio.max(max_hoop_ratio);
    let passed = edge_results.iter().all(|e| e.passed);

    Ok(HydrotestResult {
        test_pressure_pa,
        passed,
        max_sl_ratio,
        max_hoop_ratio,
        governing_ratio,
        max_displacement_m,
        edges: edge_results,
        reactions,
        warnings,
    })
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

    let mass_metal = dims.area_metal_m2 * mat.density_kg_m3;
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

fn aggregate_reactions(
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
            obstacles: vec![],
        }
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
    fn hydrotest_water_weight_pressure_thrust_and_hoop_check_match_b313() {
        let gas = Fluid {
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
        let expected_hoop_mpa = (p_test * 1e-6) * dims.od_m / (2.0 * dims.wall_m);
        assert!((e.hoop_mpa - expected_hoop_mpa).abs() < 1e-9);
        assert!((e.sl_allowable_mpa - 0.90 * mat.sy_mpa).abs() < 1e-9);
        assert!((e.hoop_allowable_mpa - mat.sy_mpa).abs() < 1e-9);
        assert!(e.sl_hydro_mpa > (p_test * 1e-6) * dims.area_bore_m2 / dims.area_metal_m2);

        // Excessive test pressure exceeding Sy in hoop must fail.
        let overpress = solve_hydrotest(&net, 25_000_000.0, &opts).unwrap();
        assert!(!overpress.passed);
        assert!(overpress.max_hoop_ratio > 1.0);
    }
}

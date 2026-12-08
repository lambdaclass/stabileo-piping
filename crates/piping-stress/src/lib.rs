//! ASME B31.3 / B31J piping stress analysis built on `dedaliano-engine`.

pub mod api610;
pub mod b31j;
mod check;
mod compiler;
pub mod flanges;
pub mod nozzles;
pub mod occasional;
pub mod springs;
pub mod tees;

use serde::{Deserialize, Serialize};

use piping_ir::{EdgeId, NodeId, OperatingCondition, PipingNetwork};

pub use b31j::b31j_bend_factors;

/// Configuration options for ASME B31.3 piping stress analysis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressOptions {
    /// Corrosion, erosion, and mechanical wall allowance `c` (m).
    pub corrosion_allowance_m: f64,
    /// Mill under-tolerance fraction (e.g. `0.125` for 12.5%).
    pub mill_tolerance: f64,
    /// Quality factor `E` per ASME B31.3 Table A-1A (1.0 for seamless pipe).
    pub quality_factor_e: f64,
    /// Weld joint strength reduction factor `W` per ASME B31.3 para. 302.3.5.
    pub weld_factor_w: f64,
    /// Temperature coefficient `Y` per ASME B31.3 Table 304.1.1 (0.4 for ferritic steels <= 482 C).
    pub y_coeff: f64,
    /// When the linear solver path is used, certify the 3D operating solve via interval Cholesky.
    pub certify_linear: bool,
    /// Model `Rest`, `Guide`, and `LineStop` supports as nonlinear gap/friction contact elements.
    pub use_nonlinear_contact: bool,
}

impl Default for StressOptions {
    fn default() -> Self {
        Self {
            corrosion_allowance_m: 0.0,
            mill_tolerance: 0.125,
            quality_factor_e: 1.0,
            weld_factor_w: 1.0,
            y_coeff: 0.4,
            certify_linear: true,
            use_nonlinear_contact: true,
        }
    }
}

/// Governing ASME B31.3 stress check results for one `PipingEdge`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStressResult {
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
    pub governing_ratio: f64,
}

/// Sustained and operating support reactions at a supported pipe node.
///
/// Forces are in kN and moments in kN·m in global coordinates (reaction exerted
/// by the support on the pipe). Operating reactions scale the thermal range
/// `(OPE - SUS)` by `Em / Ea` per ASME B31.3 §319.5.1.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportReactionResult {
    pub node_id: NodeId,
    pub sus_force_kn: [f64; 3],
    pub sus_moment_knm: [f64; 3],
    pub ope_force_kn: [f64; 3],
    pub ope_moment_knm: [f64; 3],
    pub reaction_modulus_ratio: f64,
}

/// A posteriori interval certification summary for linear 3D operating solves.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressCertificate {
    pub linear_certified: bool,
    pub abs_disp_bound_m: Option<f64>,
    pub rel_disp_bound: Option<f64>,
    pub note: String,
}

/// Complete piping stress analysis output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressResult {
    pub converged: bool,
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
}

/// Solves sustained (`SUS`) and operating (`OPE`) 3D structural cases for a
/// `PipingNetwork` and evaluates ASME B31.3 stresses and support reactions.
pub fn solve_stress(net: &PipingNetwork, opts: &StressOptions) -> Result<StressResult, String> {
    if net.conditions.is_empty() {
        let fallback = OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: net.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        };
        let mut res = check::solve_and_check_condition(net, &fallback, opts)?;
        res.warnings.push(
            "No operating conditions defined; evaluated at install temperature with zero pressure."
                .into(),
        );
        return Ok(res);
    }

    if net.conditions.len() == 1 {
        return check::solve_and_check_condition(net, &net.conditions[0], opts);
    }

    // Evaluate all operating conditions and return the governing condition (highest stress ratio).
    let mut governing: Option<StressResult> = None;
    for cond in &net.conditions {
        let res = check::solve_and_check_condition(net, cond, opts)?;
        let replace = match &governing {
            None => true,
            Some(prev) => {
                (!res.passed && prev.passed)
                    || (res.passed == prev.passed && res.max_ratio > prev.max_ratio)
            }
        };
        if replace {
            governing = Some(res);
        }
    }
    Ok(governing.expect("conditions is non-empty"))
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
            obstacles: vec![],
        };

        let opts = StressOptions::default();
        let res = solve_stress(&net, &opts).expect("nonlinear rest solve");

        assert!(res.used_nonlinear_contact);
        assert!(res.converged, "contact solve did not converge: {:?}", res.warnings);
        assert!(!res.certificate.linear_certified);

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
}

//! Industry verification benchmark suite for `piping-stress` against ASME B31.3
//! Appendix S (Example 1 / S301.1, S3 moment-reversal concepts) and closed-form
//! analytical flexibility benchmarks (guided cantilever, force-method L-bend,
//! fixed-fixed beam).

use std::collections::BTreeMap;
use std::f64::consts::PI;

use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{b31j_bend_factors, solve_stress, StressOptions};

fn make_node(id: usize, pos: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("N{id}")),
        position: pos,
        hydraulic: if id == 1 || id == 10 {
            HydraulicNodeKind::Reservoir { total_head_m: 30.0 }
        } else {
            HydraulicNodeKind::Junction { demand_m3_s: 0.0 }
        },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn make_pipe(
    id: usize,
    from: usize,
    to: usize,
    dn: u32,
    schedule: &str,
    material: &str,
    bend_radius_m: Option<f64>,
    insulation_thickness_m: f64,
    insulation_density_kg_m3: f64,
) -> PipingEdge {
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
            bend_radius_m,
            insulation_thickness_m,
            insulation_density_kg_m3,
        },
        material: material.into(),
    }
}

/// Builds the ASME B31.3-2022 Appendix S Example 1 (S301.1) piping system:
/// NPS 16 STD (DN400 Sch 30, OD 406.4 mm, wall 9.53 mm), two 90-degree long-radius
/// elbows (`R = 0.6096 m`), vertical rest at node 30, anchors at nodes 10 and 70,
/// `P = 3.45 MPa`, `T = 282 C` from `21 C`, total unit weight `2.436 kN/m`.
fn build_appendix_s1_network() -> (PipingNetwork, f64) {
    let dims = lookup_pipe(400, "30").expect("DN400 Sch 30 (NPS 16 STD)");
    let fluid = Fluid::water_20c();
    let mat = MaterialSpec {
        name: "ASTM A106 Gr. B (Appendix S1)".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: 202_300.0,
        nu: 0.3,
        density_kg_m3: 7_850.0,
        alpha_per_c: 1.31e-5,
        sc_mpa: 138.0,
        sh_mpa: 130.8,
        sy_mpa: 241.0,
    };

    // Match the published Appendix S Example 1 distributed weight of 2.436 kN/m (167 lb/ft)
    // using 76.2 mm (3 in) insulation whose density supplies the exact remaining mass.
    let target_weight_kn_m = 2.436;
    let ins_thick = 0.0762;
    let od_ins = dims.od_m + 2.0 * ins_thick;
    let area_ins = 0.25 * PI * (od_ins * od_ins - dims.od_m * dims.od_m);
    let target_mass_kg_m = target_weight_kn_m * 1000.0 / GRAVITY;
    let metal_plus_fluid = dims.area_metal_m2 * mat.density_kg_m3
        + dims.area_bore_m2 * fluid.density_kg_m3;
    let ins_density = (target_mass_kg_m - metal_plus_fluid) / area_ins;
    assert!(ins_density > 0.0);

    let r_elbow = 0.6096; // 24 in = 1.5 * OD long-radius elbow

    let mut materials = BTreeMap::new();
    materials.insert("a106_s1".into(), mat);

    let net = PipingNetwork {
        version: 1,
        name: "ASME B31.3 Appendix S Example 1 (S301.1)".into(),
        install_temperature_c: 21.0,
        fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE1".into(),
            name: "Design 282 C / 3.45 MPa".into(),
            temperature_c: 282.0,
            pressure_pa: 3_450_000.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(10, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(20, [6.10, 0.0, 0.0], SupportKind::Free),
            make_node(30, [12.20, 0.0, 0.0], SupportKind::Rest { friction: 0.0 }),
            make_node(40, [15.25, 0.0, 0.0], SupportKind::Free),
            make_node(50, [15.25, 0.0, 6.10], SupportKind::Free),
            make_node(60, [18.30, 0.0, 6.10], SupportKind::Free),
            make_node(70, [24.40, 0.0, 6.10], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 10, 20, 400, "30", "a106_s1", None, ins_thick, ins_density),
            make_pipe(2, 20, 30, 400, "30", "a106_s1", None, ins_thick, ins_density),
            make_pipe(3, 30, 40, 400, "30", "a106_s1", Some(r_elbow), ins_thick, ins_density),
            make_pipe(4, 40, 50, 400, "30", "a106_s1", Some(r_elbow), ins_thick, ins_density),
            make_pipe(5, 50, 60, 400, "30", "a106_s1", None, ins_thick, ins_density),
            make_pipe(6, 60, 70, 400, "30", "a106_s1", None, ins_thick, ins_density),
        ],
        obstacles: vec![],
    };

    // Exact discretized curved length: 30.5 m straight minus 4*R tangents plus 16 arc chords.
    let chord = 2.0 * r_elbow * (PI / 32.0).sin();
    let total_curved_len = 30.5 - 4.0 * r_elbow + 16.0 * chord;
    let total_weight_kn = target_weight_kn_m * total_curved_len;
    (net, total_weight_kn)
}

#[test]
fn asme_b313_appendix_s_example_1_s301_published_tables_and_equilibrium() {
    let (net, expected_weight_kn) = build_appendix_s1_network();
    let linear_opts = StressOptions {
        corrosion_allowance_m: 0.00159, // 1/16 in corrosion allowance per Appendix S1
        mill_tolerance: 0.125,
        quality_factor_e: 1.0,
        weld_factor_w: 1.0,
        y_coeff: 0.4,
        certify_linear: true,
        use_nonlinear_contact: false,
        ..StressOptions::default()
    };

    let res = solve_stress(&net, &linear_opts).expect("Appendix S1 linear solve");
    assert!(res.converged);
    assert!(res.passed, "ASME B31.3 Appendix S1 must pass all code checks");
    assert!(
        res.certificate.linear_certified,
        "Linear 3D operating solve should be interval-certified: {:?}",
        res.certificate
    );
    assert!(res.edges.iter().all(|e| e.pressure_thickness_ok));

    // 1. Pressure-corrected ASME B31J bend flexibility factor k and SIFs on elbows 30 and 40.
    let dims = lookup_pipe(400, "30").unwrap();
    let (k_ref, i_in_ref, i_out_ref) =
        b31j_bend_factors(dims.od_m, dims.wall_m, 0.6096, 3_450_000.0, 202_300.0);
    assert!((k_ref - 9.50).abs() < 0.02, "B31J k={k_ref}, expected ~9.50");
    assert!((i_in_ref - 2.617).abs() < 0.002, "B31J i_in={i_in_ref}, expected 2.617");
    assert!((i_out_ref - 2.181).abs() < 0.002, "B31J i_out={i_out_ref}, expected 2.181");

    for edge in &res.edges {
        if edge.edge_id == 3 || edge.edge_id == 4 {
            assert!((edge.flexibility_factor_k - k_ref).abs() < 1e-9);
            assert!((edge.sif_in_plane - i_in_ref).abs() < 1e-9);
            assert!((edge.sif_out_plane - i_out_ref).abs() < 1e-9);
        } else {
            assert!((edge.flexibility_factor_k - 1.0).abs() < 1e-12);
            assert!((edge.sif_in_plane - 1.0).abs() < 1e-12);
            assert!((edge.sif_out_plane - 1.0).abs() < 1e-12);
        }
    }

    // 2. Global static equilibrium: SUS sum(Fz) = total weight, horizontal sum = 0,
    //    and net thermal expansion force sum(OPE - SUS) = 0 in all 3 axes.
    assert_eq!(res.reactions.len(), 3);
    let sum_sus_fx: f64 = res.reactions.iter().map(|r| r.sus_force_kn[0]).sum();
    let sum_sus_fy: f64 = res.reactions.iter().map(|r| r.sus_force_kn[1]).sum();
    let sum_sus_fz: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    let sum_th_fx: f64 = res
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[0] - r.sus_force_kn[0])
        .sum();
    let sum_th_fy: f64 = res
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[1] - r.sus_force_kn[1])
        .sum();
    let sum_th_fz: f64 = res
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[2] - r.sus_force_kn[2])
        .sum();

    assert!(sum_sus_fx.abs() < 1e-4, "SUS Fx imbalance: {sum_sus_fx}");
    assert!(sum_sus_fy.abs() < 1e-4, "SUS Fy imbalance: {sum_sus_fy}");
    assert!(
        (sum_sus_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-4,
        "SUS Fz {sum_sus_fz:.4} kN vs expected weight {expected_weight_kn:.4} kN"
    );
    assert!(sum_th_fx.abs() < 1e-4, "Thermal Fx imbalance: {sum_th_fx}");
    assert!(sum_th_fy.abs() < 1e-4, "Thermal Fy imbalance: {sum_th_fy}");
    assert!(sum_th_fz.abs() < 1e-4, "Thermal Fz imbalance: {sum_th_fz}");

    // Rest support at node 30 must bear positive upward vertical load in both SUS and OPE.
    let rest_rxn = res.reactions.iter().find(|r| r.node_id == 30).unwrap();
    assert!(rest_rxn.sus_force_kn[2] > 0.0 && rest_rxn.ope_force_kn[2] > 0.0);

    // 3. Published ASME B31.3-2022 Tables S301.6 (SL) and S301.7 (SE) comparison.
    //    Tolerance of 8% accommodates Euler-Bernoulli beam elements (no Timoshenko shear)
    //    and edge-level governing aggregation.
    let edge_by_id = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap();
    let e2 = edge_by_id(2); // Node 20 -> Rest 30 (ASME Point 20: SL = 98.9 MPa)
    let e3 = edge_by_id(3); // Rest 30 -> Lower elbow 40 (ASME Point 30 mid: SE = 147.0 MPa)
    let e4 = edge_by_id(4); // Lower elbow -> Upper elbow 50 (ASME Point 40 mid: SE = 187.0 MPa)
    let e6 = edge_by_id(6); // Node 60 -> Anchor 70 (ASME Point 50: SL = 79.5, SE = 86.4 MPa)

    let rel_err = |got: f64, reference: f64| (got - reference).abs() / reference;
    assert!(
        rel_err(e2.sl_mpa, 98.9) < 0.08,
        "Edge 2 (Rest / ASME Pt 20) SL = {:.2} MPa vs Table S301.6 98.9 MPa",
        e2.sl_mpa
    );
    assert!(
        rel_err(e3.se_mpa, 147.0) < 0.08,
        "Edge 3 (Lower elbow / ASME Pt 30) SE = {:.2} MPa vs Table S301.7 147.0 MPa",
        e3.se_mpa
    );
    assert!(
        rel_err(e4.se_mpa, 187.0) < 0.08,
        "Edge 4 (Upper elbow / ASME Pt 40) SE = {:.2} MPa vs Table S301.7 187.0 MPa",
        e4.se_mpa
    );
    assert!(
        rel_err(e6.sl_mpa, 79.5) < 0.08,
        "Edge 6 (Anchor / ASME Pt 50) SL = {:.2} MPa vs Table S301.6 79.5 MPa",
        e6.sl_mpa
    );
    assert!(
        rel_err(e6.se_mpa, 86.4) < 0.08,
        "Edge 6 (Anchor / ASME Pt 50) SE = {:.2} MPa vs Table S301.7 86.4 MPa",
        e6.se_mpa
    );

    // Upper elbow (Edge 4) governs SE and passes even the conservative eq. (1a) limit of 205.2 MPa.
    let sa_1a: f64 = 1.25 * 138.0 + 0.25 * 130.8;
    assert!((sa_1a - 205.2).abs() < 1e-9);
    assert!(e4.se_mpa < sa_1a, "Governing SE {:.2} MPa must pass eq. (1a) 205.2 MPa", e4.se_mpa);
    for edge in &res.edges {
        assert!(edge.sa_mpa >= sa_1a - 1e-9, "Eq. (1b) SA must be >= eq. (1a) 205.2 MPa");
        assert!(edge.sl_ratio < 1.0 && edge.se_ratio < 1.0);
    }

    // Physical thermal displacement magnitude check (~20-100 mm for 24.4 m heated 261 C).
    assert!(
        res.max_displacement_m > 0.015 && res.max_displacement_m < 0.12,
        "Unexpected Appendix S1 max displacement: {} m",
        res.max_displacement_m
    );

    // 4. Nonlinear contact path agrees on convergence, equilibrium, and governing SE.
    let nl_opts = StressOptions {
        use_nonlinear_contact: true,
        certify_linear: false,
        ..linear_opts
    };
    let res_nl = solve_stress(&net, &nl_opts).expect("Appendix S1 nonlinear contact solve");
    assert!(res_nl.used_nonlinear_contact);
    assert!(res_nl.converged && res_nl.passed);
    let e4_nl = res_nl.edges.iter().find(|e| e.edge_id == 4).unwrap();
    assert!(
        rel_err(e4_nl.se_mpa, e4.se_mpa) < 0.01,
        "Nonlinear contact SE ({:.2}) diverged from linear ({:.2}) while rest stays bearing",
        e4_nl.se_mpa,
        e4.se_mpa
    );
}

#[test]
fn asme_b313_3d_z_bend_nps16_std_315_6c_a106_gr_b() {
    let mat = MaterialSpec::a106_gr_b();
    let dims = lookup_pipe(400, "30").expect("DN400 Sch 30 (NPS 16 STD)");
    let r_elbow = dims.long_radius_m(); // 0.6096 m

    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), mat.clone());

    let make_3d_z_bend = |bend_r: Option<f64>| PipingNetwork {
        version: 1,
        name: "3D Z-bend NPS 16 STD 315.6C".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: materials.clone(),
        conditions: vec![OperatingCondition {
            id: "OPE_600F".into(),
            name: "315.6 C (600 F), 3.45 MPa".into(),
            temperature_c: 315.6,
            pressure_pa: 3_450_000.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [8.0, 0.0, 0.0], SupportKind::Free),
            make_node(3, [8.0, 0.0, 5.0], SupportKind::Free),
            make_node(4, [8.0, 7.0, 5.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 400, "30", "a106", bend_r, 0.0, 0.0),
            make_pipe(2, 2, 3, 400, "30", "a106", bend_r, 0.0, 0.0),
            make_pipe(3, 3, 4, 400, "30", "a106", None, 0.0, 0.0),
        ],
        obstacles: vec![],
    };

    let opts = StressOptions::default();
    let res_sharp = solve_stress(&make_3d_z_bend(None), &opts).expect("3D Z-bend sharp");
    let res_curved = solve_stress(&make_3d_z_bend(Some(r_elbow)), &opts).expect("3D Z-bend curved");

    assert!(res_curved.converged);
    assert!(res_curved.certificate.linear_certified);
    assert!(res_curved.edges.iter().all(|e| e.pressure_thickness_ok));

    // Verify B31J bend flexibility reduces governing SE compared to sharp corners.
    let max_se_sharp = res_sharp.edges.iter().map(|e| e.se_mpa).fold(0.0_f64, f64::max);
    let max_se_curved = res_curved.edges.iter().map(|e| e.se_mpa).fold(0.0_f64, f64::max);
    assert!(
        max_se_curved < max_se_sharp,
        "B31J curved 3D Z-bend SE ({max_se_curved:.2} MPa) should be lower than sharp ({max_se_sharp:.2} MPa)"
    );

    // Verify ASME B31.3 §319.5.1 Em / Ea reaction modulus ratio at 315.6 C.
    let expected_mod_ratio = mat.modulus_mpa(315.6) / mat.e_ambient();
    assert!(expected_mod_ratio > 0.85 && expected_mod_ratio < 0.95);
    for r in &res_curved.reactions {
        assert!((r.reaction_modulus_ratio - expected_mod_ratio).abs() < 1e-12);
    }

    // Verify global weight equilibrium in SUS and zero net thermal force in (OPE - SUS).
    let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3
        + dims.area_bore_m2 * Fluid::water_20c().density_kg_m3)
        * GRAVITY
        / 1000.0;
    let chord = 2.0 * r_elbow * (PI / 32.0).sin();
    let curved_len = (8.0 + 5.0 + 7.0) - 4.0 * r_elbow + 16.0 * chord;
    let expected_weight_kn = w_kn_m * curved_len;

    let sum_sus_fz: f64 = res_curved.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    let sum_th_fx: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[0] - r.sus_force_kn[0])
        .sum();
    let sum_th_fy: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[1] - r.sus_force_kn[1])
        .sum();
    let sum_th_fz: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[2] - r.sus_force_kn[2])
        .sum();

    assert!(
        (sum_sus_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-5,
        "3D Z-bend SUS Fz {sum_sus_fz} vs expected {expected_weight_kn}"
    );
    assert!(sum_th_fx.abs() < 1e-5);
    assert!(sum_th_fy.abs() < 1e-5);
    assert!(sum_th_fz.abs() < 1e-5);
    assert!(res_curved.max_displacement_m > 0.005 && res_curved.max_displacement_m < 0.15);
}

#[test]
fn guided_cantilever_closed_form_flexibility_verification() {
    // Classic Kellogg / ASME B31.3 guided cantilever:
    // Pipe along +Y of length L = 6.0 m, anchored at origin, imposed lateral displacement
    // Delta = 25 mm along +X at y = L with rotation restrained (guided end).
    // Closed form: Fx = 12 E I Delta / L^3, Mz = 6 E I Delta / L^2, SE = 3 E OD Delta / L^2.
    let length_m = 6.0;
    let delta_m = 0.025;
    let dims = lookup_pipe(200, "40").expect("DN200 Sch 40");
    let e_mpa = 202_300.0;

    let mat = MaterialSpec {
        name: "Weightless Steel".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: e_mpa,
        nu: 0.3,
        density_kg_m3: 0.0,
        alpha_per_c: 1.2e-5,
        sc_mpa: 138.0,
        sh_mpa: 138.0,
        sy_mpa: 241.0,
    };
    let mut materials = BTreeMap::new();
    materials.insert("steel".into(), mat);

    let zero_fluid = Fluid {
        name: "Empty".into(),
        density_kg_m3: 0.0,
        dynamic_viscosity_pa_s: 1e-3,
        vapor_pressure_pa: 0.0,
    };

    let mut guided_node = make_node(2, [0.0, length_m, 0.0], SupportKind::Anchor);
    guided_node.imposed_displacement_m = Some([delta_m, 0.0, 0.0]);

    let net = PipingNetwork {
        version: 1,
        name: "Guided Cantilever".into(),
        install_temperature_c: 21.0,
        fluid: zero_fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "DISP".into(),
            name: "Imposed lateral thermal shift".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            guided_node,
        ],
        edges: vec![make_pipe(1, 1, 2, 200, "40", "steel", None, 0.0, 0.0)],
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("guided cantilever solve");
    assert!(res.converged && res.certificate.linear_certified);

    let ei_kn_m2 = e_mpa * 1000.0 * dims.moment_of_inertia_m4;
    let expected_fx_kn = 12.0 * ei_kn_m2 * delta_m / length_m.powi(3);
    let expected_mz_knm = 6.0 * ei_kn_m2 * delta_m / length_m.powi(2);
    let expected_se_mpa = 3.0 * e_mpa * dims.od_m * delta_m / (length_m * length_m);

    let r1 = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
    let r2 = res.reactions.iter().find(|r| r.node_id == 2).unwrap();

    // Anchor 1 resists +X deflection with -Fx; anchor 2 drives +X deflection with +Fx.
    assert!(
        (r1.ope_force_kn[0] + expected_fx_kn).abs() / expected_fx_kn < 1e-6,
        "Anchor 1 Fx {} vs expected {}",
        r1.ope_force_kn[0],
        -expected_fx_kn
    );
    assert!(
        (r2.ope_force_kn[0] - expected_fx_kn).abs() / expected_fx_kn < 1e-6,
        "Anchor 2 Fx {} vs expected {}",
        r2.ope_force_kn[0],
        expected_fx_kn
    );
    assert!((r1.ope_force_kn[0] + r2.ope_force_kn[0]).abs() < 1e-9);
    assert!(
        (r1.ope_moment_knm[2].abs() - expected_mz_knm).abs() / expected_mz_knm < 1e-6,
        "Anchor 1 |Mz| {} vs expected {}",
        r1.ope_moment_knm[2].abs(),
        expected_mz_knm
    );
    assert!(
        (res.edges[0].se_mpa - expected_se_mpa).abs() / expected_se_mpa < 1e-6,
        "Guided cantilever SE {} MPa vs closed form {} MPa",
        res.edges[0].se_mpa,
        expected_se_mpa
    );
    assert!((res.max_displacement_m - delta_m).abs() < 1e-9);
}

#[test]
fn planar_l_bend_matches_independent_castigliano_force_method() {
    // Independent analytical verification (mirrors Stabileo piping-manual.ts VM-2):
    // 90-degree planar L-bend (6 m X, 4 m Y) with DN200 Sch 40 long-radius elbow,
    // heated by Delta T = 150 C between anchors.
    let l1 = 6.0;
    let l2 = 4.0;
    let dt = 150.0;
    let e_mpa = 202_300.0;
    let alpha = 1.25e-5;
    let dims = lookup_pipe(200, "40").unwrap();
    let r_bend = dims.long_radius_m();
    let (k_flex, _, _) = b31j_bend_factors(dims.od_m, dims.wall_m, r_bend, 0.0, e_mpa);

    let mat = MaterialSpec {
        name: "Custom Steel".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: e_mpa,
        nu: 0.3,
        density_kg_m3: 0.0,
        alpha_per_c: alpha,
        sc_mpa: 138.0,
        sh_mpa: 138.0,
        sy_mpa: 241.0,
    };
    let mut materials = BTreeMap::new();
    materials.insert("cs".into(), mat);

    let zero_fluid = Fluid {
        name: "Empty".into(),
        density_kg_m3: 0.0,
        dynamic_viscosity_pa_s: 1e-3,
        vapor_pressure_pa: 0.0,
    };

    let net = PipingNetwork {
        version: 1,
        name: "Planar L-bend Force Method".into(),
        install_temperature_c: 20.0,
        fluid: zero_fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "TH".into(),
            name: "DeltaT 150C".into(),
            temperature_c: 20.0 + dt,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [l1, 0.0, 0.0], SupportKind::Free),
            make_node(3, [l1, l2, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "cs", Some(r_bend), 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "cs", None, 0.0, 0.0),
        ],
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("L-bend solve");
    assert!(res.converged && res.certificate.linear_certified);

    // Independent 3x3 flexibility matrix integration by Simpson's rule over straight legs + 8 bend chords.
    let mut segs: Vec<([f64; 2], [f64; 2], f64)> = Vec::new();
    segs.push(([0.0, 0.0], [l1 - r_bend, 0.0], 1.0));
    let cx = l1 - r_bend;
    let cy = r_bend;
    for s in 0..8 {
        let th0 = -0.5 * PI + (0.5 * PI) * (s as f64 / 8.0);
        let th1 = -0.5 * PI + (0.5 * PI) * ((s + 1) as f64 / 8.0);
        let p0 = [cx + r_bend * th0.cos(), cy + r_bend * th0.sin()];
        let p1 = [cx + r_bend * th1.cos(), cy + r_bend * th1.sin()];
        segs.push((p0, p1, k_flex));
    }
    segs.push(([l1, r_bend], [l1, l2], 1.0));

    let ei = e_mpa * 1000.0 * dims.moment_of_inertia_m4;
    let ea = e_mpa * 1000.0 * dims.area_metal_m2;
    let mut f = [[0.0_f64; 3]; 3];
    for (p, q, kf) in segs {
        let len = (q[0] - p[0]).hypot(q[1] - p[1]);
        let tx = (q[0] - p[0]) / len;
        let ty = (q[1] - p[1]) / len;
        let ei_eff = ei / kf;
        let sample = |u: f64| -> ([f64; 3], [f64; 3]) {
            let x = p[0] + tx * u * len;
            let y = p[1] + ty * u * len;
            ([-(l2 - y), l1 - x, 1.0], [tx, ty, 0.0])
        };
        let pts = [sample(0.0), sample(0.5), sample(1.0)];
        let wts = [1.0, 4.0, 1.0];
        for i in 0..3 {
            for j in 0..3 {
                let mut integral = 0.0;
                for k in 0..3 {
                    integral +=
                        wts[k] * (pts[k].0[i] * pts[k].0[j] / ei_eff + pts[k].1[i] * pts[k].1[j] / ea);
                }
                f[i][j] += (len / 6.0) * integral;
            }
        }
    }

    let growth = alpha * dt;
    let rhs = [-growth * l1, -growth * l2, 0.0];
    let x_ref = solve_3x3(f, rhs);

    let r_far = res.reactions.iter().find(|r| r.node_id == 3).unwrap();
    assert!(
        (r_far.ope_force_kn[0] - x_ref[0]).abs() / x_ref[0].abs() < 0.002,
        "Far anchor Fx {:.4} kN vs force-method {:.4} kN",
        r_far.ope_force_kn[0],
        x_ref[0]
    );
    assert!(
        (r_far.ope_force_kn[1] - x_ref[1]).abs() / x_ref[1].abs() < 0.002,
        "Far anchor Fy {:.4} kN vs force-method {:.4} kN",
        r_far.ope_force_kn[1],
        x_ref[1]
    );
    assert!(
        (r_far.ope_moment_knm[2] - x_ref[2]).abs() / x_ref[2].abs() < 0.002,
        "Far anchor Mz {:.4} kN*m vs force-method {:.4} kN*m",
        r_far.ope_moment_knm[2],
        x_ref[2]
    );
}

#[test]
fn fixed_fixed_straight_pipe_gravity_pressure_and_thermal_closed_form() {
    let length_m = 12.0;
    let p_pa = 2_000_000.0;
    let install_t = 21.0;
    let ope_t = 171.0;
    let dims = lookup_pipe(200, "40").unwrap();
    let mat = MaterialSpec::a106_gr_b();
    let fluid = Fluid::water_20c();

    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), mat.clone());

    let net = PipingNetwork {
        version: 1,
        name: "Fixed-fixed straight beam".into(),
        install_temperature_c: install_t,
        fluid: fluid.clone(),
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "171 C / 2 MPa".into(),
            temperature_c: ope_t,
            pressure_pa: p_pa,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [0.5 * length_m, 0.0, 0.0], SupportKind::Free),
            make_node(3, [length_m, 0.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "a106", None, 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "a106", None, 0.0, 0.0),
        ],
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("fixed-fixed solve");
    assert!(res.converged && res.certificate.linear_certified);

    let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3
        + dims.area_bore_m2 * fluid.density_kg_m3)
        * GRAVITY
        / 1000.0;
    let expected_rz_kn = 0.5 * w_kn_m * length_m;
    let expected_my_knm = w_kn_m * length_m * length_m / 12.0;
    let eps_th = mat.thermal_strain(install_t, ope_t);
    let expected_fx_kn = mat.modulus_mpa(ope_t) * 1000.0 * dims.area_metal_m2 * eps_th;
    let expected_se_mpa = mat.e_ambient() * eps_th;
    let expected_sl_mpa = (p_pa * 1e-3 * dims.area_bore_m2) / dims.area_metal_m2 / 1000.0
        + expected_my_knm / dims.section_modulus_m3 / 1000.0;

    let r1 = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
    assert!((r1.sus_force_kn[2] - expected_rz_kn).abs() / expected_rz_kn < 1e-6);
    assert!((r1.sus_moment_knm[1].abs() - expected_my_knm).abs() / expected_my_knm < 1e-6);
    assert!((r1.ope_force_kn[0] - expected_fx_kn).abs() / expected_fx_kn < 1e-6);
    assert!((res.edges[0].se_mpa - expected_se_mpa).abs() / expected_se_mpa < 1e-5);
    assert!((res.edges[0].sl_mpa - expected_sl_mpa).abs() / expected_sl_mpa < 1e-5);
}

#[test]
fn multi_condition_moment_reversal_and_governing_condition_selection() {
    // Tests thermal moment reversal between a hot expansion condition (+220 C) and a
    // cold contraction condition (-20 C, inside the -29 C Table A-1M minimum of A106 B) on an
    // L-bend, and verifies `solve_stress` selects the governing operating condition automatically.
    let dims = lookup_pipe(200, "40").unwrap();
    let r_bend = dims.long_radius_m();
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());

    let cond_hot = OperatingCondition {
        id: "HOT".into(),
        name: "Hot +220 C".into(),
        temperature_c: 220.0,
        pressure_pa: 1_500_000.0,
        cycles: 7_000,
    };
    let cond_cold = OperatingCondition {
        id: "COLD".into(),
        name: "Cold -20 C".into(),
        temperature_c: -20.0,
        pressure_pa: 1_500_000.0,
        cycles: 7_000,
    };

    let make_net = |conditions: Vec<OperatingCondition>| PipingNetwork {
        version: 1,
        name: "Moment Reversal L-bend".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: materials.clone(),
        conditions,
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [5.0, 0.0, 0.0], SupportKind::Free),
            make_node(3, [5.0, 4.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "a106", Some(r_bend), 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "a106", None, 0.0, 0.0),
        ],
        obstacles: vec![],
    };

    let opts = StressOptions::default();
    let res_hot = solve_stress(&make_net(vec![cond_hot.clone()]), &opts).unwrap();
    let res_cold = solve_stress(&make_net(vec![cond_cold.clone()]), &opts).unwrap();
    let res_both = solve_stress(&make_net(vec![cond_cold, cond_hot]), &opts).unwrap();

    // Hot (+199 C) and cold (-41 C) thermal reactions at anchor 3 must oppose in sign.
    let r3_hot = res_hot.reactions.iter().find(|r| r.node_id == 3).unwrap();
    let r3_cold = res_cold.reactions.iter().find(|r| r.node_id == 3).unwrap();
    let df_hot = [
        r3_hot.ope_force_kn[0] - r3_hot.sus_force_kn[0],
        r3_hot.ope_force_kn[1] - r3_hot.sus_force_kn[1],
    ];
    let df_cold = [
        r3_cold.ope_force_kn[0] - r3_cold.sus_force_kn[0],
        r3_cold.ope_force_kn[1] - r3_cold.sus_force_kn[1],
    ];
    let dmz_hot = r3_hot.ope_moment_knm[2] - r3_hot.sus_moment_knm[2];
    let dmz_cold = r3_cold.ope_moment_knm[2] - r3_cold.sus_moment_knm[2];

    assert!(df_hot[0] * df_cold[0] < 0.0, "Expected Fx moment reversal");
    assert!(df_hot[1] * df_cold[1] < 0.0, "Expected Fy moment reversal");
    assert!(dmz_hot * dmz_cold < 0.0, "Expected Mz moment reversal");

    // Multi-condition solve must select the higher-ratio (HOT) governing condition.
    assert!(res_hot.max_ratio > res_cold.max_ratio);
    assert_eq!(res_both.governing_condition_id.as_deref(), Some("HOT"));

    // But the governing displacement stress range is between the two operating states
    // (S_E on the algebraic difference of strains between the extreme displacement conditions,
    // ASME B31.3 §319.2.3 as cited by the audit). The model is linear with one modulus Ea, so each displacement
    // state is its thermal strain times one shape, and with the moments reversed the HOT–COLD
    // range is the sum of the two ranges against the installed state at every point.
    for e in &res_both.edges {
        let hot = res_hot.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        let cold = res_cold.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        let expected = hot.se_mpa + cold.se_mpa;
        assert!(
            (e.se_mpa - expected).abs() < 1e-6 * expected,
            "edge {}: S_E {:.3} MPa vs HOT {:.3} + COLD {:.3}",
            e.edge_id,
            e.se_mpa,
            hot.se_mpa,
            cold.se_mpa
        );
        let range = e.se_range.as_ref().unwrap();
        assert_eq!((range.from_condition.as_deref(), range.to_condition.as_str()), (Some("COLD"), "HOT"));
    }
    assert!(res_both.max_ratio > res_hot.max_ratio);
}

fn solve_3x3(m: [[f64; 3]; 3], b: [f64; 3]) -> [f64; 3] {
    let det = |a: [[f64; 3]; 3]| {
        a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
            - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
            + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
    };
    let d = det(m);
    let mut out = [0.0; 3];
    for col in 0..3 {
        let mut a = m;
        for row in 0..3 {
            a[row][col] = b[row];
        }
        out[col] = det(a) / d;
    }
    out
}

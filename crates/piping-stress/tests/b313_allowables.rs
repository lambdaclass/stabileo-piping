//! ASME B31.3-2022 §302.3.5 and §302.3.6 allowables, checked through `solve_stress` and
//! `solve_occasional` on a straight line held between two anchors.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
use piping_stress::{solve_stress, StressOptions};

fn node(id: usize, x: f64, support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: [x, 0.0, 0.0],
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

/// DN150 Sch 40 line, 10 m between two anchors, with a free node at mid-span.
fn anchored_line(mat: MaterialSpec, install_c: f64, cond: OperatingCondition) -> PipingNetwork {
    anchored_line_of(150, "40", mat, install_c, cond)
}

fn anchored_line_of(
    dn: u32,
    schedule: &str,
    mat: MaterialSpec,
    install_c: f64,
    cond: OperatingCondition,
) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("m".into(), mat);
    let pipe = |id, from, to| PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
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
        material: "m".into(),
    };
    PipingNetwork {
        version: 1,
        name: "b313-allowables".into(),
        install_temperature_c: install_c,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![cond],
        nodes: vec![
            node(1, 0.0, SupportKind::Anchor),
            node(2, 5.0, SupportKind::Free),
            node(3, 10.0, SupportKind::Anchor),
        ],
        edges: vec![pipe(1, 1, 2), pipe(2, 2, 3)],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn condition(temperature_c: f64, cycles: u64) -> OperatingCondition {
    OperatingCondition {
        id: "OPE".into(),
        name: "OPE".into(),
        temperature_c,
        pressure_pa: 1_000_000.0,
        cycles,
    }
}

/// S_A reported for every edge lies in `[f·(base − SL), f·base]` with `base = 1.25·(Sc + Sh)`:
/// eq. (1b) with the edge's own S_L at the governing end, which is at most the reported S_L.
fn assert_sa(net: &PipingNetwork, f: f64, sc: f64, sh: f64) {
    let res = solve_stress(net, &StressOptions::default()).unwrap();
    let base = 1.25 * (sc + sh);
    for e in &res.edges {
        assert!(e.sl_mpa < sh, "the test assumes S_L < S_h, got {}", e.sl_mpa);
        let lo = f * (base - e.sl_mpa) * (1.0 - 1e-9);
        let hi = f * base * (1.0 + 1e-9);
        piping_vv::record_with(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} S_A vs f·1.25·(Sc + Sh), f = {f:.4}, MPa", e.edge_id),
            f * base,
            e.sa_mpa,
            "within [f·(1.25·(Sc + Sh) − S_L), f·1.25·(Sc + Sh)], rel 1e-9",
            e.sa_mpa >= lo && e.sa_mpa <= hi,
        );
        assert!(
            e.sa_mpa >= lo && e.sa_mpa <= hi,
            "edge {}: S_A {:.2} MPa not in [{lo:.2}, {hi:.2}] for f = {f:.4}, Sc = {sc}, Sh = {sh}",
            e.edge_id,
            e.sa_mpa
        );
    }
}

/// Eq. (1c) of the 2022 edition: f = 20·N^-0.333, not the 6.0·N^-0.2 of earlier editions,
/// which at 100 000 cycles gives 0.60 instead of 0.43.
#[test]
fn stress_range_factor_follows_eq_1c_at_high_cycles() {
    let n = 100_000_u64;
    let f = 20.0 * (n as f64).powf(-0.333);
    assert!((f - 0.4317).abs() < 1e-3);
    let net = anchored_line(MaterialSpec::a106_gr_b(), 21.0, condition(200.0, n));
    assert_sa(&net, f, 138.0, 138.0);
}

/// Below about 4 600 cycles eq. (1c) reaches f_m: 1.2 for ferrous materials with a specified
/// minimum tensile strength ≤ 517 MPa at metal temperatures ≤ 371 °C, otherwise 1.0.
#[test]
fn stress_range_factor_is_capped_at_f_m() {
    // A106 B (Su 414 MPa) at 200 °C: f_m = 1.2.
    let net = anchored_line(MaterialSpec::a106_gr_b(), 21.0, condition(200.0, 1_000));
    assert_sa(&net, 1.2, 138.0, 138.0);
    // A312 TP304 (Su 517 MPa, the limit itself) at 200 °C: f_m = 1.2.
    let net = anchored_line(MaterialSpec::a312_tp304(), 21.0, condition(200.0, 1_000));
    assert_sa(&net, 1.2, 138.0, 129.0);
    // A106 B above 371 °C: f_m = 1.0.
    let net = anchored_line(MaterialSpec::a106_gr_b(), 21.0, condition(400.0, 1_000));
    assert_sa(&net, 1.0, 138.0, 95.1);
}

/// §302.3.5(d): S_c and S_h in eqs. (1a) and (1b) are limited to 138 MPa. A335 P91 has
/// S = 195 MPa up to 225 °C, so without the limit S_A would be 1.25·(195 + 195) − S_L.
/// Its SMTS of 586 MPa puts f_m at 1.0, which eq. (1c) reaches at 7 000 cycles.
#[test]
fn sc_and_sh_are_limited_to_138_mpa_in_the_allowable_range() {
    let mat = MaterialSpec::a335_p91();
    assert_eq!(mat.allowable_mpa(200.0), 195.0);
    let net = anchored_line(mat, 21.0, condition(200.0, 7_000));
    assert_sa(&net, 1.0, 138.0, 138.0);
}

/// §302.3.6(a): the occasional limit is k·S_h at the metal temperature of the condition, and
/// S_L is computed with the equations of §320.2. With per-edge temperatures and pressures
/// (`edge_temperatures_c`, `edge_pressures_pa`, as the coupled evaluation passes them), both
/// must be those of the edge, as in the sustained check, not those of the condition.
#[test]
fn occasional_check_uses_each_edge_temperature_and_pressure() {
    let mat = MaterialSpec::a106_gr_b();
    let net = anchored_line(mat.clone(), 21.0, condition(21.0, 7_000));
    let mut opts = StressOptions::default();
    for edge in [1, 2] {
        opts.edge_temperatures_c.insert(edge, 400.0);
        opts.edge_pressures_pa.insert(edge, 8.0e6);
    }
    let sus = solve_stress(&net, &opts).unwrap();
    // No occasional load: S_L + 0 governs at the end with the largest S_L.
    let occ = solve_occasional(
        &net,
        &net.conditions[0],
        &OccasionalLoadCase::seismic("none", [0.0, 0.0, 0.0]),
        &opts,
    )
    .unwrap();
    let sh = mat.allowable_mpa(400.0);
    assert_eq!(sh, 95.1);
    for (o, s) in occ.edges.iter().zip(&sus.edges) {
        assert_eq!(o.edge_id, s.edge_id);
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} occasional allowable vs 1.33·S_h(400 °C), MPa", o.edge_id),
            1.33 * sh,
            o.allowable_mpa,
            piping_vv::Tol::Abs(1e-9),
            (o.allowable_mpa - 1.33 * sh).abs() < 1e-9,
        );
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} occasional S_L vs sustained-check S_L, MPa", o.edge_id),
            s.sl_mpa,
            o.sl_mpa,
            piping_vv::Tol::Rel(1e-9),
            (o.sl_mpa - s.sl_mpa).abs() < 1e-9 * s.sl_mpa,
        );
        assert!(
            (o.allowable_mpa - 1.33 * sh).abs() < 1e-9,
            "edge {}: occasional allowable {:.2} MPa, expected 1.33·S_h(400 °C) = {:.2}",
            o.edge_id,
            o.allowable_mpa,
            1.33 * sh
        );
        assert!(
            (o.sl_mpa - s.sl_mpa).abs() < 1e-9 * s.sl_mpa,
            "edge {}: occasional S_L {:.4} MPa, sustained check S_L {:.4} MPa",
            o.edge_id,
            o.sl_mpa,
            s.sl_mpa
        );
    }
}

/// Table A-1M gives "B" as the minimum temperature of A106 B: curve B of Figure 323.2.2A
/// (Table 323.2.2A), −29 °C up to 12.7 mm of nominal thickness and warmer beyond. A DN 300
/// Sch 80 line (17.48 mm) reaches −13 °C, so −20 °C is below its minimum; a DN 150 Sch 40
/// line (7.11 mm) is not.
#[test]
fn minimum_temperature_of_curve_b_grades_follows_the_wall_thickness() {
    let cold = || condition(-20.0, 7_000);
    let thin = solve_stress(
        &anchored_line_of(150, "40", MaterialSpec::a106_gr_b(), 21.0, cold()),
        &StressOptions::default(),
    )
    .unwrap();
    assert!(thin.edges.iter().all(|e| e.temperature_within_limits));

    let thick = solve_stress(
        &anchored_line_of(300, "80", MaterialSpec::a106_gr_b(), 21.0, cold()),
        &StressOptions::default(),
    )
    .unwrap();
    assert!(
        thick.edges.iter().all(|e| !e.temperature_within_limits),
        "DN 300 Sch 80 A106 B at −20 °C is below curve B; warnings: {:?}",
        thick.warnings
    );
    assert!(!thick.passed);
}

/// §302.3.5(e): in the pressure design of §304, S·E is multiplied by the weld joint strength
/// reduction factor W of Table 302.3.5 for longitudinally or spirally welded pipe. A335 P22
/// (CrMo) at 538 °C: W = 0.82. Seamless pipe keeps W = 1. Eq. (3a), t = P·D/(2(S·E·W + P·Y)),
/// so the required wall grows by (S·E + P·Y)/(S·E·W + P·Y).
#[test]
fn welded_crmo_pipe_takes_w_from_table_302_3_5_in_the_pressure_design() {
    use piping_ir::ProductForm;
    let t = 538.0;
    let solve = |form| {
        let mat = MaterialSpec { product_form: Some(form), ..MaterialSpec::a335_p22() };
        let res = solve_stress(&anchored_line(mat, 21.0, condition(t, 7_000)), &StressOptions::default()).unwrap();
        res.edges[0].pressure_design.expect("thin-wall pressure design").t_m
    };
    let mat = MaterialSpec::a335_p22();
    let w = mat.weld_strength_reduction_factor(t).unwrap();
    assert!((w - 0.82).abs() < 1e-12, "{w}");
    let (s, e, p, y) = (mat.allowable_mpa(t), StressOptions::default().quality_factor_e, 1.0, mat.y_coeff(t));
    let expected = (s * e + p * y) / (s * e * w + p * y);
    let ratio = solve(ProductForm::Welded) / solve(ProductForm::Seamless);
    let ok = (ratio - expected).abs() < 1e-9 * expected;
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "A335 P22 at 538 °C, welded/seamless pressure wall t, eq. (3a) with W = 0.82",
        expected,
        ratio,
        piping_vv::Tol::Rel(1e-9),
        ok,
    );
    assert!(ok, "{ratio} vs {expected}");
}

/// Table A-1M lists A312 TP321 seamless pipe over 10 mm on line 1 (115 MPa at 100 °C) and
/// welded pipe on line 31 (138 MPa). Without a product form the lower line is used, with a
/// warning; under 10 mm both forms are on lines 30/31.
#[test]
fn tp321_over_10_mm_takes_the_table_a1m_line_of_its_product_form() {
    use piping_ir::ProductForm;
    let sh = |form: Option<ProductForm>, schedule: &str| {
        let mat = MaterialSpec { product_form: form, ..MaterialSpec::a312_tp321() };
        let res = solve_stress(&anchored_line_of(300, schedule, mat, 21.0, condition(100.0, 7_000)), &StressOptions::default())
            .unwrap();
        (res.edges[0].sh_mpa, res.warnings)
    };
    let (smls, _) = sh(Some(ProductForm::Seamless), "80");
    let (wld, _) = sh(Some(ProductForm::Welded), "80");
    let (unknown, warnings) = sh(None, "80");
    let (thin, _) = sh(Some(ProductForm::Seamless), "10S");
    for (label, published, got) in [("line 1, seamless > 10 mm", 115.0, smls), ("line 31, welded", 138.0, wld)] {
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("A312 TP321 S_h at 100 °C, Table A-1M {label}, MPa"),
            published,
            got,
            piping_vv::Tol::Abs(1e-9),
            (got - published).abs() < 1e-9,
        );
        assert!((got - published).abs() < 1e-9, "{label}: {got}");
    }
    assert_eq!(unknown, 115.0);
    assert!(warnings.iter().any(|w| w.contains("seamless line is used")), "{warnings:?}");
    assert_eq!(thin, 138.0);
}

/// §302.3.6(a)(3)(-a) with §302.3.2(e)(2): where the Table A-1M value exceeds two-thirds of the
/// yield strength at temperature, the occasional allowable starts from 2/3·S_y of BPVC II-D
/// Table Y-1. A312 TP316 at 300 °C: S = 119 MPa (A-1M), S_y = 132 MPa (Y-1 row 18), so the
/// limit is 1.33 · 88.0 MPa instead of 1.33 · 119 MPa.
#[test]
fn occasional_allowable_is_limited_to_two_thirds_of_yield_for_stainless() {
    let mat = MaterialSpec::a312_tp316();
    assert_eq!(mat.allowable_mpa(300.0), 119.0);
    assert_eq!(mat.try_yield_strength_mpa(300.0, 0.007), Some(132.0));
    let net = anchored_line(mat, 21.0, condition(300.0, 7_000));
    let zero = OccasionalLoadCase::seismic("zero", [0.0; 3]);
    let res = solve_occasional(&net, &net.conditions[0], &zero, &StressOptions::default()).unwrap();
    let expected = 1.33 * 2.0 / 3.0 * 132.0;
    for e in &res.edges {
        let ok = (e.allowable_mpa - expected).abs() < 1e-9 * expected;
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} TP316 at 300 °C occasional allowable 1.33·(2/3·S_y), MPa", e.edge_id),
            expected,
            e.allowable_mpa,
            piping_vv::Tol::Rel(1e-9),
            ok,
        );
        assert!(ok, "edge {}: {} vs {expected}", e.edge_id, e.allowable_mpa);
    }
    assert!(res.warnings.iter().any(|w| w.contains("two-thirds of the yield strength")), "{:?}", res.warnings);

    // Carbon steel at 200 °C: 2/3·S_y = 138 MPa is not below S = 138 MPa.
    let net = anchored_line(MaterialSpec::a106_gr_b(), 21.0, condition(200.0, 7_000));
    let res = solve_occasional(&net, &net.conditions[0], &zero, &StressOptions::default()).unwrap();
    assert!(res.edges.iter().all(|e| (e.allowable_mpa - 1.33 * 138.0).abs() < 1e-9));
}

/// §319.2.2(b)(4) with `operating_moduli`: two 5 m segments in series between anchors, one at
/// 300 °C and one at the installation temperature. Solved at each segment's modulus E_i the
/// axial stress is ε₁/(1/E₁ + 1/E₂), and each segment's S_E is that times E_a/E_i. At the
/// reference modulus alone (the default) both segments carry E_a·ε₁/2.
#[test]
fn operating_moduli_solve_each_segment_at_its_modulus_and_rescale_to_ea() {
    let mat = MaterialSpec::a106_gr_b();
    let (t_hot, t_inst) = (300.0, 21.0);
    let net = anchored_line(mat.clone(), t_inst, condition(t_hot, 7_000));
    let opts = |operating_moduli| StressOptions {
        operating_moduli,
        edge_temperatures_c: [(2, t_inst)].into_iter().collect(),
        ..StressOptions::default()
    };
    let eps = mat.thermal_strain(t_inst, t_hot);
    let (ea, e1, e2) = (mat.e_ambient(), mat.modulus_mpa(t_hot), mat.modulus_mpa(t_inst));
    assert!(e1 < 0.95 * ea, "{e1} vs {ea}");

    let reference = solve_stress(&net, &opts(false)).unwrap();
    for e in &reference.edges {
        let expected = ea * eps / 2.0;
        assert!((e.se_mpa - expected).abs() < 1e-5 * expected, "edge {}: {} vs {expected}", e.edge_id, e.se_mpa);
    }

    let res = solve_stress(&net, &opts(true)).unwrap();
    let sigma = eps / (1.0 / e1 + 1.0 / e2);
    for (id, e_i) in [(1, e1), (2, e2)] {
        let expected = sigma * ea / e_i;
        let got = res.edges.iter().find(|e| e.edge_id == id).unwrap().se_mpa;
        let ok = (got - expected).abs() < 1e-5 * expected;
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {id} S_E with segment moduli, ε₁/(1/E₁ + 1/E₂)·E_a/E_i, MPa"),
            expected,
            got,
            piping_vv::Tol::Rel(1e-5),
            ok,
        );
        assert!(ok, "edge {id}: {got} vs {expected}");
    }
    // Reactions come from the solve at E_m directly: no E_m/E_a scaling on top.
    assert!(res.reactions.iter().all(|r| r.reaction_modulus_ratio == 1.0));
}

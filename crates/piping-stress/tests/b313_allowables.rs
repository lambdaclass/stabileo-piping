//! ASME B31.3-2022 §302.3.5 and §302.3.6 allowables, checked through `solve_stress` and
//! `solve_occasional` on a straight line held between two anchors.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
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
    let mut materials = BTreeMap::new();
    materials.insert("m".into(), mat);
    let pipe = |id, from, to| PipingEdge {
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn: 150,
            schedule: "40".into(),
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

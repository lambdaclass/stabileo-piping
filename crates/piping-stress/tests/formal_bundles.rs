//! Experimental (feature `formal-bundle`): runs real models through `solve_stress` with
//! recording on, checks the records against the certificate, and, when `FORMAL_BUNDLE_OUT`
//! names a directory, writes them as JSON for the exact checker in
//! `experimental/formal-verification` (`f64-bridge model`).
#![cfg(feature = "formal-bundle")]

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork, PipingNode,
    SupportKind,
};
use piping_stress::{
    formal_bundle, solve_stress,
    tees::{BranchSpec, BranchType},
    StressOptions,
};

fn node(id: usize, pos: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("N{id}")),
        position: pos,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn pipe(id: usize, from: usize, to: usize, bend_radius_m: Option<f64>) -> PipingEdge {
    pipe_dn(id, from, to, bend_radius_m, 200)
}

fn pipe_dn(id: usize, from: usize, to: usize, bend_radius_m: Option<f64>, dn: u32) -> PipingEdge {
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
            insulation_thickness_m: 0.05,
            insulation_density_kg_m3: 150.0,
        },
        material: "a106".into(),
    }
}

fn condition(id: &str, temperature_c: f64, pressure_pa: f64) -> OperatingCondition {
    OperatingCondition { id: id.into(), name: id.into(), temperature_c, pressure_pa, cycles: 7_000 }
}

/// A 3D line: an anchor, a run along (3, 4, 0)/5 (neither axis), a riser, a run along x, an
/// anchor; bends at the three corners (the first in a skewed plane), and two operating
/// conditions (hot and cold).
fn skewed_model() -> PipingNetwork {
    let r = 0.3048;
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: "formal-bundle skewed line".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![condition("HOT", 230.0, 2_000_000.0), condition("COLD", -20.0, 1_000_000.0)],
        nodes: vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [3.0, 4.0, 0.0], SupportKind::Free),
            node(3, [3.0, 4.0, 3.0], SupportKind::Free),
            node(4, [9.0, 4.0, 3.0], SupportKind::Free),
            node(5, [9.0, 4.0, 0.5], SupportKind::Anchor),
        ],
        edges: vec![pipe(1, 1, 2, Some(r)), pipe(2, 2, 3, Some(r)), pipe(3, 3, 4, Some(r)), pipe(4, 4, 5, None)],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// A horizontal expansion loop (four axis-aligned bends) between an anchor and a flexible
/// end support, with a preset spring hanger at the far corner of the loop: a second geometry,
/// with springs, for the recovery checks. One operating condition.
fn loop_model() -> PipingNetwork {
    let r = 0.3048;
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: "formal-bundle expansion loop".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![condition("HOT", 180.0, 1_500_000.0)],
        nodes: vec![
            node(1, [0.0, 0.0, 3.0], SupportKind::Anchor),
            node(2, [6.0, 0.0, 3.0], SupportKind::Free),
            node(3, [6.0, 4.0, 3.0], SupportKind::Spring { rate_kn_m: 200.0, cold_load_kn: Some(4.0) }),
            node(4, [10.0, 4.0, 3.0], SupportKind::Free),
            node(5, [10.0, 0.0, 3.0], SupportKind::Free),
            node(
                6,
                [16.0, 0.0, 3.0],
                SupportKind::Flexible { k_trans_kn_m: [2.0e4, 2.0e4, 2.0e4], k_rot_knm_rad: [5.0e3, 5.0e3, 5.0e3] },
            ),
        ],
        edges: vec![
            pipe(1, 1, 2, Some(r)),
            pipe(2, 2, 3, Some(r)),
            pipe(3, 3, 4, Some(r)),
            pipe(4, 4, 5, Some(r)),
            pipe(5, 5, 6, None),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// A header anchored at both ends with a welding tee at its middle (B31J rigid length on the
/// branch, do/Do = 0.77) and a DN150 branch that turns down to a third anchor; two operating
/// conditions, so ranges between them are evaluated too. Linear supports only.
fn tee_model() -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: "formal-bundle tee".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![condition("HOT", 200.0, 1_500_000.0), condition("WARM", 120.0, 1_000_000.0)],
        nodes: vec![
            node(1, [-5.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [0.0, 0.0, 0.0], SupportKind::Free),
            node(3, [5.0, 0.0, 0.0], SupportKind::Anchor),
            node(4, [0.0, 4.0, 0.0], SupportKind::Free),
            node(5, [0.0, 4.0, -3.0], SupportKind::Anchor),
        ],
        edges: vec![
            pipe_dn(1, 1, 2, None, 200),
            pipe_dn(2, 2, 3, None, 200),
            pipe_dn(3, 2, 4, Some(0.2286), 150),
            pipe_dn(4, 4, 5, None, 150),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn tee_options() -> StressOptions {
    StressOptions {
        certify_linear: true,
        enable_tee_fittings: true,
        branch_specs: vec![BranchSpec {
            node_id: 2,
            branch_type: BranchType::WeldingTee,
            geometry: Default::default(),
        }],
        ..StressOptions::default()
    }
}

/// Two risers from anchors at grade joined by a horizontal run on two frictionless rests
/// (one-way vertical supports, nonlinear contact). Hot, the risers grow and lift the run off
/// its rests, so the operating support state differs from the installed one and the installed
/// sustained state is solved and kept (§302.3.5(d)); cold, the run stays seated.
fn rest_model() -> PipingNetwork {
    let r = 0.3048;
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: "formal-bundle rests".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![condition("HOT", 250.0, 2_000_000.0), condition("COLD", -10.0, 1_000_000.0)],
        nodes: vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [0.0, 0.0, 6.0], SupportKind::Free),
            node(3, [4.0, 0.0, 6.0], SupportKind::Rest { friction: 0.0 }),
            node(4, [8.0, 0.0, 6.0], SupportKind::Rest { friction: 0.0 }),
            node(5, [12.0, 0.0, 6.0], SupportKind::Free),
            node(6, [12.0, 0.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            pipe(1, 1, 2, Some(r)),
            pipe(2, 2, 3, None),
            pipe(3, 3, 4, None),
            pipe(4, 4, 5, Some(r)),
            pipe(5, 5, 6, None),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn record(net: &PipingNetwork, name: &str) {
    record_with(net, name, &StressOptions { certify_linear: true, ..StressOptions::default() });
}

fn record_with(net: &PipingNetwork, name: &str, opts: &StressOptions) {
    let opts = opts.clone();
    formal_bundle::start();
    let res = solve_stress(net, &opts).expect("solve");
    let ranges = formal_bundle::take_ranges();
    let scales = formal_bundle::take_scales();
    let recovery = formal_bundle::take_recovery();
    let recs = formal_bundle::take();
    // One recovery record per (condition, case, load case), each with widened bounds.
    assert!(recovery.len() >= 2 * net.conditions.len());
    for r in &recovery {
        assert!(!r.w.is_empty() && r.w.len() == r.b0.len(), "{} {}", r.condition_id, r.load);
    }
    let ub = res.certificate.max_ratio_upper_bound.expect("a certified ratio bound");
    assert!(!recs.is_empty());
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);
    for r in &recs {
        assert!(r.ratio_ub.is_finite() && r.ratio_ub <= ub, "{r:?}");
    }
    // Every condition and member end is recorded once per case.
    let conditions: std::collections::BTreeSet<_> = recs.iter().map(|r| r.condition_id.clone()).collect();
    assert_eq!(conditions, net.conditions.iter().map(|c| c.id.clone()).collect());
    let members: std::collections::BTreeSet<_> = recovery[0].input.elements.values().map(|e| e.id).collect();
    let mut expected = std::collections::BTreeSet::new();
    let mut cases = std::collections::BTreeMap::new();
    for c in &conditions {
        let count = recovery.iter().filter(|r| r.condition_id == *c && r.load == "ope").count();
        assert!(count > 0);
        cases.insert(c.clone(), count);
        for k in 0..count {
            for &m in &members {
                for start in [true, false] {
                    expected.insert((c.clone(), k, m, start));
                }
            }
        }
    }
    assert_eq!(expected.len(), recs.len());
    for e in &recs {
        assert!(expected.remove(&(e.condition_id.clone(), e.case, e.element, e.start)));
    }
    let required_scales: std::collections::BTreeSet<_> = scales.iter().map(|s| s.edge.clone()).collect();
    assert_eq!(required_scales.len(), scales.len());
    if let Ok(dir) = std::env::var("FORMAL_BUNDLE_OUT") {
        let out = serde_json::json!({
            "model": name,
            "max_ratio": res.max_ratio,
            "max_ratio_upper_bound": ub,
            "inventory": { "members": members, "cases": cases, "scaled_edges": required_scales },
            "records": recs,
            "recovery": recovery,
            "ranges": ranges,
            "scales": scales,
        });
        let path = std::path::Path::new(&dir).join(format!("{name}.json"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap()).unwrap();
    }
}

#[test]
fn records_skewed_two_condition_line() {
    record(&skewed_model(), "skewed_two_conditions");
}

#[test]
fn records_skewed_single_condition_line() {
    let mut net = skewed_model();
    net.conditions.truncate(1);
    record(&net, "skewed_single_condition");
}

#[test]
fn records_expansion_loop() {
    record(&loop_model(), "expansion_loop");
}

#[test]
fn records_tee_with_rigid_length() {
    record_with(&tee_model(), "tee_two_conditions", &tee_options());
}

#[test]
fn records_rests_with_installed_state() {
    let opts = StressOptions { certify_linear: true, use_nonlinear_contact: true, ..StressOptions::default() };
    record_with(&rest_model(), "rests_two_conditions", &opts);
}

#[test]
fn recording_is_off_by_default_and_changes_nothing() {
    let net = skewed_model();
    let opts = StressOptions { certify_linear: true, ..StressOptions::default() };
    let plain = solve_stress(&net, &opts).unwrap();
    assert!(formal_bundle::take().is_empty());
    formal_bundle::start();
    let recorded = solve_stress(&net, &opts).unwrap();
    assert!(!formal_bundle::take_recovery().is_empty());
    assert!(!formal_bundle::take().is_empty());
    assert!(!formal_bundle::is_recording());
    solve_stress(&net, &opts).unwrap();
    assert!(formal_bundle::take_ranges().is_empty());
    assert!(formal_bundle::take_scales().is_empty());
    assert!(formal_bundle::take_recovery().is_empty());
    assert_eq!(
        plain.certificate.max_ratio_upper_bound.map(f64::to_bits),
        recorded.certificate.max_ratio_upper_bound.map(f64::to_bits)
    );
    assert_eq!(plain.max_ratio.to_bits(), recorded.max_ratio.to_bits());
}

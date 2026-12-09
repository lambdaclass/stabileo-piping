//! ASME B31.3-2022 §302.3.5(d), definition of S_L: "in systems where supports may be active in
//! some conditions and inactive in others, the maximum value of sustained stress, considering
//! all support conditions, shall be used". §320.1 points to Appendix S, Example 2 for the
//! support scenarios: Table S302.6.2 lists the installed (ambient) support scenario
//! (Sustained Condition 2) and the operating one (Sustained Condition 3).

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{solve_stress, StressOptions};

const REST_NODE: usize = 10;
/// The contact solve holds a seated rest with a penalty spring, the linear reference with a
/// rigid restraint: their sustained stresses differ by about 0.25%.
const TOL: f64 = 0.01;

fn node(id: usize, p: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: p,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

/// DN150 Sch 40 line: anchor at the origin, 12 m horizontal along X in 1 m pieces, then a
/// 4 m riser down to a second anchor. A rest at x = 9 m. Hot, the riser grows upward from its
/// anchor and lifts the horizontal run off the rest.
fn riser_line(rest: SupportKind) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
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
        material: "a106".into(),
    };
    let mut nodes = Vec::new();
    for i in 0..=12 {
        let support = match i {
            0 => SupportKind::Anchor,
            9 => rest.clone(),
            _ => SupportKind::Free,
        };
        nodes.push(node(i + 1, [i as f64, 0.0, 0.0], support));
    }
    nodes.push(node(14, [12.0, 0.0, -2.0], SupportKind::Free));
    nodes.push(node(15, [12.0, 0.0, -4.0], SupportKind::Anchor));
    let edges = (1..=14).map(|i| pipe(i, i, i + 1)).collect();
    PipingNetwork {
        version: 1,
        name: "riser lifting a rest".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: 250.0,
            pressure_pa: 1_000_000.0,
            cycles: 7_000,
        }],
        nodes,
        edges,
        obstacles: vec![],
    }
}

fn contact() -> StressOptions {
    StressOptions { use_nonlinear_contact: true, ..StressOptions::default() }
}

/// The installed support state, all supports bilateral. Valid as a reference here because the
/// rest bears down under the sustained loads alone (checked below).
fn installed_reference() -> piping_stress::StressResult {
    let linear = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
    solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &linear).unwrap()
}

fn rest_reaction(res: &piping_stress::StressResult) -> &piping_stress::SupportReactionResult {
    res.reactions.iter().find(|r| r.node_id == REST_NODE).unwrap()
}

/// The rest lifts off in operation. Holding that state into the sustained case gives the
/// higher S_L near the anchors, while over the rest itself the installed state, with the rest
/// seated, gives the higher S_L (22.2 against 16.8 MPa on edge 10). The reported S_L must be
/// the larger of the two on every edge.
#[test]
fn sustained_stress_is_the_maximum_over_installed_and_operating_support_states() {
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    assert!(res.converged, "{:?}", res.warnings);
    let installed = installed_reference();
    assert!(rest_reaction(&installed).sus_force_kn[2] > 1.0, "the rest bears when installed");
    assert_eq!(rest_reaction(&res).ope_force_kn[2], 0.0, "the rest lifts off in operation");

    for (e, i) in res.edges.iter().zip(&installed.edges) {
        assert_eq!(e.edge_id, i.edge_id);
        assert!(
            e.sl_mpa >= i.sl_mpa * (1.0 - TOL),
            "edge {}: S_L {:.3} MPa below the installed-state {:.3} MPa",
            e.edge_id,
            e.sl_mpa,
            i.sl_mpa
        );
        assert!((e.sl_ratio - e.sl_mpa / e.sh_mpa).abs() < 1e-12);
    }
    // Over the rest the installed state governs, at the anchor the held operating state.
    let edge = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap();
    let inst = |id: usize| installed.edges.iter().find(|e| e.edge_id == id).unwrap();
    assert!((edge(10).sl_mpa - inst(10).sl_mpa).abs() < TOL * inst(10).sl_mpa);
    assert!(edge(1).sl_mpa > 1.5 * inst(1).sl_mpa, "held state at the anchor");
    // A certified ratio bound, when given, covers the enveloped ratio.
    let ub = res.certificate.max_ratio_upper_bound.expect("certified contact solves");
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);
}

/// The governing support state is named per edge, and the sustained reactions of the
/// installed state are reported next to those of the held operating state.
#[test]
fn governing_support_state_and_installed_reactions_are_reported() {
    use piping_stress::SustainedSupportState::{Installed, Operating};
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    let state = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap().sl_support_state;
    assert_eq!(state(10), Some(Installed));
    assert_eq!(state(1), Some(Operating));

    let installed = installed_reference();
    let r = rest_reaction(&res);
    assert_eq!(r.sus_force_kn[2], 0.0, "held operating state: the rest is inactive");
    let fz = r.sus_installed_force_kn.expect("installed reactions")[2];
    let fz_ref = rest_reaction(&installed).sus_force_kn[2];
    assert!((fz - fz_ref).abs() < TOL * fz_ref, "{fz} vs {fz_ref}");
    // The installed reactions carry the whole weight, as the held ones do.
    let held_sum: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    let inst_sum: f64 = res.reactions.iter().map(|r| r.sus_installed_force_kn.unwrap()[2]).sum();
    assert!((held_sum - inst_sum).abs() < 1e-6 * held_sum, "{held_sum} vs {inst_sum}");
    assert!(res.warnings.iter().any(|w| w.contains("§302.3.5(d)")), "{:?}", res.warnings);
}

/// Without a support changing state (here the line stays at its installation temperature)
/// nothing changes: no second sustained state, no new fields.
#[test]
fn without_a_state_change_there_is_one_sustained_state() {
    let mut net = riser_line(SupportKind::Rest { friction: 0.0 });
    net.conditions[0].temperature_c = net.install_temperature_c;
    let res = solve_stress(&net, &contact()).unwrap();
    assert!(res.edges.iter().all(|e| e.sl_support_state.is_none()));
    assert!(res.reactions.iter().all(|r| r.sus_installed_force_kn.is_none()));
    assert!(!res.warnings.iter().any(|w| w.contains("§302.3.5(d)")));
    let installed = installed_reference();
    for (e, i) in res.edges.iter().zip(&installed.edges) {
        assert!((e.sl_mpa - i.sl_mpa).abs() < TOL * i.sl_mpa, "edge {}", e.edge_id);
    }
}

/// The envelope over several operating conditions and the friction envelope keep the
/// installed-state S_L.
#[test]
fn condition_and_friction_envelopes_keep_the_installed_state() {
    use piping_stress::SustainedSupportState::Installed;
    let installed = installed_reference();
    let inst10 = installed.edges.iter().find(|e| e.edge_id == 10).unwrap().sl_mpa;
    let edge10 = |res: &piping_stress::StressResult| {
        res.edges.iter().find(|e| e.edge_id == 10).unwrap().clone()
    };

    let mut two = riser_line(SupportKind::Rest { friction: 0.0 });
    let mut warm = two.conditions[0].clone();
    warm.id = "WARM".into();
    warm.name = "WARM".into();
    warm.temperature_c = 150.0;
    two.conditions.push(warm);
    let res = solve_stress(&two, &contact()).unwrap();
    assert_eq!(res.condition_reactions.len(), 2);
    let e = edge10(&res);
    assert!(e.sl_mpa >= inst10 * (1.0 - TOL), "{} < {inst10}", e.sl_mpa);
    assert_eq!(e.sl_support_state, Some(Installed));

    let opts = StressOptions { friction_envelope: true, ..contact() };
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.3 }), &opts).unwrap();
    assert!(res.friction_enveloped);
    let e = edge10(&res);
    assert!(e.sl_mpa >= inst10 * (1.0 - TOL), "{} < {inst10}", e.sl_mpa);
    assert_eq!(e.sl_support_state, Some(Installed));
    assert!(rest_reaction(&res).sus_installed_force_kn.is_some());
}

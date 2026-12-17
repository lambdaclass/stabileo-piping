//! The historical route is a separate benchmark. The two deliberately ignored
//! mismatches of the design solver in caesar_tutorial_a.rs remain intact.
use piping_ir::{BranchType, PipingNetwork};
use piping_stress::{solve_stress, tee_comparison::compare, StressOptions, SustainedSupportState};

const PSI: f64 = 6.894_757_293_168e-3;

fn example() -> PipingNetwork {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/tee-comparison.json")).unwrap();
    serde_json::from_value(request["network"].clone()).unwrap()
}

#[test]
fn tutorial_a_ten_factors_and_expansion_with_original_tolerances() {
    let net = example();
    let review = compare(&net, "T1P1").unwrap();
    assert_eq!(review.legs.len(), 6);
    for (node, edge) in [(10, 1), (10, 2), (25, 4), (25, 5), (25, 18)] {
        let leg = review
            .legs
            .iter()
            .find(|l| (l.node_id, l.edge_id) == (node, edge))
            .unwrap();
        assert!((leg.appendix_d.in_plane - 1.996).abs() <= 0.0005);
        assert!((leg.appendix_d.out_plane - 2.328).abs() <= 0.0005);
    }
    let first = &review.legs[0];
    assert_eq!((first.node_id, first.edge_id), (10, 1));
    let psi = first.historical_run.as_ref().unwrap().se_mpa / PSI;
    assert!((psi / 16004.9 - 1.).abs() <= 0.03, "{psi}");
    assert!((psi - 16206.93).abs() < 0.1);
    let flexible = first.flexible_run.as_ref().unwrap().se_mpa / PSI;
    assert!((flexible - 16250.21).abs() < 0.1, "{flexible}");
    assert_eq!(
        first.edge_support_state,
        Some(SustainedSupportState::Operating)
    );
    assert!((first.edge_se_mpa / PSI - 11514.88).abs() < 0.1);
    let standard = solve_stress(&net, &StressOptions::default()).unwrap();
    for leg in &review.legs {
        let edge = standard
            .edges
            .iter()
            .find(|e| e.edge_id == leg.edge_id)
            .unwrap();
        assert_eq!(leg.edge_se_mpa, edge.se_mpa);
        // E13 also has a flanged elbow, so the edge envelope is not the tee SIF.
        let branch = matches!(leg.edge_id, 13 | 18);
        assert_eq!(leg.historical_run.is_none(), branch);
        assert_eq!(leg.flexible_run.is_none(), branch);
        let (ii, io) = if branch {
            (1.567105, 1.984892)
        } else {
            (2.125305, 1.)
        };
        assert!((leg.b31j.in_plane - ii).abs() < 1e-6, "E{}", leg.edge_id);
        assert!((leg.b31j.out_plane - io).abs() < 1e-6);
    }
}

#[test]
fn requires_one_condition_and_explicit_welding_tees() {
    let mut net = example();
    assert!(compare(&net, "missing").is_err());
    net.stress_data.branches.remove(&10);
    assert!(compare(&net, "T1P1").unwrap_err().contains("declaration"));
    net.stress_data
        .branches
        .insert(10, BranchType::FabricatedTee);
    assert!(compare(&net, "T1P1").unwrap_err().contains("N10"));
}

#[test]
fn historical_range_follows_the_tee_plane_and_member_end() {
    let mut net = example();
    let baseline = compare(&net, "T1P1").unwrap();
    // Turn the whole plant, including the prescribed nozzle motion. E1
    // changes from ending at the tee to starting there.
    let (s, c) = 0.545_f64.sin_cos();
    let rotate = |[x, y, z]: [f64; 3]| [c * x - s * y, s * x + c * y, z];
    for node in &mut net.nodes {
        node.position = rotate(node.position);
        node.imposed_displacement_m = node.imposed_displacement_m.map(rotate);
    }
    let edge = net.edges.iter_mut().find(|e| e.id == 1).unwrap();
    std::mem::swap(&mut edge.from, &mut edge.to);
    let turned = compare(&net, "T1P1").unwrap();
    assert_ne!(turned.network_fingerprint, baseline.network_fingerprint);
    assert_eq!(turned.legs.len(), baseline.legs.len());
    for (a, b) in baseline.legs.iter().zip(&turned.legs) {
        assert_eq!((a.node_id, a.edge_id), (b.node_id, b.edge_id));
        if let Some(r) = &a.historical_run {
            assert!((r.se_mpa - b.historical_run.as_ref().unwrap().se_mpa).abs() < 1e-6);
        }
    }
}

#[test]
fn nominal_run_wall_controls_all_legs_including_reduced_branches() {
    let mut net = example();
    let mut section = net.stress_data.sections[&16];
    section.od_m = 0.2191;
    section.wall_m = 0.010;
    section.bend_flanged_ends = 0;
    for edge in [1, 2, 4, 5] {
        net.stress_data.sections.insert(edge, section);
    }
    for leg in compare(&net, "T1P1").unwrap().legs {
        assert!((leg.h - 31.0 / 104.55).abs() < 1e-10);
        assert!((leg.appendix_d.out_plane - 2.02403214).abs() < 1e-8);
    }
}

#[test]
fn reports_contact_redistribution_across_tee_frames() {
    let mut net = example();
    let node = net.nodes.iter_mut().find(|n| n.id == 40).unwrap();
    node.imposed_displacement_m.as_mut().unwrap()[2] = 0.00116756;
    let review = compare(&net, "T1P1").unwrap();
    let c = review.contacts.iter().find(|c| c.node_id == 35).unwrap();
    assert!(c.flexible_sus_closed && c.rigid_sus_closed);
    assert!(c.flexible_ope_closed && !c.rigid_ope_closed);
    assert!(review
        .warnings
        .iter()
        .any(|w| w.contains("N35") && w.contains("redistribution")));
}

#[test]
fn selected_tee_condition_excludes_cross_condition_ranges() {
    let mut net = example();
    let mut cold = net.conditions[0].clone();
    cold.id = "T2".into();
    cold.temperature_c = -20.;
    net.conditions.push(cold);
    let review = compare(&net, "T1P1").unwrap();
    let envelope = solve_stress(&net, &StressOptions::default()).unwrap();
    let e1 = envelope.edges.iter().find(|e| e.edge_id == 1).unwrap();
    assert!((review.legs[0].edge_se_mpa / PSI - 11514.88).abs() < 0.1);
    assert!(e1.se_mpa > review.legs[0].edge_se_mpa);
}

#[test]
fn rigid_tee_leg_is_out_of_scope() {
    let mut net = example();
    let mut section = net.stress_data.sections[&16];
    section.od_m = 0.2191;
    section.wall_m = 0.00818;
    section.bend_flanged_ends = 0;
    section.rigid_mass_kg = Some(15.);
    net.stress_data.sections.insert(2, section);
    let error = compare(&net, "T1P1").unwrap_err();
    assert!(error.contains("rigid leg E2"), "{error}");
}

#[test]
fn slightly_skewed_run_keeps_the_full_bending_moment() {
    let mut net = example();
    let n15 = net.nodes.iter_mut().find(|n| n.id == 15).unwrap();
    // N10 to N15 is vertical, and the branch is along X. Tilt the
    // second run out of the XZ plane within the collinearity tolerance.
    n15.position[1] = 0.1778 * 0.9_f64.to_radians().tan();
    let review = compare(&net, "T1P1").unwrap();
    let leg = review.legs.iter().find(|l| l.edge_id == 2).unwrap();
    for range in [&leg.historical_run, &leg.flexible_run] {
        let r = range.as_ref().unwrap();
        let [_, my, mz] = r.delta_mxyz_knm;
        // With the run in YZ, the projected plane normal lies
        // along local Y for this near-vertical member.
        let expected = (leg.appendix_d.in_plane * my).hypot(leg.appendix_d.out_plane * mz)
            / r.nominal_z_m3
            / 1000.;
        assert!((r.bending_mpa - expected).abs() < 1e-9, "{r:?} {expected}");
    }
}

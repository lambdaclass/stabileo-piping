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

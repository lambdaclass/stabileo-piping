//! Change only the global plan orientation of the same loaded frame.
//! The aligned model checks the constrained directional assembly.
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::{
    solve_stress,
    tee_direction::{review, Options},
    StressOptions,
};

fn fixture() -> PipingNetwork {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/tee-comparison.json")).unwrap();
    let mut net: PipingNetwork = serde_json::from_value(request["network"].clone()).unwrap();
    // Replace the tutorial's one-sided bearing with a bilateral anchor.
    net.nodes.iter_mut().find(|n| n.id == 35).unwrap().support = SupportKind::Anchor;
    net
}

fn yaw([x, y, z]: [f64; 3], angle: f64) -> [f64; 3] {
    let (s, c) = angle.sin_cos();
    [c * x - s * y, s * x + c * y, z]
}

fn rotated(net: &PipingNetwork, turn: impl Fn([f64; 3]) -> [f64; 3]) -> PipingNetwork {
    let mut skew = net.clone();
    for n in &mut skew.nodes {
        n.position = turn(n.position);
        n.imposed_displacement_m = n.imposed_displacement_m.map(&turn);
    }
    skew
}

#[test]
fn two_connected_tees_follow_their_principal_axes() {
    let net = fixture();
    let aligned = solve_stress(
        &net,
        &StressOptions {
            certify_linear: false,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(aligned.detected_tees, 2);
    for angle in [0.35_f64, -1.04, 2.67] {
        let skew = rotated(&net, |v| yaw(v, angle));
        let production = solve_stress(&skew, &StressOptions::default()).unwrap();
        assert!(production.converged);
        assert_eq!(production.directional_tee_nodes, [10, 25]);
        assert!(!production
            .warnings
            .iter()
            .any(|w| w.contains("k_ib about every axis")));
        let study = review(&skew, None, &Options::default()).unwrap();
        assert_eq!(study.joints.len(), 2);
        assert_eq!(study.edges.len(), aligned.edges.len());
        assert_eq!(study.reactions.len(), aligned.reactions.len());
        assert!(study.sus_residual_knm <= 1e-6 && study.ope_residual_knm <= 1e-6);
        let mut changed = false;
        for row in &study.edges {
            let expected = aligned
                .edges
                .iter()
                .find(|e| e.edge_id == row.edge_id)
                .unwrap();
            let actual = production
                .edges
                .iter()
                .find(|e| e.edge_id == row.edge_id)
                .unwrap();
            assert_eq!(actual.se_ratio, row.directional.se_ratio);
            changed |= (row.base.se_mpa - row.directional.se_mpa).abs() > 1e-3;
            for (a, b) in [
                (row.directional.se_mpa, expected.se_mpa),
                (row.directional.sl_mpa, expected.sl_mpa),
                (row.directional.sa_mpa, expected.sa_mpa),
            ] {
                assert!((a - b).abs() < 1e-4, "E{}: {a} vs {b}", row.edge_id);
            }
        }
        assert!(changed);
        for row in &study.reactions {
            let expected = aligned
                .reactions
                .iter()
                .find(|n| n.node_id == row.node_id)
                .unwrap();
            let r = &row.directional;
            assert_eq!(
                production
                    .reactions
                    .iter()
                    .find(|s| s.node_id == row.node_id)
                    .unwrap(),
                r
            );
            for (a, b) in [
                (r.sus_force_kn, expected.sus_force_kn),
                (r.sus_moment_knm, expected.sus_moment_knm),
                (r.ope_force_kn, expected.ope_force_kn),
                (r.ope_moment_knm, expected.ope_moment_knm),
            ] {
                for (x, y) in a.into_iter().zip(yaw(b, angle)) {
                    assert!((x - y).abs() < 1e-5, "N{}: {x} vs {y}", row.node_id);
                }
            }
        }
    }
}

#[test]
fn refuses_unsupported_model_or_ambiguous_condition() {
    let mut net = fixture();
    let check = |n: &PipingNetwork| review(n, None, &Options::default()).unwrap_err();
    assert!(check(&net).contains("inclined"));
    assert!(review(&net, Some("missing"), &Options::default()).is_err());
    assert!(review(
        &net,
        None,
        &Options {
            corrosion_allowance_m: f64::NAN
        }
    )
    .is_err());
    let mut other = net.conditions[0].clone();
    other.id = "SECOND".into();
    net.conditions.push(other);
    assert!(check(&net).contains("conditionId"));
    net.nodes.iter_mut().find(|n| n.id == 35).unwrap().support =
        serde_json::from_str(r#"{"kind":"rest","friction":0}"#).unwrap();
    assert!(check(&net).contains("linear supports"));
}

#[test]
fn contact_and_operating_ranges_use_the_same_tee_frame() {
    let mut net = fixture();
    net.nodes.iter_mut().find(|n| n.id == 35).unwrap().support =
        SupportKind::Rest { friction: 0.2 };
    let mut second = net.conditions[0].clone();
    second.id = "WARM".into();
    second.temperature_c = 120.;
    net.conditions.push(second);
    let opts = StressOptions {
        certify_linear: false,
        friction_envelope: true,
        ..Default::default()
    };
    let aligned = solve_stress(&net, &opts).unwrap();
    let angle = 0.47;
    let actual = solve_stress(&rotated(&net, |v| yaw(v, angle)), &opts).unwrap();
    assert!(aligned.directional_tee_nodes.is_empty());
    assert_eq!(actual.directional_tee_nodes, [10, 25]);
    assert!(actual.converged && actual.used_nonlinear_contact && actual.friction_enveloped);
    assert_eq!(actual.condition_reactions.len(), 2);
    for (a, b) in actual
        .condition_reactions
        .iter()
        .zip(&aligned.condition_reactions)
    {
        assert_eq!(a.condition_id, b.condition_id);
        assert_eq!(a.reactions.len(), b.reactions.len());
        for (ar, br) in a.reactions.iter().zip(&b.reactions) {
            assert_eq!(ar.node_id, br.node_id);
            for (force, expected) in [
                (ar.ope_force_kn, br.ope_force_kn),
                (ar.sus_force_kn, br.sus_force_kn),
            ] {
                // The friction envelope selects each component independently.
                // Only the vertical component is invariant under yaw.
                assert!(
                    (force[2] - expected[2]).abs() < 1e-5,
                    "N{}: {force:?} vs {expected:?}",
                    ar.node_id
                );
            }
        }
    }
    assert_eq!(actual.condition_ranges.len(), 1);
    for (a, b) in actual.condition_ranges[0]
        .edges
        .iter()
        .zip(&aligned.condition_ranges[0].edges)
    {
        assert_eq!(a.edge_id, b.edge_id);
        assert!(
            (a.se_mpa - b.se_mpa).abs() < 1e-4,
            "E{}: {} vs {}",
            a.edge_id,
            a.se_mpa,
            b.se_mpa
        );
    }
}

#[test]
fn no_principal_direction_needs_to_be_a_global_axis() {
    // Half turn about (1, 2, 2). Every principal direction of both tees
    // now has three nonzero components. Gravity stays vertical, so compare
    // the operating minus sustained motions in this linear frame.
    let turn = |[x, y, z]: [f64; 3]| {
        let p = 2. * (x + 2. * y + 2. * z) / 9.;
        [p - x, 2. * p - y, 2. * p - z]
    };
    let mut net = fixture();
    // A hanger would still act along global Z after tilting the frame.
    net.nodes.iter_mut().find(|n| n.id == 28).unwrap().support = SupportKind::Free;
    let opts = StressOptions::default();
    let aligned = solve_stress(&net, &opts).unwrap();
    let in_space = solve_stress(&rotated(&net, turn), &opts).unwrap();
    assert_eq!(in_space.directional_tee_nodes, [10, 25]);
    assert_eq!(aligned.displacements.len(), in_space.displacements.len());
    for (a, b) in aligned.displacements.iter().zip(&in_space.displacements) {
        assert_eq!((a.node_id, a.bend_point), (b.node_id, b.bend_point));
        for (v, w) in [
            (a.exp.translation_m, b.exp.translation_m),
            (a.exp.rotation_rad, b.exp.rotation_rad),
        ] {
            for (expected, actual) in turn(v).into_iter().zip(w) {
                assert!(
                    (actual - expected).abs() < 1e-8,
                    "N{}: {actual} vs {expected}",
                    a.node_id
                );
            }
        }
    }
}

use super::*;
use piping_ir::SupportKind;
use serde_json::json;

fn example() -> serde_json::Value {
    let demo: serde_json::Value =
        serde_json::from_str(include_str!("../../../../docs/examples/stop-reversal.json")).unwrap();
    demo["network"].clone()
}

fn swing(lift: f64) -> PipingNetwork {
    let mut net = example();
    net["nodes"][0]["support"]["k_rot_knm_rad"] = json!([0, 0, 2000]);
    net["nodes"][1]["support"] =
        json!({"kind":"flexible","k_trans_kn_m":[0,0,0],"k_rot_knm_rad":[0,0,0]});
    net["stressData"] = json!({
        "fixedDofs":{"1":[true,true,true,true,true,false],"2":[false,true,false,false,false,false]},
        "bilinearStops":{"1":[{"dof":5,"yieldLoad":1,"secondStiffness":1}]},
        "cases":{"OPE1":{"movements":{"2":[null,lift,null,null,null,null]}}}
    });
    serde_json::from_value(net).unwrap()
}

fn near(x: f64, y: f64, tol: f64) {
    assert!((x - y).abs() < tol, "{x} vs {y} (tolerance {tol})");
}

#[test]
fn signed_lift_checks_backbone_and_balance_in_deformed_geometry() {
    for lift in [-0.5_f64, 0.5, 1.2] {
        let net = swing(lift);
        for (increments, divisions) in [(4, 4), (16, 8)] {
            let review = review_large_rotation(&net, "OPE1", increments, divisions).unwrap();
            let s = &review.stops[0];
            let tip = review.nodes.iter().find(|n| n.node_id == Some(2)).unwrap();
            let reaction = &review.translations[0];
            assert_eq!(s.branch, lift.signum() as i8);
            assert_eq!(s.linear_branch, s.branch);
            near(s.travel, (lift / 2.).asin(), 0.002);
            near(
                s.reaction,
                -(lift.signum() * (1. - 1. / 2000.) + s.travel),
                1e-10,
            );
            near(tip.linear_m[1], lift, 1e-10);
            near(tip.translation_m[1], lift, 2e-9);
            near(reaction.residual_m, tip.translation_m[1] - lift, 1e-15);
            // Gravity contributes no moment about Z. The lift force acts
            // through the shortened horizontal lever, not the initial 2 m.
            let lever = 2. + tip.translation_m[0];
            near(lever, (4. - lift * lift).sqrt(), 1e-4);
            near(reaction.reaction_kn * lever, -s.reaction, 2e-6);
        }
    }
}

#[test]
fn signed_torque_and_initially_held_hinge() {
    for held in [false, true] {
        for torque in [-3_f64, 0.5, 3.] {
            let mut net = example();
            net["stressData"]["fixedDofs"]["1"][3] = json!(held);
            net["stressData"]["cases"]["OPE1"]["loads"]["2"][3] = json!(torque);
            let review =
                review_large_rotation(&serde_json::from_value(net).unwrap(), "OPE1", 8, 4).unwrap();
            let s = &review.stops[0];
            let yield_rotation = if held { 0. } else { 1. / 2000. };
            let twist = torque.abs().min(1.) * yield_rotation + (torque.abs() - 1.).max(0.) / 100.;
            near(s.reaction, -torque, 1e-6);
            near(s.travel, torque.signum() * twist, 1e-8);
        }
    }
}

#[test]
fn prescribed_anchor_motion_is_a_rigid_shift_of_the_gravity_solution() {
    let mut net: PipingNetwork = serde_json::from_value(example()).unwrap();
    net.nodes[0].support = SupportKind::Anchor;
    net.stress_data = Default::default();
    let before = review_large_rotation(&net, "OPE1", 8, 4).unwrap();
    let shift = [0.21, -0.15, 0.32];
    net.nodes[0].imposed_displacement_m = Some(shift);
    let after = review_large_rotation(&net, "OPE1", 8, 4).unwrap();
    assert_eq!(after.translations.len(), 3);
    for n in after.nodes.iter() {
        let prior = before
            .nodes
            .iter()
            .find(|p| p.position_m == n.position_m)
            .unwrap();
        for i in 0..3 {
            near(n.translation_m[i], prior.translation_m[i] + shift[i], 1e-9);
            near(n.rotation_rad[i], prior.rotation_rad[i], 1e-9);
        }
    }
}

#[test]
fn refuses_imposed_rotation_stop_motion_and_unconstrained_second_axis() {
    let reject = |net: &PipingNetwork, reason: &str| {
        let err = review_large_rotation(net, "OPE1", 4, 4).unwrap_err();
        assert!(err.contains(reason), "{err}");
    };
    let mut net = swing(0.5);
    net.stress_data.fixed_dofs.get_mut(&1).unwrap()[3] = false;
    reject(&net, "both other rotations fixed");
    let mut net = swing(0.5);
    net.stress_data
        .cases
        .get_mut("OPE1")
        .unwrap()
        .movements
        .insert(1, [None, None, None, None, None, Some(0.)]);
    reject(&net, "bilinear stop axis");
    let mut net = swing(0.5);
    net.stress_data
        .cases
        .get_mut("OPE1")
        .unwrap()
        .movements
        .insert(1, [None, None, None, Some(0.1), None, None]);
    reject(&net, "prescribed movements in rotation");
}

#[test]
fn shortening_can_release_a_translational_stop_only_in_the_rotated_geometry() {
    let mut net = swing(0.5);
    net.nodes[1].support = SupportKind::Flexible {
        k_trans_kn_m: [10., 0., 0.],
        k_rot_knm_rad: [0.; 3],
    };
    net.stress_data.bilinear_stops.insert(
        2,
        vec![piping_ir::BilinearStop {
            dof: 0,
            yield_load: Some(0.1),
            second_stiffness: 1.,
        }],
    );
    let review = review_large_rotation(&net, "OPE1", 8, 4).unwrap();
    let hinge = &review.stops[0];
    let axial = &review.stops[1];
    assert_eq!(axial.linear_branch, 0);
    assert_eq!(axial.branch, -1);
    near(axial.reaction, 0.09 - axial.travel, 1e-10);
    let lift = &review.translations[0];
    near(
        hinge.reaction + lift.reaction_kn * (2. + axial.travel) - 0.5 * axial.reaction,
        0.,
        2e-6,
    );
}

#[test]
fn released_hinge_approaches_rigid_link_limit_as_bending_load_vanishes() {
    let mut net = swing(1.2);
    let stop = &mut net.stress_data.bilinear_stops.get_mut(&1).unwrap()[0];
    stop.yield_load = Some(1e-3);
    stop.second_stiffness = 0.;
    let review = review_large_rotation(&net, "OPE1", 16, 8).unwrap();
    near(review.stops[0].travel, 0.6_f64.asin(), 3e-6);
    near(review.stops[0].reaction, -1e-3, 1e-12);
    near(review.translations[0].reaction_kn, 1e-3 / 1.6, 2e-7);
}

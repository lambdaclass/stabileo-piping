//! Compare the partitioned 3D solve to one independently assembled vertical frame.
//! No calls to the piping compiler or the engine's beam matrices in the reference.
use dedaliano_engine::linalg::lu_solve;
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::rack_coupling::{review, RackStudy};

fn fixture() -> (PipingNetwork, RackStudy) {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-coupling.json")).unwrap();
    (
        serde_json::from_value(req["network"].clone()).unwrap(),
        serde_json::from_value(req["study"].clone()).unwrap(),
    )
}

fn near(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() < tol, "{a} vs {b}");
}

// DOFs 0..8 are four rack nodes (Z, dw/dx). Pipe shares the anchor DOFs at
// x=2 and the vertical DOF at each seated rest. Pipe slopes 8,9 are free.
// When the tip lifts it gets a new vertical DOF 10.
fn monolithic(lifted: bool) -> Vec<f64> {
    let n = if lifted { 11 } else { 10 };
    let mut k = vec![0.; n * n];
    let mut f = vec![0.; n];
    let tip = if lifted { 10 } else { 6 };
    f[0] = -2.;
    if lifted {
        f[tip] = 0.9;
    }
    let mut beam = |d: [usize; 4], l: f64, ei: f64, w: f64| {
        let matrix = [
            [12., 6. * l, -12., 6. * l],
            [6. * l, 4. * l * l, -6. * l, 2. * l * l],
            [-12., -6. * l, 12., -6. * l],
            [6. * l, 2. * l * l, -6. * l, 4. * l * l],
        ];
        for (i, &a) in d.iter().enumerate().filter(|(_, a)| **a < n) {
            f[a] -= w * l * [0.5, l / 12., 0.5, -l / 12.][i];
            for (j, &b) in d.iter().enumerate().filter(|(_, b)| **b < n) {
                k[a * n + b] += ei / l.powi(3) * matrix[i][j];
            }
        }
    };
    let rack = 200e6 * 0.001;
    beam([n, n, 0, 1], 1., rack, 0.);
    beam([0, 1, 2, 3], 1., rack, 0.);
    beam([2, 3, 4, 5], 3., rack, 0.);
    beam([4, 5, 6, 7], 3., rack, 0.);
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let ei = 200e6 * std::f64::consts::PI * (od.powi(4) - id.powi(4)) / 64.;
    let w = 9.80665 / 1000. * std::f64::consts::PI / 4.
        * (7850. * (od * od - id * id) + 998.2 * id * id);
    beam([2, 3, 4, 8], 3., ei, w);
    beam([4, 8, tip, 9], 3., ei, w);
    lu_solve(&mut k, &mut f, n).unwrap()
}

#[test]
fn matches_monolithic_pipe_and_rack_with_independent_contact_sets() {
    let (net, study) = fixture();
    let r = review(&net, "HOT", &study).unwrap();
    assert_eq!(r.stiffness.len(), 324);
    assert!(!r
        .warnings
        .iter()
        .any(|s| s.contains("LIN-SMALL-DISPLACEMENT")));
    for case in &r.cases {
        let lifted = case.label == "OPE";
        let u = monolithic(lifted);
        for (i, c) in case.connections.iter().enumerate() {
            near(c.rack_motion[2], u[2 + 2 * i], 1e-10);
            near(c.rack_motion[4], -u[3 + 2 * i], 1e-10);
            near(
                c.pipe_motion[2],
                u[if lifted && i == 2 { 10 } else { 2 + 2 * i }],
                1e-10,
            );
            near(c.pipe_motion[4], -u[[3, 8, 9][i]], 1e-10);
            near(c.on_pipe[2], -c.on_rack[2], 1e-9);
        }
        let tip = &case.connections[2];
        if lifted {
            assert_eq!(tip.state, "lifted");
            assert_eq!(tip.on_pipe, [0.; 6]);
            near(tip.clearance_m, 0.00240773027, 1e-10);
        } else {
            assert_eq!(tip.state, "seated");
            assert!(tip.on_pipe[2] > 0.);
            near(tip.clearance_m, 0., 1e-10);
        }
        assert!(case.max_force_residual_kn < 1e-8 && case.max_moment_residual_knm < 1e-8);
    }
}

#[test]
fn rotated_reordered_rack_preserves_motion_and_virtual_work_at_an_offset() {
    let (net, mut study) = fixture();
    let base = review(&net, "HOT", &study).unwrap();
    study.placement.translation_m = [0., 2., 0.];
    study.placement.rotation_z_deg = 90.;
    for n in study.frame.nodes.values_mut() {
        n.y = n.x;
        n.x = 0.;
    }
    study.attachments.reverse();
    let rotated = review(&net, "HOT", &study).unwrap();
    assert_ne!(base.study_fingerprint, rotated.study_fingerprint);
    for (a, b) in base.cases.iter().zip(rotated.cases) {
        for (x, y) in a.connections.iter().zip(b.connections.iter().rev()) {
            for j in 0..6 {
                near(x.pipe_motion[j], y.pipe_motion[j], 1e-10);
                near(x.on_pipe[j], y.on_pipe[j], 1e-8);
            }
        }
    }
    study.placement.translation_m[0] = 0.25;
    for a in &mut study.attachments {
        a.offset_m = [0.25, 0., 0.];
    }
    for case in review(&net, "HOT", &study).unwrap().cases {
        for c in case.connections {
            near(
                c.seat_motion[2],
                c.rack_motion[2] - 0.25 * c.rack_motion[4],
                1e-10,
            );
            near(c.on_rack[4], -c.on_pipe[3] - 0.25 * c.on_rack[2], 1e-9);
            let work: f64 = (0..6)
                .map(|j| c.rack_motion[j] * c.on_rack[j] + c.pipe_motion[j] * c.on_pipe[j])
                .sum();
            near(work, 0., 1e-10);
        }
    }
}

#[test]
fn rejects_incomplete_or_unsupported_models() {
    let (net, study) = fixture();
    let invalid = |mutate: fn(&mut PipingNetwork, &mut RackStudy), message: &str| {
        let (mut n, mut s) = (net.clone(), study.clone());
        mutate(&mut n, &mut s);
        let error = review(&n, "HOT", &s).unwrap_err();
        assert!(error.contains(message), "{error}");
    };
    invalid(
        |_, s| {
            s.attachments.pop();
        },
        "Missing rack attachment",
    );
    invalid(|_, s| s.attachments[2].rack_node = 3, "Duplicate");
    invalid(|_, s| s.attachments[0].offset_m[1] = 0.001, "offset");
    invalid(
        |n, _| n.nodes[1].support = SupportKind::Rest { friction: 0.1 },
        "frictionless",
    );
    invalid(
        |n, _| n.nodes[0].imposed_displacement_m = Some([0., 0., 0.1]),
        "prescribed",
    );
    invalid(
        |_, s| s.frame.supports.get_mut("1").unwrap().dz = Some(0.01),
        "prescribed",
    );
    invalid(
        |_, s| s.frame.supports.get_mut("1").unwrap().node_id = 3,
        "six free",
    );
    invalid(|_, s| s.frame.supports.clear(), "");
}

#[test]
fn two_anchors_share_thermal_thrust_with_the_rack_and_approach_the_rigid_limit() {
    let (mut net, mut study) = fixture();
    net.nodes[1].support = SupportKind::Free;
    net.nodes[2].support = SupportKind::Anchor;
    net.stress_data = Default::default();
    study.attachments.remove(1);
    study.frame.loads.clear();
    study.enable_bourdon = false;
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let ea = 200e6 * std::f64::consts::PI * (od * od - id * id) / 4.;
    let strain = 60. * 1.2e-5;
    for scale in [1., 1e4] {
        study.frame.materials.get_mut("1").unwrap().e = 200000. * scale;
        let r = review(&net, "HOT", &study).unwrap();
        let axial = ea * strain / (1. + ea / (200e6 * 0.01 * scale));
        near(r.cases[0].connections[0].on_pipe[0], 0., 1e-7);
        let c = &r.cases[1].connections;
        near(c[0].on_pipe[0], axial, 1e-6);
        near(c[1].on_pipe[0], -axial, 1e-6);
        near(
            c[1].pipe_motion[0] - c[0].pipe_motion[0],
            axial * 6. / (200e6 * 0.01 * scale),
            1e-10,
        );
        if scale > 1. {
            near(axial / (ea * strain), 1., 1e-4);
        }
    }
}

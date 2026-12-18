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
    invalid(
        |_, s| {
            s.frame.loads.push(
                serde_json::from_value(serde_json::json!({
                    "type": "bimoment", "data": { "nodeId": 3, "bimoment": 2.0 }
                }))
                .unwrap(),
            );
        },
        "bimoments",
    );
    invalid(
        |_, s| {
            if let dedaliano_engine::types::SolverLoad3D::Nodal(load) = &mut s.frame.loads[0] {
                load.bw = Some(1.);
            }
        },
        "bimoments",
    );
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

#[test]
fn stiff_rack_preserves_static_tee_thermal_and_bourdon_reactions() {
    use piping_stress::{solve_stress, StressOptions};
    let (mut net, mut study) = fixture();
    net.stress_data = Default::default();
    net.nodes[1].support = SupportKind::Free;
    net.nodes[2].support = SupportKind::Anchor;
    let mut tip = net.nodes[2].clone();
    tip.id = 4;
    tip.name = Some("Branch anchor".into());
    tip.position = [3., 1., 0.];
    net.nodes.push(tip);
    let mut branch = net.edges[1].clone();
    branch.id = 3;
    branch.to = 4;
    branch.name = Some("Branch".into());
    net.edges.push(branch);
    study.attachments[1].pipe_node = 3;
    study.attachments[2].pipe_node = 4;
    let rack = &mut study.frame;
    rack.loads.clear();
    rack.nodes.get_mut("4").unwrap().x = 8.;
    rack.nodes.get_mut("5").unwrap().x = 5.;
    rack.elements.get_mut("4").unwrap().node_i = 3;
    rack.materials.get_mut("1").unwrap().e = 2e10;
    let section = rack.sections.get_mut("1").unwrap();
    section.a = 1.;
    section.iy = 1.;
    section.iz = 1.;
    section.j = 1.;
    for length in [1., 0.15] {
        net.nodes[3].position[1] = length;
        study.frame.nodes.get_mut("5").unwrap().y = length;
        for (temp, pressure, case) in [(121., 0., 1), (21., 8e6, 0)] {
            net.conditions[0].temperature_c = temp;
            net.conditions[0].pressure_pa = pressure;
            let fixed = solve_stress(
                &net,
                &StressOptions {
                    use_nonlinear_contact: false,
                    enable_bourdon: true,
                    ..Default::default()
                },
            )
            .unwrap();
            let tip = fixed.reactions.iter().find(|r| r.node_id == 4).unwrap();
            let fy = if case == 1 {
                tip.ope_force_kn[1]
            } else {
                tip.sus_force_kn[1]
            };
            assert!(fy.abs() > 0.01);
            let coupled = review(&net, "HOT", &study).unwrap();
            near(coupled.cases[case].connections[2].on_pipe[1], fy, 1e-5);
        }
    }
}

#[test]
fn static_rack_has_no_rotation_review_node_cutoff() {
    let (mut net, mut study) = fixture();
    net.stress_data = Default::default();
    net.nodes[1].support = SupportKind::Free;
    net.nodes[2].support = SupportKind::Anchor;
    study.attachments.remove(1);
    // 310 spans with one interior station each would exceed the 600-node rotation limit.
    let mut node = net.nodes[1].clone();
    let mut edge = net.edges[0].clone();
    net.nodes.remove(1);
    net.edges.clear();
    for i in 1..=310 {
        edge.id = i;
        edge.to = if i == 310 { 3 } else { i + 3 };
        if i < 310 {
            node.id = edge.to;
            node.position[0] = 6. * i as f64 / 310.;
            net.nodes.push(node.clone());
        }
        net.edges.push(edge.clone());
        edge.from = edge.to;
    }
    let r = review(&net, "HOT", &study).unwrap();
    assert_eq!(r.cases.len(), 2);
}

/// The reference solves both frames at once and enumerates every contact set.
/// The scale multiplies the rack section properties, keeping the loads fixed.
#[test]
fn braced_rack_matches_independent_3d_equilibrium_and_contact_switches() {
    compare_braced(
        include_str!("../../../docs/examples/rack-braced.json"),
        include_str!("data/rack/reference.json"),
        &[1., 4.],
    );
}

#[test]
fn mixed_braced_rack_matches_independent_enumeration_of_36_contact_sets() {
    compare_braced(
        include_str!("../../../docs/examples/rack-restraints.json"),
        include_str!("data/rack/restraints.json"),
        &[1.],
    );
}

fn compare_braced(input: &str, reference: &str, scales: &[f64]) {
    #[derive(serde::Deserialize)]
    struct Reference {
        scale: f64,
        label: String,
        ports: [Port; 4],
    }
    #[derive(serde::Deserialize)]
    struct Port {
        state: String,
        pipe: [f64; 6],
        rack: [f64; 6],
        seat: [f64; 6],
        on_pipe: [f64; 6],
        on_rack: [f64; 6],
    }
    let request: serde_json::Value = serde_json::from_str(input).unwrap();
    let net: PipingNetwork = serde_json::from_value(request["network"].clone()).unwrap();
    let references: Vec<Reference> = serde_json::from_str(reference).unwrap();
    assert_eq!(references.len(), 2 * scales.len());

    for &scale in scales {
        let mut study: RackStudy = serde_json::from_value(request["study"].clone()).unwrap();
        let section = study.frame.sections.get_mut("1").unwrap();
        section.a *= scale;
        section.iy *= scale;
        section.iz *= scale;
        section.j *= scale;
        let result = review(&net, request["conditionId"].as_str().unwrap(), &study).unwrap();
        assert_eq!(result.cases.len(), 2);
        for label in ["SUS", "OPE"] {
            let case = result.cases.iter().find(|c| c.label == label).unwrap();
            let reference = references
                .iter()
                .find(|r| r.scale == scale && r.label == label)
                .unwrap();
            assert_eq!(case.connections.len(), 4);
            // The JSON deliberately lists the attachments out of node order.
            for (i, r) in reference.ports.iter().enumerate() {
                let node = i + 1;
                let c = case
                    .connections
                    .iter()
                    .find(|c| c.pipe_node == node)
                    .unwrap();
                let context = format!("rack ×{scale} {label} N{node}");
                assert_eq!(c.rack_node, node + 3, "{context}");
                assert_eq!(c.state, r.state, "{context}");
                let gap = if matches!(c.state, "lifted" | "seated") {
                    r.pipe[2] - r.seat[2]
                } else {
                    0.
                };
                if c.state == "lifted" && !c.restraints.is_empty() {
                    assert_eq!(c.restraints[0].state, "negative");
                    near(gap, 0.007303122, 1e-9);
                    assert!(result.warnings.iter().any(|w| w.contains("guide height")));
                }
                assert!((c.clearance_m - gap).abs() < 1e-10, "{context}: clearance");
                for (field, actual, expected, tol) in [
                    ("pipe motion", c.pipe_motion, r.pipe, 1e-10),
                    ("rack motion", c.rack_motion, r.rack, 1e-10),
                    ("seat motion", c.seat_motion, r.seat, 1e-10),
                    ("action on pipe", c.on_pipe, r.on_pipe, 1e-8),
                    ("action on rack", c.on_rack, r.on_rack, 1e-8),
                ] {
                    for (axis, (a, e)) in actual.iter().zip(expected).enumerate() {
                        assert!((a - e).abs() < tol, "{context} {field}[{axis}]: {a} vs {e}");
                    }
                }
            }
        }
    }
}

// At the anchor the pipe and rack share displacement and slope. Downstream
// the two six-metre cantilevers deform relative to this common rigid motion.
// A tip force pair therefore sees the sum of the two flexibilities.
fn cantilevers(support: SupportKind) -> (PipingNetwork, RackStudy, f64, f64, f64) {
    let (mut n, mut s) = fixture();
    n.nodes[1].support = SupportKind::Free;
    n.nodes[2].support = support;
    n.stress_data = Default::default();
    s.attachments.remove(1);
    s.enable_bourdon = false;
    let od = 0.1683_f64;
    let id = od - 2. * 0.00711;
    let pipe_ei = 200e6 * std::f64::consts::PI * (od.powi(4) - id.powi(4)) / 64.;
    let pipe_ea = 200e6 * std::f64::consts::PI * (od.powi(2) - id.powi(2)) / 4.;
    let weight = 9.80665 / 1000. * std::f64::consts::PI / 4.
        * (7850. * (od * od - id * id) + 998.2 * id * id);
    (n, s, pipe_ei, pipe_ea, weight)
}

#[test]
fn rack_guide_and_stop_match_two_cantilevers_in_rotated_plant_axes() {
    let (mut n, mut s, ei, ea, _) = cantilevers(SupportKind::Guide {
        clearance_m: 0.001,
        friction: 0.,
    });
    let (sin, cos) = 37_f64.to_radians().sin_cos();
    s.placement.rotation_z_deg = -37.;
    for p in &mut n.nodes {
        let x = p.position[0];
        p.position = [x * cos, x * sin, 0.];
    }
    n.stress_data.guide_stops.insert(3, 0.0015);
    // Reverse a lateral load while ramping up to +60 K. The lateral and
    // axial force pairs are independent in these principal axes.
    n.nodes[2].external_load_kn = Some([sin, -cos, 0., 0., 0., 0.]);
    n.stress_data
        .cases
        .entry("HOT".into())
        .or_default()
        .loads
        .insert(3, [-2. * sin, 2. * cos, 0., 0., 0., 0.]);
    let c = 72. / ei;
    let guide = (c - 0.001) / (c + 72. / 200000.);
    let axial = (6. * 60. * 1.2e-5 - 0.0015) / (6. / ea + 6. / 2e6);
    let r = review(&n, "HOT", &s).unwrap();
    for case in &r.cases {
        let tip = &case.connections[1];
        assert_eq!(tip.state, "seated");
        let a = &tip.restraints[0];
        let b = &tip.restraints[1];
        assert_eq!(a.kind, "guide");
        assert_eq!(b.kind, "lineStop");
        let hot = case.label == "OPE";
        let sign = if hot { 1. } else { -1. };
        near(a.axis[0], -sin, 1e-12);
        near(a.axis[1], cos, 1e-12);
        near(a.relative_m, sign * 0.001, 1e-11);
        near(a.force_kn, -sign * guide, 1e-8);
        assert_eq!(a.state, if hot { "positive" } else { "negative" });
        assert_eq!(b.state, if hot { "positive" } else { "free" });
        near(b.relative_m, if hot { 0.0015 } else { 0. }, 1e-11);
        near(b.force_kn, if hot { -axial } else { 0. }, 1e-7);
        near(tip.on_rack[0], -b.force_kn, 1e-8);
        near(tip.on_rack[1], -a.force_kn, 1e-8);
    }
}

#[test]
fn tip_line_stop_keeps_axial_action_when_vertical_bearing_lifts() {
    let (mut n, s, _, ea, _) = cantilevers(SupportKind::LineStop {
        clearance_m: 0.,
        friction: 0.,
    });
    n.stress_data
        .cases
        .entry("HOT".into())
        .or_default()
        .loads
        .insert(3, [0., 0., 5., 0., 0., 0.]);
    let r = review(&n, "HOT", &s).unwrap();
    let tip = &r.cases[1].connections[1];
    assert_eq!(tip.state, "lifted");
    assert!(tip.clearance_m > 0.001);
    near(tip.on_pipe[2], 0., 1e-9);
    assert_eq!(tip.restraints[0].state, "fixed");
    near(tip.on_pipe[0], -60. * 1.2e-5 / (1. / ea + 1. / 2e6), 1e-7);
    // A just-touching face with no load cannot identify the active side.
    n.nodes[2].support = SupportKind::LineStop {
        clearance_m: 6. * 60. * 1.2e-5,
        friction: 0.,
    };
    assert!(review(&n, "HOT", &s).unwrap_err().contains("indeterminate"));
}

#[test]
fn rack_spring_uses_relative_motion_and_cold_load_exactly_once() {
    let (mut n, s, ei, ea, w) = cantilevers(SupportKind::Spring {
        rate_kn_m: 125.,
        cold_load_kn: Some(0.45),
    });
    let sag = w * 6f64.powi(4) / (8. * ei);
    let c = 72. / ei + 72. / 200000.;
    n.stress_data
        .cases
        .entry("HOT".into())
        .or_default()
        .without_hanger_preset = true;
    let r = review(&n, "HOT", &s).unwrap();
    for case in &r.cases {
        let t = &case.connections[1];
        let preset = if case.label == "SUS" { 0.45 } else { 0. };
        let force = (preset + 125. * sag) / (1. + 125. * c);
        assert_eq!(t.state, "spring");
        assert_eq!(t.restraints[0].cold_load_kn, Some(preset));
        near(t.restraints[0].relative_m, -sag + force * c, 1e-11);
        near(t.on_pipe[2], force, 1e-8);
        near(t.on_rack[2], -force, 1e-8);
    }
    n.nodes[2].support = SupportKind::Flexible {
        k_trans_kn_m: [50000., 0., 125.],
        k_rot_knm_rad: [0.; 3],
    };
    let r = review(&n, "HOT", &s).unwrap();
    let t = &r.cases[1].connections[1];
    assert_eq!(t.restraints.len(), 2);
    near(
        t.on_pipe[0],
        -6. * 60. * 1.2e-5 / (6. / ea + 6. / 2e6 + 1. / 50000.),
        1e-7,
    );
    near(t.on_pipe[2], 125. * sag / (1. + 125. * c), 1e-8);
}

#[test]
fn riser_guides_hold_two_horizontal_axes_without_vertical_bearing() {
    let (mut n, mut s, ei, _, _) = cantilevers(SupportKind::Guide {
        clearance_m: 0.001,
        friction: 0.,
    });
    for node in &mut n.nodes {
        node.position.swap(0, 2);
    }
    s.placement.translation_m = [0., 0., 2.];
    for node in s.frame.nodes.values_mut() {
        std::mem::swap(&mut node.x, &mut node.z);
    }
    n.nodes[2].external_load_kn = Some([1., -2., 0., 0., 0., 0.]);
    let r = review(&n, "HOT", &s).unwrap();
    let t = &r.cases[1].connections[1];
    assert_eq!(t.state, "guided");
    assert_eq!(t.restraints.len(), 2);
    near(t.on_pipe[2], 0., 1e-9);
    let c = 72. / ei;
    for (axis, load) in [1_f64, -2.].into_iter().enumerate() {
        let force = (load.signum() * 0.001 - load * c) / (c + 72. / 200000.);
        near(t.on_pipe[axis], force, 1e-8);
    }
    n.nodes[2].support = SupportKind::LineStop {
        clearance_m: 0.001,
        friction: 0.,
    };
    let r = review(&n, "HOT", &s).unwrap();
    let t = &r.cases[1].connections[1];
    assert_eq!(t.restraints[0].axis, [0., 0., 1.]);
    assert_eq!(t.restraints[0].state, "positive");
    near(t.on_pipe[0], 0., 1e-9);
    near(t.on_pipe[1], 0., 1e-9);
}

#[test]
fn rack_rejects_unsupported_combinations_instead_of_dropping_actions() {
    let (mut n, mut s) = fixture();
    for support in [
        SupportKind::Guide {
            clearance_m: 0.001,
            friction: 0.1,
        },
        SupportKind::LineStop {
            clearance_m: -0.001,
            friction: 0.,
        },
        SupportKind::Spring {
            rate_kn_m: 0.,
            cold_load_kn: None,
        },
        SupportKind::Flexible {
            k_trans_kn_m: [10.; 3],
            k_rot_knm_rad: [1.; 3],
        },
    ] {
        n.nodes[2].support = support;
        assert!(review(&n, "HOT", &s).is_err());
    }
    n.nodes[2].support = SupportKind::Spring {
        rate_kn_m: 25.,
        cold_load_kn: None,
    };
    n.stress_data.guide_stops.insert(3, 0.002);
    assert!(review(&n, "HOT", &s).unwrap_err().contains("guide"));
    n.stress_data.guide_stops.clear();
    n.nodes[1].support = SupportKind::Rest { friction: 0.2 };
    s.friction_steps_per_leg = Some(4);
    let r = review(&n, "HOT", &s).unwrap();
    assert_eq!(r.cases.len(), 3);
    assert_eq!(r.cases[1].connections[2].state, "spring");
    assert_eq!(r.friction_history.unwrap().steps[4].rests.len(), 1);
}

#[test]
fn rough_guide_changes_faces_while_its_stop_and_bearing_share_the_load() {
    let (mut n, mut s, ei, ea, weight) = cantilevers(SupportKind::Guide {
        clearance_m: 0.001,
        friction: 0.2,
    });
    n.stress_data.guide_stops.insert(3, 0.0015);
    s.attachments[1].face_friction = Some(0.03);
    s.friction_steps_per_leg = Some(8);
    s.tangential_stiffness_kn_m = Some(500.);
    n.nodes[2].external_load_kn = Some([0., -2.5, 0., 0., 0., 0.]);
    n.stress_data
        .cases
        .entry("HOT".into())
        .or_default()
        .loads
        .insert(3, [0., 5., 0., 0., 0., 0.]);
    let review = review(&n, "HOT", &s).unwrap();
    let h = review.friction_history.unwrap();
    // Independent tip compliance. Rough surfaces split these reactions,
    // but all three relative displacements are known while seated on both faces.
    let c = 72. / ei + 72. / 200000.;
    let axial = (6. * 60. * 1.2e-5 - 0.0015) / (6. / ea + 6. / 2e6);
    let guide = (2.5 * 72. / ei - 0.001) / c;
    let vertical = weight * 6_f64.powi(4) / (8. * ei) / c;
    for (k, side) in [(0, "negative"), (8, "positive"), (16, "negative")] {
        let rows = &h.steps[k].contacts;
        assert_eq!(rows[1].face, side);
        let f = review.cases[k / 8].connections[1].on_pipe;
        near(f[1], if k == 8 { -guide } else { guide }, 1e-8);
        near(f[2], vertical, 1e-8);
        if k == 8 {
            near(f[0], -axial, 1e-7);
            assert_eq!(rows[2].face, "positive");
            for r in rows {
                let t = r.tangent_kn.iter().map(|v| v * v).sum::<f64>().sqrt();
                assert!(t <= r.limit_kn + 1e-8);
                near(
                    r.limit_kn,
                    r.normal_kn.abs() * if r.kind == "rest" { 0.2 } else { 0.03 },
                    1e-9,
                );
            }
        }
    }
}

#[test]
fn rough_riser_guide_uses_two_side_contacts_and_no_base() {
    let (mut n, mut s, ..) = cantilevers(SupportKind::Guide {
        clearance_m: 0.001,
        friction: 0.2,
    });
    for node in &mut n.nodes {
        node.position.swap(0, 2);
    }
    s.placement.translation_m = [0., 0., 2.];
    for node in s.frame.nodes.values_mut() {
        std::mem::swap(&mut node.x, &mut node.z);
    }
    n.nodes[2].external_load_kn = Some([1., -2., 0., 0., 0., 0.]);
    s.tangential_stiffness_kn_m = Some(1000.);
    s.friction_steps_per_leg = Some(8);
    s.friction_cycles = Some(4);
    let result = review(&n, "HOT", &s).unwrap();
    let h = result.friction_history.unwrap();
    assert_eq!(h.steps.len(), 65);
    assert!(h
        .steps
        .iter()
        .all(|step| step.rests.is_empty() && step.contacts.len() == 2));
    for c in &h.steps[8].contacts {
        assert_eq!(c.kind, "guide");
        assert_eq!(c.state, "slide");
        // Slip is predominantly vertical, with transverse elastic recovery
        // as the two faces share load. The disk caps the full shear vector.
        let [x, y, z] = c.tangent_kn;
        assert!(z < 0.);
        near(x.hypot(y).hypot(z), 0.2 * c.normal_kn.abs(), 1e-8);
        near(x * c.axis[0] + y * c.axis[1], 0., 1e-10);
    }
    s.attachments[1].face_friction = Some(0.3);
    assert!(review(&n, "HOT", &s)
        .unwrap_err()
        .contains("only one friction coefficient"));
}

#[test]
fn fixed_rough_guide_distinguishes_zero_load_from_small_resolvable_shear() {
    let (mut n, mut s, ..) = cantilevers(SupportKind::Guide {
        clearance_m: 0.,
        friction: 0.,
    });
    s.attachments[1].face_friction = Some(2.5);
    s.friction_steps_per_leg = Some(8);
    s.tangential_stiffness_kn_m = Some(500.);
    let history = review(&n, "HOT", &s).unwrap().friction_history.unwrap();
    let face = &history.steps[0].contacts[1];
    assert_eq!((face.face, face.state), ("fixed", "unloaded"));
    n.nodes[2].external_load_kn = Some([0., 8e-7, 0., 0., 0., 0.]);
    let history = review(&n, "HOT", &s).unwrap().friction_history.unwrap();
    let face = &history.steps[8].contacts[1];
    assert!(
        face.normal_kn.abs() < 1e-6 && face.limit_kn > 1e-6,
        "{face:?}"
    );
    assert_eq!(face.state, "slide");
    assert!((face.tangent_kn[0].abs() - face.limit_kn).abs() < 1e-10);
}

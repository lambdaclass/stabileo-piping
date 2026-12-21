//! Rack P-Delta feedback with frictionless guides, line stops and springs that
//! act on pipe travel relative to the moving rack seat. The references assemble
//! their own planar Euler–Bernoulli and consistent geometric stiffness, impose
//! the contact face with a Lagrange multiplier and select the contact state by
//! hand. They never call the piping compiler or the engine solvers.
use dedaliano_engine::linalg::lu_solve;
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::rack_coupling::{review, review_second_order, RackStudy};
use serde_json::{json, Value};

const E: f64 = 200e6;
const RACK_EI: f64 = E * 0.001;
const RACK_EA: f64 = E * 0.01;
const STRAIN: f64 = 60. * 1.2e-5;

fn near(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() <= tol, "{a} vs {b} (tol {tol})");
}

fn pipe_section() -> (f64, f64, f64) {
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let ei = E * std::f64::consts::PI * (od.powi(4) - id.powi(4)) / 64.;
    let ea = E * std::f64::consts::PI / 4. * (od * od - id * id);
    let w = 9.80665 / 1000. * std::f64::consts::PI / 4.
        * (7850. * (od * od - id * id) + 998.2 * id * id);
    (ea, ei, w)
}

/// Euler load of the 8 m rack cantilever under end compression.
fn critical() -> f64 {
    std::f64::consts::PI.powi(2) * RACK_EI / (4. * 64.)
}

/// Two cantilevers from tests/rack_coupling.rs: rack nodes 1..5 at x = 0, 1, 2,
/// 5, 8 (node 1 fixed), pipe anchored at rack node 3 and restrained at its tip
/// against rack node 5, six metres downstream. Rack compression `p` and a
/// lateral rack load `lateral` at node 5.
fn cantilevers(support: SupportKind, p: f64, lateral: f64) -> (PipingNetwork, RackStudy) {
    let req: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-coupling.json")).unwrap();
    let mut net: PipingNetwork = serde_json::from_value(req["network"].clone()).unwrap();
    let mut study: RackStudy = serde_json::from_value(req["study"].clone()).unwrap();
    net.nodes[1].support = SupportKind::Free;
    net.nodes[2].support = support;
    net.stress_data = Default::default();
    study.attachments.remove(1);
    study.enable_bourdon = false;
    let mut frame = serde_json::to_value(&study.frame).unwrap();
    frame["loads"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type": "nodal", "data":
        {"nodeId": 5, "fx": -p, "fy": lateral, "fz": 0, "mx": 0, "my": 0, "mz": 0}}));
    study.frame = serde_json::from_value(frame).unwrap();
    (net, study)
}

/// (t, dt/dx) beam with the consistent geometric stiffness of axial force `n`,
/// tension positive.
fn bending(l: f64, ei: f64, n: f64) -> [[f64; 4]; 4] {
    let k = [
        [12., 6. * l, -12., 6. * l],
        [6. * l, 4. * l * l, -6. * l, 2. * l * l],
        [-12., -6. * l, 12., -6. * l],
        [6. * l, 2. * l * l, -6. * l, 4. * l * l],
    ];
    let g = [
        [36., 3. * l, -36., 3. * l],
        [3. * l, 4. * l * l, -3. * l, -l * l],
        [-36., -3. * l, 36., -3. * l],
        [3. * l, -l * l, -3. * l, 4. * l * l],
    ];
    std::array::from_fn(|i| {
        std::array::from_fn(|j| ei / l.powi(3) * k[i][j] + n / (30. * l) * g[i][j])
    })
}

#[derive(Clone, Copy)]
enum Tip {
    Free,
    /// Prescribed pipe-minus-seat travel.
    Fixed(f64),
    Spring {
        rate: f64,
        preset: f64,
    },
}

const PIPE_TIP: usize = 10;
const RACK_TIP: usize = 6;

/// One bending plane of the two cantilevers. DOFs: rack nodes 2..5 (t, θ) at
/// 0..8, pipe mid node 8, 9, pipe tip 10, 11. The pipe anchor shares rack
/// node 3 (2, 3). `axial` is the force in the four rack spans, tension positive.
/// The pipe carries no geometric stiffness, as in the coupled review.
/// Returns the motion and the force on the pipe along +t at its tip.
fn planar(
    axial: [f64; 4],
    weight: f64,
    rack: &[(usize, f64)],
    tip_load: f64,
    tip: Tip,
) -> (Vec<f64>, f64) {
    let n = 12;
    let m = n + usize::from(matches!(tip, Tip::Fixed(_)));
    let mut k = vec![0.; m * m];
    let mut f = vec![0.; m];
    let mut beam = |d: [usize; 4], l: f64, ei: f64, axial: f64, w: f64| {
        let b = bending(l, ei, axial);
        for (i, &a) in d.iter().enumerate().filter(|(_, a)| **a < n) {
            f[a] -= w * l * [0.5, l / 12., 0.5, -l / 12.][i];
            for (j, &c) in d.iter().enumerate().filter(|(_, c)| **c < n) {
                k[a * m + c] += b[i][j];
            }
        }
    };
    beam([n, n, 0, 1], 1., RACK_EI, axial[0], 0.);
    beam([0, 1, 2, 3], 1., RACK_EI, axial[1], 0.);
    beam([2, 3, 4, 5], 3., RACK_EI, axial[2], 0.);
    beam([4, 5, 6, 7], 3., RACK_EI, axial[3], 0.);
    let (_, ei, _) = pipe_section();
    beam([2, 3, 8, 9], 3., ei, 0., weight);
    beam([8, 9, 10, 11], 3., ei, 0., weight);
    for &(i, v) in rack {
        f[i] += v;
    }
    f[PIPE_TIP] += tip_load;
    // c = e_pipe − e_rack. The face pushes the pipe with F and the rack with −F.
    match tip {
        Tip::Free => {}
        Tip::Fixed(travel) => {
            for (i, s) in [(PIPE_TIP, 1.), (RACK_TIP, -1.)] {
                k[i * m + n] = -s;
                k[n * m + i] = s;
            }
            f[n] = travel;
        }
        Tip::Spring { rate, preset } => {
            for (i, s) in [(PIPE_TIP, 1.), (RACK_TIP, -1.)] {
                for (j, t) in [(PIPE_TIP, 1.), (RACK_TIP, -1.)] {
                    k[i * m + j] += rate * s * t;
                }
                f[i] += preset * s;
            }
        }
    }
    let u = lu_solve(&mut k, &mut f, m).unwrap();
    let travel = u[PIPE_TIP] - u[RACK_TIP];
    let force = match tip {
        Tip::Free => 0.,
        Tip::Fixed(_) => u[n],
        Tip::Spring { rate, preset } => preset - rate * travel,
    };
    (u[..n].to_vec(), force)
}

/// Vertical rest: seated unless that needs a downward reaction.
fn rest(axial: [f64; 4]) -> (Vec<f64>, f64, bool) {
    let (_, _, w) = pipe_section();
    let (u, f) = planar(axial, w, &[(0, -2.)], 0., Tip::Fixed(0.));
    if f >= 0. {
        return (u, f, true);
    }
    let (u, f) = planar(axial, w, &[(0, -2.)], 0., Tip::Free);
    assert!(u[PIPE_TIP] - u[RACK_TIP] >= 0.);
    (u, f, false)
}

/// Guide with clearance `gap`: free while the travel stays inside the gap.
fn guide(axial: [f64; 4], lateral: f64, load: f64, gap: f64) -> (Vec<f64>, f64) {
    let rack = [(RACK_TIP, lateral)];
    let (u, f) = planar(axial, 0., &rack, load, Tip::Free);
    let travel = u[PIPE_TIP] - u[RACK_TIP];
    if travel.abs() <= gap {
        return (u, f);
    }
    planar(axial, 0., &rack, load, Tip::Fixed(travel.signum() * gap))
}

/// Rack node `k` of connection `i`: nodes 3 and 5 at rack DOFs 2 and 6.
const RACK: [usize; 2] = [2, 6];
const PIPE: [usize; 2] = [2, 10];

#[test]
fn guide_with_clearance_matches_independent_pdelta_in_both_planes() {
    // Size the rack sway so the linear travel uses 90 % of the clearance.
    let gap = 0.001;
    let (unit, _) = planar([0.; 4], 0., &[(RACK_TIP, 1.)], 0., Tip::Free);
    let lateral = 0.9 * gap / (unit[PIPE_TIP] - unit[RACK_TIP]).abs();
    let load = 0.;
    let mut engaged_by_feedback = 0;
    for share in [0., 0.2, 0.5, 0.8] {
        let p = share * critical();
        let (mut net, study) = cantilevers(
            SupportKind::Guide {
                clearance_m: gap,
                friction: 0.,
            },
            p,
            lateral,
        );
        net.nodes[2].external_load_kn = Some([0., load, 0., 0., 0., 0.]);
        let lin = review(&net, "HOT", &study).unwrap();
        let so = review_second_order(&net, "HOT", &study).unwrap();
        assert_eq!(lin.stiffness, so.stiffness);
        assert_ne!(lin.study_fingerprint, so.study_fingerprint);
        // No pipe thrust reaches the rack: every span carries −P.
        let axial = [-p; 4];
        for (case, linear) in so.cases.iter().zip(&lin.cases) {
            let s = case.second_order.as_ref().unwrap();
            assert!(s.relative_residual <= 1e-6 && s.b2_factor >= 1., "{s:?}");
            let (z, rest_force, seated) = rest(axial);
            let (y, guide_force) = guide(axial, lateral, load, gap);
            let tip = &case.connections[1];
            assert_eq!(tip.state, if seated { "seated" } else { "lifted" });
            let g = &tip.restraints[0];
            assert_eq!(g.kind, "guide");
            assert_eq!(g.axis, [0., 1., 0.]);
            let travel = y[PIPE_TIP] - y[RACK_TIP];
            let state = if guide_force == 0. {
                "free"
            } else if guide_force < 0. {
                "positive"
            } else {
                "negative"
            };
            assert_eq!(g.state, state, "P={p} {}", case.label);
            near(g.relative_m, travel, 1e-10);
            near(g.force_kn, guide_force, 1e-7);
            near(tip.on_pipe[1], guide_force, 1e-7);
            near(tip.on_rack[1], -guide_force, 1e-7);
            near(tip.on_pipe[2], rest_force, 1e-7);
            for (i, c) in case.connections.iter().enumerate() {
                let scale = 1e-8 * y.iter().chain(&z).fold(1e-3, |m: f64, v| m.max(v.abs()));
                near(c.rack_motion[1], y[RACK[i]], scale);
                near(c.rack_motion[5], y[RACK[i] + 1], scale);
                near(c.rack_motion[2], z[RACK[i]], scale);
                near(c.rack_motion[4], -z[RACK[i] + 1], scale);
                near(c.pipe_motion[1], y[PIPE[i]], scale);
                near(c.pipe_motion[2], z[PIPE[i]], scale);
            }
            assert!(case.max_force_residual_kn <= 1e-6 && case.max_translation_residual_m <= 1e-9);
            let before = &linear.connections[1].restraints[0];
            if before.state == "free" && g.state != "free" {
                engaged_by_feedback += 1;
            }
            if share == 0. {
                // Without compression the feedback reproduces the linear review.
                assert_eq!(before.state, g.state);
                near(before.force_kn, g.force_kn, 1e-7);
                for (a, b) in linear.connections.iter().zip(&case.connections) {
                    for j in 0..6 {
                        near(a.rack_motion[j], b.rack_motion[j], 1e-10);
                        near(a.on_pipe[j], b.on_pipe[j], 1e-6);
                    }
                }
            }
        }
    }
    // The amplified rack sway closes a gap the linear review leaves open.
    assert!(engaged_by_feedback > 0);
}

#[test]
fn spring_hanger_on_a_compressed_rack_matches_independent_pdelta() {
    let (rate, cold) = (125., 0.45);
    for share in [0., 0.3, 0.7] {
        let p = share * critical();
        let (mut net, study) = cantilevers(
            SupportKind::Spring {
                rate_kn_m: rate,
                cold_load_kn: Some(cold),
            },
            p,
            0.,
        );
        net.stress_data
            .cases
            .entry("HOT".into())
            .or_default()
            .without_hanger_preset = true;
        let so = review_second_order(&net, "HOT", &study).unwrap();
        let lin = review(&net, "HOT", &study).unwrap();
        for (case, linear) in so.cases.iter().zip(&lin.cases) {
            let preset = if case.label == "SUS" { cold } else { 0. };
            let (_, _, w) = pipe_section();
            let (z, force) = planar([-p; 4], w, &[(0, -2.)], 0., Tip::Spring { rate, preset });
            let tip = &case.connections[1];
            assert_eq!(tip.state, "spring");
            let s = &tip.restraints[0];
            assert_eq!(s.cold_load_kn, Some(preset));
            near(s.relative_m, z[PIPE_TIP] - z[RACK_TIP], 1e-10);
            near(s.force_kn, force, 1e-7);
            near(tip.on_pipe[2], force, 1e-7);
            for (i, c) in case.connections.iter().enumerate() {
                near(c.rack_motion[2], z[RACK[i]], 1e-10);
                near(c.pipe_motion[2], z[PIPE[i]], 1e-10);
            }
            if share > 0. {
                // The softened rack sags further at the hanger.
                assert!(tip.rack_motion[2] < linear.connections[1].rack_motion[2]);
            } else {
                near(tip.on_pipe[2], linear.connections[1].on_pipe[2], 1e-7);
            }
        }
    }
}

#[test]
fn line_stop_thrust_relieves_rack_compression_between_anchor_and_stop() {
    let (ea, ..) = pipe_section();
    for (share, clearance) in [(0.3, 0.), (0.6, 0.002)] {
        let p = share * critical();
        let (net, study) = cantilevers(
            SupportKind::LineStop {
                clearance_m: clearance,
                friction: 0.,
            },
            p,
            0.,
        );
        let so = review_second_order(&net, "HOT", &study).unwrap();
        let lin = review(&net, "HOT", &study).unwrap();
        for (case, linear) in so.cases.iter().zip(&lin.cases) {
            // Pipe growth plus the rack shortening 6P/EA between anchor and stop,
            // beyond the clearance, shared by the two axial flexibilities.
            // Bending does not change it in small displacement.
            let growth = if case.label == "OPE" { 6. * STRAIN } else { 0. };
            let closing = growth + 6. * p / RACK_EA;
            let thrust = ((closing - clearance) / (6. / ea + 6. / RACK_EA)).max(0.);
            let tip = &case.connections[1];
            let stop = &tip.restraints[0];
            assert_eq!(stop.kind, "lineStop");
            near(-tip.on_pipe[0], thrust, 1e-6);
            near(tip.on_pipe[0], linear.connections[1].on_pipe[0], 1e-6);
            // The pipe pulls rack node 5 out and node 3 back: tension in 3–5.
            let axial = [-p, -p, thrust - p, thrust - p];
            let (z, force, seated) = rest(axial);
            assert_eq!(tip.state, if seated { "seated" } else { "lifted" });
            near(tip.on_pipe[2], force, 1e-7);
            for (i, c) in case.connections.iter().enumerate() {
                near(c.rack_motion[2], z[RACK[i]], 1e-10);
                near(c.rack_motion[4], -z[RACK[i] + 1], 1e-10);
                near(c.pipe_motion[2], z[PIPE[i]], 1e-10);
            }
            if thrust > 0. {
                assert_eq!(
                    stop.state,
                    if clearance == 0. { "fixed" } else { "positive" }
                );
                near(stop.relative_m, clearance, 1e-10);
                // Without the thrust the reference sags further.
                let (plain, ..) = rest([-p; 4]);
                assert!(tip.rack_motion[2] > plain[RACK_TIP] + 1e-7);
            }
        }
    }
}

#[test]
fn guide_and_flexible_support_agree_with_linear_review_without_compression() {
    // Without rack compression or pipe thrust the feedback must reproduce the
    // linear restrained review, contact states included.
    for support in [
        SupportKind::Guide {
            clearance_m: 0.001,
            friction: 0.,
        },
        SupportKind::Flexible {
            k_trans_kn_m: [0., 800., 125.],
            k_rot_knm_rad: [0.; 3],
        },
    ] {
        let (mut net, study) = cantilevers(support, 0., 0.);
        net.nodes[2].external_load_kn = Some([0., -0.3, 0.2, 0., 0., 0.]);
        let lin = review(&net, "HOT", &study).unwrap();
        let so = review_second_order(&net, "HOT", &study).unwrap();
        for (a, b) in lin.cases.iter().zip(&so.cases) {
            assert_eq!(b.second_order.as_ref().unwrap().b2_factor, 1.);
            for (c, d) in a.connections.iter().zip(&b.connections) {
                assert_eq!(c.state, d.state);
                assert_eq!(c.restraints.len(), d.restraints.len());
                for (r, s) in c.restraints.iter().zip(&d.restraints) {
                    assert_eq!((r.kind, r.state), (s.kind, s.state));
                    near(r.force_kn, s.force_kn, 1e-7);
                    near(r.relative_m, s.relative_m, 1e-10);
                }
                for j in 0..6 {
                    near(c.rack_motion[j], d.rack_motion[j], 1e-10);
                    near(c.pipe_motion[j], d.pipe_motion[j], 1e-10);
                    near(c.on_pipe[j], d.on_pipe[j], 1e-6);
                }
            }
        }
    }
}

#[test]
fn restrained_feedback_rejects_friction_instability_and_member_screen() {
    let guide = SupportKind::Guide {
        clearance_m: 0.001,
        friction: 0.,
    };
    let (net, study) = cantilevers(guide.clone(), 1.2 * critical(), 0.);
    assert!(review(&net, "HOT", &study).is_ok());
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(
        error.contains("unstable") || error.contains("did not converge"),
        "{error}"
    );

    let (net, mut study) = cantilevers(
        SupportKind::Guide {
            clearance_m: 0.001,
            friction: 0.3,
        },
        0.,
        0.,
    );
    study.friction_steps_per_leg = Some(4);
    study.tangential_stiffness_kn_m = Some(1e4);
    assert!(review(&net, "HOT", &study).is_ok());
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(error.contains("rackSecondOrder"), "{error}");

    let (net, mut study) = cantilevers(guide, 0., 0.);
    study.member_screen = Some(
        serde_json::from_value(
            json!({"limits":[{"members":[1,2,3,4],"tensionKn":120,"compressionKn":10,
            "shearYKn":20,"shearZKn":20,"torsionKnm":6,"bendingYKnm":4,"bendingZKnm":12}]}),
        )
        .unwrap(),
    );
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(error.contains("memberScreen"), "{error}");
}

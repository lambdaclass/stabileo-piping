use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::rack_coupling::{review, RackStudy};

fn fixture() -> (PipingNetwork, RackStudy) {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-friction.json")).unwrap();
    (
        serde_json::from_value(request["network"].clone()).unwrap(),
        serde_json::from_value(request["study"].clone()).unwrap(),
    )
}

#[derive(serde::Deserialize)]
struct Reference {
    runs: Vec<Run>,
}
#[derive(serde::Deserialize)]
struct Run {
    steps_per_ramp: usize,
    steps: Vec<Step>,
}
#[derive(serde::Deserialize)]
struct Step {
    load: f64,
    anchor: Actions,
    rests: Vec<Rest>,
}
#[derive(serde::Deserialize)]
struct Actions {
    on_pipe: [f64; 6],
    on_rack: [f64; 6],
}
#[derive(serde::Deserialize)]
struct Rest {
    node: usize,
    state: String,
    position: [f64; 2],
    gap: f64,
    #[serde(flatten)]
    actions: Actions,
    pipe: [f64; 6],
    seat: [f64; 6],
}

fn compare(actual: &[f64], expected: &[f64], tol: f64) {
    assert_eq!(actual.len(), expected.len());
    for (x, y) in actual.iter().zip(expected) {
        assert!((x - y).abs() < tol, "{actual:?} vs {expected:?}");
    }
}

#[test]
fn braced_rack_matches_independent_contact_enumeration_on_both_grids() {
    let (net, mut study) = fixture();
    let reference: Reference =
        serde_json::from_str(include_str!("data/rack/friction.json")).unwrap();
    assert_eq!(reference.runs.len(), 2);
    let mut prior = f64::INFINITY;
    for run in reference.runs {
        let n = run.steps_per_ramp;
        study.friction_steps_per_leg = Some(n);
        let result = review(&net, "HOT", &study).unwrap();
        let history = result.friction_history.unwrap();
        assert_eq!(history.steps.len(), 2 * n + 1);
        assert_eq!(run.steps.len(), history.steps.len());
        assert!(history.max_refinement_change_kn > 0. && history.max_refinement_change_kn < prior);
        if n == 8 {
            assert!(result
                .warnings
                .iter()
                .any(|w| w.contains("N3 rest") && w.contains("intermediate step 11")));
            // The largest translation change is at N4 on return, while the
            // largest force change is at N3 during loading.
            assert!((history.max_refinement_motion_m - 0.00019459592219).abs() < 1e-10);
            assert!((history.max_refinement_change_kn - 0.01621725286).abs() < 1e-8);
        }
        prior = history.max_refinement_change_kn;
        assert!(!history.contact_changed_on_refinement);
        for (k, (step, expected)) in history.steps.iter().zip(&run.steps).enumerate() {
            assert_eq!(step.factor, expected.load);
            assert_eq!(step.rests.len(), 3);
            for r in &step.rests {
                let a = expected
                    .rests
                    .iter()
                    .find(|p| p.node == r.pipe_node)
                    .unwrap();
                let state = match a.state.as_str() {
                    "open" => "lifted",
                    "slip" => "slide",
                    "stick" => "stick",
                    _ => panic!(),
                };
                assert_eq!(r.state, state, "N{} at step {k} of {}", r.pipe_node, 2 * n);
                compare(&r.force_kn, &a.actions.on_pipe[..3], 1e-8);
                compare(&r.relative_m, &[a.position[0], a.position[1], a.gap], 1e-10);
                assert!((r.limit_kn - 0.25 * r.force_kn[2]).abs() < 1e-9);
                assert!(r.force_kn[0].hypot(r.force_kn[1]) <= r.limit_kn + 1e-8);
                let prev = if k == 0 {
                    [0.; 3]
                } else {
                    history.steps[k - 1]
                        .rests
                        .iter()
                        .find(|p| p.pipe_node == r.pipe_node)
                        .unwrap()
                        .relative_m
                };
                let work = (0..2)
                    .map(|i| r.force_kn[i] * (r.relative_m[i] - prev[i]))
                    .sum::<f64>();
                assert!(work <= 1e-11);
            }
        }
        assert_eq!(result.cases.len(), 3);
        for (i, label) in ["SUS", "OPE", "RETURN"].iter().enumerate() {
            let case = &result.cases[i];
            assert_eq!(case.label, *label);
            let step = &run.steps[i * n];
            for c in &case.connections {
                let actions = if c.pipe_node == 1 {
                    &step.anchor
                } else {
                    let r = step.rests.iter().find(|r| r.node == c.pipe_node).unwrap();
                    compare(&c.pipe_motion, &r.pipe, 1e-10);
                    compare(&c.seat_motion, &r.seat, 1e-10);
                    &r.actions
                };
                compare(&c.on_pipe, &actions.on_pipe, 1e-8);
                compare(&c.on_rack, &actions.on_rack, 1e-8);
            }
        }
    }
}

#[test]
fn rack_friction_accepts_mixed_rests_in_any_attachment_order_and_requires_explicit_steps() {
    let (mut net, mut study) = fixture();
    for count in [None, Some(0), Some(1), Some(33)] {
        study.friction_steps_per_leg = count;
        assert!(review(&net, "HOT", &study)
            .unwrap_err()
            .contains("frictionStepsPerLeg"));
    }
    study.friction_steps_per_leg = Some(8);
    net.nodes[1].support = SupportKind::Rest { friction: 0. };
    let a = review(&net, "HOT", &study).unwrap();
    study.attachments.reverse();
    let b = review(&net, "HOT", &study).unwrap();
    for (s, t) in a
        .friction_history
        .unwrap()
        .steps
        .iter()
        .zip(b.friction_history.unwrap().steps)
    {
        for r in &s.rests {
            let v = t.rests.iter().find(|p| p.pipe_node == r.pipe_node).unwrap();
            assert_eq!(r.state, v.state);
            compare(&r.force_kn, &v.force_kn, 1e-8);
            if r.pipe_node == 2 {
                compare(&r.force_kn[..2], &[0., 0.], 1e-9);
            }
        }
    }
    for node in &mut net.nodes[1..] {
        node.support = SupportKind::Rest { friction: 0. };
    }
    assert!(review(&net, "HOT", &study)
        .unwrap_err()
        .contains("positive friction"));
}

fn cyclic() -> (PipingNetwork, RackStudy) {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-cyclic.json")).unwrap();
    (
        serde_json::from_value(request["network"].clone()).unwrap(),
        serde_json::from_value(request["study"].clone()).unwrap(),
    )
}

#[test]
fn mixed_cycles_recover_all_endpoint_actions_and_preserve_shear_memory() {
    let (n, s) = cyclic();
    let result = review(&n, "HOT", &s).unwrap();
    let history = result.friction_history.unwrap();
    assert_eq!(history.steps.len(), 33);
    assert_eq!(result.cases.len(), 5);
    assert!(history.contact_changed_on_refinement);
    let mut work = 0.;
    for (i, step) in history.steps.iter().enumerate() {
        assert_eq!(step.contacts.len(), 5);
        let mut total = [[0.; 3]; 5];
        for c in &step.contacts {
            let t = c.tangent_kn;
            assert!(t[0].hypot(t[1]).hypot(t[2]) <= c.limit_kn + 1e-8);
            assert!(t.iter().zip(c.axis).map(|(x, y)| x * y).sum::<f64>().abs() < 1e-10);
            if c.state == "open" {
                assert!(c.normal_kn.abs() < 1e-8);
                compare(&t, &[0.; 3], 1e-8);
            }
            assert_eq!(c.state == "slide", c.sliding_work_j > 0.);
            work += c.sliding_work_j;
            for (a, v) in t.iter().enumerate() {
                total[c.pipe_node][a] += c.normal_kn * c.axis[a] + v;
            }
        }
        assert!((work - step.cumulative_sliding_work_j).abs() < 1e-10);
        if i % 8 == 0 {
            let case = &result.cases[i / 8];
            assert_eq!(case.cycle, (i > 0).then_some(i.div_ceil(16)));
            for c in &case.connections {
                if c.pipe_node != 1 {
                    compare(&total[c.pipe_node], &c.on_pipe[..3], 1e-8);
                }
            }
        }
    }
    let at = |i: usize, id: usize, kind: &str| {
        history.steps[i]
            .contacts
            .iter()
            .find(|c| c.pipe_node == id && c.kind == kind)
            .unwrap()
    };
    assert_eq!(at(3, 4, "guide").refined_state, Some("stick"));
    assert_eq!(at(18, 4, "guide").refined_state, Some("slide"));
    assert_eq!(at(18, 4, "guide").refined_face, Some("negative"));
    assert_eq!(at(8, 4, "guide").refined_state, None);
    for i in [8, 24] {
        assert_eq!(at(i, 4, "rest").face, "lifted");
        assert_eq!(at(i, 4, "guide").face, "negative");
        assert!(at(i, 4, "guide").tangent_kn[2] < -0.08);
        assert!(at(i + 1, 4, "guide").tangent_kn[2] > 0.03);
        assert_eq!(at(i, 2, "lineStop").state, "stick");
        assert_eq!(at(i, 2, "rest").state, "slide");
        assert_eq!(at(i + 8, 4, "rest").face, "seated");
    }
    assert!(
        (at(24, 2, "lineStop").tangent_kn[1] - at(8, 2, "lineStop").tangent_kn[1]).abs() > 0.005
    );
}

#[test]
fn mixed_friction_requires_explicit_valid_parameters() {
    let (n, s) = cyclic();
    let reject = |study: &RackStudy, message: &str| {
        assert!(review(&n, "HOT", study).unwrap_err().contains(message));
    };
    for k in [None, Some(0.), Some(-10.), Some(f64::INFINITY)] {
        let mut bad = s.clone();
        bad.tangential_stiffness_kn_m = k;
        reject(&bad, "tangentialStiffnessKnM");
    }
    for count in [0, 5] {
        let mut bad = s.clone();
        bad.friction_cycles = Some(count);
        reject(&bad, "frictionCycles");
    }
    let mut bad = s;
    bad.attachments[0].face_friction = Some(0.1);
    reject(&bad, "faceFriction");
}

#[test]
fn stiff_contact_restart_preserves_the_full_coulomb_law_and_previous_position() {
    let (n, mut s) = cyclic();
    for (mu_face, steps) in [(0.15, 8), (0.3, 16)] {
        s.friction_steps_per_leg = Some(steps);
        let k = 100_000.;
        s.tangential_stiffness_kn_m = Some(k);
        for a in &mut s.attachments {
            if a.face_friction.is_some() {
                a.face_friction = Some(mu_face);
            }
        }
        let history = review(&n, "HOT", &s).unwrap().friction_history.unwrap();
        // At the first change to sliding the previous iterate used to stall.
        // Reconstruct the elastic trial from the last accepted sample only.
        for pair in history.steps.windows(2) {
            for (old, c) in pair[0].contacts.iter().zip(&pair[1].contacts) {
                if c.kind == "spring" {
                    continue;
                }
                let mu = match (c.pipe_node, c.kind) {
                    (2, "rest") => 0.2,
                    (4, "rest") => 0.25,
                    _ => mu_face,
                };
                let limit = mu * c.normal_kn.abs();
                let du: [f64; 3] = std::array::from_fn(|j| c.relative_m[j] - old.relative_m[j]);
                let dx = du.iter().zip(c.axis).map(|(v, a)| v * a).sum::<f64>();
                let mut t: [f64; 3] = std::array::from_fn(|j| {
                    let prior = if old.normal_kn * c.normal_kn > 0. {
                        old.tangent_kn[j]
                    } else {
                        0.
                    };
                    prior - k * (du[j] - dx * c.axis[j])
                });
                let length = t[0].hypot(t[1]).hypot(t[2]);
                if length > limit {
                    t = t.map(|v| v * limit / length);
                }
                compare(&c.tangent_kn, &t, 1e-6);
            }
        }
    }
}

#[test]
fn case_multiplier_matches_manually_scaled_bearings_and_faces() {
    for (mut n, s) in [fixture(), cyclic()] {
        for factor in [0., 0.5, 2.] {
            let mut by_case = n.clone();
            by_case
                .stress_data
                .cases
                .entry("HOT".into())
                .or_default()
                .friction_multiplier = Some(factor);
            let actual = review(&by_case, "HOT", &s).unwrap();
            let mut direct = n.clone();
            let mut study = s.clone();
            for node in &mut direct.nodes {
                match &mut node.support {
                    SupportKind::Rest { friction }
                    | SupportKind::Guide { friction, .. }
                    | SupportKind::LineStop { friction, .. } => *friction *= factor,
                    _ => {}
                }
            }
            for a in &mut study.attachments {
                a.face_friction = a.face_friction.map(|mu| mu * factor);
            }
            if factor == 0. {
                for step in &actual.friction_history.as_ref().unwrap().steps {
                    assert_eq!(step.cumulative_sliding_work_j, 0.);
                    assert!(step
                        .contacts
                        .iter()
                        .all(|c| c.limit_kn == 0. && c.tangent_kn == [0.; 3]));
                }
                study.friction_steps_per_leg = None;
                study.friction_cycles = None;
                study.tangential_stiffness_kn_m = None;
                let mut no_steps = study.clone();
                no_steps.attachments = s.attachments.clone();
                let static_result = review(&by_case, "HOT", &no_steps).unwrap();
                assert!(static_result.friction_history.is_none());
                for (a, b) in static_result.cases.iter().zip(&actual.cases) {
                    for (x, y) in a.connections.iter().zip(&b.connections) {
                        compare(&x.on_pipe, &y.on_pipe, 1e-7);
                    }
                }
            }
            let expected = review(&direct, "HOT", &study).unwrap();
            for (a, b) in expected.cases.iter().zip(&actual.cases) {
                for (x, y) in a.connections.iter().zip(&b.connections) {
                    compare(&x.on_rack, &y.on_rack, 1e-7);
                }
            }
            if let Some(history) = expected.friction_history {
                for (a, b) in history
                    .steps
                    .iter()
                    .zip(actual.friction_history.unwrap().steps)
                {
                    for (x, y) in a.contacts.iter().zip(b.contacts) {
                        assert_eq!(x.state, y.state);
                        compare(&x.tangent_kn, &y.tangent_kn, 1e-8);
                        assert!((x.limit_kn - y.limit_kn).abs() < 1e-8);
                    }
                }
            }
        }
        for invalid in [-1., f64::INFINITY, f64::NAN] {
            n.stress_data
                .cases
                .entry("HOT".into())
                .or_default()
                .friction_multiplier = Some(invalid);
            assert!(review(&n, "HOT", &s).is_err());
        }
    }
}

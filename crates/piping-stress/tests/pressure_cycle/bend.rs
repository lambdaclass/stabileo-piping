//! Two pressure-stiffened elbows in perpendicular planes. The unit-load
//! reference in data/pressure_bend.py never reads solver output.
use super::{
    close, compare_two_seats, line, review_pressure_cycle, solve_stress, PipingNetwork,
    ReferencePath, StressOptions,
};

#[derive(serde::Deserialize)]
struct Reference {
    #[serde(flatten)]
    path: ReferencePath,
    ranges: [f64; 4],
    // Maxima over common samples for the 8- and 16-chord histories.
    mesh: [f64; 5],
}

fn example() -> (PipingNetwork, StressOptions) {
    let q: serde_json::Value =
        serde_json::from_str(include_str!("../../../../docs/examples/pressure-bend.json")).unwrap();
    (
        serde_json::from_value(q["network"].clone()).unwrap(),
        serde_json::from_value(q["options"].clone()).unwrap(),
    )
}

#[test]
fn two_elbows_follow_unit_work_contact_and_section_equilibrium() {
    let (net, _) = example();
    let references: Vec<Reference> =
        serde_json::from_str(include_str!("../data/pressure_bend.json")).unwrap();
    assert_eq!(references.len(), 4);
    for (index, r) in references.iter().enumerate() {
        let (a, b) = if index < 2 {
            ("LOW", "HIGH")
        } else {
            ("HIGH", "LOW")
        };
        let count = r.path.steps_per_leg;
        assert_eq!(count, [8, 16][index % 2]);
        let path = review_pressure_cycle(&net, a, b, count, 2).unwrap();
        compare_two_seats(&path, &r.path, [2, 5]);
        for (s, row) in path.steps.iter().zip(&r.path.steps) {
            assert_eq!(s.stresses.len(), 4);
            for (edge, value) in row.peak.unwrap().into_iter().enumerate() {
                assert_eq!(s.stresses[edge].edge_id, edge + 1);
                close(s.stresses[edge].von_mises_mpa, value, 1e-8);
            }
        }
        assert_eq!(path.stress_ranges.len(), 4);
        for (edge, value) in r.ranges.iter().enumerate() {
            assert_eq!(path.stress_ranges[edge].edge_id, edge + 1);
            close(path.stress_ranges[edge].range_mpa, *value, 1e-8);
        }
        let mesh = path
            .bend_sensitivity
            .as_ref()
            .expect("missing refined comparison");
        assert_eq!(mesh.bend_count, 2);
        assert_eq!(mesh.base_chords_per_bend, 8);
        assert_eq!(mesh.refined_chords_per_bend, 16);
        assert_eq!(mesh.compared_steps, path.steps.len());
        assert_eq!(mesh.state_changes, 0);
        assert!(mesh.first_state_change.is_none());
        close(mesh.max_motion_difference_m, r.mesh[0], 2e-10);
        close(mesh.max_friction_difference_kn, r.mesh[1], 2e-8);
        close(mesh.max_normal_difference_kn, r.mesh[2], 2e-8);
        close(mesh.max_stress_difference_mpa.unwrap(), r.mesh[3], 2e-8);
        close(mesh.max_range_difference_mpa.unwrap(), r.mesh[4], 2e-8);
        let mut lifted = 0;
        let mut reseated = 0;
        for pair in path.steps.windows(2) {
            let (before, after) = (&pair[0].contacts[1], &pair[1].contacts[1]);
            if before.state != "open" && after.state == "open" {
                lifted += 1;
            }
            if before.state == "open" && after.state != "open" {
                reseated += 1;
                assert_eq!(after.state, "slide");
                let [x, y, _] = after.friction_kn;
                close(x.hypot(y), after.limit_kn, 1e-8);
                assert!(
                    x * (after.relative_m[0] - before.relative_m[0])
                        + y * (after.relative_m[1] - before.relative_m[1])
                        < 0.
                );
            }
        }
        assert_eq!((lifted, reseated), (2, 2));
        if count == 16 {
            let grid = path.step_sensitivity.unwrap();
            let (motion, shear, normal) = if index < 2 {
                let bend = &path.stress_ranges[2];
                // The controlling fibre is on the upper arc, not a tangent.
                assert_eq!(bend.location.element_id, 14);
                assert_eq!(bend.location.end, "start");
                assert_eq!((bend.from_step, bend.to_step), (16, 64));
                (4.601788e-6, 0.009937146, 0.011563016)
            } else {
                (1.248142e-6, 0.004970138, 0.002590986)
            };
            assert_eq!(grid.compared_steps, 33);
            assert_eq!(grid.state_changes, 0);
            close(grid.max_motion_difference_m, motion, 2e-10);
            close(grid.max_friction_difference_kn, shear, 2e-8);
            close(grid.max_normal_difference_kn, normal, 2e-8);
        }
    }
}

#[test]
fn bend_refinement_is_independent_of_step_halving_and_design_review() {
    let (net, opts) = example();
    let path = review_pressure_cycle(&net, "LOW", "HIGH", 7, 1).unwrap();
    assert!(path.step_sensitivity.is_none());
    let json = serde_json::to_value(&path).unwrap();
    assert_eq!(json["bendSensitivity"]["comparedSteps"], 15);
    assert!(json["bendSensitivity"]["maxRangeDifferenceMpa"].is_number());
    for key in ["verified", "passed", "certificate", "maxRatioUpperBound"] {
        assert!(json.get(key).is_none());
        assert!(json["bendSensitivity"].get(key).is_none());
    }
    let check = solve_stress(&net, &opts).unwrap();
    assert!(check.converged && check.max_ratio < 1.);
    assert!(!check.passed && !check.ranges_verified());
    assert_eq!(check.condition_ranges.len(), 1);
    assert!(!check.condition_ranges[0].verified);
    assert!(check.certificate.max_ratio_upper_bound.is_none());
    let straight = review_pressure_cycle(&line(), "LOW", "HIGH", 8, 1).unwrap();
    assert!(serde_json::to_value(straight)
        .unwrap()
        .get("bendSensitivity")
        .is_none());
}

#[test]
fn a_mesh_dependent_release_identifies_the_first_face_and_preserves_base_steps() {
    // pressure_bend.py history(n, 2, 100, 6275) puts the N5 sample at
    // each high point just on opposite sides of release for n = 8 and 16.
    let (mut net, _) = example();
    net.conditions[1].pressure_pa = 6_275_000.;
    let path = review_pressure_cycle(&net, "LOW", "HIGH", 2, 2).unwrap();
    let mesh = path.bend_sensitivity.unwrap();
    assert_eq!(mesh.state_changes, 2);
    let first = mesh.first_state_change.unwrap();
    assert_eq!((first.step, first.node_id), (2, 5));
    assert_eq!((first.base_state, first.refined_state), ("open", "slide"));
    for i in [2, 6] {
        let g = &path.steps[i].contacts[1];
        assert_eq!(g.gap_id, first.gap_id);
        assert_eq!(g.state, "open");
        close(g.opening_m, 2.4279e-8, 1e-10);
        assert_eq!(g.normal_kn, 0.);
    }
}

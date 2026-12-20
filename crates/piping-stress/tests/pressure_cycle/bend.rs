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
    assert!(!straight.warnings.iter().any(|w| w.contains("curved wall")));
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

#[derive(serde::Deserialize)]
struct Solid {
    elements: usize,
    free_m_per_mpa: [f64; 6],
    #[serde(flatten)]
    path: ReferencePath,
}

fn changes(open: Vec<bool>) -> Vec<usize> {
    open.windows(2)
        .enumerate()
        .filter_map(|(i, pair)| (pair[0] != pair[1]).then_some(i + 1))
        .collect()
}

/// Characterize the unresolved model-form difference, separately from the
/// convergence of the solid meshes. This is NOT an acceptance band for Piping.
#[test]
fn solid_pressure_loading_changes_the_release_window() {
    let cases: [Solid; 4] = serde_json::from_str(include_str!("../data/ccx_cycle.json")).unwrap();
    let [coarse, medium, fine, control] = &cases;
    assert_eq!(cases.each_ref().map(|c| c.elements), [1152, 2304, 4608, 0]);
    // The control keeps the fine solid compliance and weight and replaces
    // the free pressure field by uniform closed-end strain.
    assert!(fine.free_m_per_mpa[3] > 7. * control.free_m_per_mpa[3]);
    let (net, _) = example();
    let beam = review_pressure_cycle(&net, "LOW", "HIGH", 16, 2).unwrap();
    assert!(beam.warnings.iter().any(|w| w.contains("curved wall")));
    let beam_changes = changes(
        beam.steps
            .iter()
            .map(|s| s.contacts[1].state == "open")
            .collect(),
    );
    assert_eq!(beam_changes, [13, 20, 45, 52]);
    for c in &cases {
        assert_eq!(c.path.steps_per_leg, 16);
        assert_eq!(c.path.steps.len(), 65);
        let transitions = changes(
            c.path
                .steps
                .iter()
                .map(|s| s.contacts[1].state == "open")
                .collect(),
        );
        if c.elements == 0 {
            assert_eq!(transitions, beam_changes);
        } else {
            assert_eq!(transitions, [7, 26, 39, 58]);
        }
        for (s, b) in c.path.steps.iter().zip(&beam.steps) {
            close(s.pressure_kpa * 1000., b.pressure_pa, 1e-8);
            for (j, contact) in s.contacts.iter().enumerate() {
                assert_eq!(b.contacts[j].node_id, [2, 5][j]);
                assert!(contact.normal >= 0.);
                assert_eq!(contact.state == "open", contact.motion[2] > 0.);
                let [x, y] = contact.shear;
                assert!(x.hypot(y) <= [0.30, 0.25][j] * contact.normal + 1e-9);
            }
        }
    }
    // Absolute differences per component over both seats and all steps.
    for c in [coarse, medium] {
        for (a, b) in c.path.steps.iter().zip(&fine.path.steps) {
            for (x, y) in a.contacts.iter().zip(&b.contacts) {
                assert_eq!(x.state, y.state);
                close(x.normal, y.normal, 0.002);
                for (a, b) in x.shear.into_iter().zip(y.shear) {
                    close(a, b, 0.0005);
                }
                for (a, b) in x.motion.into_iter().zip(y.motion) {
                    close(a, b, 1e-6);
                }
            }
        }
    }
    let opening_mm = |s: &Solid| s.path.steps[16].contacts[1].motion[2] * 1000.;
    close(opening_mm(fine), 0.156305, 1e-5);
    close(opening_mm(control), 0.024589, 1e-5);
    close(beam.steps[16].contacts[1].opening_m * 1000., 0.027604, 1e-5);
}

#[derive(serde::Deserialize)]
struct SeatHistory {
    transitions: [usize; 4],
    opening_mm: f64,
    at_high: [super::ReferenceContact; 2],
}

#[derive(serde::Deserialize)]
struct QuadraticSolid {
    radius_m: f64,
    breathing: bool,
    elements: usize,
    free_m_per_mpa: [f64; 6],
    dx_dz_per_mpa: f64,
    base: SeatHistory,
    refined: SeatHistory,
    uniform: SeatHistory,
    #[serde(default)]
    steps: Vec<super::ReferenceStep>,
}

#[test]
fn independent_quadratic_solid_reproduces_the_calculix_contact_history() {
    let ccx: [Solid; 4] = serde_json::from_str(include_str!("../data/ccx_cycle.json")).unwrap();
    let q: [QuadraticSolid; 6] =
        serde_json::from_str(include_str!("../data/solid_cycle.json")).unwrap();
    let fine = &q[2];
    let reference = &ccx[2];
    assert_eq!((fine.elements, reference.elements), (2304, 4608));
    assert_eq!(fine.steps.len(), 65);
    assert_eq!(fine.steps.len(), reference.path.steps.len());
    for (a, b) in fine
        .free_m_per_mpa
        .into_iter()
        .zip(reference.free_m_per_mpa)
    {
        close(a, b, 5e-8);
    }
    // Different elements, pressure integrations and ring load distributions.
    // These bounds compare the two discretizations, not either one to a plant.
    for (a, b) in fine.steps.iter().zip(&reference.path.steps) {
        close(a.pressure_kpa, b.pressure_kpa, 1e-9);
        for (x, y) in a.contacts.iter().zip(&b.contacts) {
            assert_eq!(x.state, y.state);
            close(x.normal, y.normal, 0.008);
            for (u, v) in x.shear.into_iter().zip(y.shear) {
                close(u, v, 0.0025);
            }
            for (u, v) in x.motion.into_iter().zip(y.motion) {
                close(u, v, 2e-6);
            }
        }
    }
    assert_eq!(
        changes(
            fine.steps
                .iter()
                .map(|s| s.contacts[1].state == "open")
                .collect()
        ),
        fine.base.transitions
    );
    close(
        fine.base.opening_mm,
        fine.steps[16].contacts[1].motion[2] * 1000.,
        1e-8,
    );
}

#[test]
fn the_pressure_discrepancy_survives_radius_inlet_and_increment_changes() {
    let cases: [QuadraticSolid; 6] =
        serde_json::from_str(include_str!("../data/solid_cycle.json")).unwrap();
    let [coarse, medium, fine, tight, broad, breathing] = &cases;
    assert_eq!(
        [coarse.elements, medium.elements, fine.elements],
        [576, 1440, 2304]
    );
    assert!(breathing.breathing && !medium.breathing);
    assert_eq!(breathing.elements, medium.elements);
    assert_eq!(breathing.radius_m, medium.radius_m);
    assert!(tight.radius_m < medium.radius_m && medium.radius_m < broad.radius_m);
    assert!(
        tight.base.opening_mm > medium.base.opening_mm
            && medium.base.opening_mm > broad.base.opening_mm
    );
    close(medium.base.opening_mm, fine.base.opening_mm, 0.001);
    // Removing radial restraint changes the opening by 2.292 µm while
    // retaining the same transition brackets on both pressure grids.
    close(
        medium.base.opening_mm - breathing.base.opening_mm,
        0.002292,
        1e-6,
    );
    assert_eq!(medium.base.transitions, breathing.base.transitions);
    assert_eq!(medium.refined.transitions, breathing.refined.transitions);
    for c in &cases {
        assert!((4.5e-5..4.9e-5).contains(&c.dx_dz_per_mpa));
        for path in [&c.base, &c.refined, &c.uniform] {
            assert_eq!(path.at_high[1].state, "open");
            close(path.opening_mm, 1000. * path.at_high[1].motion[2], 1e-8);
        }
    }
    for c in [tight, medium, broad] {
        let (mut net, _) = example();
        for e in &mut net.edges {
            if let piping_ir::EdgeKind::Pipe {
                bend_radius_m: Some(r),
                ..
            } = &mut e.kind
            {
                *r = c.radius_m;
            }
        }
        for (n, solid) in [(16, &c.base), (32, &c.refined)] {
            let beam = review_pressure_cycle(&net, "LOW", "HIGH", n, 2).unwrap();
            let window = changes(
                beam.steps
                    .iter()
                    .map(|s| s.contacts[1].state == "open")
                    .collect(),
            );
            assert_eq!(window.len(), 4);
            for (i, &step) in window.iter().enumerate() {
                if i % 2 == 0 {
                    assert!(solid.transitions[i] < step);
                } else {
                    assert!(solid.transitions[i] > step);
                }
            }
            let mm = beam.steps[n].contacts[1].opening_m * 1000.;
            assert!(solid.opening_mm > 4. * mm);
            if n == 16 {
                assert_eq!(window, c.uniform.transitions);
                close(mm, c.uniform.opening_mm, 0.003);
            }
        }
    }
}

use piping_stress::pressure_cycle::{review_with_bend_openings, BendOpening};

fn both(rate: f64) -> [BendOpening; 2] {
    [3, 4].map(|node_id| BendOpening {
        node_id,
        micro_rad_per_mpa: rate,
    })
}

#[test]
fn prescribed_turn_matches_two_seat_virtual_work_and_keeps_base_results() {
    let (net, _) = example();
    let alt = both(46.677356);
    let mut result = review_with_bend_openings(&net, "LOW", "HIGH", 16, 2, &alt).unwrap();
    let study = result.bend_opening_study.take().unwrap();
    let base = review_pressure_cycle(&net, "LOW", "HIGH", 16, 2).unwrap();
    result
        .warnings
        .retain(|w| !w.starts_with("Experimental bend opening"));
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        serde_json::to_value(&base).unwrap()
    );
    let virtual_work: Vec<super::ReferenceStep> =
        serde_json::from_str(include_str!("../data/opening_work.json")).unwrap();
    let ccx: [Solid; 4] = serde_json::from_str(include_str!("../data/ccx_cycle.json")).unwrap();
    let mut max_normal_delta = 0f64;
    let mut max_shear_delta = 0f64;
    let mut max_motion_delta = 0f64;
    assert_eq!(study.steps.len(), 65);
    assert_eq!(virtual_work.len(), 65);
    for (i, s) in study.steps.iter().enumerate() {
        close(s.pressure_pa, virtual_work[i].pressure_kpa * 1e3, 1e-8);
        assert_eq!(s.contacts.len(), 2);
        for (j, g) in s.contacts.iter().enumerate() {
            let w = &virtual_work[i].contacts[j];
            assert_eq!(g.node_id, [2, 5][j]);
            assert_eq!(w.state, g.state);
            close(w.normal, g.normal_kn, 1e-8);
            for (a, b) in w.shear.iter().zip(g.friction_kn) {
                close(*a, b, 1e-8);
            }
            for (a, b) in w.motion.iter().zip(g.relative_m) {
                close(*a, b, 1e-10);
            }
            let solid = &ccx[2].path.steps[i].contacts[j];
            assert_eq!(solid.state, g.state);
            max_normal_delta = max_normal_delta.max((solid.normal - g.normal_kn).abs());
            for (a, b) in solid.shear.iter().zip(g.friction_kn) {
                max_shear_delta = max_shear_delta.max((a - b).abs());
            }
            for (a, b) in solid.motion.iter().zip(g.relative_m) {
                max_motion_delta = max_motion_delta.max((a - b).abs());
            }
        }
    }
    // Pin the unresolved difference, even though all contact labels match.
    close(max_normal_delta, 0.224977, 1e-6);
    close(max_shear_delta, 0.0675, 5e-5);
    close(max_motion_delta * 1e6, 22.94, 0.005);
}

#[test]
fn horizontal_opening_rotates_the_free_leg_about_the_chord_centroid() {
    // Eight equal chords carry equal turns. Their midpoint offsets from
    // the corner average to the trapezoidal mean along the quarter arc.
    let radius = 0.3;
    let mean = (0.5
        + (1..8)
            .map(|k| (k as f64 * super::PI / 16.).sin())
            .sum::<f64>())
        / 8.;
    let offset = radius * (1. - mean);
    for side in [-1., 1.] {
        let (mut net, _) = example();
        net.nodes.truncate(3);
        net.edges.truncate(2);
        net.nodes[1].position = [2., 0., 0.];
        net.nodes[1].support = super::SupportKind::Free;
        net.nodes[2].position = [2., side * 2., 0.];
        net.nodes[2].support = super::SupportKind::Rest { friction: 0. };
        if let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[0].kind {
            *bend_radius_m = Some(radius);
        }
        if let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[1].kind {
            *bend_radius_m = None;
        }
        let opening = BendOpening {
            node_id: 2,
            micro_rad_per_mpa: 1000.,
        };
        let result = review_with_bend_openings(&net, "LOW", "HIGH", 4, 1, &[opening]).unwrap();
        let study = result.bend_opening_study.unwrap();
        let base = result.steps[4].contacts[0].relative_m;
        let moved = study.steps[4].contacts[0].relative_m;
        let turn = 0.008;
        close(moved[0] - base[0], turn * (2. - offset), 1e-9);
        close(moved[1] - base[1], -side * turn * offset, 1e-9);
        close(moved[2] - base[2], 0., 1e-10);
    }
}

#[test]
fn isolated_elbow_transfer_recovers_sampled_transitions_on_both_pressure_grids() {
    #[derive(serde::Deserialize)]
    struct Calibration {
        radius_m: f64,
        elements: usize,
        micro_rad_per_mpa: f64,
    }
    let elbows: [Calibration; 6] =
        serde_json::from_str(include_str!("../data/elbow_opening.json")).unwrap();
    let cases: [QuadraticSolid; 6] =
        serde_json::from_str(include_str!("../data/solid_cycle.json")).unwrap();
    for (i, reference) in [3, 1, 4].map(|j| &cases[j]).into_iter().enumerate() {
        let elbow = &elbows[i + 3];
        assert_eq!((elbows[i].elements, elbow.elements), (512, 1536));
        assert_eq!(elbows[i].radius_m, elbow.radius_m);
        assert_eq!(elbow.radius_m, reference.radius_m);
        close(elbow.micro_rad_per_mpa, elbows[i].micro_rad_per_mpa, 0.31);
        let (mut net, _) = example();
        for e in &mut net.edges {
            if let piping_ir::EdgeKind::Pipe {
                bend_radius_m: Some(r),
                ..
            } = &mut e.kind
            {
                *r = elbow.radius_m;
            }
        }
        for (n, path) in [(16, &reference.base), (32, &reference.refined)] {
            let solved = review_with_bend_openings(
                &net,
                "LOW",
                "HIGH",
                n,
                2,
                &both(elbow.micro_rad_per_mpa),
            )
            .unwrap();
            let study = solved.bend_opening_study.unwrap();
            assert_eq!(
                changes(
                    study
                        .steps
                        .iter()
                        .map(|s| s.contacts[1].state == "open")
                        .collect()
                ),
                path.transitions
            );
            let mm = study.steps[n].contacts[1].opening_m * 1000.;
            close(mm, [0.173556, 0.151925, 0.115639][i], 1e-6);
            assert!(mm < path.opening_mm);
            assert!(mm > solved.steps[n].contacts[1].opening_m * 1000.);
        }
    }
}

#[test]
fn bend_study_rotates_in_plant_axes_and_does_not_require_both_bends() {
    let (mut net, _) = example();
    let run = |n: &PipingNetwork| {
        review_with_bend_openings(n, "HIGH", "LOW", 4, 1, &both(46.)[..1])
            .unwrap()
            .bend_opening_study
            .unwrap()
    };
    let a = run(&net);
    let (s, c) = 0.71f64.sin_cos();
    let rotate = |[x, y, z]: [f64; 3]| [c * x - s * y, s * x + c * y, z];
    for n in &mut net.nodes {
        n.position = rotate(n.position);
    }
    let b = run(&net);
    for (p, q) in a.steps.iter().zip(&b.steps) {
        for (x, y) in p.contacts.iter().zip(&q.contacts) {
            assert_eq!(x.state, y.state);
            close(x.normal_kn, y.normal_kn, 1e-8);
            for (u, v) in rotate(x.relative_m).into_iter().zip(y.relative_m) {
                close(u, v, 1e-10);
            }
        }
    }
}

#[test]
fn invalid_opening_inputs_cannot_disappear_from_a_review() {
    let (mut net, _) = example();
    let reject = |n: &PipingNetwork, inputs: &[BendOpening]| {
        review_with_bend_openings(n, "LOW", "HIGH", 2, 1, inputs).unwrap_err()
    };
    for rate in [0., -1., f64::INFINITY, f64::NAN, 1251.] {
        assert!(reject(&net, &both(rate)).contains("positive bend opening"));
    }
    let [mut a, b] = both(46.);
    assert!(reject(&net, &[b, b]).contains("Duplicate"));
    for id in [2, 999] {
        a.node_id = id;
        assert!(reject(&net, &[a]).contains("generated smooth elbow"));
    }
    net.stress_data
        .miter_bends
        .insert(2, piping_ir::MiterBend { joints: 3 });
    assert!(reject(&net, &both(46.)).contains("generated smooth elbow"));
}

#[test]
fn rotation_refinement_uses_a_separate_history_in_both_directions() {
    let (net, _) = example();
    let inputs = both(46.677356);
    let distance = |a: [f64; 3], b: [f64; 3]| (a[0] - b[0]).hypot(a[1] - b[1]).hypot(a[2] - b[2]);
    for (from, to) in [("LOW", "HIGH"), ("HIGH", "LOW")] {
        let run = |n| review_with_bend_openings(&net, from, to, n, 2, &inputs).unwrap();
        let requested = run(16);
        let fine = requested.bend_opening_study.unwrap();
        let coarse = run(8).bend_opening_study.unwrap();
        let check = fine.step_sensitivity.unwrap();
        assert_eq!(check.coarser_steps_per_leg, 8);
        assert_eq!(check.compared_steps, 33);
        let mut maxima = [0_f64; 3];
        let mut changes = 0;
        for (i, row) in coarse.steps.iter().enumerate() {
            let step = &fine.steps[2 * i];
            assert_eq!(step.pressure_pa, row.pressure_pa);
            for (a, b) in step.contacts.iter().zip(&row.contacts) {
                assert_eq!((a.gap_id, a.node_id), (b.gap_id, b.node_id));
                maxima[0] = maxima[0].max(distance(a.relative_m, b.relative_m));
                maxima[1] = maxima[1].max(distance(a.friction_kn, b.friction_kn));
                maxima[2] = maxima[2].max((a.normal_kn - b.normal_kn).abs());
                if a.state != b.state {
                    if changes == 0 {
                        let first = check.first_state_change.as_ref().unwrap();
                        assert_eq!((first.step, first.gap_id), (2 * i, a.gap_id));
                        assert_eq!(
                            (first.coarser_state, first.requested_state),
                            (b.state, a.state)
                        );
                    }
                    changes += 1;
                }
            }
        }
        assert_eq!(check.state_changes, changes);
        assert_eq!(check.first_state_change.is_none(), changes == 0);
        close(check.max_motion_difference_m, maxima[0], 1e-12);
        close(check.max_friction_difference_kn, maxima[1], 1e-9);
        close(check.max_normal_difference_kn, maxima[2], 1e-9);
        assert!(
            (check.max_motion_difference_m
                - requested.step_sensitivity.unwrap().max_motion_difference_m)
                .abs()
                > 1e-10
        );
    }
    for count in [2, 5] {
        let result = review_with_bend_openings(&net, "LOW", "HIGH", count, 1, &inputs).unwrap();
        assert!(result
            .bend_opening_study
            .unwrap()
            .step_sensitivity
            .is_none());
        assert!(result.warnings.iter().any(|w| w.contains("even number")));
    }
}

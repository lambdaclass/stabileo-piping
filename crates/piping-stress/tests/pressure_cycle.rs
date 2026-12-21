//! Independent pressure reversal checks. A single inclined rest has an
//! analytical solution. The two-seat examples use planar and spatial
//! unit-load calculations with independent Coulomb contact laws.
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::{
    pressure_cycle::{review_pressure_cycle, PressureCycle},
    solve_stress, StressOptions,
};
use std::f64::consts::PI;

fn line() -> PipingNetwork {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-contact.json")).unwrap();
    serde_json::from_value(req["network"].clone()).unwrap()
}

struct End {
    x: f64,
    z: f64,
    shear: f64,
    normal: f64,
    state: &'static str,
}

fn cantilever(c: f64, s: f64, lift: f64, pressure_pa: f64, reference: &mut f64) -> End {
    let od = 0.1683_f64;
    let id = od - 2. * 0.00711;
    let area = PI * (od.powi(2) - id.powi(2)) / 4.;
    let bore = PI * id.powi(2) / 4.;
    let inertia = PI * (od.powi(4) - id.powi(4)) / 64.;
    let weight = 5. * 9.80665 * (7850. * area + 998.2 * bore) / 1000.;
    let ka = 200e6 * area / 5.;
    let kb = 3. * 200e6 * inertia / 125.;
    let kn = 1e4 * kb;
    let mu = 0.3;
    let kt = mu * kn;
    let axial = (0.4 * pressure_pa * bore / 1000. + s * (lift - weight / 2.)) / ka;
    let transverse = c * (lift - 3. * weight / 8.) / kb;
    let dx = c * axial - s * transverse;
    let dz = s * axial + c * transverse;
    if dz > 0. {
        *reference = dx;
        return End {
            x: dx,
            z: dz,
            shear: 0.,
            normal: 0.,
            state: "open",
        };
    }
    let cxx = c * c / ka + s * s / kb;
    let cxz = c * s * (1. / ka - 1. / kb);
    let czz = s * s / ka + c * c / kb;
    // Eliminate the normal spring: N = n0 + n1*T. Solve the two
    // Coulomb inequalities explicitly for the interval of feasible T.
    let n0 = -dz / (czz + 1. / kn);
    let n1 = -cxz / (czz + 1. / kn);
    let trial = (*reference - dx - cxz * n0) / (cxx + cxz * n1 + 1. / kt);
    let shear = trial.clamp(-mu * n0 / (1. + mu * n1), mu * n0 / (1. - mu * n1));
    let normal = n0 + n1 * shear;
    let x = dx + cxx * shear + cxz * normal;
    let state = if trial == shear {
        "stick"
    } else {
        let next = x + shear / kt;
        assert!(shear * (next - *reference) < 0.);
        *reference = next;
        "slide"
    };
    End {
        x,
        z: -normal / kn,
        shear,
        normal,
        state,
    }
}

fn close(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() <= tol, "{a} vs {b}, tolerance {tol}");
}

#[test]
fn pressure_reversal_tracks_shear_and_reseating_on_both_grids() {
    for (c, s, lift, high) in [(1., 0., 0., 1e6), (0.8, 0.6, 0.85, 8e6)] {
        let mut n = line();
        n.nodes[1].position = [5. * c, 0., 5. * s];
        n.nodes[1].external_load_kn = Some([0., 0., lift, 0., 0., 0.]);
        n.conditions[1].pressure_pa = high;
        for (from, to, p0, p1) in [("LOW", "HIGH", 1e4, high), ("HIGH", "LOW", high, 1e4)] {
            for count in [8, 32] {
                let path = review_pressure_cycle(&n, from, to, count, 2).unwrap();
                assert_eq!(path.steps.len(), 4 * count + 1);
                let mut reference = 0.;
                for (i, step) in path.steps.iter().enumerate() {
                    let k = i % (2 * count);
                    let factor = if k <= count { k } else { 2 * count - k } as f64 / count as f64;
                    close(step.factor, factor, 1e-14);
                    let p = (1. - factor) * p0 + factor * p1;
                    close(step.pressure_pa, p, 1e-8);
                    let target = cantilever(c, s, lift, p, &mut reference);
                    assert_eq!(step.contacts.len(), 1);
                    let g = &step.contacts[0];
                    assert_eq!(g.node_id, 2);
                    assert_eq!(g.normal, [0., 0., 1.]);
                    assert_eq!(
                        g.state, target.state,
                        "{from} step {i} of {count} with sin = {s}"
                    );
                    close(g.normal_kn, target.normal, 1e-8);
                    close(g.limit_kn, 0.3 * target.normal, 1e-8);
                    close(g.friction_kn[0], target.shear, 1e-8);
                    close(g.friction_kn[1].hypot(g.friction_kn[2]), 0., 1e-8);
                    close(g.relative_m[0], target.x, 1e-10);
                    close(g.relative_m[1], 0., 1e-10);
                    close(g.relative_m[2], target.z, 1e-10);
                    close(g.opening_m, target.z.max(0.), 1e-10);
                }
                if s > 0. {
                    // In either direction there is at least one return to contact.
                    let mut reclosed = 0;
                    for pair in path.steps.windows(2) {
                        let (before, after) = (&pair[0].contacts[0], &pair[1].contacts[0]);
                        if before.state == "open" && after.state != "open" {
                            reclosed += 1;
                            assert!(after.friction_kn[0] > 0.);
                        }
                    }
                    assert_eq!(reclosed, 2);
                }
            }
        }
    }
}

#[test]
fn nonzero_drag_range_does_not_clear_a_zero_static_displacement_range() {
    let mut n = line();
    n.conditions.truncate(2);
    n.stress_data.cases.remove("LIFT");
    let path = review_pressure_cycle(&n, "LOW", "HIGH", 8, 1).unwrap();
    let start = &path.steps[0].contacts[0];
    let peak = &path.steps[8].contacts[0];
    let end = &path.steps[16].contacts[0];
    assert_eq!(start.state, "stick");
    assert!(peak.friction_kn[0] < -0.25 && end.friction_kn[0] > 0.25);
    assert!(end.relative_m[0] > start.relative_m[0]);
    let value = serde_json::to_value(&path).unwrap();
    let change = &value["cycleSummaries"][0]["contacts"][0];
    close(
        change["residualM"][0].as_f64().unwrap(),
        end.relative_m[0] - start.relative_m[0],
        1e-14,
    );
    close(
        change["frictionChangeKn"][0].as_f64().unwrap(),
        end.friction_kn[0] - start.friction_kn[0],
        1e-14,
    );
    let grid = &value["stepSensitivity"];
    assert_eq!(grid["coarserStepsPerLeg"], 4);
    assert_eq!(grid["comparedSteps"], 9);
    for key in [
        "maxMotionDifferenceM",
        "maxFrictionDifferenceKn",
        "maxNormalDifferenceKn",
        "stateChanges",
    ] {
        assert!(grid[key].is_number(), "{key}");
    }
    for key in ["passed", "verified", "certificate", "maxRatioUpperBound"] {
        assert!(value.get(key).is_none());
    }
    let result = solve_stress(
        &n,
        &StressOptions {
            enable_bourdon: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(result.converged && result.max_ratio < 1.);
    close(result.condition_ranges[0].edges[0].se_mpa, 0., 1e-7);
    assert!(!result.passed && !result.ranges_verified() && !result.condition_ranges[0].verified);
    assert!(result.certificate.max_ratio_upper_bound.is_none());
    assert!(result.edges[0].governing_ratio_upper_bound.is_none());
}

#[test]
fn uniform_pressure_path_rejects_ambiguous_inputs_and_honors_zero_friction() {
    let mut n = line();
    for (a, b, m, k) in [
        ("LOW", "HIGH", 1, 1),
        ("LOW", "HIGH", 33, 1),
        ("LOW", "HIGH", 8, 0),
        ("LOW", "HIGH", 8, 5),
        ("LOW", "LOW", 8, 1),
        ("HIGH", "LIFT", 8, 1),
        ("LOW", "missing", 8, 1),
        ("LOW", "LIFT", 8, 1),
    ] {
        assert!(review_pressure_cycle(&n, a, b, m, k).is_err());
    }
    let run = |net: &PipingNetwork| review_pressure_cycle(net, "LOW", "HIGH", 8, 1);
    for id in ["LOW", "HIGH"] {
        n.stress_data
            .cases
            .entry(id.into())
            .or_default()
            .friction_multiplier = Some(0.);
    }
    let smooth = run(&n).unwrap();
    for step in &smooth.steps {
        let g = &step.contacts[0];
        assert_eq!(g.state, "frictionless");
        assert_eq!(g.friction_kn, [0.; 3]);
        assert_eq!(g.limit_kn, 0.);
    }
    assert_eq!(
        smooth.steps[0].contacts[0].relative_m,
        smooth.steps[16].contacts[0].relative_m
    );
    n.stress_data
        .cases
        .get_mut("HIGH")
        .unwrap()
        .friction_multiplier = Some(1.);
    assert!(run(&n).is_err());
    n.stress_data.cases.clear();
    n.conditions[1].temperature_c = 121.;
    assert!(run(&n).is_err());
    n.conditions[1].temperature_c = 21.;
    n.conditions[1].pressure_pa = -1.;
    assert!(run(&n).is_err());
    n.conditions[1].pressure_pa = 1e6;
    n.nodes[1].support = SupportKind::Free;
    assert!(run(&n).is_err());
}

#[test]
fn invalid_or_unsupported_inputs_are_not_dropped_to_make_a_path() {
    let reject = |net: &PipingNetwork, reason: &str| {
        let message = review_pressure_cycle(net, "LOW", "HIGH", 8, 1).unwrap_err();
        assert!(message.contains(reason), "{message}");
    };
    let mut n = line();
    n.conditions.push(n.conditions[0].clone());
    reject(&n, "Expected one operating condition");
    let mut n = line();
    n.nodes[1].support = SupportKind::Guide {
        clearance_m: -0.001,
        friction: 0.3,
    };
    reject(&n, "clearance");
    n.nodes[1].support = SupportKind::Rest { friction: -0.3 };
    reject(&n, "friction");
    let mut n = line();
    n.stress_data.bilinear_stops.insert(
        2,
        vec![piping_ir::BilinearStop {
            dof: 0,
            yield_load: Some(5.),
            second_stiffness: 10.,
        }],
    );
    reject(&n, "bilinear");
    let mut n = line();
    for id in ["LOW", "HIGH"] {
        n.stress_data
            .cases
            .entry(id.into())
            .or_default()
            .loads
            .insert(999, [0.; 6]);
    }
    reject(&n, "N999");
    let mut n = line();
    n.stress_data
        .cases
        .entry("HIGH".into())
        .or_default()
        .edges
        .insert(
            1,
            piping_ir::StressEdgeCase {
                temperature_c: 21.,
                pressure_pa: 1e6,
                thermal_strain: None,
            },
        );
    reject(&n, "per-edge");
}

#[test]
fn pressure_elbow_rebuilds_bend_compliance_and_reports_motion_relative_to_the_seat() {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-rests.json")).unwrap();
    let n: PipingNetwork = serde_json::from_value(req["network"].clone()).unwrap();
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("data/pressure_rests.json")).unwrap();
    // Gravity and out-of-plane response are independent of the two sliding
    // directions in this planar example. Normal reactions at both endpoints
    // must follow the current pressure even after a reversal.
    for (a, b) in [("COLD_LOW", "COLD_HIGH"), ("COLD_HIGH", "COLD_LOW")] {
        let path = review_pressure_cycle(&n, a, b, 8, 1).unwrap();
        assert_eq!(path.stress_ranges.len(), 3);
        for step in &path.steps {
            assert_eq!(step.motions.len(), 4);
            assert_eq!(step.stresses.len(), 3);
            // A trimmed elbow uses its actual arc midpoint, and a prescribed
            // seat offset belongs only to the relative contact reading.
            assert_eq!(step.motions[2].node_id, 3);
            assert_ne!(step.motions[2].displacement_m, [0.; 3]);
            close(
                step.motions[3].displacement_m[0] - step.contacts[1].relative_m[0],
                0.0022,
                1e-10,
            );
        }
        for (index, id) in [(0, a), (8, b), (16, a)] {
            let target = &reference["states"][id]["ope"];
            assert_eq!(path.steps[index].contacts.len(), 2);
            for (j, g) in path.steps[index].contacts.iter().enumerate() {
                assert_eq!(g.node_id, [2, 4][j]);
                close(g.normal_kn, target["force"][j][2].as_f64().unwrap(), 1e-8);
                let shear = g.friction_kn[0].hypot(g.friction_kn[1]);
                assert!(shear <= g.limit_kn + 1e-8);
                if index == 0 {
                    for axis in 0..2 {
                        let seat = if j == 1 && axis == 0 { 0.0022 } else { 0. };
                        close(
                            g.relative_m[axis],
                            target["motion"][j][axis].as_f64().unwrap() - seat,
                            1e-10,
                        );
                        close(
                            g.friction_kn[axis],
                            target["force"][j][axis].as_f64().unwrap(),
                            1e-8,
                        );
                    }
                }
            }
        }
    }
}

#[derive(serde::Deserialize)]
struct ReferencePath {
    steps_per_leg: usize,
    steps: Vec<ReferenceStep>,
}

#[derive(serde::Deserialize)]
struct ReferenceStep {
    pressure_kpa: f64,
    contacts: [ReferenceContact; 2],
    peak: Option<[f64; 4]>,
}

#[derive(serde::Deserialize)]
struct ReferenceContact {
    state: String,
    normal: f64,
    shear: [f64; 2],
    motion: [f64; 3],
}

fn compare_two_seats(path: &PressureCycle, reference: &ReferencePath, nodes: [usize; 2]) {
    let count = reference.steps_per_leg;
    let from = &path.from_condition;
    assert_eq!(reference.steps.len(), 4 * count + 1);
    assert_eq!(path.steps.len(), reference.steps.len());
    for (i, (step, expected)) in path.steps.iter().zip(&reference.steps).enumerate() {
        close(step.pressure_pa, expected.pressure_kpa * 1000., 1e-8);
        assert_eq!(step.contacts.len(), 2);
        for (j, (g, r)) in step.contacts.iter().zip(&expected.contacts).enumerate() {
            assert_eq!(g.node_id, nodes[j]);
            assert_eq!(
                g.state, r.state,
                "{from} step {i} of {count}, N{}",
                g.node_id
            );
            close(g.normal_kn, r.normal, 1e-8);
            close(g.limit_kn, r.normal * [0.3, 0.25][j], 1e-8);
            close(g.opening_m, r.motion[2].max(0.), 1e-10);
            assert_eq!(g.normal, [0., 0., 1.]);
            if r.state == "open" {
                assert!(g.opening_m > 0.);
                assert_eq!(g.normal_kn, 0.);
                assert_eq!(g.friction_kn, [0.; 3]);
            } else {
                assert_eq!(g.opening_m, 0.);
            }
            for axis in 0..3 {
                close(g.relative_m[axis], r.motion[axis], 1e-10);
                close(
                    g.friction_kn[axis],
                    r.shear.get(axis).copied().unwrap_or(0.),
                    1e-8,
                );
            }
        }
    }
    assert_eq!(path.cycle_summaries.len(), 2);
    for (k, cycle) in path.cycle_summaries.iter().enumerate() {
        let start = &reference.steps[2 * k * count].contacts;
        let end = &reference.steps[2 * (k + 1) * count].contacts;
        assert_eq!(cycle.cycle, k + 1);
        assert_eq!(cycle.contacts.len(), 2);
        for (j, c) in cycle.contacts.iter().enumerate() {
            assert_eq!(c.node_id, nodes[j]);
            assert_eq!(c.gap_id, path.steps[0].contacts[j].gap_id);
            for axis in 0..3 {
                close(
                    c.residual_m[axis],
                    end[j].motion[axis] - start[j].motion[axis],
                    2e-10,
                );
            }
            for axis in 0..2 {
                close(
                    c.friction_change_kn[axis],
                    end[j].shear[axis] - start[j].shear[axis],
                    2e-8,
                );
            }
            assert_eq!(c.friction_change_kn[2], 0.);
        }
    }
}

#[test]
fn two_seat_reversals_follow_independent_disc_minimization_on_both_grids() {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-rests.json")).unwrap();
    let n: PipingNetwork = serde_json::from_value(req["network"].clone()).unwrap();
    let paths: Vec<ReferencePath> =
        serde_json::from_str(include_str!("data/pressure_cycle.json")).unwrap();
    assert_eq!(paths.len(), 4);
    for (index, reference) in paths.iter().enumerate() {
        let count = reference.steps_per_leg;
        assert_eq!(count, [8, 16][index % 2]);
        let (from, to) = if index < 2 {
            ("COLD_LOW", "COLD_HIGH")
        } else {
            ("COLD_HIGH", "COLD_LOW")
        };
        let path = review_pressure_cycle(&n, from, to, count, 2).unwrap();
        compare_two_seats(&path, reference, [2, 4]);
        // Independently measured on the two reference grids. The shear vectors
        // turn through the pressure cycle and one classification changes on
        // refinement in the low-first path, despite matching normal forces.
        if count == 16 {
            let check = path.step_sensitivity.unwrap();
            assert_eq!(check.coarser_steps_per_leg, 8);
            assert_eq!(check.compared_steps, 33);
            let (motion, shear, changes) = if index < 2 {
                (2.911313e-6, 0.011239282, 1)
            } else {
                (5.177489e-6, 0.011379684, 0)
            };
            close(check.max_motion_difference_m, motion, 2e-10);
            close(check.max_friction_difference_kn, shear, 2e-8);
            close(check.max_normal_difference_kn, 0., 2e-8);
            assert_eq!(check.state_changes, changes);
            if changes > 0 {
                let first = check.first_state_change.unwrap();
                assert_eq!((first.node_id, first.step), (4, 10));
                assert_eq!(first.gap_id, path.steps[10].contacts[1].gap_id);
                assert_eq!(
                    (first.coarser_state, first.requested_state),
                    ("stick", "slide")
                );
            } else {
                assert!(check.first_state_change.is_none());
            }
        }
    }
}

#[test]
fn unavailable_half_grid_is_explicit_and_never_resamples_the_requested_path() {
    for count in [2, 3, 7] {
        let path = review_pressure_cycle(&line(), "LOW", "HIGH", count, 1).unwrap();
        assert_eq!(path.steps.len(), 2 * count + 1);
        assert!(path.step_sensitivity.is_none());
        assert!(path.warnings.iter().any(|w| w.contains("coarser")));
        assert!(serde_json::to_value(path)
            .unwrap()
            .get("stepSensitivity")
            .is_none());
    }
}

#[test]
fn spatial_riser_releases_and_reseats_with_coupled_normals_and_two_axis_drag() {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-3d.json")).unwrap();
    let n: PipingNetwork = serde_json::from_value(req["network"].clone()).unwrap();
    let paths: Vec<ReferencePath> =
        serde_json::from_str(include_str!("data/pressure_3d.json")).unwrap();
    assert_eq!(paths.len(), 4);
    for (index, reference) in paths.iter().enumerate() {
        let count = reference.steps_per_leg;
        assert_eq!(count, [8, 16][index % 2]);
        let (from, to) = if index < 2 {
            ("LOW", "HIGH")
        } else {
            ("HIGH", "LOW")
        };
        let path = review_pressure_cycle(&n, from, to, count, 2).unwrap();
        compare_two_seats(&path, reference, [2, 5]);
        // The lower rest keeps sliding. The upper one lifts twice, and
        // returns to the cone from the last free position each time.
        assert!(path.steps.iter().all(|s| s.contacts[0].state == "slide"));
        assert!(path.steps.iter().any(|s| s.contacts[1].state == "stick"));
        let mut lifted = 0;
        let mut reseated = 0;
        for pair in path.steps.windows(2) {
            let (a, b) = (&pair[0].contacts[1], &pair[1].contacts[1]);
            if a.state != "open" && b.state == "open" {
                lifted += 1;
            }
            if a.state == "open" && b.state != "open" {
                reseated += 1;
                assert_eq!(b.state, "slide");
                let [tx, ty, _] = b.friction_kn;
                assert!(tx > 0. && ty > 0.);
                close(tx.hypot(ty), b.limit_kn, 1e-8);
                assert!(
                    tx * (b.relative_m[0] - a.relative_m[0])
                        + ty * (b.relative_m[1] - a.relative_m[1])
                        < 0.
                );
            }
        }
        assert_eq!((lifted, reseated), (2, 2));
        if count == 16 {
            // Independent maxima over shared samples. Here normal force
            // is sensitive to tangential history, even with identical states.
            let check = path.step_sensitivity.unwrap();
            let (motion, shear, normal) = if index < 2 {
                (4.646492e-6, 0.018156925, 0.025527628)
            } else {
                (1.326183e-6, 0.004788229, 0.006248824)
            };
            assert_eq!(check.compared_steps, 33);
            assert_eq!(check.state_changes, 0);
            assert!(check.first_state_change.is_none());
            close(check.max_motion_difference_m, motion, 2e-10);
            close(check.max_friction_difference_kn, shear, 2e-8);
            close(check.max_normal_difference_kn, normal, 2e-8);
        }
    }
}

#[path = "pressure_cycle/bend.rs"]
mod bend;

#[path = "pressure_cycle/nominal.rs"]
mod nominal;

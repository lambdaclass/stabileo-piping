//! Riser between two clearance guides with friction on their side faces, plus a rest.
//! The expected values come from experimental/support-validation/reference.py, which
//! enumerates every contact pattern at each load increment from unit-load integrals.
//! See docs/SUPPORT_CONTACT_VALIDATION.md.
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::{
    pressure_cycle::{review_pressure_cycle, PressureStep},
    review_load_path, solve_stress, LoadPathHistory, StressOptions,
};
use serde::Deserialize;

// Fixed before the first comparison: the limits of the earlier two-rest references.
const FORCE_KN: f64 = 1e-8;
const MOTION_M: f64 = 1e-10;
const MU: [f64; 3] = [0.3, 0.5, 0.5];
const NODES: [usize; 3] = [2, 4, 5];

#[derive(Deserialize)]
struct Reference {
    pressure: Case,
    moving: Case,
    first_load: Run,
    friction_limit: Case,
    static_friction: Step,
}

#[derive(Deserialize)]
struct Case {
    /// Displacement of [N2 X, N2 Z, N4 X, N4 Z, N5 X, N5 Z] per unit force, m/kN.
    flexibility: [[f64; 6]; 6],
    gravity: [f64; 6],
    points: [f64; 6],
    normal_stiffness: [f64; 3],
    runs: Vec<Run>,
    #[serde(default)]
    control: Vec<Step>,
}

#[derive(Deserialize)]
struct Run {
    #[serde(default)]
    from: String,
    #[serde(default)]
    to: String,
    steps_per_leg: usize,
    #[serde(default)]
    strain: [f64; 2],
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    factor: f64,
    /// Anchor force X, force Z and moment about Y on the pipe.
    anchor: [f64; 3],
    contacts: [Contact; 3],
}

/// Touching face (sign of its normal, 0 when open), state, force on the pipe X and Z,
/// pipe motion relative to the seat X and Z.
#[derive(Deserialize)]
struct Contact(i8, String, f64, f64, f64, f64);

fn reference() -> Reference {
    serde_json::from_str(include_str!(
        "../../../experimental/support-validation/reference.json"
    ))
    .unwrap()
}

fn network(text: &str) -> PipingNetwork {
    let request: serde_json::Value = serde_json::from_str(text).unwrap();
    serde_json::from_value(request["network"].clone()).unwrap()
}

fn pressure_network() -> PipingNetwork {
    network(include_str!(
        "../../../experimental/support-validation/pressure-guides.json"
    ))
}

/// Clearance and seat position (X, Z) of the three supports.
fn seats(net: &PipingNetwork) -> [(f64, [f64; 2]); 3] {
    NODES.map(|id| {
        let n = net.node(id).unwrap();
        let gap = match n.support {
            SupportKind::Guide { clearance_m, .. } => clearance_m,
            _ => 0.,
        };
        let d = n.imposed_displacement_m.unwrap_or_default();
        (gap, [d[0], d[2]])
    })
}

/// Largest differences between an engine history and a reference history.
#[derive(Debug, Default)]
struct Difference {
    force_kn: f64,
    motion_m: f64,
    states: usize,
}

impl Difference {
    fn accepted(&self) -> bool {
        self.states == 0 && self.force_kn <= FORCE_KN && self.motion_m <= MOTION_M
    }
    fn force(&mut self, a: f64, b: f64) {
        assert!(a.is_finite() && b.is_finite());
        self.force_kn = self.force_kn.max((a - b).abs());
    }
    fn motion(&mut self, a: f64, b: f64) {
        assert!(a.is_finite() && b.is_finite());
        self.motion_m = self.motion_m.max((a - b).abs());
    }
}

/// A repeated normal must not silently replace a missing face.
fn check_faces(rows: impl Iterator<Item = (usize, [f64; 3])>) {
    let mut expected = vec![(2, [0., 0., 1.])];
    for id in [4, 5] {
        for sign in [-1., 1.] {
            expected.extend([(id, [sign, 0., 0.]), (id, [0., sign, 0.])]);
        }
    }
    for row in rows {
        let i = expected
            .iter()
            .position(|&e| e == row)
            .expect("unexpected or duplicate face");
        expected.swap_remove(i);
    }
    assert!(expected.is_empty(), "missing faces: {expected:?}");
}

/// The rest, the four X faces and the four Y faces, at every step.
fn compare(steps: &[PressureStep], expected: &[Step], net: &PipingNetwork) -> Difference {
    assert_eq!(steps.len(), expected.len());
    let mut d = Difference::default();
    for (step, target) in steps.iter().zip(expected) {
        assert!((step.factor - target.factor).abs() < 1e-14);
        check_faces(step.contacts.iter().map(|c| (c.node_id, c.normal)));
        for (i, (Contact(face, state, fx, fz, ux, uz), (gap, _))) in
            target.contacts.iter().zip(seats(net)).enumerate()
        {
            for c in step.contacts.iter().filter(|c| c.node_id == NODES[i]) {
                let [nx, ny, nz] = c.normal;
                let touching = ny == 0. && nx + nz == f64::from(*face);
                let (want, force) = if touching {
                    (state.as_str(), [*fx, 0., *fz])
                } else {
                    ("open", [0.; 3])
                };
                d.states += usize::from(c.state != want);
                for axis in 0..3 {
                    d.force(
                        c.normal_kn * c.normal[axis] + c.friction_kn[axis],
                        force[axis],
                    );
                    d.motion(c.relative_m[axis], [*ux, 0., *uz][axis]);
                }
                let normal = (nx * force[0] + nz * force[2]).max(0.);
                d.force(c.limit_kn, MU[i] * normal);
                let opening = if touching {
                    0.
                } else {
                    gap + nx * ux + nz * uz
                };
                d.motion(c.opening_m, opening);
            }
        }
    }
    d
}

/// Every signed force, motion, opening and state over the whole cycle, in both orders.
#[test]
fn clearance_guides_with_face_friction_follow_the_enumerated_pressure_cycle() {
    let (net, reference) = (pressure_network(), reference().pressure);
    assert_eq!(reference.runs.len(), 4);
    for run in &reference.runs {
        let path = review_pressure_cycle(&net, &run.from, &run.to, run.steps_per_leg, 2).unwrap();
        let d = compare(&path.steps, &run.steps, &net);
        println!(
            "{} to {}, {} steps per leg: {d:?}",
            run.from, run.to, run.steps_per_leg
        );
        assert!(d.accepted(), "{d:?}");
    }
}

/// Put the ENGINE's contact forces on the independent elastic line. Its motions must
/// follow, which checks equilibrium without using the reference contact solution.
#[test]
fn engine_forces_and_motions_are_in_equilibrium_on_the_independent_line() {
    let (net, reference) = (pressure_network(), reference().pressure);
    let mut worst = 0_f64;
    for run in &reference.runs {
        let path = review_pressure_cycle(&net, &run.from, &run.to, run.steps_per_leg, 2).unwrap();
        for step in &path.steps {
            let mut force = [0.; 6];
            for c in &step.contacts {
                let i = NODES.iter().position(|&n| n == c.node_id).unwrap();
                force[2 * i] += c.normal_kn * c.normal[0] + c.friction_kn[0];
                force[2 * i + 1] += c.normal_kn * c.normal[2] + c.friction_kn[2];
            }
            let strain = run.strain[0] + step.factor * (run.strain[1] - run.strain[0]);
            for (i, node) in NODES.iter().enumerate() {
                let motion = step.motions.iter().find(|m| m.node_id == *node).unwrap();
                for (axis, k) in [(0, 2 * i), (2, 2 * i + 1)] {
                    let elastic: f64 = (0..6).map(|j| reference.flexibility[k][j] * force[j]).sum();
                    let expected = reference.gravity[k] + strain * reference.points[k] + elastic;
                    worst = worst.max((motion.displacement_m[axis] - expected).abs());
                }
            }
        }
    }
    println!("largest elastic residual {worst:e} m");
    assert!(worst <= MOTION_M, "{worst}");
}

/// The static operating solve is the first sample of each cycle. It exposes the anchor.
#[test]
fn anchor_reaction_closes_global_equilibrium_at_both_pressures() {
    let (net, reference) = (pressure_network(), reference().pressure);
    let opts = StressOptions {
        enable_bourdon: true,
        ..Default::default()
    };
    let result = solve_stress(&net, &opts).unwrap();
    assert!(result.converged, "{:?}", result.warnings);
    for run in reference.runs.iter().filter(|r| r.steps_per_leg == 8) {
        let first = &run.steps[0];
        let rows = &result
            .condition_reactions
            .iter()
            .find(|c| c.condition_id == run.from)
            .unwrap()
            .reactions;
        let at = |id: usize| rows.iter().find(|r| r.node_id == id).unwrap();
        let anchor = at(1);
        let [x, z, moment] = first.anchor;
        for (name, got, want) in [
            ("anchor X", anchor.ope_force_kn[0], x),
            ("anchor Y", anchor.ope_force_kn[1], 0.),
            ("anchor Z", anchor.ope_force_kn[2], z),
            ("anchor MX", anchor.ope_moment_knm[0], 0.),
            ("anchor MY", anchor.ope_moment_knm[1], moment),
            ("anchor MZ", anchor.ope_moment_knm[2], 0.),
        ] {
            println!("{} {name}: engine {got:.9}, statics {want:.9}", run.from);
            assert!(
                (got - want).abs() <= FORCE_KN,
                "{} {name}: {got} vs {want}",
                run.from
            );
        }
        for (id, Contact(_, _, fx, fz, _, _)) in NODES.iter().zip(&first.contacts) {
            let f = at(*id).ope_force_kn;
            assert!(
                (f[0] - fx).abs() <= FORCE_KN && (f[2] - fz).abs() <= FORCE_KN,
                "N{id}: {f:?}"
            );
        }
    }
}

/// States, normal travel and normal force. This history has no friction force output.
fn compare_moving(
    path: &LoadPathHistory,
    expected: &[Step],
    net: &PipingNetwork,
    kn: [f64; 3],
) -> Difference {
    assert_eq!(path.steps.len(), expected.len());
    let mut d = Difference::default();
    for (step, target) in path.steps.iter().zip(expected) {
        assert!((step.factor - target.factor).abs() < 1e-14);
        check_faces(step.contacts.iter().map(|c| (c.node_id, c.normal)));
        for (i, (Contact(face, state, fx, fz, ux, uz), (gap, _))) in
            target.contacts.iter().zip(seats(net)).enumerate()
        {
            for c in step.contacts.iter().filter(|c| c.node_id == NODES[i]) {
                let [nx, ny, nz] = c.normal;
                let touching = ny == 0. && nx + nz == f64::from(*face);
                d.states += usize::from(c.closed != touching);
                d.states += usize::from(c.sliding != (touching && state == "slide"));
                let travel = nx * ux + nz * uz;
                d.motion(c.relative_m, travel);
                d.motion(c.opening_m, if touching { 0. } else { gap + travel });
                // The support spring law turns normal travel into the normal force.
                let normal = kn[i] * (-c.relative_m - gap).max(0.);
                d.force(normal, if touching { nx * fx + nz * fz } else { 0. });
            }
        }
    }
    d
}

fn check_moving_guides(n: usize) {
    let net = network(include_str!(
        "../../../experimental/support-validation/moving-guides.json"
    ));
    let reference = reference().moving;
    let run = reference
        .runs
        .iter()
        .find(|r| r.steps_per_leg == n)
        .unwrap();
    let path = review_load_path(&net, "HOT", n, 2).unwrap();
    let d = compare_moving(&path, &run.steps, &net, reference.normal_stiffness);
    println!("moving guides, {n} steps per leg: {d:?}");
    assert!(d.accepted(), "{d:?}");
}

#[test]
fn moving_guides_lift_reseat_and_cross_their_clearance_as_enumerated() {
    check_moving_guides(8);
}

/// The first unloading step previously failed to settle at this resolution.
#[test]
fn moving_guides_converge_at_sixteen_steps_per_leg() {
    check_moving_guides(16);
}

#[test]
fn first_load_on_two_rough_guides_converges() {
    let net = network(include_str!(
        "../../../experimental/support-validation/defect-first-load.json"
    ));
    let run = reference().first_load;
    let path = review_pressure_cycle(&net, &run.from, &run.to, run.steps_per_leg, 1).unwrap();
    let d = compare(&path.steps, &run.steps, &net);
    assert!(d.accepted(), "{d:?}");
}

/// N4 should stick at step 12, even though it slid earlier.
#[test]
fn sliding_requires_friction_at_its_limit() {
    let net = network(include_str!(
        "../../../experimental/support-validation/defect-friction-limit.json"
    ));
    let case = reference().friction_limit;
    let run = &case.runs[0];
    let path = review_load_path(&net, "HOT", run.steps_per_leg, 1).unwrap();
    let d = compare_moving(&path, &run.steps, &net, case.normal_stiffness);
    assert!(d.accepted(), "{d:?}");
}

/// A stalled iteration used to pass with N4 shear above the Coulomb limit.
#[test]
fn converged_design_solve_respects_the_friction_limit() {
    let net = network(include_str!(
        "../../../experimental/support-validation/defect-static-friction.json"
    ));
    let opts = StressOptions {
        enable_bourdon: true,
        ..Default::default()
    };
    let result = solve_stress(&net, &opts).unwrap();
    assert!(result.converged, "{:?}", result.warnings);
    let expected = reference().static_friction;
    for (id, Contact(_, _, fx, fz, _, _)) in NODES.iter().zip(&expected.contacts) {
        let f = result
            .reactions
            .iter()
            .find(|r| r.node_id == *id)
            .unwrap()
            .ope_force_kn;
        assert!(
            (f[0] - fx).abs() <= FORCE_KN
                && f[1].abs() <= FORCE_KN
                && (f[2] - fz).abs() <= FORCE_KN,
            "N{id}: {f:?}"
        );
        if *id == 4 {
            let limit = 0.5 * f[0].abs();
            println!("N4 friction {:.5} kN, limit {limit:.5} kN", f[2]);
            assert!(f[1].hypot(f[2]) <= limit + FORCE_KN);
        }
    }
}

/// Adverse control. The same comparison must reject a reference that returns the slider
/// positions to zero at each reversal, and an engine model with one clearance 10 micrometres off.
#[test]
fn lost_friction_memory_or_a_small_clearance_error_is_rejected() {
    let (net, reference) = (pressure_network(), reference().pressure);
    let run = reference
        .runs
        .iter()
        .find(|r| r.from == "LOW" && r.steps_per_leg == 16)
        .unwrap();
    let path = review_pressure_cycle(&net, "LOW", "HIGH", 16, 2).unwrap();
    // Identical up to the first reversal, so only memory separates the two references.
    assert!(compare(&path.steps[..17], &reference.control[..17], &net).accepted());
    let forgot = compare(&path.steps, &reference.control, &net);
    println!("friction memory dropped: {forgot:?}");
    assert!(
        !forgot.accepted() && forgot.force_kn > 1e4 * FORCE_KN,
        "{forgot:?}"
    );

    let mut shifted = net.clone();
    let upper = shifted.nodes.iter_mut().find(|n| n.id == 5).unwrap();
    let SupportKind::Guide { clearance_m, .. } = &mut upper.support else {
        panic!("guide")
    };
    *clearance_m += 1e-5;
    let path = review_pressure_cycle(&shifted, "LOW", "HIGH", 16, 2).unwrap();
    let wrong = compare(&path.steps, &run.steps, &net);
    println!("upper clearance +10 um: {wrong:?}");
    assert!(
        !wrong.accepted() && wrong.force_kn > 1e4 * FORCE_KN,
        "{wrong:?}"
    );
}

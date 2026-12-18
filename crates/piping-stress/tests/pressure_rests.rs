//! Independent virtual-work and two-disc friction solution for the pressure elbow.
//! Regenerate the reference with tests/data/pressure_rests.py (NumPy).
use piping_ir::PipingNetwork;
use piping_stress::{solve_stress, StressOptions, SustainedSupportState};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Request {
    network: PipingNetwork,
    options: StressOptions,
}

#[derive(Deserialize)]
struct State {
    state: [String; 2],
    force: [[f64; 3]; 2],
    motion: [[f64; 3]; 2],
}

#[derive(Deserialize)]
struct Condition {
    sus: State,
    held: State,
    ope: State,
}

#[derive(Deserialize)]
struct Pair {
    a: String,
    b: String,
    equal_pressure: bool,
    installed: [f64; 3],
    held: [f64; 3],
}

#[derive(Deserialize)]
struct Reference {
    states: BTreeMap<String, Condition>,
    pairs: Vec<Pair>,
}

fn request() -> Request {
    serde_json::from_str(include_str!("../../../docs/examples/pressure-rests.json")).unwrap()
}

fn near(name: &str, actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{name}: expected {expected}, got {actual}"
    );
}

#[test]
fn moving_rests_match_independent_contact_and_displacement_stress_ranges() {
    let reference: Reference =
        serde_json::from_str(include_str!("data/pressure_rests.json")).unwrap();
    let Request {
        mut network,
        options,
    } = request();
    for _ in 0..2 {
        let result = solve_stress(&network, &options).unwrap();
        assert!(result.converged && result.used_nonlinear_contact);
        assert!(result.max_ratio < 1. && !result.passed);
        assert_eq!(result.condition_reactions.len(), 5);
        assert_eq!(result.condition_displacements.len(), 5);
        for (id, expected) in &reference.states {
            let reactions = result
                .condition_reactions
                .iter()
                .find(|r| r.condition_id == *id)
                .unwrap();
            let motions = result
                .condition_displacements
                .iter()
                .find(|d| d.condition_id == *id)
                .unwrap();
            for (i, (node, mu)) in [(2, 0.30), (4, 0.25)].into_iter().enumerate() {
                let r = reactions
                    .reactions
                    .iter()
                    .find(|r| r.node_id == node)
                    .unwrap();
                let d = motions
                    .displacements
                    .iter()
                    .find(|d| d.node_id == node)
                    .unwrap();
                for (case, target, force, motion) in [
                    ("SUS", &expected.sus, r.sus_force_kn, d.sus),
                    ("OPE", &expected.ope, r.ope_force_kn, d.ope),
                    (
                        "held",
                        &expected.held,
                        r.sus_held_force_kn.unwrap_or(r.sus_force_kn),
                        d.sus_held.unwrap_or(d.sus),
                    ),
                ] {
                    let label = format!("{id} {case} N{node}");
                    for axis in 0..3 {
                        near(
                            &format!("{label} F{axis} [kN]"),
                            force[axis],
                            target.force[i][axis],
                            1e-8,
                        );
                        near(
                            &format!("{label} U{axis} [m]"),
                            motion.translation_m[axis],
                            target.motion[i][axis],
                            1e-10,
                        );
                    }
                    let [x, y, z] = force;
                    let drag = x.hypot(y);
                    let actual = if z.abs() < 1e-8 {
                        // The prescribed held state keeps the support inactive even if the pipe sags.
                        assert!(drag < 1e-8 && (case == "held" || motion.translation_m[2] > 0.));
                        "open"
                    } else {
                        assert!(z > 0. && drag <= mu * z + 1e-8);
                        if drag < mu * z - 1e-8 {
                            "stick"
                        } else {
                            "slide"
                        }
                    };
                    assert_eq!(actual, target.state[i], "{label}");
                }
            }
        }
        assert_eq!(result.condition_ranges.len(), 10);
        assert_eq!(
            result
                .condition_ranges
                .iter()
                .filter(|p| !p.verified)
                .count(),
            6
        );
        for pair in &reference.pairs {
            let range = result
                .condition_ranges
                .iter()
                .find(|r| {
                    (r.from_condition == pair.a && r.to_condition == pair.b)
                        || (r.from_condition == pair.b && r.to_condition == pair.a)
                })
                .unwrap();
            assert_eq!(range.verified, pair.equal_pressure);
            assert_eq!(range.edges.len(), 3);
            for i in 0..3 {
                let edge = range.edges.iter().find(|e| e.edge_id == i + 1).unwrap();
                let held = pair.held[i];
                let installed = pair.installed[i];
                let label = format!("{} to {} E{} [MPa]", pair.a, pair.b, i + 1);
                near(&label, edge.se_mpa, held.max(installed), 1e-7);
                let state = if held > installed {
                    Some(SustainedSupportState::Operating)
                } else if installed > held {
                    Some(SustainedSupportState::Installed)
                } else {
                    None
                };
                assert_eq!(edge.se_support_state, state, "{label}");
            }
        }
        network.conditions.reverse();
    }
}

/// Isolate the unequal-pressure gate from the lift-off warning and the magnitude of S_E.
#[test]
fn mixed_pressure_blocks_an_otherwise_passing_pair_without_lift_off() {
    for (first, equal) in [("COLD_HIGH", true), ("HOT_LOW", false)] {
        let Request {
            mut network,
            options,
        } = request();
        network
            .conditions
            .retain(|c| c.id == first || c.id == "HOT_HIGH");
        network.stress_data.cases.clear();
        let result = solve_stress(&network, &options).unwrap();
        assert!(result.converged && result.max_ratio < 1.);
        assert_eq!(result.condition_ranges.len(), 1);
        assert_eq!(result.condition_ranges[0].verified, equal);
        assert_eq!(result.passed, equal);
    }
}

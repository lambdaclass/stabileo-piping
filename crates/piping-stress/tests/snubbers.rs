//! Snubbers: held along their axis under occasional loads and in the modal analysis, free
//! under weight, pressure and thermal expansion.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork, PipingNode,
    Snubber, SupportKind,
};
use piping_stress::dynamics::{solve_modal_piping, ModalOptions};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase, OccasionalStressResult};
use piping_stress::{solve_stress, StressOptions};

fn node(id: usize, position: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn pipe(id: usize, from: usize, to: usize) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn: 150,
            schedule: "40".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "A106B".into(),
    }
}

fn network(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
    PipingNetwork {
        version: 1,
        name: "snubbers".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("A106B".to_string(), MaterialSpec::a106_gr_b())]),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: 150.0,
            pressure_pa: 1.0e6,
            cycles: 7_000,
        }],
        nodes,
        edges,
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

/// A 12 m DN 150 run along X between anchors, with nodes every metre (node 7 at midspan).
fn fixed_beam() -> PipingNetwork {
    let nodes = (1..=13)
        .map(|i| {
            let support = if i == 1 || i == 13 { SupportKind::Anchor } else { SupportKind::Free };
            node(i, [(i - 1) as f64, 0.0, 0.0], support)
        })
        .collect();
    let edges = (1..=12).map(|i| pipe(i, i, i + 1)).collect();
    network(nodes, edges)
}

/// An L: 6 m along X from an anchor, then 4 m along Y to an anchor, with rests under the X
/// leg. The X leg's growth pushes the Y leg along X, so node 12 moves along X when hot.
fn l_bend() -> PipingNetwork {
    let nodes = vec![
        node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
        node(2, [2.0, 0.0, 0.0], SupportKind::Rest { friction: 0.3 }),
        node(3, [4.0, 0.0, 0.0], SupportKind::Rest { friction: 0.3 }),
        node(4, [6.0, 0.0, 0.0], SupportKind::Free),
        node(11, [6.0, 1.0, 0.0], SupportKind::Free),
        node(12, [6.0, 2.0, 0.0], SupportKind::Free),
        node(13, [6.0, 3.0, 0.0], SupportKind::Free),
        node(14, [6.0, 4.0, 0.0], SupportKind::Anchor),
    ];
    let edges = vec![
        pipe(1, 1, 2),
        pipe(2, 2, 3),
        pipe(3, 3, 4),
        pipe(4, 4, 11),
        pipe(5, 11, 12),
        pipe(6, 12, 13),
        pipe(7, 13, 14),
    ];
    network(nodes, edges)
}

fn with_snubbers(mut net: PipingNetwork, list: &[(usize, [f64; 3])]) -> PipingNetwork {
    for &(id, direction) in list {
        net.stress_data
            .snubbers
            .entry(id)
            .or_default()
            .push(Snubber { direction, stiffness_kn_m: None });
    }
    net
}

fn linear() -> StressOptions {
    StressOptions { use_nonlinear_contact: false, ..StressOptions::default() }
}

fn occasional(net: &PipingNetwork, accel_g: [f64; 3], opts: &StressOptions) -> OccasionalStressResult {
    solve_occasional(net, &net.conditions[0], &OccasionalLoadCase::seismic("EQ", accel_g), opts).unwrap()
}

fn check(what: &str, want: f64, got: f64, tol: f64) {
    let ok = (got - want).abs() <= tol * want.abs();
    piping_vv::record(env!("CARGO_CRATE_NAME"), what, want, got, piping_vv::Tol::Rel(tol), ok);
    assert!(ok, "{what}: expected {want}, got {got}");
}

fn reaction(r: &OccasionalStressResult, id: usize) -> &piping_stress::occasional::OccasionalReactionResult {
    r.reactions.iter().find(|x| x.node_id == id).unwrap()
}

/// Fixed-fixed beam under a uniform lateral load w: end moments w·L²/12. A rigid lateral
/// prop at midspan leaves, by symmetry, two fixed-fixed halves: w·(L/2)²/12 = w·L²/48 at the
/// anchors, and the prop carries w·L/2, half the load.
#[test]
fn a_midspan_snubber_quarters_the_seismic_end_moment_and_takes_half_the_load() {
    let free = occasional(&fixed_beam(), [0.0, 0.5, 0.0], &linear());
    let held = occasional(&with_snubbers(fixed_beam(), &[(7, [0.0, 1.0, 0.0])]), [0.0, 0.5, 0.0], &linear());

    let m_free = reaction(&free, 1).occ_moment_knm[2];
    let m_held = reaction(&held, 1).occ_moment_knm[2];
    assert!(m_free.abs() > 1.0, "end moment {m_free} kN·m");
    check("Midspan snubber: anchor end moment / without snubber (w·L²/48 ÷ w·L²/12)", 0.25, m_held / m_free, 1e-6);

    let total: f64 = held.reactions.iter().map(|r| r.occ_force_kn[1]).sum();
    let snubber = reaction(&held, 7).occ_force_kn[1];
    check("Midspan snubber: share of the lateral seismic load it carries (w·L/2 ÷ w·L)", 0.5, snubber / total, 1e-6);
    let at = |r: &OccasionalStressResult| r.displacements.iter().find(|d| d.node_id == 7).unwrap().occ.translation_m[1];
    assert!(at(&held).abs() < 1e-9 * at(&free).abs(), "midspan {} m held against {} m free", at(&held), at(&free));
    // The weight is not held by a lateral snubber, nor by a snubber at all.
    assert_eq!(reaction(&held, 7).sus_force_kn, [0.0; 3]);
    assert_eq!(reaction(&held, 1).sus_moment_knm, reaction(&free, 1).sus_moment_knm);
}

/// The snubber at node 12 lies along the X leg's thermal growth there: it must let it move.
#[test]
fn snubbers_leave_the_sustained_operating_and_expansion_results_unchanged() {
    for opts in [linear(), StressOptions::default()] {
        let plain = solve_stress(&l_bend(), &opts).unwrap();
        let snubbed = solve_stress(&with_snubbers(l_bend(), &[(12, [1.0, 0.0, 0.0]), (4, [0.0, 0.0, 1.0])]), &opts)
            .unwrap();
        // A different input model must be traceable even when its static solution is identical.
        let mut a = serde_json::to_value(&plain).unwrap();
        let mut b = serde_json::to_value(&snubbed).unwrap();
        let first = a.as_object_mut().unwrap().remove("networkFingerprint").unwrap();
        let second = b.as_object_mut().unwrap().remove("networkFingerprint").unwrap();
        assert_ne!(first, second);
        assert_eq!(a, b, "contact {}", opts.use_nonlinear_contact);
    }
}

/// With the midspan held both ways, the symmetric modes are gone and the first mode is the
/// free beam's antisymmetric one, whose midspan does not move: two fixed-pinned halves,
/// (7.8532 / 4.7300)² = 2.757 times the first fixed-fixed frequency.
#[test]
fn snubbers_at_midspan_lift_the_first_mode_to_the_antisymmetric_one() {
    let opts = ModalOptions { num_modes: 8, ..ModalOptions::default() };
    let free = solve_modal_piping(&fixed_beam(), &opts).unwrap();
    let held =
        solve_modal_piping(&with_snubbers(fixed_beam(), &[(7, [0.0, 1.0, 0.0]), (7, [0.0, 0.0, 1.0])]), &opts).unwrap();
    let f_free = free.fundamental_frequency_hz;
    let f_held = held.fundamental_frequency_hz;
    let ratio = f_held / f_free;
    check("Midspan snubbers: f₁ / f₁ without, (7.8532 / 4.7300)²", (7.8532_f64 / 4.7300).powi(2), ratio, 0.03);
    assert!(
        free.modes.iter().any(|m| (m.frequency_hz / f_held - 1.0).abs() < 1e-6),
        "{f_held} Hz is not a mode of the free beam: {:?}",
        free.modes.iter().map(|m| m.frequency_hz).collect::<Vec<_>>()
    );
}

/// With the rests free to lift, the occasional load is added to the sustained and operating
/// states; the snubber must start from where those left the pipe, or it would push the hot
/// pipe back by its thermal growth.
#[test]
fn a_snubber_takes_only_the_occasional_load_in_the_contact_solves() {
    let net = with_snubbers(l_bend(), &[(12, [1.0, 0.0, 0.0])]);
    let lin = occasional(&net, [0.3, 0.0, 0.0], &linear());
    let contact = occasional(&net, [0.3, 0.0, 0.0], &StressOptions::default());
    assert!(lin.governing_ratio > 0.0);
    assert!(
        contact.governing_ratio < 1.5 * lin.governing_ratio,
        "contact {} against linear {}",
        contact.governing_ratio,
        lin.governing_ratio
    );
    assert!(reaction(&lin, 12).occ_force_kn[0].abs() > 0.1);
}

#[test]
fn a_snubber_needs_a_direction_and_a_pipe_node() {
    let zero = with_snubbers(fixed_beam(), &[(7, [0.0; 3])]);
    let err = solve_stress(&zero, &linear()).unwrap_err();
    assert!(err.contains("Snubber at node 7"), "{err}");
    let missing = with_snubbers(fixed_beam(), &[(99, [1.0, 0.0, 0.0])]);
    let err = solve_stress(&missing, &linear()).unwrap_err();
    assert!(err.contains("Snubber at node 99"), "{err}");
}

/// A network whose stress data holds only snubbers or only miter bends keeps them through
/// JSON (the web app sends the network to the engine and back).
#[test]
fn stress_data_with_only_snubbers_or_miters_survives_json() {
    let snubbed = with_snubbers(fixed_beam(), &[(7, [0.0, 1.0, 0.0])]);
    let back: PipingNetwork = serde_json::from_str(&serde_json::to_string(&snubbed).unwrap()).unwrap();
    assert_eq!(back.stress_data, snubbed.stress_data);
    let mut mitered = fixed_beam();
    mitered.stress_data.miter_bends.insert(3, piping_ir::MiterBend { joints: 2 });
    let back: PipingNetwork = serde_json::from_str(&serde_json::to_string(&mitered).unwrap()).unwrap();
    assert_eq!(back.stress_data, mitered.stress_data);
    assert!(fixed_beam().stress_data.is_empty());
}

//! Nodal displacements of the occasional cases.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork, PipingNode,
    SupportKind,
};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
use piping_stress::StressOptions;

/// A 12 m DN 150 run along X between anchors, nodes every metre; `bend` turns it into an L
/// with a long-radius bend at node 7 and the second leg along Y.
fn line(bend: bool) -> PipingNetwork {
    let nodes = (1..=13)
        .map(|i| {
            let position = if bend && i > 7 { [6.0, (i - 7) as f64, 0.0] } else { [(i - 1) as f64, 0.0, 0.0] };
            PipingNode {
                id: i,
                name: None,
                position,
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support: if i == 1 || i == 13 { SupportKind::Anchor } else { SupportKind::Free },
                imposed_displacement_m: None,
                external_load_kn: None,
            }
        })
        .collect();
    let edges = (1..=12)
        .map(|i| PipingEdge {
            hydraulic_data: Default::default(),
            id: i,
            name: None,
            from: i,
            to: i + 1,
            kind: EdgeKind::Pipe {
                dn: 150,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: (bend && i == 6).then_some(0.229),
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "m".into(),
        })
        .collect();
    PipingNetwork {
        version: 1,
        name: "line".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("m".to_string(), MaterialSpec::a106_gr_b())]),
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

fn linear() -> StressOptions {
    StressOptions { use_nonlinear_contact: false, ..StressOptions::default() }
}

/// A 1 g lateral acceleration loads the straight run exactly as its weight does, turned by 90°:
/// the midspan moves sideways by its sag under weight. The combined state adds the two.
#[test]
fn a_one_g_lateral_load_moves_the_midspan_by_its_sag() {
    let net = line(false);
    let r = solve_occasional(&net, &net.conditions[0], &OccasionalLoadCase::seismic("EQ", [0.0, 1.0, 0.0]), &linear())
        .unwrap();
    assert_eq!(r.displacements.len(), 13);
    let mid = r.displacements.iter().find(|d| d.node_id == 7).unwrap();
    assert_eq!(mid.position_m, [6.0, 0.0, 0.0]);
    let sag = mid.sus.translation_m[2];
    let sway = mid.occ.translation_m[1];
    assert!(sag < -1e-4, "sag {sag} m");
    let rel = (sway + sag).abs() / sag.abs();
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "Lateral 1 g midspan displacement / sag under weight",
        1.0,
        -sway / sag,
        piping_vv::Tol::Rel(1e-9),
        rel <= 1e-9,
    );
    assert!(rel <= 1e-9, "sway {sway} m against sag {sag} m");
    for d in &r.displacements {
        for k in 0..3 {
            let want = d.sus.translation_m[k] + d.occ.translation_m[k];
            assert!((d.combined.translation_m[k] - want).abs() <= 1e-15, "node {}", d.node_id);
        }
    }
    let largest = r
        .displacements
        .iter()
        .map(|d| d.combined.translation_m.iter().map(|c| c * c).sum::<f64>().sqrt())
        .fold(0.0, f64::max);
    assert!((largest - r.max_displacement_m).abs() <= 1e-12 * largest, "{largest} against {}", r.max_displacement_m);
}

/// A bend corner is reported at its near, mid and far points, as the static results do.
#[test]
fn a_bend_corner_is_reported_at_its_three_points() {
    let net = line(true);
    let r = solve_occasional(&net, &net.conditions[0], &OccasionalLoadCase::seismic("EQ", [0.3, 0.3, 0.0]), &linear())
        .unwrap();
    let corner: Vec<_> = r.displacements.iter().filter(|d| d.node_id == 7).collect();
    assert_eq!(corner.len(), 3);
    assert!(corner.iter().all(|d| d.bend_point.is_some()));
    assert_eq!(r.displacements.len(), 12 + 3);
}

/// The hydrotest result carries the displacement of every point; the midspan sags most.
#[test]
fn the_hydrotest_reports_every_point_and_the_midspan_sags_most() {
    let net = line(false);
    let r = piping_stress::occasional::solve_hydrotest(&net, 1.5e6, &linear()).unwrap();
    assert_eq!(r.displacements.len(), 13);
    let size = |d: &piping_stress::occasional::HydrotestDisplacementResult| {
        d.displacement.translation_m.iter().map(|c| c * c).sum::<f64>().sqrt()
    };
    let largest = r.displacements.iter().max_by(|a, b| size(a).total_cmp(&size(b))).unwrap();
    assert_eq!(largest.node_id, 7);
    assert!(largest.displacement.translation_m[2] < 0.0);
    assert!((size(largest) - r.max_displacement_m).abs() <= 1e-12 * r.max_displacement_m);
}

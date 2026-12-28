//! One imported bend can span several physical chords, but CII writes
//! only one BEND record and one flanged-end count for that group.
use piping_interop::{cii::parse_cii_raw, export_cii, import_cii};
use piping_ir::{EdgeKind, PipingNetwork, SupportKind};

fn set_radius(net: &mut PipingNetwork, id: usize, radius: Option<f64>) {
    let edge = net.edges.iter_mut().find(|e| e.id == id).unwrap();
    let EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind else {
        unreachable!()
    };
    *bend_radius_m = radius;
}

fn corner() -> PipingNetwork {
    let mut input: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/rotation-bend.json")).unwrap();
    let mut net: PipingNetwork = serde_json::from_value(input["network"].take()).unwrap();
    net.stress_data = Default::default();
    net.nodes[1].support = SupportKind::Rest { friction: 0. };
    net.nodes[2].support = SupportKind::Anchor;
    set_radius(&mut net, 1, Some(0.3));
    set_radius(&mut net, 2, None);
    net
}

fn write(net: &PipingNetwork) -> String {
    export_cii(net, &Default::default()).unwrap().cii
}

fn physical(count: u8) -> PipingNetwork {
    let mut net = import_cii(&write(&corner())).unwrap().network;
    let group = &net.stress_data.cii_bends[0];
    assert_eq!(group.chords.len(), 8);
    for id in &group.chords {
        net.stress_data
            .sections
            .get_mut(id)
            .unwrap()
            .bend_flanged_ends = count;
    }
    net
}

#[test]
fn all_chords_must_agree_including_the_last_and_zero() {
    for count in [0, 1, 2] {
        let mut net = physical(count);
        let file = write(&net);
        let raw = parse_cii_raw(&file);
        assert_eq!(raw.bends.len(), 1);
        assert_eq!(raw.bends[0].bend_type, f64::from(count));
        let back = import_cii(&file).unwrap().network;
        let group = &back.stress_data.cii_bends[0];
        assert_eq!(group.chords.len(), 8);
        assert!(group
            .chords
            .iter()
            .all(|id| back.stress_data.sections[id].bend_flanged_ends == count));

        let chords = &net.stress_data.cii_bends[0].chords;
        let (a, b) = (chords[0], *chords.last().unwrap());
        net.stress_data
            .sections
            .get_mut(&b)
            .unwrap()
            .bend_flanged_ends = (count + 1) % 3;
        let err = export_cii(&net, &Default::default()).unwrap_err();
        assert!(
            err.contains("bendFlangedEnds")
                && err.contains(&format!("E{a}"))
                && err.contains(&format!("E{b}")),
            "{err}"
        );
    }
    let err = export_cii(&physical(3), &Default::default()).unwrap_err();
    assert!(
        err.contains("bendFlangedEnds") && err.contains("0, 1 or 2"),
        "{err}"
    );
}

#[test]
fn a_physical_chord_cannot_also_own_a_corner_bend() {
    for count in [0, 1] {
        let mut net = physical(count);
        let id = net.stress_data.cii_bends[0].chords[7];
        set_radius(&mut net, id, Some(0.225));
        let err = export_cii(&net, &Default::default()).unwrap_err();
        assert!(
            err.contains(&format!("E{id}"))
                && err.contains("bendArc")
                && err.contains("bend_radius_m"),
            "{err}"
        );
        set_radius(&mut net, id, Some(0.));
        let raw = parse_cii_raw(&write(&net));
        assert_eq!(raw.bends.len(), 1);
        assert_eq!(raw.bends[0].radius, 300.);
        assert_eq!(raw.bends[0].bend_type, f64::from(count));
    }
}

#[test]
fn a_standalone_bend_arc_still_gets_the_straight_export_warning() {
    let mut net = physical(1);
    let id = net.stress_data.cii_bends.pop().unwrap().chords[0];
    net.edges.retain(|e| e.id == id);
    net.nodes
        .retain(|n| n.id == net.edges[0].from || n.id == net.edges[0].to);
    net.stress_data.sections.retain(|&edge, _| edge == id);
    net.stress_data.cases.clear();
    let export = export_cii(&net, &Default::default()).unwrap();
    assert!(parse_cii_raw(&export.cii).bends.is_empty());
    assert!(export
        .warnings
        .iter()
        .any(|w| w.starts_with(&format!("Bend chord on edge {id} "))));
}

#[test]
fn zero_radius_round_trips_as_a_straight_corner() {
    let mut net = corner();
    set_radius(&mut net, 1, Some(0.));
    let file = write(&net);
    assert!(parse_cii_raw(&file).bends.is_empty());
    let back = import_cii(&file).unwrap();
    assert!(!back.warnings.iter().any(|w| w.code == "ciiBendRadius"));
    assert!(back.network.stress_data.cii_bends.is_empty());
    assert!(back.network.edges.iter().all(|e| matches!(
        e.kind,
        EdgeKind::Pipe {
            bend_radius_m: None,
            ..
        }
    )));
    set_radius(&mut net, 1, None);
    assert_eq!(file, write(&net));
}

#[test]
fn invalid_radii_do_not_silently_become_straight_corners() {
    for radius in [-0.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut net = corner();
        set_radius(&mut net, 1, Some(radius));
        let err = export_cii(&net, &Default::default()).unwrap_err();
        assert!(err.contains("E1") && err.contains("bend_radius_m"), "{err}");
    }
}

#[test]
fn invalid_radius_keeps_existing_endpoint_and_section_diagnostics() {
    let mut net = corner();
    set_radius(&mut net, 1, Some(-0.1));
    let mut bad_end = net.clone();
    bad_end.edges[0].to = 999;
    let err = export_cii(&bad_end, &Default::default()).unwrap_err();
    assert!(err.contains("missing node"), "{err}");

    let mut section = physical(1).stress_data.sections[&1];
    section.bend_flanged_ends = 1;
    net.stress_data.sections.insert(1, section);
    let err = export_cii(&net, &Default::default()).unwrap_err();
    assert!(
        err.contains("bendFlangedEnds") && err.contains("requires a modeled bend"),
        "{err}"
    );
}

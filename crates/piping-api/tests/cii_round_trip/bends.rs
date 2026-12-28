use super::*;

/// A supported corner forces the importer to expand the 90 degree bend
/// into physical chords, including the generated intermediate stations.
fn imported_supported_bend() -> PipingNetwork {
    let mut net = load_example("loop-network").unwrap();
    net.nodes.truncate(3);
    net.edges.truncate(2);
    net.nodes[0].position = [0., 0., 1.];
    net.nodes[1].position = [2., 0., 1.];
    net.nodes[2].position = [2., 2., 1.];
    net.nodes[1].support = SupportKind::Rest { friction: 0. };
    net.nodes[2].support = SupportKind::Anchor;
    net.edges[1].kind = net.edges[0].kind.clone();
    let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[0].kind else {
        unreachable!()
    };
    *bend_radius_m = Some(0.3);
    let mut physical = import_cii(&export(&net)).unwrap().network;
    assert_eq!(physical.stress_data.cii_bends.len(), 1);
    let bend = &physical.stress_data.cii_bends[0];
    assert_eq!(bend.chords.len(), 8);
    for id in &bend.chords {
        let section = physical.stress_data.sections.get_mut(id).unwrap();
        section.bend_flanged_ends = 1;
        section.bend_flexibility_factor = Some(1.75);
    }
    physical
}

fn check_straight_bend_export(net: &PipingNetwork, reason: &str) {
    let out = export_cii(net, &CiiExportOptions::default()).unwrap();
    let messages: Vec<_> = out
        .warnings
        .iter()
        .filter(|w| w.starts_with("Imported bend "))
        .collect();
    assert_eq!(messages.len(), 1, "{:?}", out.warnings);
    let warning = messages[0];
    assert!(
        warning.contains("ending at N2") && warning.contains(reason),
        "{warning}"
    );
    assert!(warning.contains("straight") && warning.contains("flexibility factor"));
    assert!(!out
        .warnings
        .iter()
        .any(|w| w.starts_with("Bend chord on edge ")));

    // Without a group the same chords still need individual warnings. The
    // diagnostic must leave the neutral file itself byte-for-byte unchanged.
    let mut orphaned = net.clone();
    let group = orphaned.stress_data.cii_bends.pop().unwrap();
    let plain = export_cii(&orphaned, &CiiExportOptions::default()).unwrap();
    assert_eq!(out.cii, plain.cii);
    for id in group.chords {
        assert!(plain
            .warnings
            .iter()
            .any(|w| w.starts_with(&format!("Bend chord on edge {id} "))));
    }
    let raw = parse_cii_raw(&out.cii);
    assert!(raw.bends.is_empty());
    assert_eq!(raw.elements.len(), net.edges.len());
    let back = import_cii(&out.cii).unwrap().network;
    assert!(back.stress_data.cii_bends.is_empty());
    assert_eq!(back.nodes.len(), net.nodes.len());
    for node in &net.nodes {
        let restored = back.node(node.id).unwrap();
        assert!(point_distance(node.position, restored.position) < 1e-5);
        assert_eq!(node.support, restored.support);
    }
}

#[test]
fn imported_bend_round_trips_with_a_single_bend_record() {
    let net = imported_supported_bend();
    let out = export_cii(&net, &CiiExportOptions::default()).unwrap();
    assert!(!out
        .warnings
        .iter()
        .any(|w| w.starts_with("Imported bend ") || w.starts_with("Bend chord ")));
    let raw = parse_cii_raw(&out.cii);
    assert_eq!(raw.bends.len(), 1);
    assert_eq!(raw.bends[0].radius, 300.);
    assert_eq!(raw.bends[0].bend_type, 1.);
    assert_eq!(raw.bends[0].flexibility_factor, Some(1.75));
    let back = import_cii(&out.cii).unwrap().network;
    assert_eq!(back.stress_data.cii_bends.len(), 1);
    compare_network(&net, &back).unwrap();
}

#[test]
fn moved_bend_tangent_reports_one_geometry_warning_and_keeps_the_chords() {
    let mut net = imported_supported_bend();
    let first = net.stress_data.cii_bends[0].chords[0];
    let near = net.edge(first).unwrap().from;
    net.nodes
        .iter_mut()
        .find(|n| n.id == near)
        .unwrap()
        .position[0] -= 0.05;
    check_straight_bend_export(&net, &format!("Tangent geometry at N{near} and N2"));
}

#[test]
fn three_attached_stations_fit_but_the_fourth_keeps_the_bend_as_chords() {
    let mut net = imported_supported_bend();
    let stations: Vec<_> = net.stress_data.cii_bends[0].chords[..4]
        .iter()
        .map(|&id| net.edge(id).unwrap().to)
        .collect();
    for &id in &stations[..3] {
        net.nodes.iter_mut().find(|n| n.id == id).unwrap().support =
            SupportKind::Rest { friction: 0. };
    }
    let out = export_cii(&net, &CiiExportOptions::default()).unwrap();
    let raw = parse_cii_raw(&out.cii);
    assert_eq!(raw.bends.len(), 1);
    assert_eq!(
        raw.bends[0]
            .nodes
            .iter()
            .map(|n| n.node)
            .collect::<Vec<_>>(),
        stations[..3]
    );
    let back = import_cii(&out.cii).unwrap().network;
    assert_eq!(back.stress_data.cii_bends[0].stations.len(), 3);
    net.nodes
        .iter_mut()
        .find(|n| n.id == stations[3])
        .unwrap()
        .support = SupportKind::Rest { friction: 0. };
    check_straight_bend_export(&net, "4 intermediate stations");
}

// A generated station can accidentally get the same internal ID on the next
// import. Check the external number in the actual file before comparing the
// physical node. A station at zero degrees can alias a newly allocated near end.
fn checked_arc_node(net: &PipingNetwork, id: usize) -> (PipingNetwork, usize) {
    let text = export(net);
    let raw = parse_cii_raw(&text);
    let endpoint = raw.elements.iter().any(|e| e.from == id || e.to == id);
    let station = raw
        .bends
        .iter()
        .flat_map(|b| &b.nodes)
        .find(|s| s.node == id);
    assert!(
        endpoint || station.is_some(),
        "N{id} has no external pipe or bend station number"
    );
    if let Some(&angle) = net.stress_data.cii_bends[0].stations.get(&id) {
        if !endpoint {
            assert_eq!(station.unwrap().angle, angle);
        }
    }
    let original = net.node(id).unwrap();
    if original.support != SupportKind::Free {
        assert!(
            raw.restraints.iter().flatten().any(|r| r.node == id),
            "missing restraint at N{id}"
        );
    }
    let back = import_cii(&text).unwrap().network;
    let degree = |n: &PipingNetwork, j| n.edges.iter().filter(|e| e.from == j || e.to == j).count();
    let expected_degree = degree(net, id);
    let candidates: Vec<_> = back
        .nodes
        .iter()
        .filter(|n| {
            point_distance(n.position, original.position) < 1e-5
                && degree(&back, n.id) == expected_degree
        })
        .collect();
    assert_eq!(
        candidates.len(),
        1,
        "N{id} must remain at {:?} with {expected_degree} incident edges",
        original.position
    );
    let restored = candidates[0].id;
    assert_eq!(
        candidates[0].support, original.support,
        "N{id} changed restraint"
    );

    // Each incident run must lead to its own original terminal, including
    // any third run. Coincident CNODE ends do not count as pipe connections.
    fn terminals(net: &PipingNetwork, blocked: usize) -> Vec<Vec<usize>> {
        fn peers(net: &PipingNetwork, id: usize) -> impl Iterator<Item = usize> + '_ {
            net.edges.iter().filter_map(move |e| {
                if e.from == id {
                    Some(e.to)
                } else if e.to == id {
                    Some(e.from)
                } else {
                    None
                }
            })
        }
        let mut branches = Vec::new();
        for first in peers(net, blocked) {
            let mut seen = std::collections::BTreeSet::from([blocked]);
            let mut todo = vec![first];
            let mut ends = Vec::new();
            while let Some(id) = todo.pop() {
                if seen.insert(id) {
                    if peers(net, id).count() == 1 {
                        ends.push(id);
                    }
                    todo.extend(peers(net, id));
                }
            }
            ends.sort_unstable();
            branches.push(ends);
        }
        branches.sort();
        branches
    }
    assert_eq!(
        terminals(&back, restored),
        terminals(net, id),
        "N{id} changed connectivity"
    );
    (back, restored)
}

fn physical_arc_end(net: &PipingNetwork, index: usize) -> usize {
    let chords = &net.stress_data.cii_bends[0].chords;
    if index == chords.len() {
        net.edge(*chords.last().unwrap()).unwrap().to
    } else {
        net.edge(chords[index]).unwrap().from
    }
}

#[test]
fn near_bend_tangent_keeps_its_support_and_pipe_connections() {
    let mut net = imported_supported_bend();
    let near = physical_arc_end(&net, 0);
    net.nodes.iter_mut().find(|n| n.id == near).unwrap().support =
        SupportKind::Rest { friction: 0.25 };
    checked_arc_node(&net, near);
}

#[test]
fn explicit_zero_degree_station_keeps_its_external_number() {
    let mut net = imported_supported_bend();
    let near = physical_arc_end(&net, 0);
    net.stress_data.cii_bends[0].stations.insert(near, 0.);
    checked_arc_node(&net, near);
}

#[test]
fn supported_station_is_not_projected_back_into_the_bend_plane() {
    let mut net = imported_supported_bend();
    let mid = physical_arc_end(&net, 4);
    let node = net.nodes.iter_mut().find(|n| n.id == mid).unwrap();
    node.support = SupportKind::Rest { friction: 0.25 };
    node.position[2] += 0.025;
    checked_arc_node(&net, mid);
}

// One plain run going up to an independent anchor. Either tee it directly
// into the arc or start it at a distinct pipe end coincident with the arc.
fn add_bend_test_run(net: &mut PipingNetwork, id: usize, separate_end: bool) -> usize {
    let mut end = net.node(id).unwrap().clone();
    let from = if separate_end {
        end.id = 900;
        end.support = SupportKind::Free;
        net.nodes.push(end.clone());
        end.id
    } else {
        id
    };
    end.id = 901;
    end.position[2] += 2.;
    end.support = SupportKind::Anchor;
    net.nodes.push(end);
    let template = net.edges[0].clone();
    let section = net.stress_data.sections[&template.id];
    net.stress_data.sections.insert(901, section);
    net.edges.push(piping_ir::PipingEdge {
        id: 901,
        from,
        to: 901,
        ..template
    });
    from
}

fn check_arc_branch(index: usize) {
    let mut net = imported_supported_bend();
    let at = physical_arc_end(&net, index);
    add_bend_test_run(&mut net, at, false);
    let (back, restored) = checked_arc_node(&net, at);
    assert!(back.edges.iter().any(|e| e.from == restored && e.to == 901));
    assert!(
        point_distance(
            back.node(901).unwrap().position,
            net.node(901).unwrap().position
        ) < 1e-5
    );
    assert_eq!(back.node(901).unwrap().support, SupportKind::Anchor);
}

#[test]
fn third_run_at_near_bend_tangent_stays_connected() {
    check_arc_branch(0);
}

#[test]
fn third_run_at_interior_bend_station_stays_connected() {
    check_arc_branch(4);
}

#[test]
fn third_run_at_far_bend_tangent_stays_connected() {
    check_arc_branch(8);
}

fn check_bend_link(station_is_a: bool) {
    for index in [4, 0] {
        let mut net = imported_supported_bend();
        let at = physical_arc_end(&net, index);
        let other = add_bend_test_run(&mut net, at, true);
        let (a, b) = if station_is_a {
            (at, other)
        } else {
            (other, at)
        };
        let dofs = [true, false, true, false, true, false];
        net.stress_data
            .node_links
            .push(piping_ir::NodeLink { a, b, dofs });
        let raw = parse_cii_raw(&export(&net));
        assert_eq!(
            raw.restraints
                .iter()
                .flatten()
                .filter(|r| {
                    (r.node == a && r.connecting_node == b)
                        || (r.node == b && r.connecting_node == a)
                })
                .count(),
            3,
            "missing CNODE restraints between N{at} and N{other}"
        );
        let (back, restored) = checked_arc_node(&net, at);
        assert_ne!(restored, other);
        assert_eq!(back.stress_data.node_links.len(), 1);
        let link = back.stress_data.node_links[0];
        assert_eq!((link.a, link.b), (restored.min(other), restored.max(other)));
        assert_eq!(link.dofs, dofs);
        let second = back.node(other).unwrap();
        assert_eq!(second.support, SupportKind::Free);
        assert!(point_distance(second.position, back.node(restored).unwrap().position) < 1e-5);
        assert!(back.edges.iter().any(|e| e.from == other && e.to == 901));
    }
}

#[test]
fn bend_station_as_first_node_of_a_link_keeps_the_link() {
    check_bend_link(true);
}

#[test]
fn bend_station_as_connecting_node_of_a_link_keeps_the_link() {
    check_bend_link(false);
}

#[test]
fn inconsistent_bend_angles_and_plane_keep_the_physical_points() {
    let mut net = imported_supported_bend();
    let mid = physical_arc_end(&net, 4);
    let near = physical_arc_end(&net, 0);
    for (id, degrees, reason) in [
        (mid, 22.5, "recorded bend arc"),
        (near, 30., "conflicting angle"),
        (999, 10., "missing from the chord chain"),
    ] {
        net.stress_data.cii_bends[0].stations.insert(id, degrees);
        check_straight_bend_export(&net, reason);
        net.stress_data.cii_bends[0].stations.clear();
    }
    for section in net.stress_data.sections.values_mut() {
        if let Some(arc) = &mut section.bend_arc {
            arc.normal[2] *= -1.;
        }
    }
    check_straight_bend_export(&net, "stored bend plane");
    for section in net.stress_data.sections.values_mut() {
        if let Some(arc) = &mut section.bend_arc {
            arc.normal[2] *= -1.;
            arc.angle_rad = Some(1.);
        }
    }
    check_straight_bend_export(&net, "recorded bend angle");
}

#[test]
fn a_non_regular_station_on_the_circle_keeps_its_position_without_any_load() {
    let mut net = imported_supported_bend();
    let mid = physical_arc_end(&net, 4);
    let theta = 42f64.to_radians();
    net.nodes.iter_mut().find(|n| n.id == mid).unwrap().position =
        [1.7 + 0.3 * theta.sin(), 0.3 - 0.3 * theta.cos(), 1.];
    let (back, restored) = checked_arc_node(&net, mid);
    assert_eq!(back.stress_data.cii_bends[0].stations[&restored], 42.);
}

/// The run between N2 and N3 leaves the first bend and owns the second
/// BEND record. Reconstruct either bend independently of its neighbour.
#[test]
fn adjacent_supported_bends_keep_their_shared_straight_run() {
    let mut source = load_example("loop-network").unwrap();
    source.nodes.truncate(4);
    source.edges.truncate(3);
    source.nodes[0].position = [0., 0., 1.];
    source.nodes[1].position = [2., 0., 1.];
    source.nodes[2].position = [2., 3., 1.];
    source.nodes[3].position = [4., 3., 1.];
    source.nodes[1].support = SupportKind::Rest { friction: 0.25 };
    source.nodes[2].support = SupportKind::Rest { friction: 0.5 };
    source.nodes[3].support = SupportKind::Anchor;
    let pipe = source.edges[0].kind.clone();
    for (edge, radius) in source.edges.iter_mut().zip([Some(0.3), Some(0.4), None]) {
        edge.kind = pipe.clone();
        let EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind else {
            unreachable!()
        };
        *bend_radius_m = radius;
    }
    let original = import_cii(&export(&source)).unwrap().network;
    let groups: BTreeMap<_, _> = original
        .stress_data
        .cii_bends
        .iter()
        .map(|bend| {
            let last = original.edge(*bend.chords.last().unwrap()).unwrap();
            (last.to, bend.chords.clone())
        })
        .collect();
    assert_eq!(groups.keys().copied().collect::<Vec<_>>(), [2, 3]);
    let shared = original.edge(groups[&3][0]).unwrap().from;
    assert!(original.edges.iter().any(|e| e.from == 2 && e.to == shared));

    for broken in [None, Some(2), Some(3)] {
        let mut net = original.clone();
        if let Some(id) = broken {
            // Move one interior station out of plane, leaving the shared
            // straight and both tangent pairs unchanged.
            let mid = net.edge(groups[&id][3]).unwrap().to;
            net.nodes.iter_mut().find(|n| n.id == mid).unwrap().position[2] += 0.025;
        }
        let out = export_cii(&net, &CiiExportOptions::default()).unwrap();
        let warnings: Vec<_> = out
            .warnings
            .iter()
            .filter(|w| w.starts_with("Imported bend "))
            .collect();
        assert_eq!(
            warnings.len(),
            if broken.is_some() { 1 } else { 0 },
            "{:?}",
            out.warnings
        );
        if let Some(id) = broken {
            assert!(
                warnings[0].contains(&format!("ending at N{id} ")),
                "{}",
                warnings[0]
            );
        }
        let raw = parse_cii_raw(&out.cii);
        let expected: BTreeMap<_, _> = [(2, 300.), (3, 400.)]
            .into_iter()
            .filter(|(id, _)| Some(*id) != broken)
            .collect();
        let records: BTreeMap<_, _> = raw
            .elements
            .iter()
            .filter(|e| e.aux.bend != 0)
            .map(|e| (e.to, raw.bends[e.aux.bend - 1].radius))
            .collect();
        assert_eq!(raw.bends.len(), expected.len());
        assert_eq!(records, expected);

        let back = import_cii(&out.cii).unwrap().network;
        assert_eq!(back.stress_data.cii_bends.len(), expected.len());
        let outgoing: Vec<_> = back.edges.iter().filter(|e| e.from == 2).collect();
        assert_eq!(outgoing.len(), 1);
        assert!(!back.stress_data.is_arc_piece(outgoing[0].id));
        let near = back.node(outgoing[0].to).unwrap();
        assert!(point_distance(near.position, [2., 2.6, 1.]) < 1e-5);
        for id in [2, 3] {
            let before = net.node(id).unwrap();
            let after = back.node(id).unwrap();
            assert!(point_distance(before.position, after.position) < 1e-5);
            assert_eq!(before.support, after.support);
        }
        // Only the failed group should lose its arc metadata. compare_network
        // pairs nodes by position and checks every directed edge and restraint.
        if let Some(id) = broken {
            for chord in &groups[&id] {
                net.stress_data.sections.get_mut(chord).unwrap().bend_arc = None;
            }
        }
        compare_network(&net, &back).unwrap();
    }
}

fn check_bend_neighbor(outer: usize, position: [f64; 3], warn: bool) {
    let mut net = imported_supported_bend();
    let station = physical_arc_end(&net, if outer == 1 { 0 } else { 8 });
    let anchor = net.nodes.iter_mut().find(|n| n.id == outer).unwrap();
    anchor.position = position;
    let incident: Vec<_> = net
        .edges
        .iter()
        .filter(|e| e.from == station || e.to == station)
        .collect();
    assert_eq!(incident.len(), 2);
    let run = incident
        .iter()
        .find(|e| e.from == outer || e.to == outer)
        .unwrap();
    assert!(!net.stress_data.is_arc_piece(run.id));

    // The export preview must identify the affected straight and station,
    // without requiring a round trip to discover the change in direction.
    let out = export_cii(&net, &CiiExportOptions::default()).unwrap();
    let messages: Vec<_> = out
        .warnings
        .iter()
        .filter(|w| w.to_ascii_lowercase().contains("tangent"))
        .collect();
    assert_eq!(
        messages.len(),
        if warn { 1 } else { 0 },
        "N{outer} at {position:?}: {:?}",
        out.warnings
    );
    let raw = parse_cii_raw(&out.cii);
    assert_eq!(raw.bends.len(), 1);
    assert_eq!(raw.bends[0].radius, 300.);
    if warn {
        let warning = messages[0];
        assert!(warning.contains(&format!("N{station}")), "{warning}");
        assert!(
            warning.contains(&format!("E{}", run.id))
                || warning.contains(&format!("edge {}", run.id)),
            "{warning}"
        );
        // The outer run must retain the actual offset, even when the far
        // tangent has to be represented by a fresh external node number.
        let emitted = raw
            .elements
            .iter()
            .find(|e| e.from == outer || e.to == outer)
            .unwrap();
        assert_eq!(emitted.aux.bend, 0);
        let from = net.node(run.from).unwrap().position;
        let to = net.node(run.to).unwrap().position;
        let expected_mm = std::array::from_fn(|k| (to[k] - from[k]) * 1000.);
        assert!(point_distance(emitted.delta, expected_mm) < 1e-4);
        let back = import_cii(&out.cii).unwrap().network;
        compare_network(&net, &back).unwrap();
    }
}

#[test]
fn changed_straight_direction_warns_at_either_bend_tangent_without_snapping() {
    // Both physical straights are 1.7 m. A lateral 1.8 mm exceeds the
    // exporter's 1e-3 sine limit. Only the outer anchor moves.
    check_bend_neighbor(1, [0., 0.0018, 1.], true);
    check_bend_neighbor(3, [2., 2., 1.0018], true);
}

#[test]
fn reversed_straights_warn_even_with_zero_cross_product() {
    check_bend_neighbor(1, [2.4, 0., 1.], true);
    check_bend_neighbor(3, [2., -0.4, 1.], true);
}

#[test]
fn axial_extensions_and_offsets_within_parallel_tolerance_keep_quiet() {
    check_bend_neighbor(1, [-0.5, 0., 1.], false);
    check_bend_neighbor(3, [2., 2.5, 1.], false);
    check_bend_neighbor(1, [0., 0.0016, 1.], false);
    check_bend_neighbor(3, [2., 2., 1.0016], false);
}

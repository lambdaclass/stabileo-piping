use std::collections::{BTreeMap, BTreeSet};

use piping_ir::{EdgeKind, NodeId, PipingEdge, PipingNetwork, Vec3};

use crate::{add3, cross3, dot3, mul3, norm3, sub3};

#[derive(Clone)]
pub(super) struct Bend {
    pub radius: f64,
    pub flanged_ends: u8,
    pub flexibility: f64,
    pub stations: Vec<(f64, NodeId)>,
}

pub(super) struct Element<'a> {
    pub edge: &'a PipingEdge,
    pub from: NodeId,
    pub to: NodeId,
    pub bend: Option<Bend>,
    pub reducer: Option<&'a PipingEdge>,
}

pub(super) struct ExportGeometry<'a> {
    pub elements: Vec<Element<'a>>,
    pub positions: BTreeMap<NodeId, Vec3>,
    pub owners: BTreeMap<NodeId, Vec<usize>>,
    pub seeds: Vec<NodeId>,
    pub numbers: BTreeMap<NodeId, NodeId>,
}

fn parallel(a: Vec3, b: Vec3) -> bool {
    let scale = norm3(a) * norm3(b);
    scale > 0.0 && dot3(a, b) > 0.0 && norm3(cross3(a, b)) <= 1e-3 * scale
}

fn same_inputs(net: &PipingNetwork, a: &PipingEdge, b: &PipingEdge) -> bool {
    a.material == b.material
        && net
            .stress_data
            .cases
            .values()
            .all(|case| case.edges.get(&a.id) == case.edges.get(&b.id))
}

impl<'a> ExportGeometry<'a> {
    pub fn build(net: &'a PipingNetwork, warnings: &mut BTreeSet<String>) -> Result<Self, String> {
        let mut positions = BTreeMap::new();
        let mut numbers = BTreeMap::new();
        let mut used = BTreeSet::new();
        let mut next = 1;
        for node in &net.nodes {
            if node.id > 0 && node.id <= 9_999_999 {
                used.insert(node.id);
            }
        }
        let mut allocate = || {
            while used.contains(&next) {
                next += 1;
            }
            used.insert(next);
            next
        };
        for node in &net.nodes {
            let number = if node.id == 0 || node.id > 9_999_999 {
                let number = allocate();
                warnings.insert(format!(
                    "Node {} was renumbered to {number} for CAESAR.",
                    node.id
                ));
                number
            } else {
                node.id
            };
            if numbers.insert(node.id, number).is_some() {
                return Err(format!("Duplicate node ID {}.", node.id));
            }
            if !node.position.iter().all(|x| x.is_finite()) {
                return Err(format!("Node {} has non-finite coordinates.", node.id));
            }
            positions.insert(number, node.position);
        }

        let mut edges = BTreeMap::new();
        let mut at_node: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();
        let mut elements = Vec::with_capacity(net.edges.len());
        for edge in &net.edges {
            let (Some(&from), Some(&to)) = (numbers.get(&edge.from), numbers.get(&edge.to)) else {
                return Err(format!("Edge {} references a missing node.", edge.id));
            };
            if norm3(sub3(positions[&to], positions[&from])) <= 1e-5 {
                return Err(format!(
                    "Edge {} has zero length or coincident ends.",
                    edge.id
                ));
            }
            let i = elements.len();
            if edges.insert(edge.id, i).is_some() {
                return Err(format!("Duplicate edge ID {}.", edge.id));
            }
            at_node.entry(from).or_default().push(i);
            at_node.entry(to).or_default().push(i);
            let section = net.stress_data.sections.get(&edge.id);
            let bend = match edge.kind {
                EdgeKind::Pipe {
                    bend_radius_m: Some(radius),
                    ..
                } => {
                    if !radius.is_finite() || radius < 0.0 {
                        return Err(format!(
                            "E{}: bend_radius_m must be finite and nonnegative for CII export.",
                            edge.id
                        ));
                    }
                    (radius > 0.0).then(|| Bend {
                        radius,
                        flanged_ends: section.map_or(0, |s| s.bend_flanged_ends),
                        flexibility: section
                            .and_then(|s| s.bend_flexibility_factor)
                            .unwrap_or(0.0),
                        stations: Vec::new(),
                    })
                }
                _ => None,
            };
            elements.push(Element {
                edge,
                from,
                to,
                bend,
                reducer: None,
            });
        }
        if elements.is_empty() {
            return Err("A CAESAR II export requires at least one piping element.".into());
        }

        let mut removed = BTreeSet::new();
        for midpoint in &net.stress_data.cii_reducer_midpoints {
            let pair = numbers.get(midpoint).and_then(|n| at_node.get(n));
            let Some(&[first, second]) = pair.map(Vec::as_slice) else {
                warnings.insert(format!(
                    "Reducer midpoint {midpoint} no longer connects exactly two elements."
                ));
                continue;
            };
            if removed.contains(&first) || removed.contains(&second) {
                continue;
            }
            let (a, b) = (&elements[first], &elements[second]);
            let p = positions[&a.from];
            let q = positions[&a.to];
            let r = positions[&b.to];
            let section = net.stress_data.sections.get(&a.edge.id);
            let far = net.stress_data.sections.get(&b.edge.id);
            let plain =
                |s: &piping_ir::StressSection| s.bend_arc.is_none() && s.rigid_mass_kg.is_none();
            let at_midpoint = net.node(*midpoint).is_some_and(|n| {
                n.support == piping_ir::SupportKind::Free
                    && n.external_load_kn.is_none()
                    && n.imposed_displacement_m.is_none()
            }) && !net.stress_data.snubbers.contains_key(midpoint)
                && !net.stress_data.bilinear_stops.contains_key(midpoint)
                && !net.stress_data.branches.contains_key(midpoint)
                && !net.stress_data.joints.contains_key(midpoint)
                && net.stress_data.cases.values().all(|c| {
                    !c.loads.contains_key(midpoint) && !c.movements.contains_key(midpoint)
                });
            if !matches!(a.edge.kind, EdgeKind::Pipe { .. })
                || !matches!(b.edge.kind, EdgeKind::Pipe { .. })
                || a.to != b.from
                || a.bend.is_some()
                || b.bend.is_some()
                || norm3(sub3(q, mul3(add3(p, r), 0.5))) > 2e-6
                || !same_inputs(net, a.edge, b.edge)
                || !at_midpoint
                || !matches!((section, far), (Some(s), Some(t)) if plain(s) && plain(t)
                    && s.insulation_thickness_m == t.insulation_thickness_m
                    && s.insulation_density_kg_m3 == t.insulation_density_kg_m3
                    && s.fluid_density_kg_m3 == t.fluid_density_kg_m3
                    && s.corrosion_allowance_m == t.corrosion_allowance_m)
            {
                warnings.insert(format!("Reducer at node {midpoint} was exported as two pipe runs after a geometry or input change."));
                continue;
            }
            let (to, far_edge) = (b.to, b.edge);
            elements[first].to = to;
            elements[first].reducer = Some(far_edge);
            removed.insert(second);
        }

        // Plan contractions against the original physical geometry. Adjacent bends can
        // share a straight tangent, so apply the virtual endpoints only after planning.
        let mut endpoint_edits = Vec::new();
        let physical = positions.clone();
        let mut diagnosed_chords = BTreeSet::new();
        let linked: BTreeSet<_> = net
            .stress_data
            .node_links
            .iter()
            .flat_map(|link| [link.a, link.b])
            .collect();
        'bends: for (index, bend) in net.stress_data.cii_bends.iter().enumerate() {
            // One explanation for the imported group. Unclaimed arc pieces still
            // receive the individual warning below.
            let mut warn = |reason: &str| {
                diagnosed_chords.extend(bend.chords.iter().copied());
                let label = bend.chords.last().and_then(|id| edges.get(id)).map_or_else(
                    || format!("group {}", index + 1),
                    |&i| format!("ending at N{}", net.edges[i].to),
                );
                warnings.insert(format!(
                    "Imported bend {label} (chord edges {:?}) was not reconstructed. {reason}. \
                     Remaining plain chords are exported straight. The original radius, flanged ends, \
                     flexibility factor and station angles are not restored as a CII BEND.",
                    bend.chords
                ));
            };
            let chords = bend
                .chords
                .iter()
                .map(|id| edges.get(id).copied().ok_or(*id))
                .collect::<Result<Vec<_>, _>>();
            let chords = match chords {
                Ok(indices) => indices,
                Err(id) => {
                    warn(&format!("Chord edge {id} is missing"));
                    continue;
                }
            };
            let (Some(&first), Some(&last)) = (chords.first(), chords.last()) else {
                warn("No chord edges are recorded");
                continue;
            };
            let start = &elements[first];
            let finish = &elements[last];
            let Some(section) = net.stress_data.sections.get(&start.edge.id) else {
                warn(&format!("Edge {} has no stress section", start.edge.id));
                continue;
            };
            let Some(arc) = section.bend_arc else {
                warn(&format!("Edge {} has no bend arc data", start.edge.id));
                continue;
            };
            let (near, far) = (start.from, finish.to);
            let v = physical[&far];
            let vertex = add3(v, bend.vertex_offset_m);
            let incoming = sub3(vertex, physical[&near]);
            let outgoing = sub3(v, vertex);
            let tolerance = (0.01 * section.od_m).max(3e-6);
            let angle = (dot3(incoming, outgoing) / (norm3(incoming) * norm3(outgoing)))
                .clamp(-1.0, 1.0)
                .acos();
            if let Some(pair) = chords
                .windows(2)
                .find(|w| elements[w[0]].to != elements[w[1]].from)
            {
                warn(&format!(
                    "Edges {} and {} do not connect in the recorded direction",
                    elements[pair[0]].edge.id, elements[pair[1]].edge.id
                ));
                continue;
            }
            let conflict = chords.iter().find_map(|&i| {
                let edge = elements[i].edge;
                let reason = if removed.contains(&i) {
                    "has already been merged"
                } else if !matches!(edge.kind, EdgeKind::Pipe { .. }) {
                    "is not a pipe"
                } else if !same_inputs(net, start.edge, edge) {
                    "differs in material or load case inputs from the first chord"
                } else if net.stress_data.sections.get(&edge.id) != Some(section) {
                    "does not share the first chord's section and arc data"
                } else {
                    return None;
                };
                Some(format!("Edge {} {reason}", edge.id))
            });
            if let Some(reason) = conflict {
                warn(&reason);
                continue;
            }
            if !angle.is_finite()
                || (norm3(incoming) - arc.radius_m * (angle / 2.0).tan()).abs() > tolerance
                || (norm3(incoming) - norm3(outgoing)).abs() > tolerance
            {
                warn(&format!(
                    "Tangent geometry at N{} and N{} does not fit the stored radius and vertex offset",
                    start.edge.from, finish.edge.to
                ));
                continue;
            }
            if arc
                .angle_rad
                .is_some_and(|a| (a - angle).abs() * arc.radius_m > tolerance)
            {
                warn("The recorded bend angle differs from the tangents");
                continue;
            }
            // A named station may coincide with either tangent. A stale ID or
            // a conflicting endpoint angle cannot be represented by this BEND.
            let mut station_angles = bend.stations.clone();
            for (id, theta) in [(start.edge.from, 0.0), (finish.edge.to, angle)] {
                if station_angles
                    .remove(&id)
                    .is_some_and(|a| (a.to_radians() - theta).abs() * arc.radius_m > tolerance)
                {
                    warn(&format!("Tangent station N{id} has a conflicting angle"));
                    continue 'bends;
                }
            }
            let plain_at = |node, dir| {
                at_node
                    .get(&node)
                    .into_iter()
                    .flatten()
                    .copied()
                    .find(|&i| {
                        let e = &elements[i];
                        if removed.contains(&i)
                            || chords.contains(&i)
                            || !matches!(e.edge.kind, EdgeKind::Pipe { .. })
                            || net
                                .stress_data
                                .sections
                                .get(&e.edge.id)
                                .is_some_and(|s| s.bend_arc.is_some())
                        {
                            return false;
                        }
                        let peer = if e.from == node { e.to } else { e.from };
                        parallel(sub3(physical[&peer], physical[&node]), dir)
                    })
            };
            // Contraction removes a physical node. Both ends of a CNODE link
            // need external numbers, even when just one owns the restraint.
            let attached = |id| {
                linked.contains(&id)
                    || net.node(id).is_some_and(|node| {
                        node.support != piping_ir::SupportKind::Free
                            || node.external_load_kn.is_some()
                            || node.imposed_displacement_m.is_some()
                    })
                    || net.stress_data.snubbers.contains_key(&id)
                    || net.stress_data.bilinear_stops.contains_key(&id)
                    || net.stress_data.branches.contains_key(&id)
                    || net.stress_data.joints.contains_key(&id)
                    || net
                        .stress_data
                        .cases
                        .values()
                        .any(|c| c.loads.contains_key(&id) || c.movements.contains_key(&id))
            };
            let next = (!bend.absorbed_tangents[1] && at_node[&far].len() == 2)
                .then(|| plain_at(far, outgoing))
                .flatten();
            let previous = plain_at(near, mul3(incoming, -1.0)).filter(|&i| {
                let e = &elements[i];
                !bend.absorbed_tangents[0]
                    && at_node[&near].len() == 2
                    && !attached(start.edge.from)
                    && !bend.stations.contains_key(&start.edge.from)
                    && e.to == near
                    && e.bend.is_none()
                    && e.reducer.is_none()
                    && net.stress_data.sections.get(&e.edge.id).is_some_and(|s| {
                        let mut chord_section = *section;
                        chord_section.bend_arc = None;
                        chord_section.bend_flanged_ends = 0;
                        chord_section.bend_flexibility_factor = None;
                        *s == chord_section
                    })
                    && same_inputs(net, start.edge, e.edge)
            });
            // A non-regular station must have an explicit CAESAR station number. Keep
            // named source stations and any newly attached data at generated stations.
            let mut stations = Vec::new();
            let tangent = mul3(incoming, 1.0 / norm3(incoming));
            let center = add3(
                physical[&near],
                mul3(cross3(arc.normal, tangent), arc.radius_m),
            );
            let radial = sub3(physical[&near], center);
            // A BEND reconstructs intermediate nodes from angle alone. Never
            // project a moved station back onto the arc or disconnect a branch.
            let on_arc = |theta: f64| {
                add3(
                    center,
                    add3(
                        mul3(radial, theta.cos()),
                        mul3(tangent, arc.radius_m * theta.sin()),
                    ),
                )
            };
            if !parallel(cross3(incoming, outgoing), arc.normal)
                || norm3(sub3(on_arc(angle), v)) > tolerance
            {
                warn("The stored bend plane differs from the two tangents");
                continue;
            }
            let mut last_angle = 0.0;
            for &i in chords.iter().take(chords.len() - 1) {
                let station = &elements[i];
                let id = station.edge.to;
                if at_node[&station.to].len() != 2 {
                    warn(&format!(
                        "Intermediate station N{id} has another connected run"
                    ));
                    continue 'bends;
                }
                let position = physical[&station.to];
                let rv = sub3(position, center);
                let explicit = station_angles.remove(&id);
                let theta = explicit.map(f64::to_radians).unwrap_or_else(|| {
                    dot3(cross3(radial, rv), arc.normal).atan2(dot3(radial, rv))
                });
                if !(last_angle < theta && theta < angle)
                    || norm3(sub3(on_arc(theta), position)) > tolerance
                {
                    warn(&format!(
                        "Intermediate station N{id} does not follow the recorded bend arc"
                    ));
                    continue 'bends;
                }
                last_angle = theta;
                // Only the eight regular subdivisions are regenerated by
                // expand_bend. Preserve a displaced but still circular station.
                let regular = angle * (theta / angle * 8.0).round() / 8.0;
                if explicit.is_some()
                    || attached(id)
                    || norm3(sub3(on_arc(regular), position)) > tolerance
                {
                    stations.push((explicit.unwrap_or_else(|| theta.to_degrees()), station.to));
                }
            }
            if let Some(id) = station_angles.keys().next() {
                warn(&format!(
                    "Recorded station N{id} is missing from the chord chain"
                ));
                continue;
            }
            if stations.len() > 3 {
                warn(&format!(
                    "{} intermediate stations have numbers or attachments, but the CII exporter writes at most 3 per BEND",
                    stations.len()
                ));
                continue;
            }

            // External projects can have a valid arc and a kink where a
            // neighbouring pipe meets it. Inspect the original runs before
            // contractions. At a branch we cannot infer a unique approach.
            for (node, station, direction, absorbed) in [
                (
                    near,
                    start.edge.from,
                    mul3(incoming, -1.0),
                    bend.absorbed_tangents[0],
                ),
                (far, finish.edge.to, outgoing, bend.absorbed_tangents[1]),
            ] {
                if absorbed || at_node[&node].len() != 2 {
                    continue;
                }
                for &i in &at_node[&node] {
                    let edge = &net.edges[i];
                    if chords.contains(&i)
                        || !matches!(edge.kind, EdgeKind::Pipe { .. })
                        || net.stress_data.is_arc_piece(edge.id)
                    {
                        continue;
                    }
                    let other = if edge.from == station {
                        edge.to
                    } else {
                        edge.from
                    };
                    let approach = sub3(physical[&numbers[&other]], physical[&node]);
                    if !parallel(approach, direction) {
                        warnings.insert(format!(
                            "Imported bend ending at N{}: pipe E{} is not tangent at N{station}. \
                             The BEND is written with the change of direction at the physical station. \
                             Review the connection before using this file.",
                            finish.edge.to, edge.id
                        ));
                    }
                }
            }

            let record = Bend {
                radius: arc.radius_m,
                flanged_ends: section.bend_flanged_ends,
                flexibility: section.bend_flexibility_factor.unwrap_or(0.0),
                stations,
            };
            let virtual_element = previous.unwrap_or(first);
            if previous.is_some() {
                removed.insert(first);
            }
            removed.extend(chords.iter().skip(1).copied());
            endpoint_edits.push((virtual_element, false, far));
            elements[virtual_element].bend = Some(record);
            positions.insert(far, vertex);
            if next.is_none() {
                // Retain the far tangent even when the importer absorbed the entire
                // outgoing straight run, and reconnect any runs leaving that tangent.
                let alias = allocate();
                positions.insert(alias, v);
                for &i in &at_node[&far] {
                    if i != virtual_element && !removed.contains(&i) {
                        endpoint_edits.push((i, elements[i].from == far, alias));
                    }
                }
                let edge = elements[virtual_element].edge;
                elements.push(Element {
                    edge,
                    from: far,
                    to: alias,
                    bend: None,
                    reducer: None,
                });
            }
        }
        for (i, from, node) in endpoint_edits {
            if from {
                elements[i].from = node;
            } else {
                elements[i].to = node;
            }
        }
        for (i, element) in elements
            .iter()
            .enumerate()
            .filter(|(i, _)| !removed.contains(i))
        {
            if net
                .stress_data
                .sections
                .get(&element.edge.id)
                .is_some_and(|s| s.bend_arc.is_some())
                && element.bend.is_none()
                && i < net.edges.len()
                && !diagnosed_chords.contains(&element.edge.id)
            {
                warnings.insert(format!("Bend chord on edge {} is exported straight because its virtual corner could not be reconstructed.", element.edge.id));
            }
        }

        let elements: Vec<_> = elements
            .into_iter()
            .enumerate()
            .filter_map(|(i, element)| (!removed.contains(&i)).then_some(element))
            .collect();
        let mut owners: BTreeMap<_, Vec<_>> = BTreeMap::new();
        let mut adjacency: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (i, element) in elements.iter().enumerate() {
            for (a, b) in [(element.from, element.to), (element.to, element.from)] {
                owners.entry(a).or_default().push(i);
                adjacency.entry(a).or_default().push(b);
            }
            if let Some(bend) = &element.bend {
                for &(_, node) in &bend.stations {
                    owners.entry(node).or_default().push(i);
                }
            }
        }
        let mut seen = BTreeSet::new();
        let mut seeds = Vec::new();
        for element in &elements {
            if seen.contains(&element.from) {
                continue;
            }
            seeds.push(element.from);
            let mut pending = vec![element.from];
            while let Some(node) = pending.pop() {
                if seen.insert(node) {
                    pending.extend(&adjacency[&node]);
                }
            }
        }
        // Piping node IDs usually coincide with CAESAR node numbers. Preserve the
        // lookup from original IDs too when a node had to be renumbered.
        let owners = numbers
            .iter()
            .filter_map(|(&id, number)| owners.remove(number).map(|indices| (id, indices)))
            .collect();
        Ok(Self {
            elements,
            positions,
            owners,
            seeds,
            numbers,
        })
    }
}

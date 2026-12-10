use piping_ir::{
    EdgeId, EdgeKind, HydraulicNodeKind, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};

/// ASME B31.1 Table 121.5 suggested maximum horizontal support spacing by DN:
/// `(dn, water_service_m, gas_or_steam_service_m)`.
const B31_1_MAX_SPANS_M: &[(u32, f64, f64)] = &[
    (25, 2.1, 2.7),
    (40, 2.7, 3.7),
    (50, 3.0, 4.0),
    (65, 3.4, 4.3),
    (80, 3.7, 4.6),
    (100, 4.3, 5.2),
    (125, 4.9, 5.8),
    (150, 5.2, 6.4),
    (200, 5.8, 7.3),
    (250, 6.7, 8.5),
    (300, 7.0, 9.1),
    (350, 7.6, 9.8),
    (400, 8.2, 10.7),
    (450, 8.5, 11.3),
    (500, 9.1, 11.9),
    (600, 9.8, 12.8),
];

/// Returns ASME B31.1 Table 121.5 suggested maximum horizontal support span (m) for `dn`.
/// Uses water service when `liquid_service` is true (`fluid.density_kg_m3 >= 100.0`),
/// and gas/steam service otherwise. Linearly interpolates for intermediate DNs.
pub fn suggested_max_span_m(dn: u32, liquid_service: bool) -> f64 {
    let select = |row: &(u32, f64, f64)| if liquid_service { row.1 } else { row.2 };
    if dn <= B31_1_MAX_SPANS_M[0].0 {
        return select(&B31_1_MAX_SPANS_M[0]);
    }
    let last = B31_1_MAX_SPANS_M.len() - 1;
    if dn >= B31_1_MAX_SPANS_M[last].0 {
        return select(&B31_1_MAX_SPANS_M[last]);
    }
    for i in 1..B31_1_MAX_SPANS_M.len() {
        let prev = &B31_1_MAX_SPANS_M[i - 1];
        let curr = &B31_1_MAX_SPANS_M[i];
        if dn <= curr.0 {
            let t = (dn - prev.0) as f64 / (curr.0 - prev.0) as f64;
            let y0 = select(prev);
            let y1 = select(curr);
            return y0 + t * (y1 - y0);
        }
    }
    select(&B31_1_MAX_SPANS_M[last])
}

/// Whether a node carries the pipe's weight for span purposes.
fn carries_weight(node: &PipingNode) -> bool {
    match &node.support {
        SupportKind::Free => false,
        SupportKind::Flexible { k_trans_kn_m, .. } => k_trans_kn_m[2] > 0.0,
        _ => true,
    }
}

/// A run of pipe and valve edges between span breaks, in walking order:
/// `nodes.len() == edges.len() + 1`.
struct Chain {
    nodes: Vec<usize>,
    edges: Vec<usize>,
}

/// Unit direction of `edge` leaving node index `from`.
fn edge_direction(net: &PipingNetwork, edge: &PipingEdge, from_id: usize) -> Option<[f64; 3]> {
    let (a, b) = (net.node(edge.from)?, net.node(edge.to)?);
    let (p, q) = if edge.from == from_id { (a.position, b.position) } else { (b.position, a.position) };
    let d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    (len > 1e-12).then(|| [d[0] / len, d[1] / len, d[2] / len])
}

/// Splits the network into unsupported runs. A run ends at a node that carries weight, at a
/// pump (equipment) or at a dead end; free nodes with exactly two pipe/valve edges are
/// walked through. At a free branch node (tee) the run continues straight through, into the
/// edge collinear with the one it arrived by, so an unsupported main is measured across the
/// tee; the other branches start their own runs at the tee.
fn chains(net: &PipingNetwork) -> Vec<Chain> {
    let index: std::collections::HashMap<usize, usize> =
        net.nodes.iter().enumerate().map(|(i, n)| (n.id, i)).collect();
    let mut adjacency: Vec<Vec<(usize, usize)>> = vec![Vec::new(); net.nodes.len()];
    let mut degree = vec![0usize; net.nodes.len()];
    let mut pump_node = vec![false; net.nodes.len()];
    for (ei, edge) in net.edges.iter().enumerate() {
        let (Some(&a), Some(&b)) = (index.get(&edge.from), index.get(&edge.to)) else {
            continue;
        };
        degree[a] += 1;
        degree[b] += 1;
        match edge.kind {
            EdgeKind::Pump { .. } => {
                pump_node[a] = true;
                pump_node[b] = true;
            }
            _ => {
                adjacency[a].push((ei, b));
                adjacency[b].push((ei, a));
            }
        }
    }
    // Hard breaks end every run; free branch nodes only end the runs that turn there.
    let hard_break = |i: usize| carries_weight(&net.nodes[i]) || pump_node[i] || degree[i] < 2;
    let soft_start = |i: usize| !hard_break(i) && degree[i] > 2;
    let mut used = vec![false; net.edges.len()];
    let mut out = Vec::new();
    let walk = |start: usize, first: (usize, usize), used: &mut Vec<bool>| {
        let mut chain = Chain { nodes: vec![start], edges: Vec::new() };
        let (mut edge, mut node) = first;
        loop {
            used[edge] = true;
            chain.edges.push(edge);
            chain.nodes.push(node);
            if hard_break(node) {
                break;
            }
            let id = net.nodes[node].id;
            let next = if degree[node] == 2 {
                adjacency[node].iter().find(|(e, _)| !used[*e]).copied()
            } else {
                // Straight through a free tee: the unused edge continuing the arrival direction.
                let arrive = edge_direction(net, &net.edges[edge], id).map(|d| [-d[0], -d[1], -d[2]]);
                adjacency[node].iter().copied().find(|&(e, _)| {
                    !used[e]
                        && match (arrive, edge_direction(net, &net.edges[e], id)) {
                            (Some(a), Some(b)) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.9999,
                            _ => false,
                        }
                })
            };
            match next {
                Some(next) => (edge, node) = next,
                None => break,
            }
        }
        chain
    };
    // Hard breaks first, so a main run is walked across a free tee before the tee starts the
    // runs of its branches.
    for pass in [&hard_break as &dyn Fn(usize) -> bool, &soft_start] {
        for (start, incident) in adjacency.iter().enumerate().filter(|(i, _)| pass(*i)) {
            for &first in incident {
                if !used[first.0] {
                    out.push(walk(start, first, &mut used));
                }
            }
        }
    }
    // Closed loops of free nodes have no break: walk them from any node.
    for (start, incident) in adjacency.iter().enumerate() {
        while let Some(&first) = incident.iter().find(|(e, _)| !used[*e]) {
            out.push(walk(start, first, &mut used));
        }
    }
    out
}

fn horizontal_length(net: &PipingNetwork, edge: &PipingEdge) -> f64 {
    match (net.node(edge.from), net.node(edge.to)) {
        (Some(a), Some(b)) => (b.position[0] - a.position[0]).hypot(b.position[1] - a.position[1]),
        _ => 0.0,
    }
}

fn edge_dn(edge: &PipingEdge) -> Option<u32> {
    match edge.kind {
        EdgeKind::Pipe { dn, .. } | EdgeKind::Valve { dn, .. } => Some(dn),
        EdgeKind::Pump { .. } => None,
    }
}

/// Suggested span for a run: the smallest over its edges.
fn chain_max_span(net: &PipingNetwork, chain: &Chain, liquid_service: bool) -> f64 {
    chain
        .edges
        .iter()
        .filter_map(|&e| edge_dn(&net.edges[e]))
        .map(|dn| suggested_max_span_m(dn, liquid_service))
        .fold(f64::INFINITY, f64::min)
}

/// Returns the IDs of the pipe and valve edges lying in an unsupported horizontal run longer
/// than the ASME B31.1 Table 121.5 suggested span. A run is measured between nodes that
/// carry weight (any support but `Free`, or a `Flexible` with vertical stiffness), through
/// free intermediate nodes, so several short edges with no support between them count as
/// one span.
pub fn long_span_edges(net: &PipingNetwork) -> Vec<EdgeId> {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;
    let mut violating: Vec<EdgeId> = chains(net)
        .iter()
        .filter(|c| {
            let span: f64 = c.edges.iter().map(|&e| horizontal_length(net, &net.edges[e])).sum();
            span > chain_max_span(net, c, liquid_service) + 1e-6
        })
        .flat_map(|c| c.edges.iter().map(|&e| net.edges[e].id))
        .collect();
    violating.sort_unstable();
    violating
}

/// Total relative excess of unsupported runs over their suggested spans,
/// `Σ max(span / max_span − 1, 0)`; zero when every run is within its span.
pub fn span_excess(net: &PipingNetwork) -> f64 {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;
    chains(net)
        .iter()
        .map(|c| {
            let span: f64 = c.edges.iter().map(|&e| horizontal_length(net, &net.edges[e])).sum();
            (span / chain_max_span(net, c, liquid_service) - 1.0).max(0.0)
        })
        .sum()
}

/// Puts rests on free intermediate nodes of every run still longer than its suggested span,
/// walking from one end and supporting the last free node before the span would be
/// exceeded. Only `Free` nodes are changed: an existing restraint (e.g. a `Flexible` with no
/// vertical stiffness) is kept, and the run is then supported at the nearest free node
/// before it. A closed loop of free nodes is first supported at the node it starts from.
/// Assumes no single edge is longer than the span (split those first).
pub(crate) fn support_long_runs(net: &mut PipingNetwork) -> usize {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;
    let is_free = |net: &PipingNetwork, i: usize| matches!(net.nodes[i].support, SupportKind::Free);
    let mut to_support = Vec::new();
    for chain in chains(net) {
        let max_span = chain_max_span(net, &chain, liquid_service);
        let total: f64 = chain.edges.iter().map(|&e| horizontal_length(net, &net.edges[e])).sum();
        if total <= max_span + 1e-6 {
            continue;
        }
        let first = chain.nodes[0];
        if chain.nodes.last() == Some(&first) && is_free(net, first) {
            to_support.push(first);
        }
        // Cumulative horizontal position of each chain node.
        let mut at = vec![0.0];
        for &e in &chain.edges {
            at.push(at.last().unwrap() + horizontal_length(net, &net.edges[e]));
        }
        let end = chain.nodes.len() - 1;
        let mut last = 0usize; // index of the last boundary (support or run end)
        while at[end] - at[last] > max_span + 1e-6 {
            // Farthest free interior node within reach of the last boundary.
            let pick = (last + 1..end)
                .rev()
                .find(|&k| at[k] - at[last] <= max_span + 1e-6 && is_free(net, chain.nodes[k]));
            match pick {
                Some(k) => {
                    to_support.push(chain.nodes[k]);
                    last = k;
                }
                None => break, // no free node within reach: the span stays flagged
            }
        }
    }
    to_support.sort_unstable();
    to_support.dedup();
    for &i in &to_support {
        net.nodes[i].support = SupportKind::Rest { friction: 0.3 };
    }
    to_support.len()
}

/// Splits every horizontal pipe edge exceeding its ASME B31.1 Table 121.5 suggested span
/// into `ceil(horiz_len / max_span)` equal sub-edges, inserting intermediate
/// `Junction { demand_m3_s: 0.0 }` nodes with `SupportKind::Rest { friction: 0.3 }`, then
/// puts rests on existing free nodes of runs that are still too long between supports.
///
/// Returns `(updated_network, added_support_count)`.
pub fn place_supports_for_spans(net: &PipingNetwork) -> (PipingNetwork, usize) {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;

    let mut next_node_id = net.nodes.iter().map(|n| n.id).max().unwrap_or(0) + 1;
    let mut next_edge_id = net.edges.iter().map(|e| e.id).max().unwrap_or(0) + 1;

    let mut new_nodes = net.nodes.clone();
    let mut new_edges = Vec::with_capacity(net.edges.len());
    let mut added_supports = 0usize;

    for edge in &net.edges {
        let EdgeKind::Pipe {
            dn,
            schedule,
            roughness_m,
            minor_loss_k,
            bend_radius_m,
            insulation_thickness_m,
            insulation_density_kg_m3,
        } = &edge.kind
        else {
            new_edges.push(edge.clone());
            continue;
        };

        let (Some(n_from), Some(n_to)) = (net.node(edge.from), net.node(edge.to)) else {
            new_edges.push(edge.clone());
            continue;
        };

        let a = n_from.position;
        let b = n_to.position;
        let horiz_len = (b[0] - a[0]).hypot(b[1] - a[1]);
        let max_span = suggested_max_span_m(*dn, liquid_service);

        if horiz_len <= max_span + 1e-6 {
            new_edges.push(edge.clone());
            continue;
        }

        let n_segs = (horiz_len / max_span).ceil().max(2.0) as usize;
        let seg_minor_k = *minor_loss_k / (n_segs as f64);

        let mut prev_node_id = edge.from;
        for seg_idx in 0..n_segs {
            let is_last = seg_idx + 1 == n_segs;
            let curr_to_id = if is_last {
                edge.to
            } else {
                let frac = (seg_idx + 1) as f64 / (n_segs as f64);
                let pos = [
                    a[0] + frac * (b[0] - a[0]),
                    a[1] + frac * (b[1] - a[1]),
                    a[2] + frac * (b[2] - a[2]),
                ];
                let nid = next_node_id;
                next_node_id += 1;
                added_supports += 1;
                new_nodes.push(PipingNode {
                    id: nid,
                    name: Some(format!("SUP_E{}_{}", edge.id, seg_idx + 1)),
                    position: pos,
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                });
                nid
            };

            let sub_edge_id = if seg_idx == 0 {
                edge.id
            } else {
                let eid = next_edge_id;
                next_edge_id += 1;
                eid
            };

            let sub_name = edge
                .name
                .as_ref()
                .map(|base| format!("{}_{}", base, seg_idx + 1));

            let mut hydraulic_data = edge.hydraulic_data.clone();
            if seg_idx != 0 {
                // The original fitting path is charged once. All subspans use the same local liquid.
                hydraulic_data.fittings.clear();
            }
            new_edges.push(PipingEdge {
                hydraulic_data,
                id: sub_edge_id,
                name: sub_name,
                from: prev_node_id,
                to: curr_to_id,
                kind: EdgeKind::Pipe {
                    dn: *dn,
                    schedule: schedule.clone(),
                    roughness_m: *roughness_m,
                    minor_loss_k: seg_minor_k,
                    bend_radius_m: if is_last { *bend_radius_m } else { None },
                    insulation_thickness_m: *insulation_thickness_m,
                    insulation_density_kg_m3: *insulation_density_kg_m3,
                },
                material: edge.material.clone(),
            });

            prev_node_id = curr_to_id;
        }
    }

    let mut updated = net.clone();
    updated.nodes = new_nodes;
    updated.edges = new_edges;
    added_supports += support_long_runs(&mut updated);
    (updated, added_supports)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use piping_ir::{Fluid, HydraulicNodeKind, MaterialSpec, PipingNode};

    use super::*;

    fn node(id: usize, x: f64, y: f64, support: SupportKind) -> PipingNode {
        PipingNode {
            id,
            name: None,
            position: [x, y, 0.0],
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
            material: "a106".into(),
            kind: EdgeKind::Pipe {
                dn: 100,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
        }
    }

    fn net(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        PipingNetwork {
            version: 1,
            name: "spans".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: Vec::new(),
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    #[test]
    fn a_free_tee_does_not_hide_the_main_run() {
        // 6 m DN100 water main between anchors with a free tee in the middle and a 3 m
        // anchored branch: the main is one 6 m span (> 4.3 m), the branch is 3 m.
        let a = SupportKind::Anchor;
        let f = SupportKind::Free;
        let n = net(
            vec![node(1, 0.0, 0.0, a.clone()), node(2, 3.0, 0.0, f), node(3, 6.0, 0.0, a.clone()), node(4, 3.0, 3.0, a)],
            vec![pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 2, 4)],
        );
        assert_eq!(long_span_edges(&n), vec![1, 2]);
        assert!((span_excess(&n) - (6.0 / 4.3 - 1.0)).abs() < 1e-9);
    }

    #[test]
    fn span_repair_keeps_existing_restraints() {
        // Two 3 m edges between anchors; the midpoint has an axial spring with no vertical
        // stiffness. The run is 6 m, but no free node can take a rest: nothing is changed.
        let spring = SupportKind::Flexible { k_trans_kn_m: [100.0, 0.0, 0.0], k_rot_knm_rad: [0.0; 3] };
        let mut n = net(
            vec![node(1, 0.0, 0.0, SupportKind::Anchor), node(2, 3.0, 0.0, spring.clone()), node(3, 6.0, 0.0, SupportKind::Anchor)],
            vec![pipe(1, 1, 2), pipe(2, 2, 3)],
        );
        assert_eq!(support_long_runs(&mut n), 0);
        assert_eq!(n.nodes[1].support, spring);
    }

    #[test]
    fn a_free_loop_gets_its_start_node_supported() {
        // Square loop of four 3 m edges, all nodes free: no two adjacent edges may be left
        // as one 6 m span.
        let f = || SupportKind::Free;
        let mut n = net(
            vec![node(1, 0.0, 0.0, f()), node(2, 3.0, 0.0, f()), node(3, 3.0, 3.0, f()), node(4, 0.0, 3.0, f())],
            vec![pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 4), pipe(4, 4, 1)],
        );
        assert!(!long_span_edges(&n).is_empty());
        support_long_runs(&mut n);
        assert!(long_span_edges(&n).is_empty(), "{:?}", n.nodes.iter().map(|n| &n.support).collect::<Vec<_>>());
    }
}

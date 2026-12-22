use crate::support_opt::SupportLocks;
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

/// Gap between an elbow's tangent point and a support placed next to it on the straight (m).
const SUPPORT_GAP_AFTER_BEND_M: f64 = 0.1;

/// Optimization keeps the topology fixed. Standalone placement may split a
/// straight to make room for a support beside the bend.
#[derive(Clone, Copy)]
enum RestPlacement<'a> {
    ExistingNodes(&'a SupportLocks),
    OffsetOntoStraight,
}

/// A free bend corner: its bend radius and the deflection angle (rad) of the turn.
fn bend_corners(net: &PipingNetwork) -> std::collections::HashMap<usize, (f64, f64)> {
    let mut incident: std::collections::HashMap<usize, Vec<&PipingEdge>> = Default::default();
    for e in &net.edges {
        incident.entry(e.from).or_default().push(e);
        incident.entry(e.to).or_default().push(e);
    }
    let mut out = std::collections::HashMap::new();
    for (i, node) in net.nodes.iter().enumerate() {
        let Some(edges) = incident.get(&node.id) else { continue };
        if edges.len() != 2 || !matches!(node.support, SupportKind::Free) {
            continue;
        }
        let radius = edges.iter().find_map(|e| match e.kind {
            EdgeKind::Pipe { bend_radius_m: Some(r), .. } if e.to == node.id && r > 0.0 => Some(r),
            _ => None,
        });
        let (Some(r), Some(a), Some(b)) = (
            radius,
            edge_direction(net, edges[0], node.id),
            edge_direction(net, edges[1], node.id),
        ) else {
            continue;
        };
        let cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).clamp(-1.0, 1.0);
        let deflection = std::f64::consts::PI - cos.acos();
        if deflection > 1e-3 && deflection < std::f64::consts::PI - 1e-3 {
            out.insert(i, (r, deflection));
        }
    }
    out
}

/// A place a span rest can go: chain position `pos` (m), next to chain node `k`; `on_edge` is
/// `None` for the node itself, or the edge index of a straight beside the bend corner `k`.
#[derive(Clone, Copy)]
struct RestCandidate {
    pos: f64,
    k: usize,
    on_edge: Option<usize>,
}

/// A rest to add on edge `edge` (index), `distance` metres from its end at node `corner` (id).
struct StraightRest {
    edge_id: EdgeId,
    corner: usize,
    distance: f64,
}

/// Puts rests on free intermediate nodes of every run still longer than its suggested span,
/// walking from one end and supporting the farthest point before the span would be exceeded.
/// Only `Free` nodes are changed: an existing restraint (e.g. a `Flexible` with no vertical
/// stiffness) is kept, and the run is then supported at the nearest free point before it. A
/// closed loop of free nodes is first supported at the node it starts from. With
/// [`RestPlacement::OffsetOntoStraight`], a point at a bend corner is replaced by new nodes on
/// the straights on either side of the elbow, just past its tangent points.
/// Assumes no single edge is longer than the span (split those first).
fn support_long_runs_with(net: &mut PipingNetwork, placement: RestPlacement<'_>) -> usize {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;
    let eligible = |i: usize| {
        let node = &net.nodes[i];
        matches!(node.support, SupportKind::Free)
            && !matches!(placement, RestPlacement::ExistingNodes(locks) if locks.contains(node.id))
    };
    let corners = match placement {
        RestPlacement::ExistingNodes(_) => Default::default(),
        RestPlacement::OffsetOntoStraight => bend_corners(net),
    };
    let mut to_support = Vec::new();
    let mut straight_rests: Vec<StraightRest> = Vec::new();
    for mut chain in chains(net) {
        let max_span = chain_max_span(net, &chain, liquid_service);
        let total: f64 = chain.edges.iter().map(|&e| horizontal_length(net, &net.edges[e])).sum();
        if total <= max_span + 1e-6 {
            continue;
        }
        let first = chain.nodes[0];
        if chain.nodes.last() == Some(&first) && !carries_weight(&net.nodes[first]) {
            // A free loop has an arbitrary origin. If it is locked, start at
            // a real eligible seat so the closing span is measured across it.
            if matches!(placement, RestPlacement::ExistingNodes(_)) && !eligible(first) {
                let Some(k) = chain.nodes.iter().position(|&i| eligible(i)) else { continue };
                chain.nodes.pop();
                chain.nodes.rotate_left(k);
                chain.edges.rotate_left(k);
                chain.nodes.push(chain.nodes[0]);
            }
            let start = chain.nodes[0];
            if eligible(start) && !corners.contains_key(&start) {
                to_support.push(start);
            }
        }
        // Cumulative horizontal position of each chain node.
        let mut at = vec![0.0];
        for &e in &chain.edges {
            at.push(at.last().unwrap() + horizontal_length(net, &net.edges[e]));
        }
        let end = chain.nodes.len() - 1;
        // Candidate rest points along the run: free interior nodes, or the straights beside a
        // bend corner.
        let mut candidates: Vec<RestCandidate> = Vec::new();
        for (k, &node_at) in at.iter().enumerate().take(end).skip(1) {
            if !eligible(chain.nodes[k]) {
                continue;
            }
            let Some(&(radius, deflection)) = corners.get(&chain.nodes[k]) else {
                candidates.push(RestCandidate { pos: node_at, k, on_edge: None });
                continue;
            };
            let offset = radius * (deflection / 2.0).tan() + SUPPORT_GAP_AFTER_BEND_M;
            for (edge_pos, sign) in [(k - 1, -1.0), (k, 1.0)] {
                let edge = &net.edges[chain.edges[edge_pos]];
                // Only pipe is split: a valve or pump split in two would count its loss, mass
                // and control twice.
                if !matches!(edge.kind, EdgeKind::Pipe { .. }) {
                    continue;
                }
                let (Some(a), Some(b)) = (net.node(edge.from), net.node(edge.to)) else { continue };
                let length = ((b.position[0] - a.position[0]).powi(2)
                    + (b.position[1] - a.position[1]).powi(2)
                    + (b.position[2] - a.position[2]).powi(2))
                .sqrt();
                let horizontal = horizontal_length(net, edge);
                // Only a mostly horizontal straight long enough to leave pipe on both sides.
                if horizontal < 0.5 * length || length < offset + SUPPORT_GAP_AFTER_BEND_M {
                    continue;
                }
                candidates.push(RestCandidate {
                    pos: node_at + sign * offset * horizontal / length,
                    k,
                    on_edge: Some(chain.edges[edge_pos]),
                });
            }
        }
        candidates.sort_by(|a, b| a.pos.total_cmp(&b.pos));
        let mut last_at = 0.0;
        while at[end] - last_at > max_span + 1e-6 {
            // Farthest candidate within reach of the last support.
            let pick = candidates
                .iter()
                .rev()
                .find(|c| c.pos > last_at + 1e-6 && c.pos - last_at <= max_span + 1e-6)
                .or_else(|| match placement {
                    // Keep the unavoidable gap in the evaluated span list, but
                    // start a new span at the first eligible seat beyond it.
                    RestPlacement::ExistingNodes(_) => candidates.iter().find(|c| c.pos > last_at + 1e-6),
                    RestPlacement::OffsetOntoStraight => None,
                })
                .copied();
            let Some(RestCandidate { pos, k, on_edge }) = pick else { break }; // the span stays flagged
            match on_edge {
                None => to_support.push(chain.nodes[k]),
                Some(edge_index) => {
                    let corner_id = net.nodes[chain.nodes[k]].id;
                    let (radius, deflection) = corners[&chain.nodes[k]];
                    straight_rests.push(StraightRest {
                        edge_id: net.edges[edge_index].id,
                        corner: corner_id,
                        distance: radius * (deflection / 2.0).tan() + SUPPORT_GAP_AFTER_BEND_M,
                    });
                }
            }
            last_at = pos;
        }
    }
    to_support.sort_unstable();
    to_support.dedup();
    for &i in &to_support {
        net.nodes[i].support = SupportKind::Rest { friction: 0.3 };
    }
    // Pieces each original edge has been split into, so a second rest on the same edge
    // finds the piece that now touches its corner.
    let mut pieces: std::collections::HashMap<EdgeId, Vec<EdgeId>> = Default::default();
    let inserted = straight_rests.iter().filter(|rest| insert_rest_near(net, rest, &mut pieces)).count();
    to_support.len() + inserted
}

/// Node-only second start. A locked free node is neither a candidate nor a span break.
pub(crate) fn support_long_runs(net: &mut PipingNetwork, locks: &SupportLocks) -> usize {
    support_long_runs_with(net, RestPlacement::ExistingNodes(locks))
}

/// Splits the piece of edge `rest.edge_id` touching `rest.corner` with a new rested node
/// `rest.distance` from the corner. The bend radius, which belongs to the `to` node, stays on
/// the piece ending there; minor losses are shared by length and fittings stay on the first
/// piece. Returns false, changing nothing, when the piece is too short for the rest (a short
/// straight between two elbows that already took one).
fn insert_rest_near(
    net: &mut PipingNetwork,
    rest: &StraightRest,
    pieces: &mut std::collections::HashMap<EdgeId, Vec<EdgeId>>,
) -> bool {
    let family = pieces.entry(rest.edge_id).or_insert_with(|| vec![rest.edge_id]);
    let Some(ei) = net
        .edges
        .iter()
        .position(|e| (e.from == rest.corner || e.to == rest.corner) && family.contains(&e.id))
    else {
        return false;
    };
    let edge = net.edges[ei].clone();
    if !matches!(edge.kind, EdgeKind::Pipe { .. }) || net.stress_data.is_arc_piece(edge.id)
        || net.stress_data.inline_components.contains_key(&edge.id)
    {
        return false;
    }
    let (Some(a), Some(b)) = (net.node(edge.from).cloned(), net.node(edge.to).cloned()) else { return false };
    let d = [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]];
    let length = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    if length <= rest.distance + SUPPORT_GAP_AFTER_BEND_M {
        return false;
    }
    let frac = if edge.to == rest.corner { 1.0 - rest.distance / length } else { rest.distance / length };
    let node_id = net.nodes.iter().map(|n| n.id).max().unwrap_or(0) + 1;
    let edge_id = net.edges.iter().map(|e| e.id).max().unwrap_or(0) + 1;
    net.nodes.push(PipingNode {
        id: node_id,
        name: Some(format!("SUP_E{}_B{}", rest.edge_id, rest.corner)),
        position: [a.position[0] + frac * d[0], a.position[1] + frac * d[1], a.position[2] + frac * d[2]],
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support: SupportKind::Rest { friction: 0.3 },
        imposed_displacement_m: None,
        external_load_kn: None,
    });
    let mut first = edge.clone();
    let mut second = edge;
    first.to = node_id;
    second.id = edge_id;
    second.from = node_id;
    second.hydraulic_data.fittings.clear();
    if let (EdgeKind::Pipe { bend_radius_m, minor_loss_k, .. }, EdgeKind::Pipe { minor_loss_k: k2, .. }) =
        (&mut first.kind, &mut second.kind)
    {
        *bend_radius_m = None;
        *k2 = *minor_loss_k * (1.0 - frac);
        *minor_loss_k *= frac;
    }
    second.name = first.name.as_deref().map(|name| next_piece_name(net, name, family.len() + 1));
    family.push(edge_id);
    net.stress_data.split_edge(first.id, &[(first.id, frac), (edge_id, 1.0 - frac)]);
    net.edges[ei] = first;
    net.edges.insert(ei + 1, second);
    true
}

/// Name for a new piece split off the run called `name`. A run that is already a numbered
/// piece (`L-1_2`, with an `L-1_1` beside it) gets the next free number of the same family
/// (`L-1_3`) rather than a nested suffix (`L-1_2_2`); any other run gets `{name}_{fallback}`.
fn next_piece_name(net: &PipingNetwork, name: &str, fallback: usize) -> String {
    let used = |candidate: &str| net.edges.iter().any(|e| e.name.as_deref() == Some(candidate));
    if let Some((root, n)) = name.rsplit_once('_') {
        if !root.is_empty() && n.parse::<usize>().is_ok() && used(&format!("{root}_1")) {
            return (2..).map(|k| format!("{root}_{k}")).find(|c| !used(c)).unwrap_or_default();
        }
    }
    let mut k = fallback;
    while used(&format!("{name}_{k}")) {
        k += 1;
    }
    format!("{name}_{k}")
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
    let mut stress_data = net.stress_data.clone();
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

        if horiz_len <= max_span + 1e-6 || net.stress_data.is_arc_piece(edge.id)
            || net.stress_data.inline_components.contains_key(&edge.id)
        {
            new_edges.push(edge.clone());
            continue;
        }

        let n_segs = (horiz_len / max_span).ceil().max(2.0) as usize;
        let seg_minor_k = *minor_loss_k / (n_segs as f64);

        let mut prev_node_id = edge.from;
        let mut pieces = Vec::with_capacity(n_segs);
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

            pieces.push((sub_edge_id, 1.0 / n_segs as f64));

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
        stress_data.split_edge(edge.id, &pieces);
    }

    let mut updated = net.clone();
    updated.stress_data = stress_data;
    updated.nodes = new_nodes;
    updated.edges = new_edges;
    added_supports += support_long_runs_with(&mut updated, RestPlacement::OffsetOntoStraight);
    let first_new_edge = net.edges.iter().map(|e| e.id).max().unwrap_or(0) + 1;
    renumber_split_families(&mut updated, first_new_edge);
    let first_new_node = net.nodes.iter().map(|n| n.id).max().unwrap_or(0) + 1;
    tag_new_supports(&mut updated, first_new_node);
    (updated, added_supports)
}

/// Gives the supports added in this call a pipe-support tag (`PS-1`, `PS-2`, …), numbered in
/// the order they appear walking the line from its first point, continuing after the highest
/// `PS-` number already in the model. Points the user named are never renamed.
fn tag_new_supports(net: &mut PipingNetwork, first_new_node: usize) {
    let is_new = |n: &PipingNode| n.id >= first_new_node && n.name.as_deref().is_some_and(|s| s.starts_with("SUP_E"));
    let mut next = net
        .nodes
        .iter()
        .filter_map(|n| n.name.as_deref()?.strip_prefix("PS-")?.parse::<usize>().ok())
        .max()
        .unwrap_or(0)
        + 1;
    // Depth-first walk over the edges in model order, so a straight line numbers start to end
    // and a branch is numbered after the header up to its tee.
    let mut order: Vec<usize> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let roots: Vec<usize> = net.edges.iter().map(|e| e.from).chain(net.nodes.iter().map(|n| n.id)).collect();
    for root in roots {
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            order.push(id);
            let mut out: Vec<usize> = net
                .edges
                .iter()
                .filter_map(|e| match (e.from == id, e.to == id) {
                    (true, _) => Some(e.to),
                    (_, true) => Some(e.from),
                    _ => None,
                })
                .filter(|n| !seen.contains(n))
                .collect();
            out.reverse();
            stack.extend(out);
        }
    }
    for id in order {
        if let Some(node) = net.nodes.iter_mut().find(|n| n.id == id) {
            if is_new(node) {
                node.name = Some(format!("PS-{next}"));
                next += 1;
            }
        }
    }
}

/// Numbers the pieces of each run split here (`L-1_1`, `L-1_2`, …) in the order they follow
/// one another along the line: pieces split off in two passes (spans first, then rests beside
/// elbows) would otherwise read `L-1_1`, `L-1_3`, `L-1_2`. Only families that gained a piece in
/// this call (an edge id from `first_new_edge` on) are touched, and only when their pieces form a
/// single chain.
fn renumber_split_families(net: &mut PipingNetwork, first_new_edge: EdgeId) {
    let root_of = |name: &str| {
        name.rsplit_once('_')
            .filter(|(root, n)| !root.is_empty() && n.parse::<usize>().is_ok())
            .map(|(root, _)| root.to_string())
    };
    let mut families: std::collections::BTreeMap<String, Vec<usize>> = std::collections::BTreeMap::new();
    for (i, e) in net.edges.iter().enumerate() {
        if let Some(root) = e.name.as_deref().and_then(root_of) {
            families.entry(root).or_default().push(i);
        }
    }
    for (root, members) in families {
        if members.len() < 2 || !members.iter().any(|&i| net.edges[i].id >= first_new_edge) {
            continue;
        }
        let tos: std::collections::HashSet<_> = members.iter().map(|&i| net.edges[i].to).collect();
        let starts: Vec<usize> = members.iter().copied().filter(|&i| !tos.contains(&net.edges[i].from)).collect();
        let [start] = starts[..] else { continue };
        let mut chain = vec![start];
        while let Some(&next) = members
            .iter()
            .find(|&&i| net.edges[i].from == net.edges[*chain.last().unwrap()].to && !chain.contains(&i))
        {
            chain.push(next);
        }
        if chain.len() != members.len() {
            continue;
        }
        for (k, &i) in chain.iter().enumerate() {
            net.edges[i].name = Some(format!("{root}_{}", k + 1));
        }
    }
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
        assert_eq!(support_long_runs(&mut n, &SupportLocks::default()), 0);
        assert_eq!(n.nodes[1].support, spring);
    }

    /// A DN150 water L between anchors, 4 m along X then 4 m along Y, with a long-radius
    /// elbow (0.229 m) at the free corner. The 8 m run exceeds the 5.2 m span once; the rest
    /// must not go on the corner, where the stress model would drop the elbow.
    fn elbow_l() -> PipingNetwork {
        let mut first = pipe(1, 1, 2);
        let mut second = pipe(2, 2, 3);
        for (edge, bend) in [(&mut first, Some(0.229)), (&mut second, None)] {
            if let EdgeKind::Pipe { dn, bend_radius_m, .. } = &mut edge.kind {
                *dn = 150;
                *bend_radius_m = bend;
            }
        }
        net(
            vec![node(1, 0.0, 0.0, SupportKind::Anchor), node(2, 4.0, 0.0, SupportKind::Free), node(3, 4.0, 4.0, SupportKind::Anchor)],
            vec![first, second],
        )
    }

    /// Every piece of a split run keeps its entered wall, allowance and design condition; the
    /// miter joints stay with the bend, at the end of the last piece.
    #[test]
    fn split_runs_keep_their_section_case_and_miter_data() {
        let section = piping_ir::StressSection {
            od_m: 0.1683,
            wall_m: 0.0095,
            corrosion_allowance_m: Some(0.003),
            fluid_density_kg_m3: 850.0,
            rigid_mass_kg: Some(90.0),
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
            bend_arc: None,
            bend_flanged_ends: 1,
            bend_flexibility_factor: None,
        };
        let values = piping_ir::StressEdgeCase { temperature_c: 180.0, pressure_pa: 2.0e6, thermal_strain: None };
        // 4 m legs: one rest beside the elbow. A 16 m first leg is also split into equal spans.
        for length in [4.0, 16.0] {
            let mut n = elbow_l();
            for node in &mut n.nodes[1..] {
                node.position[0] = length;
            }
            n.stress_data.sections.insert(1, section);
            n.stress_data.cases.entry("T1".into()).or_default().edges.insert(1, values);
            n.stress_data.miter_bends.insert(1, piping_ir::MiterBend { joints: 3 });
            n.stress_data.sections.insert(2, section);
            // Left behind by a deleted run whose id the next piece takes.
            n.stress_data.sections.insert(3, piping_ir::StressSection { wall_m: 0.002, ..section });
            let (out, added) = place_supports_for_spans(&n);
            assert!(added > 0);
            assert_eq!(out.stress_data.sections.len(), out.edges.len());
            for e in &out.edges {
                let s = &out.stress_data.sections[&e.id];
                assert_eq!((s.wall_m, s.corrosion_allowance_m), (0.0095, Some(0.003)), "edge {}", e.id);
            }
            let mass: f64 = out.stress_data.sections.values().filter_map(|s| s.rigid_mass_kg).sum();
            assert!((mass - 180.0).abs() < 1e-9, "{mass}");
            let bend = out
                .edges
                .iter()
                .find(|e| matches!(e.kind, EdgeKind::Pipe { bend_radius_m: Some(_), .. }))
                .unwrap()
                .id;
            assert_eq!(out.stress_data.miter_bends.keys().copied().collect::<Vec<_>>(), [bend]);
            assert_eq!(out.stress_data.cases["T1"].edges[&bend], values);
        }
    }

    #[test]
    fn span_rests_go_on_the_straight_beside_an_elbow() {
        let (placed, added) = place_supports_for_spans(&elbow_l());
        assert_eq!(added, 1);
        assert!(long_span_edges(&placed).is_empty());
        let corner = placed.node(2).unwrap();
        assert_eq!(corner.support, SupportKind::Free, "the elbow corner stays free");
        let rest = placed.nodes.iter().find(|n| n.id == 4).expect("a new rested node");
        assert_eq!(rest.support, SupportKind::Rest { friction: 0.3 });
        // Farthest reachable point: just past the far tangent point, on the Y leg.
        let expected = 0.229 + SUPPORT_GAP_AFTER_BEND_M;
        assert!((rest.position[0] - 4.0).abs() < 1e-9 && (rest.position[1] - expected).abs() < 1e-9, "{:?}", rest.position);
        // The elbow keeps its radius on the edge entering the corner; the Y leg is split there.
        let bend = |id: usize| match placed.edges.iter().find(|e| e.id == id).unwrap().kind {
            EdgeKind::Pipe { bend_radius_m, .. } => bend_radius_m,
            _ => None,
        };
        assert_eq!(bend(1), Some(0.229));
        let leg: Vec<(usize, usize)> = placed.edges.iter().filter(|e| e.id != 1).map(|e| (e.from, e.to)).collect();
        assert_eq!(leg, vec![(2, 4), (4, 3)]);
    }

    #[test]
    fn split_pieces_are_numbered_along_the_line() {
        // L-1 → three pieces in path order 1→2→3→4, created as L-1_1, L-1_3, L-1_2.
        let mut n = net(vec![], vec![]);
        n.edges.push(PipingEdge { name: Some("L-1_1".into()), ..pipe(1, 1, 2) });
        n.edges.push(PipingEdge { name: Some("L-1_3".into()), ..pipe(5, 2, 3) });
        n.edges.push(PipingEdge { name: Some("L-1_2".into()), ..pipe(4, 3, 4) });
        n.edges.push(PipingEdge { name: Some("RACK_7".into()), ..pipe(6, 4, 5) });
        renumber_split_families(&mut n, 4);
        let names: Vec<_> = n.edges.iter().map(|e| e.name.clone().unwrap()).collect();
        assert_eq!(names, ["L-1_1", "L-1_2", "L-1_3", "RACK_7"]);
        // A family this call did not touch keeps its names.
        let mut m = n.clone();
        m.edges[1].name = Some("L-1_9".into());
        renumber_split_families(&mut m, 100);
        assert_eq!(m.edges[1].name.as_deref(), Some("L-1_9"));
    }

    /// A rest beside an elbow never splits a valve: its loss, mass and control would count twice.
    #[test]
    fn a_rest_beside_an_elbow_does_not_split_a_valve() {
        let mut net = elbow_l();
        net.nodes[2].position = [4.0, 4.0, 0.0];
        net.edges[1].kind = EdgeKind::Valve {
            dn: 150,
            schedule: "40".into(),
            minor_loss_k: 2.5,
            open: true,
            mass_kg: 120.0,
            control: None,
        };
        let (placed, _) = place_supports_for_spans(&net);
        let valves = placed.edges.iter().filter(|e| matches!(e.kind, EdgeKind::Valve { .. })).count();
        assert_eq!(valves, 1, "{:?}", placed.edges);
    }

    #[test]
    fn added_supports_are_tagged_along_the_line() {
        let (placed, added) = place_supports_for_spans(&elbow_l());
        assert!(added >= 1);
        let tags: Vec<String> = placed
            .nodes
            .iter()
            .filter(|n| n.id > elbow_l().nodes.iter().map(|n| n.id).max().unwrap())
            .filter_map(|n| n.name.clone())
            .collect();
        assert!(tags.iter().all(|t| t.starts_with("PS-")), "{tags:?}");
        // Numbered in the order met walking from the first point.
        let walk: Vec<f64> = (1..=tags.len())
            .map(|k| {
                let n = placed.nodes.iter().find(|n| n.name.as_deref() == Some(&format!("PS-{k}"))).unwrap();
                n.position[0] + n.position[1]
            })
            .collect();
        assert!(walk.windows(2).all(|w| w[0] <= w[1]), "{walk:?}");
        // Numbering continues after a PS- tag already in the model.
        let mut tagged = elbow_l();
        tagged.nodes[1].name = Some("PS-4".into());
        let (placed, _) = place_supports_for_spans(&tagged);
        assert!(placed.nodes.iter().any(|n| n.name.as_deref() == Some("PS-5")));
        assert!(!placed.nodes.iter().any(|n| n.name.as_deref() == Some("PS-1")));
    }

    #[test]
    fn pieces_of_a_split_run_are_numbered_in_one_family() {
        let mut n = net(vec![], vec![]);
        n.edges.push(PipingEdge { name: Some("L-1_1".into()), ..pipe(1, 1, 2) });
        n.edges.push(PipingEdge { name: Some("L-1_2".into()), ..pipe(2, 2, 3) });
        n.edges.push(PipingEdge { name: Some("RACK_2".into()), ..pipe(3, 3, 4) });
        assert_eq!(next_piece_name(&n, "L-1_2", 2), "L-1_3");
        // A name that merely ends in a number is not a family without its first piece.
        assert_eq!(next_piece_name(&n, "RACK_2", 2), "RACK_2_2");
        assert_eq!(next_piece_name(&n, "L-1", 2), "L-1_3");
    }

    #[test]
    fn node_only_layout_leaves_an_unsatisfied_span_at_a_bend() {
        let mut n = elbow_l();
        let locks = SupportLocks::new(&n, &[]);
        assert_eq!(support_long_runs(&mut n, &locks), 0);
        assert_eq!(n.node(2).unwrap().support, SupportKind::Free);
        assert_eq!(long_span_edges(&n), vec![1, 2]);
        assert_eq!(n.nodes.len(), 3);
    }

    #[test]
    fn a_locked_loop_origin_is_part_of_the_closing_span() {
        let f = || SupportKind::Free;
        let mut n = net(
            vec![node(1, 0.0, 0.0, f()), node(2, 2.0, 0.0, f()), node(3, 2.0, 2.0, f()), node(4, 0.0, 2.0, f())],
            vec![pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 4), pipe(4, 4, 1)],
        );
        let all = SupportLocks::new(&n, &[1, 2, 3, 4]);
        assert_eq!(support_long_runs(&mut n, &all), 0);
        assert!(!long_span_edges(&n).is_empty());

        let locks = SupportLocks::new(&n, &[1]);
        assert_eq!(support_long_runs(&mut n, &locks), 2);
        assert_eq!(n.node(1).unwrap().support, SupportKind::Free);
        assert!(long_span_edges(&n).is_empty());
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
        support_long_runs(&mut n, &SupportLocks::default());
        assert!(long_span_edges(&n).is_empty(), "{:?}", n.nodes.iter().map(|n| &n.support).collect::<Vec<_>>());
    }
}

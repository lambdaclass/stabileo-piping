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

/// Returns IDs of all pipe edges whose horizontal projection exceeds the ASME B31.1
/// Table 121.5 suggested maximum support span.
pub fn long_span_edges(net: &PipingNetwork) -> Vec<EdgeId> {
    let liquid_service = net.fluid.density_kg_m3 >= 100.0;
    let mut violating = Vec::new();

    for edge in &net.edges {
        let EdgeKind::Pipe { dn, .. } = &edge.kind else {
            continue;
        };
        let (Some(a), Some(b)) = (net.node(edge.from), net.node(edge.to)) else {
            continue;
        };
        let dx = b.position[0] - a.position[0];
        let dy = b.position[1] - a.position[1];
        let horiz_len = dx.hypot(dy);
        let max_span = suggested_max_span_m(*dn, liquid_service);
        if horiz_len > max_span + 1e-6 {
            violating.push(edge.id);
        }
    }

    violating
}

/// Splits every horizontal pipe edge exceeding its ASME B31.1 Table 121.5 suggested span
/// into `ceil(horiz_len / max_span)` equal sub-edges, inserting intermediate
/// `Junction { demand_m3_s: 0.0 }` nodes with `SupportKind::Rest { friction: 0.3 }`.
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

            new_edges.push(PipingEdge {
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
    (updated, added_supports)
}

//! Independent post-solve hydraulic verification certificate.
//!
//! Re-evaluates nodal mass conservation, global mass balance, and per-edge
//! Darcy–Weisbach / valve / pump energy balance directly from the network
//! topology and solved nodal heads and edge flows. Closed links are checked too:
//! a closed valve must carry no flow, and a pump either runs forward on its curve
//! or is shut (no flow, head rise across it at least its shutoff head).

use std::collections::HashMap;

use piping_ir::units::GRAVITY;
use piping_ir::{lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork};
use serde::{Deserialize, Serialize};

use crate::friction::darcy_friction_factor;
use crate::gga::{EdgeHydraulicResult, NodeHydraulicResult};

const MASS_CERT_TOL_M3_S: f64 = 1e-8;
const ENERGY_CERT_TOL_M: f64 = 1e-6;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydraulicCertificate {
    pub certified: bool,
    pub max_mass_residual_m3_s: f64,
    pub max_energy_residual_m: f64,
    pub global_mass_balance_error_m3_s: f64,
    /// Largest flow a closed link carries: |q| on closed valves and the reverse flow
    /// max(0, -q) on pumps, which hold like a check valve. Must be ~0 to certify.
    #[serde(default)]
    pub max_closed_link_flow_m3_s: f64,
    pub solver_backend: String,
}

/// Independently verify nodal mass balance, global mass balance, open-edge energy
/// balance and zero flow through closed links against the raw `PipingNetwork`.
pub(crate) fn verify_hydraulics(
    net: &PipingNetwork,
    nodes: &[NodeHydraulicResult],
    edges: &[EdgeHydraulicResult],
    converged: bool,
    solver_backend: String,
) -> HydraulicCertificate {
    let node_heads: HashMap<NodeId, f64> =
        nodes.iter().map(|n| (n.node_id, n.total_head_m)).collect();
    let edge_flows: HashMap<EdgeId, f64> =
        edges.iter().map(|e| (e.edge_id, e.flow_m3_s)).collect();

    // Independently accumulate nodal net outflow (A q)_v = sum(in) - sum(out).
    let mut net_outflow: HashMap<NodeId, f64> =
        net.nodes.iter().map(|n| (n.id, 0.0)).collect();
    for edge in &net.edges {
        let q = edge_flows.get(&edge.id).copied().unwrap_or(f64::NAN);
        if let Some(slot) = net_outflow.get_mut(&edge.from) {
            *slot -= q;
        }
        if let Some(slot) = net_outflow.get_mut(&edge.to) {
            *slot += q;
        }
    }

    let mut max_mass_residual_m3_s = 0.0_f64;
    let mut fixed_head_inflow_sum = 0.0_f64;
    let mut junction_demand_sum = 0.0_f64;
    let mut fixed_heads_ok = true;

    for node in &net.nodes {
        let q_net = net_outflow.get(&node.id).copied().unwrap_or(f64::NAN);
        let h_node = node_heads.get(&node.id).copied().unwrap_or(f64::NAN);

        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                let res = (q_net - demand_m3_s).abs();
                if res.is_nan() || res > max_mass_residual_m3_s {
                    max_mass_residual_m3_s = res;
                }
                junction_demand_sum += demand_m3_s;
            }
            HydraulicNodeKind::Reservoir { total_head_m } => {
                fixed_head_inflow_sum += -q_net;
                if !h_node.is_finite() || (h_node - total_head_m).abs() > 1e-12 {
                    fixed_heads_ok = false;
                }
            }
            HydraulicNodeKind::Tank { level_m, .. } => {
                fixed_head_inflow_sum += -q_net;
                let expected = node.position[2] + level_m;
                if !h_node.is_finite() || (h_node - expected).abs() > 1e-12 {
                    fixed_heads_ok = false;
                }
            }
        }
    }

    let global_mass_balance_error_m3_s = (fixed_head_inflow_sum - junction_demand_sum).abs();

    // Independently evaluate energy residual |(H_from - H_to) - h_e(q_e)| on open edges,
    // and the flow carried by closed links (closed valves, pumps running backwards).
    let rho = net.fluid.density_kg_m3;
    let mu = net.fluid.dynamic_viscosity_pa_s;
    let mut max_energy_residual_m = 0.0_f64;
    let mut max_closed_link_flow_m3_s = 0.0_f64;
    let mut record_closed_flow = |flow: f64| {
        if flow.is_nan() || flow > max_closed_link_flow_m3_s {
            max_closed_link_flow_m3_s = flow;
        }
    };

    for edge in &net.edges {
        let h_from = node_heads.get(&edge.from).copied().unwrap_or(f64::NAN);
        let h_to = node_heads.get(&edge.to).copied().unwrap_or(f64::NAN);
        let q = edge_flows.get(&edge.id).copied().unwrap_or(f64::NAN);

        if matches!(edge.kind, EdgeKind::Valve { open: false, .. }) {
            record_closed_flow(q.abs());
            continue;
        }

        let h_e = match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                roughness_m,
                minor_loss_k,
                ..
            } => {
                let dims = match lookup_pipe(*dn, schedule) {
                    Some(d) => d,
                    None => {
                        max_energy_residual_m = f64::NAN;
                        continue;
                    }
                };
                let length = match net.edge_length(edge) {
                    Some(l) if l.is_finite() && l > 0.0 => l,
                    _ => {
                        max_energy_residual_m = f64::NAN;
                        continue;
                    }
                };
                let d = dims.id_m;
                let area = dims.area_bore_m2;
                let velocity = q / area;
                let re = (rho * velocity.abs() * d) / mu;
                let f = darcy_friction_factor(re, *roughness_m / d);
                let resistance = (f * (length / d) + *minor_loss_k) / (2.0 * GRAVITY * area * area);
                resistance * q.abs() * q
            }
            EdgeKind::Valve {
                dn,
                schedule,
                minor_loss_k,
                open: true,
                ..
            } => {
                let dims = match lookup_pipe(*dn, schedule) {
                    Some(d) => d,
                    None => {
                        max_energy_residual_m = f64::NAN;
                        continue;
                    }
                };
                let area = dims.area_bore_m2;
                let resistance = *minor_loss_k / (2.0 * GRAVITY * area * area);
                resistance * q.abs() * q
            }
            EdgeKind::Valve { open: false, .. } => continue,
            EdgeKind::Pump { curve, .. } => {
                // A pump never runs backwards: reverse flow counts as flow through a
                // closed link. Running (q > tol) it must sit on its curve; shut
                // (|q| <= tol) the head rise across it must be at least its shutoff head.
                record_closed_flow((-q).max(0.0));
                if q > MASS_CERT_TOL_M3_S {
                    let r = curve.resistance_coeff();
                    r * q * q - curve.shutoff_head_m
                } else {
                    let shut_res = (curve.shutoff_head_m - (h_to - h_from)).max(0.0);
                    if shut_res.is_nan() || shut_res > max_energy_residual_m {
                        max_energy_residual_m = shut_res;
                    }
                    continue;
                }
            }
        };

        let res = ((h_from - h_to) - h_e).abs();
        if res.is_nan() || res > max_energy_residual_m {
            max_energy_residual_m = res;
        }
    }

    let all_finite = fixed_heads_ok
        && max_closed_link_flow_m3_s.is_finite()
        && max_mass_residual_m3_s.is_finite()
        && max_energy_residual_m.is_finite()
        && global_mass_balance_error_m3_s.is_finite()
        && nodes
            .iter()
            .all(|n| n.total_head_m.is_finite() && n.pressure_pa.is_finite())
        && edges
            .iter()
            .all(|e| e.flow_m3_s.is_finite() && e.head_loss_m.is_finite());

    let certified = converged
        && all_finite
        && max_mass_residual_m3_s <= MASS_CERT_TOL_M3_S
        && max_energy_residual_m <= ENERGY_CERT_TOL_M
        && max_closed_link_flow_m3_s <= MASS_CERT_TOL_M3_S;

    HydraulicCertificate {
        certified,
        max_mass_residual_m3_s,
        max_energy_residual_m,
        global_mass_balance_error_m3_s,
        max_closed_link_flow_m3_s,
        solver_backend,
    }
}

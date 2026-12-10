//! Independent post-solve hydraulic verification certificate.
//!
//! Re-evaluates nodal mass conservation, global mass balance, and per-edge
//! Darcy–Weisbach / valve / pump energy balance directly from the network
//! topology and solved nodal heads and edge flows. Closed links are checked too:
//! a closed valve must carry no flow, and a pump either runs forward on its curve
//! or is shut (no flow, head rise across it at least its shutoff head).
//!
//! Valves with `control` are checked against the status the solver reports: the
//! equation that status imposes (open-valve energy balance, setpoint, or zero flow)
//! and that no EPANET status rule would change it at this solution (an ACTIVE valve
//! throttles at least its open-valve loss, an OPEN PRV is not above its setpoint, a
//! CLOSED check valve has no forward head difference, ...).

use std::collections::HashMap;

use piping_ir::fluids::FluidProperties;
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, ValveControl,
    ValveType,
};
use serde::{Deserialize, Serialize};

use crate::friction::darcy_friction_factor;
use crate::gga::{status_heads, EdgeHydraulicResult, NodeHydraulicResult, ValveStatus};
use crate::process::EdgeProcess;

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
    /// One entry per valve with `control`; empty (and omitted) otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub valves: Vec<ValveCheck>,
}

/// Independent check of one valve with `control` at the reported status.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ValveCheck {
    pub edge_id: EdgeId,
    pub valve_type: ValveType,
    /// Status the solver reported (`None` when the edge result carries none).
    pub status: Option<ValveStatus>,
    /// Residual of the equation the status imposes: for ACTIVE PRV/PSV the control
    /// residual H_controlled − H_set (m); for ACTIVE FCV q − q_set (m3/s); for OPEN
    /// the open-valve energy residual (m); for CLOSED |q| (m3/s).
    pub residual: f64,
    /// Unit of `residual`: "m" or "m3/s".
    pub residual_unit: String,
    /// No status rule would change the status at this solution.
    pub status_consistent: bool,
    pub passed: bool,
}

/// Independently verify nodal mass balance, global mass balance, open-edge energy
/// balance and zero flow through closed links against the raw `PipingNetwork`.
pub(crate) fn verify_hydraulics(
    net: &PipingNetwork,
    nodes: &[NodeHydraulicResult],
    edges: &[EdgeHydraulicResult],
    reference_fluid: FluidProperties,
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
    let rho = reference_fluid.density_kg_m3;
    let mut max_energy_residual_m = 0.0_f64;
    let mut max_closed_link_flow_m3_s = 0.0_f64;
    let mut record_closed_flow = |flow: f64| {
        if flow.is_nan() || flow > max_closed_link_flow_m3_s {
            max_closed_link_flow_m3_s = flow;
        }
    };

    let mut valves: Vec<ValveCheck> = Vec::new();
    let node_elev: HashMap<NodeId, f64> = net.nodes.iter().map(|n| (n.id, n.position[2])).collect();
    let edge_results: HashMap<EdgeId, &EdgeHydraulicResult> =
        edges.iter().map(|e| (e.edge_id, e)).collect();

    for edge in &net.edges {
        let h_from = node_heads.get(&edge.from).copied().unwrap_or(f64::NAN);
        let h_to = node_heads.get(&edge.to).copied().unwrap_or(f64::NAN);
        let q = edge_flows.get(&edge.id).copied().unwrap_or(f64::NAN);
        let edge_result = edge_results.get(&edge.id).copied();
        let (dn, schedule) = match &edge.kind {
            EdgeKind::Pipe { dn, schedule, .. } | EdgeKind::Valve { dn, schedule, .. }
                | EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.as_str()),
        };
        let Some(dims) = lookup_pipe(dn, schedule) else {
            max_energy_residual_m = f64::NAN;
            continue;
        };
        let z_from = node_elev[&edge.from];
        let z_to = node_elev[&edge.to];
        let Ok(process) = EdgeProcess::new(edge, edge_result.and_then(|r| r.fluid_state),
            reference_fluid, dims.area_bore_m2, dims.id_m, z_to - z_from) else {
            max_energy_residual_m = f64::NAN;
            continue;
        };

        if let EdgeKind::Valve {
            minor_loss_k,
            open,
            control: Some(ctrl),
            ..
        } = &edge.kind
        {
            let status = edge_result.and_then(|e| e.valve.as_ref()).map(|v| v.status);
            let check = check_valve(
                edge.id,
                ctrl,
                *open,
                status,
                ctrl.open_resistance(*minor_loss_k, dims.area_bore_m2),
                ValveState {
                    h_from,
                    h_to,
                    q,
                    z_from,
                    z_to,
                    rho,
                    process,
                },
            );
            match check.status {
                Some(ValveStatus::Closed) => record_closed_flow(check.residual),
                Some(ValveStatus::Open)
                    if check.residual.is_nan() || check.residual > max_energy_residual_m =>
                {
                    max_energy_residual_m = check.residual;
                }
                _ => {}
            }
            valves.push(check);
            continue;
        }

        if matches!(edge.kind, EdgeKind::Valve { open: false, .. }) {
            record_closed_flow(q.abs());
            continue;
        }

        let h_e = match &edge.kind {
            EdgeKind::Pipe {
                roughness_m,
                minor_loss_k,
                ..
            } => {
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
                let re = (process.properties.density_kg_m3 * velocity.abs() * d) / process.properties.dynamic_viscosity_pa_s;
                let f = darcy_friction_factor(re, *roughness_m / d);
                let resistance = (f * (length / d) + *minor_loss_k) / (2.0 * GRAVITY * area * area);
                resistance * q.abs() * q
            }
            EdgeKind::Valve {
                minor_loss_k,
                open: true,
                ..
            } => {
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
                let table = edge.hydraulic_data.pump_curve.as_ref();
                let running = edge_result.and_then(|e| e.pump.as_ref())
                    .map_or(q > MASS_CERT_TOL_M3_S, |p| !p.closed);
                if running {
                    if let Some(table) = table {
                        -table.performance(q).head_m
                    } else {
                        let r = curve.resistance_coeff();
                        r * q * q - curve.shutoff_head_m
                    }
                } else {
                    if table.is_some() {
                        record_closed_flow(q.abs());
                    }
                    let shutoff = table.map_or(curve.shutoff_head_m, |t| t.shutoff_head_m());
                    let shut_res = (-process.on_reference_basis(-shutoff) - (h_to - h_from)).max(0.0);
                    if shut_res.is_nan() || shut_res > max_energy_residual_m {
                        max_energy_residual_m = shut_res;
                    }
                    continue;
                }
            }
        };

        let res = ((h_from - h_to) - process.apply(q, h_e)).abs();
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
        && max_closed_link_flow_m3_s <= MASS_CERT_TOL_M3_S
        && valves.iter().all(|v| v.passed);

    HydraulicCertificate {
        certified,
        max_mass_residual_m3_s,
        max_energy_residual_m,
        global_mass_balance_error_m3_s,
        max_closed_link_flow_m3_s,
        solver_backend,
        valves,
    }
}

struct ValveState {
    h_from: f64,
    h_to: f64,
    q: f64,
    z_from: f64,
    z_to: f64,
    rho: f64,
    process: EdgeProcess,
}

/// Check one valve with `control` at its reported status. `r_open` is the open
/// resistance (`None`: shut throttle valve or unknown pipe size).
fn check_valve(
    edge_id: EdgeId,
    ctrl: &ValveControl,
    open: bool,
    status: Option<ValveStatus>,
    r_open: Option<f64>,
    st: ValveState,
) -> ValveCheck {
    let ValveState {
        h_from: h1,
        h_to: h2,
        q,
        z_from,
        z_to,
        rho, process,
    } = st;
    let (h1, h2) = status_heads(ctrl.valve_type, process, h1, h2);
    let htol = ENERGY_CERT_TOL_M;
    let qtol = MASS_CERT_TOL_M3_S;
    let r = r_open.unwrap_or(f64::NAN);
    let hml = process.scale * (r * q * q + process.fitting_head(q).0.abs());
    let shut = !open
        || (ctrl.valve_type == ValveType::Throttle && ctrl.coeff_fraction() <= 0.0);
    let hset = match ctrl.valve_type {
        ValveType::Prv => ctrl.setpoint_head_m(z_to, rho),
        ValveType::Psv => ctrl.setpoint_head_m(z_from, rho),
        _ => None,
    }
    .unwrap_or(f64::NAN);
    let qset = ctrl.setpoint_m3_s.unwrap_or(f64::NAN);

    let (residual, unit, consistent) = match status {
        None => (f64::NAN, "m", false),
        Some(ValveStatus::Closed) => {
            let consistent = match ctrl.valve_type {
                _ if shut => true,
                // Throttle valves are never closed by the solver unless shut.
                ValveType::Throttle | ValveType::Fcv => false,
                // A closed check valve must not see a forward head difference.
                ValveType::Check => h1 - h2 <= htol,
                // EPANET's CLOSED rules: neither the ACTIVE nor the OPEN condition.
                ValveType::Prv => {
                    !((h1 >= hset + htol && h2 < hset - htol) || (h1 < hset - htol && h1 > h2 + htol))
                }
                ValveType::Psv => {
                    !((h2 > hset + htol && h1 > h2 + htol) || (h1 >= hset + htol && h1 > h2 + htol))
                }
            };
            (q.abs(), "m3/s", consistent)
        }
        Some(ValveStatus::Open) => {
            let energy = ((h1 - h2) - process.scale * (r * q.abs() * q + process.fitting_head(q).0)).abs();
            let consistent = !shut
                && match ctrl.valve_type {
                    ValveType::Throttle => true,
                    ValveType::Check => q >= -qtol,
                    ValveType::Prv => q >= -qtol && h2 <= hset + htol,
                    ValveType::Psv => q >= -qtol && h1 >= hset - htol,
                    // An open FCV passes no more than its setpoint (reverse flow
                    // through it is allowed, as EPANET's XFCV).
                    ValveType::Fcv => q <= qset + qtol,
                };
            (energy, "m", consistent)
        }
        Some(ValveStatus::Active) => {
            let not_shut = !shut;
            match ctrl.valve_type {
                ValveType::Prv => (
                    (h2 - hset).abs(),
                    "m",
                    not_shut && q >= -qtol && h1 - h2 >= hml - htol,
                ),
                ValveType::Psv => (
                    (h1 - hset).abs(),
                    "m",
                    not_shut && q >= -qtol && h1 - h2 >= hml - htol,
                ),
                ValveType::Fcv => ((q - qset).abs(), "m3/s", not_shut && h1 - h2 >= hml - htol),
                ValveType::Throttle | ValveType::Check => (f64::NAN, "m", false),
            }
        }
    };
    let tol = if unit == "m" { ENERGY_CERT_TOL_M } else { MASS_CERT_TOL_M3_S };
    let passed = consistent && residual.is_finite() && residual <= tol;
    ValveCheck {
        edge_id,
        valve_type: ctrl.valve_type,
        status,
        residual,
        residual_unit: unit.to_string(),
        status_consistent: consistent,
        passed,
    }
}

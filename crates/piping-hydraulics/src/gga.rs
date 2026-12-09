//! Todini–Pilati Global Gradient Algorithm (GGA) for steady-state pipe network
//! hydraulics using sparse Cholesky factorization from `dedaliano_engine::linalg`
//! with dense LU fallback.

use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

use dedaliano_engine::linalg::{
    lu_solve, numeric_cholesky, sparse_cholesky_solve, symbolic_cholesky, CscMatrix,
    SymbolicCholesky,
};
use piping_ir::units::{head_m_to_pa, ATM_PA, GRAVITY};
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, PumpCurve,
};
use serde::{Deserialize, Serialize};

use crate::certificate::{verify_hydraulics, HydraulicCertificate};
use crate::friction::darcy_friction_and_deriv;

const PIPE_DERIV_FLOOR: f64 = 1e-9;
const PUMP_DERIV_FLOOR: f64 = 1e-6;
/// Linear resistance (m per m3/s) of a closed link: closed valves and shut pumps.
/// It keeps the link in the Schur complement with a negligible conductance, as
/// EPANET does with `CBIG`; the certificate then requires |q| ~ 0 on every one.
const CLOSED_LINK_RESISTANCE: f64 = 1e12;
const BACKEND_SPARSE_CHOL: &str = "dedaliano_engine::linalg::sparse_cholesky";
const BACKEND_DENSE_LU: &str = "dense_lu";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HydraulicOptions {
    pub max_iterations: usize,
    pub head_tolerance_m: f64,
    pub flow_tolerance_m3_s: f64,
    pub min_pressure_pa: f64,
}

impl Default for HydraulicOptions {
    fn default() -> Self {
        Self {
            max_iterations: 100,
            head_tolerance_m: 1e-8,
            flow_tolerance_m3_s: 1e-10,
            min_pressure_pa: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeHydraulicResult {
    pub node_id: NodeId,
    pub total_head_m: f64,
    pub elevation_m: f64,
    pub pressure_head_m: f64,
    pub pressure_pa: f64,
    pub net_outflow_m3_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeHydraulicResult {
    pub edge_id: EdgeId,
    pub flow_m3_s: f64,
    pub velocity_m_s: f64,
    pub reynolds: f64,
    pub friction_factor: f64,
    pub head_loss_m: f64,
    pub npsh_available_m: Option<f64>,
    pub npsh_margin_m: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydraulicResult {
    pub converged: bool,
    pub iterations: usize,
    pub nodes: Vec<NodeHydraulicResult>,
    pub edges: Vec<EdgeHydraulicResult>,
    pub certificate: HydraulicCertificate,
    pub warnings: Vec<String>,
}

enum CompiledEdgeKind {
    Pipe {
        length_m: f64,
        roughness_m: f64,
        minor_loss_k: f64,
    },
    Pump {
        curve: PumpCurve,
        /// Shut because the head across it exceeds its shutoff head: like EPANET
        /// (`XHEAD`), a pump never runs backwards, its check valve holds instead.
        closed: bool,
    },
    Valve {
        minor_loss_k: f64,
        open: bool,
    },
}

struct CompiledEdge {
    id: EdgeId,
    from_idx: usize,
    to_idx: usize,
    id_m: f64,
    area_bore_m2: f64,
    kind: CompiledEdgeKind,
}

struct EdgeEval {
    head_loss_m: f64,
    dh_dq: f64,
    velocity_m_s: f64,
    reynolds: f64,
    friction_factor: f64,
}

fn eval_edge(edge: &CompiledEdge, q: f64, rho: f64, mu: f64) -> EdgeEval {
    let area = edge.area_bore_m2;
    let d = edge.id_m;
    let velocity_m_s = q / area;
    let reynolds = (rho * velocity_m_s.abs() * d) / mu;

    match edge.kind {
        CompiledEdgeKind::Pipe {
            length_m,
            roughness_m,
            minor_loss_k,
        } => {
            let (f, df_dre) = darcy_friction_and_deriv(reynolds, roughness_m / d);
            let inv_2ga2 = 1.0 / (2.0 * GRAVITY * area * area);
            let l_over_d = length_m / d;
            let resistance = (f * l_over_d + minor_loss_k) * inv_2ga2;
            let head_loss_m = resistance * q.abs() * q;

            // Exact derivative d/dQ[(f(Re) L/D + K) |Q| Q / (2 g A^2)]
            let slope_f = (2.0 * f + reynolds * df_dre).max(0.5 * f);
            let dh_dq = ((slope_f * l_over_d + 2.0 * minor_loss_k) * inv_2ga2 * q.abs())
                .max(PIPE_DERIV_FLOOR);

            EdgeEval {
                head_loss_m,
                dh_dq,
                velocity_m_s,
                reynolds,
                friction_factor: f,
            }
        }
        CompiledEdgeKind::Valve { minor_loss_k, open } => {
            if open {
                let resistance = minor_loss_k / (2.0 * GRAVITY * area * area);
                let head_loss_m = resistance * q.abs() * q;
                let dh_dq = (2.0 * resistance * q.abs()).max(PIPE_DERIV_FLOOR);
                EdgeEval {
                    head_loss_m,
                    dh_dq,
                    velocity_m_s,
                    reynolds,
                    friction_factor: 0.0,
                }
            } else {
                closed_link_eval(q, velocity_m_s, reynolds)
            }
        }
        CompiledEdgeKind::Pump { closed: true, .. } => closed_link_eval(q, velocity_m_s, reynolds),
        CompiledEdgeKind::Pump {
            curve,
            closed: false,
        } => {
            let r = curve.resistance_coeff();
            // Head gain H_p(Q) = H0 - r Q^2 for Q >= 0; smooth odd extension for Q < 0
            // so h_e(Q) = r |Q| Q - H0 is C1-monotone with dh_e/dQ = 2 r |Q| + floor > 0.
            // The extension only keeps Newton smooth while iterating: a pump that ends up
            // with Q < 0 is shut by `update_pump_status`, so no result runs one backwards.
            let head_loss_m = r * q.abs() * q - curve.shutoff_head_m;
            let dh_dq = 2.0 * r * q.abs() + PUMP_DERIV_FLOOR;
            EdgeEval {
                head_loss_m,
                dh_dq,
                velocity_m_s,
                reynolds,
                friction_factor: 0.0,
            }
        }
    }
}

fn closed_link_eval(q: f64, velocity_m_s: f64, reynolds: f64) -> EdgeEval {
    EdgeEval {
        head_loss_m: CLOSED_LINK_RESISTANCE * q,
        dh_dq: CLOSED_LINK_RESISTANCE,
        velocity_m_s,
        reynolds,
        friction_factor: 0.0,
    }
}

fn is_closed_link(kind: &CompiledEdgeKind) -> bool {
    matches!(
        kind,
        CompiledEdgeKind::Valve { open: false, .. } | CompiledEdgeKind::Pump { closed: true, .. }
    )
}

/// EPANET's pump status rule: a pump shuts when the head rise across it exceeds its
/// shutoff head (it could only deliver that head running backwards), and reopens when
/// the head rise drops back below shutoff. Returns whether any status changed.
fn update_pump_status(edges: &mut [CompiledEdge], heads: &[f64], head_tol_m: f64) -> bool {
    let mut changed = false;
    for edge in edges.iter_mut() {
        if let CompiledEdgeKind::Pump { curve, closed } = &mut edge.kind {
            let head_rise = heads[edge.to_idx] - heads[edge.from_idx];
            let should_close = if *closed {
                head_rise >= curve.shutoff_head_m - head_tol_m
            } else {
                head_rise > curve.shutoff_head_m + head_tol_m
            };
            if should_close != *closed {
                *closed = should_close;
                changed = true;
            }
        }
    }
    changed
}

fn eval_residuals(
    edges: &[CompiledEdge],
    node_to_u: &[Option<usize>],
    demands_u: &[f64],
    heads: &[f64],
    flows: &[f64],
    rho: f64,
    mu: f64,
) -> (f64, f64, f64) {
    let mut net_outflow_u = vec![0.0_f64; demands_u.len()];
    let mut energy_norm2_sq = 0.0_f64;
    let mut max_open_energy_res = 0.0_f64;

    for (e_idx, edge) in edges.iter().enumerate() {
        let q = flows[e_idx];
        if let Some(iu) = node_to_u[edge.from_idx] {
            net_outflow_u[iu] -= q;
        }
        if let Some(iv) = node_to_u[edge.to_idx] {
            net_outflow_u[iv] += q;
        }
        let ev = eval_edge(edge, q, rho, mu);
        let f1 = ev.head_loss_m + heads[edge.to_idx] - heads[edge.from_idx];
        energy_norm2_sq += f1 * f1;
        if !is_closed_link(&edge.kind) {
            let abs_f1 = f1.abs();
            if abs_f1.is_nan() || abs_f1 > max_open_energy_res {
                max_open_energy_res = abs_f1;
            }
        }
    }

    let mut max_mass_res = 0.0_f64;
    for (iu, &d) in demands_u.iter().enumerate() {
        let res = (net_outflow_u[iu] - d).abs();
        if res.is_nan() || res > max_mass_res {
            max_mass_res = res;
        }
    }

    (max_mass_res, max_open_energy_res, energy_norm2_sq.sqrt())
}

fn reachable_from(sources: &[usize], adj: &[Vec<usize>]) -> Vec<bool> {
    let mut reachable = vec![false; adj.len()];
    let mut queue = VecDeque::new();
    for &idx in sources {
        reachable[idx] = true;
        queue.push_back(idx);
    }
    while let Some(u) = queue.pop_front() {
        for &v in &adj[u] {
            if !reachable[v] {
                reachable[v] = true;
                queue.push_back(v);
            }
        }
    }
    reachable
}

/// Solve steady-state hydraulics of a `PipingNetwork` using the Todini–Pilati
/// Global Gradient Algorithm (GGA) and independently certify the result.
pub fn solve_hydraulics(
    net: &PipingNetwork,
    opts: &HydraulicOptions,
) -> Result<HydraulicResult, String> {
    if opts.max_iterations == 0 {
        return Err("HydraulicOptions.max_iterations must be at least 1".into());
    }
    if !(opts.head_tolerance_m.is_finite() && opts.head_tolerance_m > 0.0) {
        return Err("HydraulicOptions.head_tolerance_m must be positive and finite".into());
    }
    if !(opts.flow_tolerance_m3_s.is_finite() && opts.flow_tolerance_m3_s > 0.0) {
        return Err("HydraulicOptions.flow_tolerance_m3_s must be positive and finite".into());
    }
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Network must contain at least one node and one edge".into());
    }

    let rho = net.fluid.density_kg_m3;
    let mu = net.fluid.dynamic_viscosity_pa_s;
    if !(rho.is_finite() && rho > 0.0) {
        return Err("Fluid density_kg_m3 must be positive and finite".into());
    }
    if !(mu.is_finite() && mu > 0.0) {
        return Err("Fluid dynamic_viscosity_pa_s must be positive and finite".into());
    }
    if !net.fluid.vapor_pressure_pa.is_finite() {
        return Err("Fluid vapor_pressure_pa must be finite".into());
    }

    // Index nodes and partition into unknown-head junctions vs fixed-head nodes.
    let n_nodes = net.nodes.len();
    let mut node_index: HashMap<NodeId, usize> = HashMap::with_capacity(n_nodes);
    let mut node_to_u: Vec<Option<usize>> = vec![None; n_nodes];
    let mut u_to_node: Vec<usize> = Vec::new();
    let mut demands_u: Vec<f64> = Vec::new();
    let mut heads: Vec<f64> = vec![0.0; n_nodes];
    let mut fixed_head_indices: Vec<usize> = Vec::new();
    let mut fixed_head_sum = 0.0_f64;

    for (idx, node) in net.nodes.iter().enumerate() {
        if node_index.insert(node.id, idx).is_some() {
            return Err(format!("Duplicate node id {}", node.id));
        }
        if !node.position.iter().all(|v| v.is_finite()) {
            return Err(format!("Non-finite position at node {}", node.id));
        }
        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                if !demand_m3_s.is_finite() {
                    return Err(format!("Non-finite demand at junction {}", node.id));
                }
                let iu = u_to_node.len();
                node_to_u[idx] = Some(iu);
                u_to_node.push(idx);
                demands_u.push(demand_m3_s);
            }
            HydraulicNodeKind::Reservoir { total_head_m } => {
                if !total_head_m.is_finite() {
                    return Err(format!("Non-finite total_head_m at reservoir {}", node.id));
                }
                heads[idx] = total_head_m;
                fixed_head_indices.push(idx);
                fixed_head_sum += total_head_m;
            }
            HydraulicNodeKind::Tank { level_m, .. } => {
                if !level_m.is_finite() {
                    return Err(format!("Non-finite level_m at tank {}", node.id));
                }
                let h = node.position[2] + level_m;
                heads[idx] = h;
                fixed_head_indices.push(idx);
                fixed_head_sum += h;
            }
        }
    }

    if fixed_head_indices.is_empty() {
        return Err("Network must contain at least one fixed-head Reservoir or Tank".into());
    }

    let mean_fixed_head = fixed_head_sum / (fixed_head_indices.len() as f64);
    for &idx in &u_to_node {
        heads[idx] = mean_fixed_head;
    }

    // Compile edges and build undirected adjacency for fixed-head reachability checks:
    // `adj` over every edge, `open_adj` without closed valves.
    let mut edge_ids_seen: HashMap<EdgeId, ()> = HashMap::with_capacity(net.edges.len());
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    let mut open_adj: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    let mut compiled_edges: Vec<CompiledEdge> = Vec::with_capacity(net.edges.len());

    for edge in &net.edges {
        if edge_ids_seen.insert(edge.id, ()).is_some() {
            return Err(format!("Duplicate edge id {}", edge.id));
        }
        let &from_idx = node_index
            .get(&edge.from)
            .ok_or_else(|| format!("Edge {} references unknown from-node {}", edge.id, edge.from))?;
        let &to_idx = node_index
            .get(&edge.to)
            .ok_or_else(|| format!("Edge {} references unknown to-node {}", edge.id, edge.to))?;
        if from_idx == to_idx {
            return Err(format!("Edge {} is a self-loop on node {}", edge.id, edge.from));
        }

        adj[from_idx].push(to_idx);
        adj[to_idx].push(from_idx);
        if !matches!(edge.kind, EdgeKind::Valve { open: false, .. }) {
            open_adj[from_idx].push(to_idx);
            open_adj[to_idx].push(from_idx);
        }

        let (dn, schedule, kind) = match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                roughness_m,
                minor_loss_k,
                ..
            } => {
                if !(roughness_m.is_finite() && *roughness_m >= 0.0) {
                    return Err(format!("Invalid roughness_m on pipe edge {}", edge.id));
                }
                if !(minor_loss_k.is_finite() && *minor_loss_k >= 0.0) {
                    return Err(format!("Invalid minor_loss_k on pipe edge {}", edge.id));
                }
                let length_m = net
                    .edge_length(edge)
                    .ok_or_else(|| format!("Cannot compute length for pipe edge {}", edge.id))?;
                if !(length_m.is_finite() && length_m > 1e-9) {
                    return Err(format!("Pipe edge {} has zero or invalid length", edge.id));
                }
                (
                    *dn,
                    schedule.as_str(),
                    CompiledEdgeKind::Pipe {
                        length_m,
                        roughness_m: *roughness_m,
                        minor_loss_k: *minor_loss_k,
                    },
                )
            }
            EdgeKind::Pump {
                curve,
                dn,
                schedule,
                ..
            } => {
                if !(curve.shutoff_head_m.is_finite()
                    && curve.design_head_m.is_finite()
                    && curve.design_flow_m3_s.is_finite()
                    && curve.npsh_required_m.is_finite()
                    && curve.shutoff_head_m > curve.design_head_m
                    && curve.design_head_m > 0.0
                    && curve.design_flow_m3_s > 0.0)
                {
                    return Err(format!("Invalid pump curve on edge {}", edge.id));
                }
                (
                    *dn,
                    schedule.as_str(),
                    CompiledEdgeKind::Pump {
                        curve: *curve,
                        closed: false,
                    },
                )
            }
            EdgeKind::Valve {
                dn,
                schedule,
                minor_loss_k,
                open,
                ..
            } => {
                if !(minor_loss_k.is_finite() && *minor_loss_k >= 0.0) {
                    return Err(format!("Invalid minor_loss_k on valve edge {}", edge.id));
                }
                (
                    *dn,
                    schedule.as_str(),
                    CompiledEdgeKind::Valve {
                        minor_loss_k: *minor_loss_k,
                        open: *open,
                    },
                )
            }
        };

        let dims = lookup_pipe(dn, schedule).ok_or_else(|| {
            format!(
                "Unknown pipe size DN{} schedule '{}' on edge {}",
                dn, schedule, edge.id
            )
        })?;

        compiled_edges.push(CompiledEdge {
            id: edge.id,
            from_idx,
            to_idx,
            id_m: dims.id_m,
            area_bore_m2: dims.area_bore_m2,
            kind,
        });
    }

    // Verify every node is reachable from at least one fixed-head node so the
    // Schur complement matrix A D^(-1) A^T is nonsingular and SPD.
    let reachable = reachable_from(&fixed_head_indices, &adj);
    for (idx, &ok) in reachable.iter().enumerate() {
        if !ok {
            return Err(format!(
                "Node {} is not connected to any fixed-head Reservoir or Tank",
                net.nodes[idx].id
            ));
        }
    }

    // A node that reaches a fixed head only through closed valves has no steady state:
    // a demand there could only be fed through a closed valve, and with no demand its
    // trapped head is undetermined. Solving anyway used to push the demand through the
    // valve (|p| ~ 1e14 Pa, certified) or hit a singular Schur complement.
    let open_reachable = reachable_from(&fixed_head_indices, &open_adj);
    if open_reachable.iter().any(|&ok| !ok) {
        let isolated: Vec<usize> = (0..n_nodes).filter(|&i| !open_reachable[i]).collect();
        let node_list = isolated
            .iter()
            .map(|&i| net.nodes[i].id.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let valve_list = compiled_edges
            .iter()
            .filter(|e| {
                matches!(e.kind, CompiledEdgeKind::Valve { open: false, .. })
                    && open_reachable[e.from_idx] != open_reachable[e.to_idx]
            })
            .map(|e| e.id.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let stranded_demand: f64 = isolated
            .iter()
            .filter_map(|&i| node_to_u[i].map(|iu| demands_u[iu]))
            .sum();
        let consequence = if isolated
            .iter()
            .any(|&i| node_to_u[i].is_some_and(|iu| demands_u[iu] != 0.0))
        {
            format!(
                "their demand ({stranded_demand:.6} m3/s in total) could only be supplied through a closed valve"
            )
        } else {
            "their head is undetermined (trapped pressure)".to_string()
        };
        return Err(format!(
            "Node(s) {node_list} reach a fixed-head Reservoir or Tank only through closed valve(s) {valve_list}: \
             {consequence}. Open a valve or remove the isolated section from the hydraulic model."
        ));
    }

    // Initialize flows to non-zero physical values for nonsingular initial Jacobian.
    let n_edges = compiled_edges.len();
    let n_u = u_to_node.len();
    let mut flows: Vec<f64> = compiled_edges
        .iter()
        .map(|e| match e.kind {
            CompiledEdgeKind::Pump { curve, .. } => 0.5 * curve.design_flow_m3_s,
            CompiledEdgeKind::Valve { open: false, .. } => 0.0,
            CompiledEdgeKind::Pipe { .. } | CompiledEdgeKind::Valve { open: true, .. } => {
                0.1 * e.area_bore_m2
            }
        })
        .collect();

    let mut cached_sym: Option<Rc<SymbolicCholesky>> = None;
    let mut solver_backend = BACKEND_SPARSE_CHOL.to_string();
    let mut converged = false;
    let mut iterations = opts.max_iterations;

    let mut rows: Vec<usize> = Vec::with_capacity(3 * n_edges);
    let mut cols: Vec<usize> = Vec::with_capacity(3 * n_edges);
    let mut vals: Vec<f64> = Vec::with_capacity(3 * n_edges);
    let mut f1_vec = vec![0.0_f64; n_edges];
    let mut d_vec = vec![0.0_f64; n_edges];
    let mut rhs = vec![0.0_f64; n_u];
    let mut dq = vec![0.0_f64; n_edges];
    let mut curr_net_outflow_u = vec![0.0_f64; n_u];
    let mut trial_heads = vec![0.0_f64; n_nodes];
    let mut trial_flows = vec![0.0_f64; n_edges];

    for iter in 1..=opts.max_iterations {
        rows.clear();
        cols.clear();
        vals.clear();
        for iu in 0..n_u {
            rhs[iu] = -demands_u[iu];
            curr_net_outflow_u[iu] = 0.0;
        }

        let mut curr_energy_norm2_sq = 0.0_f64;

        // Assemble Schur complement M = B_u D^(-1) B_u^T and RHS r = B_u (q - D^(-1) f1) - d.
        for (e_idx, edge) in compiled_edges.iter().enumerate() {
            let q = flows[e_idx];
            let ev = eval_edge(edge, q, rho, mu);
            let f1 = ev.head_loss_m + heads[edge.to_idx] - heads[edge.from_idx];
            let d_e = ev.dh_dq;
            let w = 1.0 / d_e;
            let q_star = q - f1 * w;

            f1_vec[e_idx] = f1;
            d_vec[e_idx] = d_e;
            curr_energy_norm2_sq += f1 * f1;

            let u_opt = node_to_u[edge.from_idx];
            let v_opt = node_to_u[edge.to_idx];

            if let Some(iu) = u_opt {
                curr_net_outflow_u[iu] -= q;
                rhs[iu] -= q_star;
            }
            if let Some(iv) = v_opt {
                curr_net_outflow_u[iv] += q;
                rhs[iv] += q_star;
            }

            match (u_opt, v_opt) {
                (Some(iu), Some(iv)) => {
                    rows.push(iu);
                    cols.push(iu);
                    vals.push(w);
                    rows.push(iv);
                    cols.push(iv);
                    vals.push(w);
                    let (r_idx, c_idx) = if iu >= iv { (iu, iv) } else { (iv, iu) };
                    rows.push(r_idx);
                    cols.push(c_idx);
                    vals.push(-w);
                }
                (Some(iu), None) => {
                    rows.push(iu);
                    cols.push(iu);
                    vals.push(w);
                }
                (None, Some(iv)) => {
                    rows.push(iv);
                    cols.push(iv);
                    vals.push(w);
                }
                (None, None) => {}
            }
        }

        let mut curr_max_mass_res = 0.0_f64;
        for iu in 0..n_u {
            curr_max_mass_res = curr_max_mass_res.max((curr_net_outflow_u[iu] - demands_u[iu]).abs());
        }
        let curr_energy_norm2 = curr_energy_norm2_sq.sqrt();

        // Solve M * dh_u = rhs via sparse Cholesky (caching symbolic pattern), falling back to dense LU.
        let dh_u: Vec<f64> = if n_u == 0 {
            Vec::new()
        } else {
            let m_csc = CscMatrix::from_triplets(n_u, &rows, &cols, &vals);
            if cached_sym.is_none() {
                cached_sym = Some(Rc::new(symbolic_cholesky(&m_csc)));
            }
            let sym = cached_sym.as_ref().unwrap();
            let chol_sol = numeric_cholesky(sym, &m_csc)
                .map(|num| sparse_cholesky_solve(&num, &rhs))
                .filter(|sol| sol.iter().all(|v| v.is_finite()));

            match chol_sol {
                Some(sol) => sol,
                None => {
                    let mut dense = m_csc.to_dense_symmetric();
                    let mut rhs_copy = rhs.clone();
                    let sol = lu_solve(&mut dense, &mut rhs_copy, n_u).ok_or_else(|| {
                        format!(
                            "Singular hydraulic Schur complement matrix at iteration {}",
                            iter
                        )
                    })?;
                    solver_backend = BACKEND_DENSE_LU.to_string();
                    sol
                }
            }
        };

        // Back-substitute flow increments: dq_e = -(f1_e + dH_to - dH_from) / D_e.
        for (e_idx, edge) in compiled_edges.iter().enumerate() {
            let dh_from = node_to_u[edge.from_idx].map_or(0.0, |iu| dh_u[iu]);
            let dh_to = node_to_u[edge.to_idx].map_or(0.0, |iv| dh_u[iv]);
            dq[e_idx] = -(f1_vec[e_idx] + dh_to - dh_from) / d_vec[e_idx];
        }

        // Line search: take full Newton step (alpha = 1) when projecting onto mass balance
        // or whenever energy norm decreases; otherwise backtrack to ensure descent.
        let mut chosen_alpha = 1.0_f64;
        let mut best_alpha = 1.0_f64;
        let mut best_energy_norm2 = f64::INFINITY;
        let mut final_mass_res = f64::INFINITY;
        let mut final_energy_res = f64::INFINITY;

        let alphas: &[f64] = if curr_max_mass_res > 1e-9 {
            &[1.0]
        } else {
            &[1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125]
        };

        for &alpha in alphas {
            trial_heads.copy_from_slice(&heads);
            for (iu, &node_idx) in u_to_node.iter().enumerate() {
                trial_heads[node_idx] += alpha * dh_u[iu];
            }
            for e_idx in 0..n_edges {
                trial_flows[e_idx] = flows[e_idx] + alpha * dq[e_idx];
            }

            let (mass_res, energy_res, energy_norm2) = eval_residuals(
                &compiled_edges,
                &node_to_u,
                &demands_u,
                &trial_heads,
                &trial_flows,
                rho,
                mu,
            );

            if energy_norm2.is_finite() && energy_norm2 < best_energy_norm2 {
                best_energy_norm2 = energy_norm2;
                best_alpha = alpha;
                final_mass_res = mass_res;
                final_energy_res = energy_res;
            }

            if alphas.len() == 1
                || (energy_norm2.is_finite() && energy_norm2 <= curr_energy_norm2)
                || (energy_res.is_finite() && energy_res <= opts.head_tolerance_m)
            {
                chosen_alpha = alpha;
                final_mass_res = mass_res;
                final_energy_res = energy_res;
                break;
            }
            chosen_alpha = best_alpha;
        }

        // Apply chosen step.
        let mut max_dh = 0.0_f64;
        for (iu, &node_idx) in u_to_node.iter().enumerate() {
            let step = chosen_alpha * dh_u[iu];
            heads[node_idx] += step;
            max_dh = max_dh.max(step.abs());
        }
        let mut max_dq = 0.0_f64;
        for e_idx in 0..n_edges {
            let step = chosen_alpha * dq[e_idx];
            flows[e_idx] += step;
            max_dq = max_dq.max(step.abs());
        }

        if max_dh <= opts.head_tolerance_m
            && max_dq <= opts.flow_tolerance_m3_s
            && final_mass_res <= opts.flow_tolerance_m3_s
            && final_energy_res <= opts.head_tolerance_m
        {
            // Like EPANET, re-check pump status on a converged solution and keep
            // iterating if any pump has to shut or reopen.
            if update_pump_status(&mut compiled_edges, &heads, opts.head_tolerance_m) {
                continue;
            }
            converged = true;
            iterations = iter;
            break;
        }
    }

    // Compute nodal net outflows and pressures.
    let mut nodal_outflow = vec![0.0_f64; n_nodes];
    for (e_idx, edge) in compiled_edges.iter().enumerate() {
        let q = flows[e_idx];
        nodal_outflow[edge.from_idx] -= q;
        nodal_outflow[edge.to_idx] += q;
    }

    let mut warnings: Vec<String> = Vec::new();
    if !converged {
        warnings.push(format!(
            "Hydraulic solver did not converge within {} iterations",
            opts.max_iterations
        ));
    }

    let mut node_results: Vec<NodeHydraulicResult> = Vec::with_capacity(n_nodes);
    for (idx, node) in net.nodes.iter().enumerate() {
        let elevation_m = node.position[2];
        let total_head_m = heads[idx];
        let pressure_head_m = total_head_m - elevation_m;
        let pressure_pa = head_m_to_pa(pressure_head_m, rho);
        if pressure_pa < opts.min_pressure_pa {
            warnings.push(format!(
                "Node {} pressure ({:.1} Pa) below minimum ({:.1} Pa)",
                node.id, pressure_pa, opts.min_pressure_pa
            ));
        }
        node_results.push(NodeHydraulicResult {
            node_id: node.id,
            total_head_m,
            elevation_m,
            pressure_head_m,
            pressure_pa,
            net_outflow_m3_s: nodal_outflow[idx],
        });
    }

    let mut edge_results: Vec<EdgeHydraulicResult> = Vec::with_capacity(n_edges);
    for (e_idx, edge) in compiled_edges.iter().enumerate() {
        let q = flows[e_idx];
        let ev = eval_edge(edge, q, rho, mu);

        let (npsh_available_m, npsh_margin_m) = match edge.kind {
            CompiledEdgeKind::Pump { curve, closed } => {
                // The suction is the from node: the edge orientation is the pump's
                // delivery direction, and a pump never runs backwards (it shuts).
                let suction_pressure_pa = node_results[edge.from_idx].pressure_pa;
                let npsh_avail =
                    (suction_pressure_pa + ATM_PA - net.fluid.vapor_pressure_pa) / (rho * GRAVITY);
                let npsh_margin = npsh_avail - curve.npsh_required_m;
                if npsh_margin < 0.0 {
                    warnings.push(format!(
                        "Pump edge {} cavitation risk: NPSHa ({:.2} m) < NPSHr ({:.2} m)",
                        edge.id, npsh_avail, curve.npsh_required_m
                    ));
                }
                if closed {
                    warnings.push(format!(
                        "Pump edge {} is shut: the head rise across it ({:.2} m) exceeds its shutoff head ({:.2} m), so it delivers no flow (check valve closed)",
                        edge.id,
                        heads[edge.to_idx] - heads[edge.from_idx],
                        curve.shutoff_head_m
                    ));
                } else if q < 0.0 {
                    warnings.push(format!(
                        "Pump edge {} operating in reverse flow ({:.6} m3/s)",
                        edge.id, q
                    ));
                } else if ev.head_loss_m > 0.0 {
                    warnings.push(format!(
                        "Pump edge {} operating beyond runout (head gain {:.2} m < 0)",
                        edge.id, -ev.head_loss_m
                    ));
                }
                (Some(npsh_avail), Some(npsh_margin))
            }
            CompiledEdgeKind::Pipe { .. } | CompiledEdgeKind::Valve { .. } => (None, None),
        };

        edge_results.push(EdgeHydraulicResult {
            edge_id: edge.id,
            flow_m3_s: q,
            velocity_m_s: ev.velocity_m_s,
            reynolds: ev.reynolds,
            friction_factor: ev.friction_factor,
            head_loss_m: ev.head_loss_m,
            npsh_available_m,
            npsh_margin_m,
        });
    }

    let certificate =
        verify_hydraulics(net, &node_results, &edge_results, converged, solver_backend);

    Ok(HydraulicResult {
        converged,
        iterations,
        nodes: node_results,
        edges: edge_results,
        certificate,
        warnings,
    })
}

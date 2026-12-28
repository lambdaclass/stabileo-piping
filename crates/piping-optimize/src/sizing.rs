use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingEdge, PipingNetwork,
    PipingNode, SupportKind, Vec3, STANDARD_DNS,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use crate::coupled::{evaluate_coupled, CoupledConstraints, CoupledEvaluation};

const ELBOW_MINOR_LOSS_K: f64 = 0.25;
const LOOP_BISECT_TOL_M: f64 = 0.05;
const LOOP_GROWTH_FACTOR: f64 = 1.3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizationOutcome {
    pub network: PipingNetwork,
    pub evaluation: CoupledEvaluation,
    pub trials: usize,
    pub improved: bool,
    pub summary: String,
}

/// Sweeps standard ASME nominal diameters uniformly across the network and performs
/// targeted per-edge upsizing/downsizing refinement to find the lowest-cost feasible design.
///
/// Ranking is strictly lexicographic:
/// 1. Feasible beats infeasible.
/// 2. Among feasible designs, lowest `estimated_cost_usd` wins.
/// 3. Among infeasible designs, fewest violations wins, then lowest normalized overshoot,
///    then lowest `estimated_cost_usd`.
pub fn optimize_diameters(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
) -> Result<OptimizationOutcome, String> {
    let base_eval = evaluate_coupled(net, constraints)?;
    let mut trials = 1usize;

    let mut best_net = net.clone();
    let mut best_eval = base_eval.clone();

    // Phase 1: Uniform sweep over all standard ASME DNs.
    for &dn in STANDARD_DNS {
        let mut cand = net.clone();
        if !apply_uniform_dn(&mut cand, dn) || cand.edges == net.edges {
            continue;
        }
        trials += 1;
        if let Ok(eval) = evaluate_coupled(&cand, constraints) {
            if is_better_evaluation(&eval, &best_eval, constraints) {
                best_net = cand;
                best_eval = eval;
            }
        }
    }

    // Phase 2: Targeted per-edge upsizing on individually violating edges (when still infeasible).
    const MAX_UPSIZE_PASSES: usize = 3;
    for _ in 0..MAX_UPSIZE_PASSES {
        if best_eval.feasible {
            break;
        }
        let violating_ids = violating_edge_ids(&best_eval, constraints);
        if violating_ids.is_empty() {
            break;
        }

        let mut pass_improved = false;

        // 2a. Try stepping all violating edges up by one standard DN simultaneously.
        if violating_ids.len() > 1 {
            let mut batch = best_net.clone();
            let mut changed = false;
            for &eid in &violating_ids {
                if step_edge_dn(&mut batch, eid, 1) {
                    changed = true;
                }
            }
            if changed {
                trials += 1;
                if let Ok(eval) = evaluate_coupled(&batch, constraints) {
                    if is_better_evaluation(&eval, &best_eval, constraints) {
                        best_net = batch;
                        best_eval = eval;
                        pass_improved = true;
                    }
                }
            }
        }

        // 2b. Try stepping each violating edge up individually by one standard DN.
        for &eid in &violating_ids {
            let mut cand = best_net.clone();
            if !step_edge_dn(&mut cand, eid, 1) {
                continue;
            }
            trials += 1;
            if let Ok(eval) = evaluate_coupled(&cand, constraints) {
                if is_better_evaluation(&eval, &best_eval, constraints) {
                    best_net = cand;
                    best_eval = eval;
                    pass_improved = true;
                }
            }
        }

        if !pass_improved {
            break;
        }
    }

    // Phase 3: Greedy per-edge downsizing on feasible multi-edge networks to reduce cost.
    if best_eval.feasible && best_net.edges.len() > 1 {
        const MAX_DOWNSIZE_PASSES: usize = 3;
        const MAX_DOWNSIZE_TRIALS: usize = 32;
        let mut downsize_trials = 0usize;

        for _ in 0..MAX_DOWNSIZE_PASSES {
            let mut order: Vec<(EdgeId, f64)> = best_net
                .edges
                .iter()
                .map(|e| (e.id, best_net.edge_length(e).unwrap_or(0.0)))
                .collect();
            order.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

            let mut pass_improved = false;
            for (eid, _) in order {
                if downsize_trials >= MAX_DOWNSIZE_TRIALS {
                    break;
                }
                let mut cand = best_net.clone();
                if !step_edge_dn(&mut cand, eid, -1) {
                    continue;
                }
                trials += 1;
                downsize_trials += 1;
                if let Ok(eval) = evaluate_coupled(&cand, constraints) {
                    if is_better_evaluation(&eval, &best_eval, constraints) {
                        best_net = cand;
                        best_eval = eval;
                        pass_improved = true;
                    }
                }
            }

            if !pass_improved || downsize_trials >= MAX_DOWNSIZE_TRIALS {
                break;
            }
        }
    }

    let improved = is_better_evaluation(&best_eval, &base_eval, constraints);
    let summary = if improved && best_eval.feasible {
        format!(
            "Optimized diameters in {} trials: feasible, cost ${:.0} -> ${:.0} (stress {:.3}, max velocity {:.2} m/s)",
            trials,
            base_eval.estimated_cost_usd,
            best_eval.estimated_cost_usd,
            best_eval.stress.max_ratio,
            best_eval.max_velocity_m_s
        )
    } else if improved {
        format!(
            "Improved diameters in {} trials: violations {} -> {}, stress {:.3}, cost ${:.0}",
            trials,
            base_eval.violations.len(),
            best_eval.violations.len(),
            best_eval.stress.max_ratio,
            best_eval.estimated_cost_usd
        )
    } else {
        format!(
            "Initial diameters retained after {} trials (feasible={}, cost ${:.0})",
            trials, best_eval.feasible, best_eval.estimated_cost_usd
        )
    };

    Ok(OptimizationOutcome {
        network: best_net,
        evaluation: best_eval,
        trials,
        improved,
        summary,
    })
}

/// Inserts and sizes a 4-bend long-radius (ASME B16.9, `1.5 * NPS`) U-shaped expansion loop on straight
/// pipe `edge_id`, protruding in direction `side` (must be perpendicular to the pipe axis).
///
/// Starting from the guided-cantilever estimate `sqrt(3 * E * OD * (delta / 2) / SA)`, the
/// loop height grows by `1.3x` up to `0.5 * L` until stress ratio and clearance constraints
/// pass, then bisects to 5 cm resolution.
pub fn size_expansion_loop(
    net: &PipingNetwork,
    edge_id: EdgeId,
    side: Vec3,
    constraints: &CoupledConstraints,
) -> Result<OptimizationOutcome, String> {
    let edge = net
        .edge(edge_id)
        .ok_or_else(|| format!("edge {} not found", edge_id))?;

    let (dn, schedule) = match &edge.kind {
        EdgeKind::Pipe { dn, schedule, .. } => (*dn, schedule.as_str()),
        _ => {
            return Err(format!(
                "edge {} must be a straight Pipe for expansion loop sizing",
                edge_id
            ));
        }
    };

    let n_from = net
        .node(edge.from)
        .ok_or_else(|| format!("edge {} start node {} not found", edge_id, edge.from))?;
    let n_to = net
        .node(edge.to)
        .ok_or_else(|| format!("edge {} end node {} not found", edge_id, edge.to))?;

    let axis_vec = [
        n_to.position[0] - n_from.position[0],
        n_to.position[1] - n_from.position[1],
        n_to.position[2] - n_from.position[2],
    ];
    let length = vec_norm(axis_vec);
    if !(length.is_finite() && length > 1e-6) {
        return Err(format!("edge {} has zero length", edge_id));
    }
    let u = vec_scale(axis_vec, 1.0 / length);

    let side_norm = vec_norm(side);
    if !(side_norm.is_finite() && side_norm > 1e-9) {
        return Err("side direction vector must be finite and non-zero".to_string());
    }
    let s_raw = vec_scale(side, 1.0 / side_norm);
    let align = vec_dot(u, s_raw);
    if align.abs() > 1e-3 {
        return Err(format!(
            "side direction must be perpendicular to pipe axis (|u·s| = {:.4} > 1e-3)",
            align.abs()
        ));
    }
    // Re-orthogonalize to eliminate floating-point drift.
    let s_proj = [
        s_raw[0] - align * u[0],
        s_raw[1] - align * u[1],
        s_raw[2] - align * u[2],
    ];
    let s = vec_scale(s_proj, 1.0 / vec_norm(s_proj));

    let dim = lookup_pipe(dn, schedule)
        .ok_or_else(|| format!("unknown pipe size DN{} Sch {}", dn, schedule))?;
    let mat = net
        .materials
        .get(&edge.material)
        .ok_or_else(|| format!("unknown material '{}'", edge.material))?;

    let max_height = 0.5 * length;
    if max_height <= dim.long_radius_m() {
        return Err(format!(
            "edge {} is too short ({:.2} m) to accommodate a DN{} U-loop",
            edge_id, length, dn
        ));
    }
    let min_height = (3.0 * dim.od_m)
        .max(0.20)
        .min(0.5 * max_height);

    // Evaluate baseline network.
    let base_eval = evaluate_coupled(net, constraints)?;
    let mut trials = 1usize;

    // A loop cannot be sized against a different baseline geometry.
    if !base_eval.stress.ignored_bend_nodes.is_empty() {
        let nodes = base_eval.stress.ignored_bend_nodes.iter()
            .map(|id| format!("N{id}")).collect::<Vec<_>>().join(", ");
        return Ok(OptimizationOutcome {
            network: net.clone(),
            evaluation: base_eval,
            trials,
            improved: false,
            summary: format!(
                "Initial line retained. Review ignored bend radii at {nodes} before sizing a U-loop on edge {edge_id}."
            ),
        });
    }

    if loop_meets_target(&base_eval, constraints) {
        return Ok(OptimizationOutcome {
            network: net.clone(),
            evaluation: base_eval,
            trials,
            improved: false,
            summary: format!(
                "Edge {} already meets stress, clearance and pump nozzle limits; no expansion loop needed",
                edge_id
            ),
        });
    }

    // Guided-cantilever initial loop height: H0 = sqrt(3 * E * OD * (delta / 2) / SA).
    let (delta_m, sa_mpa) = governing_thermal_expansion_and_sa(net, mat, length);
    let e_mpa = mat.e_ambient();
    let guided_h = if delta_m > 1e-12 && sa_mpa > 1e-6 {
        (3.0 * e_mpa * dim.od_m * (0.5 * delta_m) / sa_mpa).sqrt()
    } else {
        min_height
    };
    let h_init = guided_h.clamp(min_height, max_height);

    let mut best_ok: Option<(f64, PipingNetwork, CoupledEvaluation)> = None;
    let mut best_any = (net.clone(), base_eval.clone());

    let try_height = |h: f64,
                      trials: &mut usize,
                      best_any: &mut (PipingNetwork, CoupledEvaluation)|
     -> Result<(PipingNetwork, CoupledEvaluation, bool), String> {
        let cand = insert_u_loop(net, edge_id, u, s, length, h, dim.od_m, dim.long_radius_m(), constraints.min_clearance_m)?;
        let eval = evaluate_coupled(&cand, constraints)?;
        *trials += 1;
        if is_better_loop_fallback(&eval, &best_any.1) {
            *best_any = (cand.clone(), eval.clone());
        }
        let ok = loop_meets_target(&eval, constraints);
        Ok((cand, eval, ok))
    };

    let (init_net, init_eval, init_ok) = try_height(h_init, &mut trials, &mut best_any)?;

    let mut bracket: Option<(f64, f64)> = None;

    if init_ok {
        best_ok = Some((h_init, init_net, init_eval));
        if h_init - min_height > LOOP_BISECT_TOL_M {
            let (min_net, min_eval, min_ok) = try_height(min_height, &mut trials, &mut best_any)?;
            if min_ok {
                best_ok = Some((min_height, min_net, min_eval));
            } else {
                bracket = Some((min_height, h_init));
            }
        }
    } else {
        let mut h_lo = h_init;
        let mut h_curr = h_init;
        while h_curr < max_height - 1e-6 {
            let h_next = (h_curr * LOOP_GROWTH_FACTOR).min(max_height);
            let (cand, eval, ok) = try_height(h_next, &mut trials, &mut best_any)?;
            if ok {
                best_ok = Some((h_next, cand, eval));
                bracket = Some((h_lo, h_next));
                break;
            }
            h_lo = h_next;
            h_curr = h_next;
        }
    }

    // Bisect [lo, hi] down to 5 cm resolution.
    if let Some((mut lo, mut hi)) = bracket {
        while hi - lo > LOOP_BISECT_TOL_M {
            let mid = 0.5 * (lo + hi);
            let (cand, eval, ok) = try_height(mid, &mut trials, &mut best_any)?;
            if ok {
                hi = mid;
                best_ok = Some((mid, cand, eval));
            } else {
                lo = mid;
            }
        }
    }

    if let Some((h_final, final_net, final_eval)) = best_ok {
        let summary = format!(
            "Sized U-loop on edge {} to height {:.2} m in {} trials: stress ratio {:.3} -> {:.3} (SE {:.3} -> {:.3})",
            edge_id,
            h_final,
            trials,
            base_eval.stress.max_ratio,
            final_eval.stress.max_ratio,
            base_eval.stress.max_se_ratio,
            final_eval.stress.max_se_ratio
        );
        Ok(OptimizationOutcome {
            network: final_net,
            evaluation: final_eval,
            trials,
            improved: true,
            summary,
        })
    } else {
        let (fallback_net, fallback_eval) = best_any;
        let improved = is_better_loop_fallback(&fallback_eval, &base_eval);
        let summary = format!(
            "No U-loop on edge {} met all sizing checks up to {:.2} m in {} trials (target ratio {:.2}, stress {:.3} -> {:.3})",
            edge_id,
            max_height,
            trials,
            constraints.max_stress_ratio,
            base_eval.stress.max_ratio,
            fallback_eval.stress.max_ratio
        );
        Ok(OptimizationOutcome {
            network: fallback_net,
            evaluation: fallback_eval,
            trials,
            improved,
            summary,
        })
    }
}

fn loop_meets_target(eval: &CoupledEvaluation, constraints: &CoupledConstraints) -> bool {
    eval.stress.converged
        && eval.stress.ignored_bend_nodes.is_empty()
        && eval.hydraulics.converged
        && eval.stress.max_ratio <= constraints.max_stress_ratio + 1e-9
        && eval.clearance.collision_count == 0
        && (!constraints.enforce_api610
            || eval.stress.pump_checks.iter().all(|p| p.passed == Some(true)))
}

/// Worst API 610 pump ratio (an unevaluable check counts as infinite; 0 without pumps).
fn worst_pump_ratio(eval: &CoupledEvaluation) -> f64 {
    eval.stress
        .pump_checks
        .iter()
        .map(|p| p.ratio.unwrap_or(f64::INFINITY))
        .fold(0.0_f64, f64::max)
}

fn is_better_loop_fallback(cand: &CoupledEvaluation, best: &CoupledEvaluation) -> bool {
    if !cand.stress.ignored_bend_nodes.is_empty() {
        return false;
    }
    match (
        cand.clearance.collision_count == 0,
        best.clearance.collision_count == 0,
    ) {
        (true, false) => return true,
        (false, true) => return false,
        _ => {}
    }
    // Thermal growth that overloads a pump is what a loop is most often for.
    let (pc, pb) = (worst_pump_ratio(cand), worst_pump_ratio(best));
    if (pc > 1.0 || pb > 1.0) && (pc - pb).abs() > 1e-9 * pb.max(1.0) {
        return pc < pb;
    }
    if (cand.stress.max_ratio - best.stress.max_ratio).abs() > 1e-9 {
        return cand.stress.max_ratio < best.stress.max_ratio;
    }
    cand.estimated_cost_usd < best.estimated_cost_usd
}

fn governing_thermal_expansion_and_sa(
    net: &PipingNetwork,
    mat: &piping_ir::MaterialSpec,
    length: f64,
) -> (f64, f64) {
    let sc = mat.allowable_mpa(net.install_temperature_c);
    let mut max_delta = 0.0_f64;
    let mut gov_sa = 1.5 * sc;

    for cond in &net.conditions {
        let strain = mat
            .thermal_strain(net.install_temperature_c, cond.temperature_c)
            .abs();
        let delta = strain * length;
        if delta >= max_delta {
            max_delta = delta;
            let sh = mat.allowable_mpa(cond.temperature_c);
            let f = if cond.cycles <= 7_000 {
                1.0
            } else {
                (6.0 * (cond.cycles as f64).powf(-0.2)).clamp(0.15, 1.0)
            };
            gov_sa = f * (1.25 * sc + 0.25 * sh);
        }
    }

    (max_delta, gov_sa)
}

#[allow(clippy::too_many_arguments)]
fn insert_u_loop(
    net: &PipingNetwork,
    edge_id: EdgeId,
    u: Vec3,
    s: Vec3,
    length: f64,
    height: f64,
    od_m: f64,
    bend_r: f64,
    min_clearance_m: f64,
) -> Result<PipingNetwork, String> {
    let edge_idx = net
        .edges
        .iter()
        .position(|e| e.id == edge_id)
        .ok_or_else(|| format!("edge {} not found", edge_id))?;
    let orig = &net.edges[edge_idx];

    let EdgeKind::Pipe {
        dn,
        schedule,
        roughness_m,
        minor_loss_k,
        bend_radius_m,
        insulation_thickness_m,
        insulation_density_kg_m3,
    } = &orig.kind
    else {
        return Err(format!("edge {} is not a Pipe", edge_id));
    };

    let p_from = net
        .node(orig.from)
        .ok_or_else(|| format!("node {} not found", orig.from))?
        .position;

    let min_approach = (2.0 * bend_r).min(0.2 * length);
    let max_w = (0.5 * length).min((length - 2.0 * min_approach).max(0.2 * length));
    let min_w = (3.0 * od_m + min_clearance_m).min(max_w);
    let width = (0.8 * height).clamp(min_w, max_w);
    let approach = 0.5 * (length - width);

    let p1 = add_lin2(p_from, u, approach, s, 0.0);
    let p2 = add_lin2(p_from, u, approach, s, height);
    let p3 = add_lin2(p_from, u, approach + width, s, height);
    let p4 = add_lin2(p_from, u, approach + width, s, 0.0);

    let base_nid = net.nodes.iter().map(|n| n.id).max().unwrap_or(0) + 1;
    let base_eid = net.edges.iter().map(|e| e.id).max().unwrap_or(0) + 1;

    let n1 = base_nid;
    let n2 = base_nid + 1;
    let n3 = base_nid + 2;
    let n4 = base_nid + 3;

    let mut updated = net.clone();
    for (offset, (nid, pos)) in [(n1, p1), (n2, p2), (n3, p3), (n4, p4)]
        .into_iter()
        .enumerate()
    {
        updated.nodes.push(PipingNode {
            id: nid,
            name: Some(format!("LOOP_E{}_{}", edge_id, offset + 1)),
            position: pos,
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
    }

    let base_k = *minor_loss_k / 5.0;
    let mut subsegment_hydraulics = orig.hydraulic_data.clone();
    subsegment_hydraulics.fittings.clear();
    let make_seg = |eid: EdgeId,
                    seg_idx: usize,
                    from: NodeId,
                    to: NodeId,
                    seg_k: f64,
                    seg_bend: Option<f64>| PipingEdge {
        hydraulic_data: if seg_idx == 1 { orig.hydraulic_data.clone() } else { subsegment_hydraulics.clone() },
        id: eid,
        name: orig
            .name
            .as_ref()
            .map(|base| format!("{}_L{}", base, seg_idx)),
        from,
        to,
        kind: EdgeKind::Pipe {
            dn: *dn,
            schedule: schedule.clone(),
            roughness_m: *roughness_m,
            minor_loss_k: seg_k,
            bend_radius_m: seg_bend,
            insulation_thickness_m: *insulation_thickness_m,
            insulation_density_kg_m3: *insulation_density_kg_m3,
        },
        material: orig.material.clone(),
    };

    let replacement = [
        make_seg(orig.id, 1, orig.from, n1, base_k + ELBOW_MINOR_LOSS_K, Some(bend_r)),
        make_seg(base_eid, 2, n1, n2, base_k + ELBOW_MINOR_LOSS_K, Some(bend_r)),
        make_seg(base_eid + 1, 3, n2, n3, base_k + ELBOW_MINOR_LOSS_K, Some(bend_r)),
        make_seg(base_eid + 2, 4, n3, n4, base_k + ELBOW_MINOR_LOSS_K, Some(bend_r)),
        make_seg(base_eid + 3, 5, n4, orig.to, base_k, *bend_radius_m),
    ];

    updated.edges.splice(edge_idx..=edge_idx, replacement);
    Ok(updated)
}

fn apply_uniform_dn(net: &mut PipingNetwork, dn: u32) -> bool {
    for edge in &mut net.edges {
        if !set_edge_dn(edge, dn) {
            return false;
        }
    }
    true
}

fn step_edge_dn(net: &mut PipingNetwork, edge_id: EdgeId, delta_idx: isize) -> bool {
    let Some(edge) = net.edges.iter_mut().find(|e| e.id == edge_id) else {
        return false;
    };
    let cur_dn = edge_dn(edge);
    let Some(pos) = STANDARD_DNS.iter().position(|&d| d == cur_dn) else {
        return false;
    };
    let next_pos = pos as isize + delta_idx;
    if next_pos < 0 || next_pos >= STANDARD_DNS.len() as isize {
        return false;
    }
    set_edge_dn(edge, STANDARD_DNS[next_pos as usize])
}

fn edge_dn(edge: &PipingEdge) -> u32 {
    match &edge.kind {
        EdgeKind::Pipe { dn, .. } | EdgeKind::Pump { dn, .. } | EdgeKind::Valve { dn, .. } => *dn,
    }
}

fn set_edge_dn(edge: &mut PipingEdge, new_dn: u32) -> bool {
    match &mut edge.kind {
        EdgeKind::Pipe {
            dn,
            schedule,
            bend_radius_m,
            ..
        } => {
            let Some(dim) = lookup_pipe(new_dn, schedule) else {
                return false;
            };
            *dn = new_dn;
            if bend_radius_m.is_some() {
                *bend_radius_m = Some(dim.long_radius_m());
            }
            true
        }
        EdgeKind::Pump { dn, schedule, .. } | EdgeKind::Valve { dn, schedule, .. } => {
            if lookup_pipe(new_dn, schedule).is_none() {
                return false;
            }
            *dn = new_dn;
            true
        }
    }
}

fn violating_edge_ids(eval: &CoupledEvaluation, constraints: &CoupledConstraints) -> Vec<EdgeId> {
    let mut ids = BTreeSet::new();
    for e in &eval.hydraulics.edges {
        if e.velocity_m_s.abs() > constraints.max_velocity_m_s + 1e-9 {
            ids.insert(e.edge_id);
        }
    }
    for e in &eval.stress.edges {
        if e.governing_ratio > constraints.max_stress_ratio + 1e-9 || !e.pressure_thickness_ok {
            ids.insert(e.edge_id);
        }
    }
    for &eid in &eval.long_span_edges {
        ids.insert(eid);
    }
    ids.into_iter().collect()
}

fn is_better_evaluation(
    cand: &CoupledEvaluation,
    best: &CoupledEvaluation,
    constraints: &CoupledConstraints,
) -> bool {
    // A resized elbow that no longer fits cannot compete as a cheaper straight corner.
    if !cand.stress.ignored_bend_nodes.is_empty() {
        return false;
    }
    match (cand.feasible, best.feasible) {
        (true, false) => true,
        (false, true) => false,
        (true, true) => {
            if (cand.estimated_cost_usd - best.estimated_cost_usd).abs() > 1e-6 {
                cand.estimated_cost_usd < best.estimated_cost_usd
            } else {
                cand.stress.max_ratio < best.stress.max_ratio
            }
        }
        (false, false) => {
            if cand.violations.len() != best.violations.len() {
                return cand.violations.len() < best.violations.len();
            }
            let c_over = normalized_overshoot(cand, constraints);
            let b_over = normalized_overshoot(best, constraints);
            if (c_over - b_over).abs() > 1e-9 {
                return c_over < b_over;
            }
            cand.estimated_cost_usd < best.estimated_cost_usd
        }
    }
}

fn normalized_overshoot(eval: &CoupledEvaluation, constraints: &CoupledConstraints) -> f64 {
    let stress_over = ((eval.stress.max_ratio - constraints.max_stress_ratio)
        / constraints.max_stress_ratio.max(1e-6))
    .max(0.0);
    let vel_over = ((eval.max_velocity_m_s - constraints.max_velocity_m_s)
        / constraints.max_velocity_m_s.max(1e-6))
    .max(0.0);
    let pres_over = ((constraints.min_pressure_pa - eval.min_pressure_pa)
        / constraints.min_pressure_pa.abs().max(10_000.0))
    .max(0.0);
    let clear_over = if eval.clearance.collision_count > 0 {
        ((constraints.min_clearance_m - eval.clearance.min_clearance_m)
            / constraints.min_clearance_m.max(0.01))
        .max(0.0)
            + eval.clearance.collision_count as f64
    } else {
        0.0
    };
    let span_over = eval.long_span_edges.len() as f64;
    let npsh_over = if constraints.require_npsh_positive {
        eval.hydraulics
            .edges
            .iter()
            .filter_map(|e| e.npsh_margin_m)
            .filter(|&m| m < 0.0)
            .map(|m| -m)
            .fold(0.0_f64, f64::max)
    } else {
        0.0
    };
    let solver_pen = if eval.hydraulics.converged { 0.0 } else { 10.0 }
        + if eval.hydraulics.certificate.certified {
            0.0
        } else {
            1.0
        }
        + if eval.stress.converged { 0.0 } else { 10.0 };

    let max_over = stress_over
        .max(vel_over)
        .max(pres_over)
        .max(clear_over)
        .max(npsh_over);
    let sum_over =
        stress_over + vel_over + pres_over + clear_over + span_over + npsh_over + solver_pen;
    max_over + 0.1 * sum_over
}

fn vec_norm(v: Vec3) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn vec_scale(v: Vec3, s: f64) -> Vec3 {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn vec_dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn add_lin2(base: Vec3, u: Vec3, a: f64, s: Vec3, b: f64) -> Vec3 {
    [
        base[0] + u[0] * a + s[0] * b,
        base[1] + u[1] * a + s[1] * b,
        base[2] + u[2] * a + s[2] * b,
    ]
}

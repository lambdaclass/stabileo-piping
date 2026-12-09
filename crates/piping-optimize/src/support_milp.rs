//! Exact support placement for the sustained case, as a mixed-integer second-order cone
//! program solved by branch and bound.
//!
//! With linear bilateral supports, every member force and displacement of the sustained case
//! is affine in the reactions R of the candidate supports ([`sustained_influence`]). A binary
//! x_i says whether candidate i gets a rest:
//!
//! * x_i = 1 ⇒ u_z(i) = 0 (rigid rest) and R_i ≥ 0 (it only pushes up: no lift-off);
//!   x_i = 0 ⇒ R_i = 0. Both by big-M bounds derived from the influence coefficients.
//! * ASME B31.3 SL at every element end, √((|N| + thrust)/A + i·√(My² + Mz²)/Z)² +
//!   (i_t·|Mt|/Z)²) ≤ limit·Sh, is a second-order cone constraint on R, for every operating
//!   condition (each with its own reactions, all sharing x).
//! * Optionally |u_z| ≤ max sag at every node.
//!
//! The objective is the support cost Σ c·x_i. Branch and bound over x with the continuous
//! relaxation solved by Clarabel proves the optimum of this model (or reports the gap when the
//! node budget runs out). The model is the linear sustained case only: thermal expansion,
//! nozzle loads, friction and gaps are not in it, so the chosen layout is then judged by the
//! full coupled evaluation and both verdicts are returned.

use std::collections::BTreeSet;

use clarabel::algebra::CscMatrix;
use clarabel::solver::{
    DefaultSettingsBuilder, DefaultSolver, IPSolver, SolverStatus, SupportedConeT,
};
use piping_ir::{EdgeKind, NodeId, OperatingCondition, PipingNetwork, SupportKind};
use piping_stress::influence::{sustained_influence, SustainedInfluence};
use piping_stress::StressOptions;
use serde::{Deserialize, Serialize};

use crate::coupled::{evaluate_coupled, support_cost_usd, CoupledConstraints, CoupledEvaluation};
use crate::support_opt::ADDED_SUPPORT_FRICTION;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ExactSupportOptions {
    /// Nodes that may get a rest. Empty: every free or rest node not on a pump (its nozzle
    /// loads are not in the model) and not protected; bend corners are dropped.
    pub candidates: Vec<NodeId>,
    /// Nodes whose support must not change (excluded from the automatic candidates).
    pub protected_nodes: Vec<NodeId>,
    /// Largest vertical sustained displacement at any node, m. The default 2.5 mm is the
    /// deflection basis of the ASME B31.1 Table 121.5 suggested spans; `None` drops it.
    pub max_sag_m: Option<f64>,
    /// Most branch-and-bound nodes.
    pub max_nodes: usize,
}

impl Default for ExactSupportOptions {
    fn default() -> Self {
        Self { candidates: Vec::new(), protected_nodes: Vec::new(), max_sag_m: Some(0.0025), max_nodes: 2000 }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactSupportResult {
    pub candidates: Vec<NodeId>,
    /// Candidates that get a rest in the optimum.
    pub supported: Vec<NodeId>,
    pub support_cost_usd: f64,
    /// Lower bound on the cost of any feasible layout of this model.
    pub lower_bound_usd: f64,
    /// The search closed: `supportCostUsd` is the optimum of the model.
    pub optimal: bool,
    pub nodes_explored: usize,
    /// Sustained reactions at the chosen rests, per condition, kN (upward positive).
    pub reactions_kn: Vec<Vec<(NodeId, f64)>>,
    /// Largest SL / (limit·Sh) predicted by the model at the optimum.
    pub predicted_max_sl_ratio: f64,
    /// The chosen layout (rests at `supported`, the other candidates free).
    pub network: PipingNetwork,
    /// Full coupled evaluation of that layout (nonlinear contact, thermal, nozzles, spans).
    pub evaluation: CoupledEvaluation,
    pub notes: Vec<String>,
}

/// One candidate layout's relaxation.
struct Relaxed {
    cost: f64,
    x: Vec<f64>,
    reactions: Vec<Vec<f64>>,
}

struct Model<'a> {
    influences: &'a [SustainedInfluence],
    costs: Vec<f64>,
    limit: f64,
    max_sag: Option<f64>,
    big_r: f64,
    big_u: Vec<Vec<f64>>,
}

impl Model<'_> {
    fn nc(&self) -> usize {
        self.costs.len()
    }

    /// Variables: x (nc), then per condition R (nc) and per end (a, b, c).
    fn solve(&self, lo: &[f64], hi: &[f64]) -> Result<Option<Relaxed>, String> {
        let nc = self.nc();
        let mut offsets = Vec::new();
        let mut nv = nc;
        for inf in self.influences {
            offsets.push(nv);
            nv += nc + 3 * inf.ends.len();
        }
        let (mut ri, mut ci, mut vals, mut rhs) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        let push = |entries: &[(usize, f64)], b: f64, ri: &mut Vec<usize>, ci: &mut Vec<usize>, vals: &mut Vec<f64>, rhs: &mut Vec<f64>| {
            let row = rhs.len();
            for &(c, v) in entries {
                if v != 0.0 {
                    ri.push(row);
                    ci.push(c);
                    vals.push(v);
                }
            }
            rhs.push(b);
        };
        // Linear inequalities A·v ≤ b (nonnegative cone on b − A·v).
        for i in 0..nc {
            push(&[(i, 1.0)], hi[i], &mut ri, &mut ci, &mut vals, &mut rhs);
            push(&[(i, -1.0)], -lo[i], &mut ri, &mut ci, &mut vals, &mut rhs);
        }
        for (k, inf) in self.influences.iter().enumerate() {
            let r0 = offsets[k];
            for i in 0..nc {
                let node = inf.candidates[i];
                let u = &inf.vertical_displacements_m.iter().find(|(n, _)| *n == node).expect("candidate displacement").1;
                let m = self.big_u[k][i];
                let mut plus: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, u.coefficients[j])).collect();
                plus.push((i, m));
                push(&plus, m - u.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                let mut minus: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, -u.coefficients[j])).collect();
                minus.push((i, m));
                push(&minus, m + u.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                push(&[(r0 + i, 1.0), (i, -self.big_r)], 0.0, &mut ri, &mut ci, &mut vals, &mut rhs);
                push(&[(r0 + i, -1.0)], 0.0, &mut ri, &mut ci, &mut vals, &mut rhs);
            }
            if let Some(sag) = self.max_sag {
                for (_, u) in &inf.vertical_displacements_m {
                    let plus: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, u.coefficients[j])).collect();
                    push(&plus, sag - u.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                    let minus: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, -u.coefficients[j])).collect();
                    push(&minus, sag + u.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                }
            }
            for (e, end) in inf.ends.iter().enumerate() {
                let (a, c) = (r0 + nc + 3 * e, r0 + nc + 3 * e + 2);
                for (f, var) in [(&end.axial_kn, a), (&end.torsion_knm, c)] {
                    let mut p: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, f.coefficients[j])).collect();
                    p.push((var, -1.0));
                    push(&p, -f.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                    let mut m: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, -f.coefficients[j])).collect();
                    m.push((var, -1.0));
                    push(&m, f.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                }
            }
        }
        let n_linear = rhs.len();
        // Cones: (b ≥ ‖(My, Mz)‖) and (limit·Sh ≥ ‖(s_a + s_b, s_t)‖) per end.
        let mut n_cones = 0usize;
        for (k, inf) in self.influences.iter().enumerate() {
            let r0 = offsets[k];
            for (e, end) in inf.ends.iter().enumerate() {
                if end.sh_mpa.is_nan() || end.sh_mpa <= 0.0 {
                    continue;
                }
                let (a, b, c) = (r0 + nc + 3 * e, r0 + nc + 3 * e + 1, r0 + nc + 3 * e + 2);
                push(&[(b, -1.0)], 0.0, &mut ri, &mut ci, &mut vals, &mut rhs);
                for f in [&end.moment_y_knm, &end.moment_z_knm] {
                    let p: Vec<(usize, f64)> = (0..nc).map(|j| (r0 + j, -f.coefficients[j])).collect();
                    push(&p, f.base, &mut ri, &mut ci, &mut vals, &mut rhs);
                }
                let (ka, kb, kt) = (
                    1.0 / (end.area_m2 * 1000.0),
                    end.i_sus / (end.modulus_m3 * 1000.0),
                    end.i_t_sus / (end.modulus_m3 * 1000.0),
                );
                push(&[], self.limit * end.sh_mpa, &mut ri, &mut ci, &mut vals, &mut rhs);
                push(&[(a, -ka), (b, -kb)], end.thrust_kn * ka, &mut ri, &mut ci, &mut vals, &mut rhs);
                push(&[(c, -kt)], 0.0, &mut ri, &mut ci, &mut vals, &mut rhs);
                n_cones += 2;
            }
        }
        let m = rhs.len();
        let a_mat = CscMatrix::new_from_triplets(m, nv, ri, ci, vals);
        let p_mat = CscMatrix::zeros((nv, nv));
        let mut q = vec![0.0; nv];
        q[..nc].copy_from_slice(&self.costs);
        let mut cones = vec![SupportedConeT::NonnegativeConeT(n_linear)];
        cones.extend(std::iter::repeat_n(SupportedConeT::SecondOrderConeT(3), n_cones));
        let settings = DefaultSettingsBuilder::default()
            .verbose(false)
            .max_iter(400)
            .build()
            .map_err(|e| format!("Clarabel settings: {e:?}"))?;
        let mut solver = DefaultSolver::new(&p_mat, &q, &a_mat, &rhs, &cones, settings)
            .map_err(|e| format!("Clarabel setup: {e:?}"))?;
        solver.solve();
        match solver.solution.status {
            SolverStatus::Solved | SolverStatus::AlmostSolved => {
                let x = solver.solution.x.clone();
                let reactions = offsets.iter().map(|&r0| x[r0..r0 + nc].to_vec()).collect();
                Ok(Some(Relaxed {
                    cost: self.costs.iter().zip(&x).map(|(c, v)| c * v).sum(),
                    x: x[..nc].to_vec(),
                    reactions,
                }))
            }
            SolverStatus::PrimalInfeasible | SolverStatus::AlmostPrimalInfeasible => Ok(None),
            other => Err(format!("the relaxation ended with status {other:?}")),
        }
    }
}

/// Free or rest nodes not on a pump edge.
fn automatic_candidates(net: &PipingNetwork, protected: &BTreeSet<NodeId>) -> Vec<NodeId> {
    net.nodes
        .iter()
        .filter(|n| matches!(n.support, SupportKind::Free | SupportKind::Rest { .. }) && !protected.contains(&n.id))
        .filter(|n| {
            let edges: Vec<_> = net.edges.iter().filter(|e| e.from == n.id || e.to == n.id).collect();
            !edges.is_empty() && !edges.iter().any(|e| matches!(e.kind, EdgeKind::Pump { .. }))
        })
        .map(|n| n.id)
        .collect()
}

/// Optimal rests for the sustained case of every operating condition (see the module docs).
pub fn optimize_supports_exact(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
    opts: &ExactSupportOptions,
) -> Result<ExactSupportResult, String> {
    let stress_opts: StressOptions = constraints.stress_options.clone().unwrap_or_default();
    let protected: BTreeSet<NodeId> = opts.protected_nodes.iter().copied().collect();
    let mut notes = Vec::new();
    let mut candidates = if opts.candidates.is_empty() {
        automatic_candidates(net, &protected)
    } else {
        opts.candidates.clone()
    };
    candidates.sort_unstable();
    candidates.dedup();
    if candidates.is_empty() {
        return Err("optimizeSupportsExact: no candidate nodes".into());
    }
    let conditions: Vec<OperatingCondition> = if net.conditions.is_empty() {
        vec![OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: net.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        }]
    } else {
        net.conditions.clone()
    };
    // Drop automatic candidates that are not frame nodes (bend corners).
    let influences = loop {
        let attempt: Result<Vec<_>, String> =
            conditions.iter().map(|c| sustained_influence(net, c, &stress_opts, &candidates)).collect();
        match attempt {
            Ok(v) => break v,
            Err(e) if opts.candidates.is_empty() && e.contains("is not a node of the frame model") => {
                let bad: NodeId = e
                    .split_whitespace()
                    .nth(2)
                    .and_then(|s| s.parse().ok())
                    .ok_or(e.clone())?;
                candidates.retain(|&c| c != bad);
                if candidates.is_empty() {
                    return Err("optimizeSupportsExact: no candidate node is on a straight run".into());
                }
            }
            Err(e) => return Err(e),
        }
    };
    let nc = candidates.len();
    let rest = SupportKind::Rest { friction: ADDED_SUPPORT_FRICTION };
    let costs = vec![support_cost_usd(&rest); nc];
    let total = influences.iter().map(|i| i.total_load_kn.abs()).fold(0.0, f64::max).max(1e-6);
    let big_r = 4.0 * total;
    let big_u: Vec<Vec<f64>> = influences
        .iter()
        .map(|inf| {
            candidates
                .iter()
                .map(|&node| {
                    let u = &inf.vertical_displacements_m.iter().find(|(n, _)| *n == node).expect("candidate").1;
                    u.base.abs() + big_r * u.coefficients.iter().map(|c| c.abs()).sum::<f64>() + 1e-9
                })
                .collect()
        })
        .collect();
    let model = Model {
        influences: &influences,
        costs,
        limit: constraints.max_stress_ratio,
        max_sag: opts.max_sag_m,
        big_r,
        big_u,
    };

    // Depth-first branch and bound, exploring "support here" first.
    let mut stack: Vec<(Vec<f64>, Vec<f64>, f64)> = vec![(vec![0.0; nc], vec![1.0; nc], 0.0)];
    let mut best: Option<Relaxed> = None;
    let mut explored = 0usize;
    let mut inexact = 0usize;
    // Equal costs: a relaxation bound rounds up to a whole number of supports.
    let unit = model.costs[0];
    let equal_costs = model.costs.iter().all(|c| (*c - unit).abs() < 1e-12) && unit > 0.0;
    let round_up = |cost: f64| if equal_costs { (cost / unit - 1e-6).ceil() * unit } else { cost };
    while let Some((lo, hi, bound)) = stack.pop() {
        if best.as_ref().is_some_and(|b| bound >= b.cost - 1e-6) {
            continue;
        }
        if explored >= opts.max_nodes {
            stack.push((lo, hi, bound));
            break;
        }
        explored += 1;
        let relaxed = match model.solve(&lo, &hi) {
            Ok(Some(r)) => r,
            Ok(None) => continue,
            Err(_) => {
                inexact += 1;
                continue;
            }
        };
        let node_bound = round_up(relaxed.cost);
        if best.as_ref().is_some_and(|b| node_bound >= b.cost - 1e-6) {
            continue;
        }
        let branch = relaxed
            .x
            .iter()
            .enumerate()
            .filter(|(i, v)| lo[*i] != hi[*i] && (*v - v.round()).abs() > 1e-6)
            .max_by(|a, b| (0.5 - (a.1 - 0.5).abs()).total_cmp(&(0.5 - (b.1 - 0.5).abs())))
            .map(|(i, _)| i);
        match branch {
            None => {
                // Integral: fix it and re-solve so the reactions belong to the 0/1 layout.
                let fixed: Vec<f64> = relaxed.x.iter().map(|v| v.round()).collect();
                if let Ok(Some(exact)) = model.solve(&fixed, &fixed) {
                    if best.as_ref().is_none_or(|b| exact.cost < b.cost - 1e-6) {
                        best = Some(exact);
                    }
                }
            }
            Some(i) => {
                let mut down = (lo.clone(), hi.clone(), node_bound);
                down.1[i] = 0.0;
                let mut up = (lo, hi, node_bound);
                up.0[i] = 1.0;
                stack.push(down);
                stack.push(up);
            }
        }
    }
    let mut best = best.ok_or_else(|| {
        if explored >= opts.max_nodes {
            "optimizeSupportsExact: no feasible layout found within the node budget".to_string()
        } else {
            "optimizeSupportsExact: no layout of the candidates meets the sustained limits (add candidates or raise the limit)".to_string()
        }
    })?;
    // Open nodes whose bound already reaches the incumbent cannot improve it.
    stack.retain(|s| s.2 < best.cost - 1e-6);
    best.cost = model.costs.iter().zip(&best.x).map(|(c, v)| c * v.round()).sum();
    let open_bound = stack.iter().map(|s| s.2).fold(f64::INFINITY, f64::min);
    let optimal = stack.is_empty() && inexact == 0;
    let lower_bound_usd = if stack.is_empty() { best.cost } else { open_bound.max(0.0).min(best.cost) };
    if inexact > 0 {
        notes.push(format!("{inexact} relaxation(s) ended without a clear status and were skipped, so optimality is not proven."));
    }
    if !stack.is_empty() {
        notes.push(format!("Node budget of {} reached; the gap to the lower bound is open.", opts.max_nodes));
    }

    let supported: Vec<NodeId> =
        candidates.iter().zip(&best.x).filter(|(_, v)| v.round() == 1.0).map(|(n, _)| *n).collect();
    if best.reactions.iter().flatten().any(|r| *r > 0.99 * big_r) {
        notes.push("A reaction reached its big-M bound; the optimum may be cut off.".into());
    }
    let predicted_max_sl_ratio = influences
        .iter()
        .zip(&best.reactions)
        .flat_map(|(inf, r)| inf.ends.iter().filter(|e| e.sh_mpa > 0.0).map(move |e| e.sl_mpa(r) / e.sh_mpa))
        .fold(0.0, f64::max)
        / constraints.max_stress_ratio;
    let reactions_kn = best
        .reactions
        .iter()
        .map(|r| candidates.iter().zip(r).filter(|(n, _)| supported.contains(n)).map(|(n, v)| (*n, *v)).collect())
        .collect();

    let mut layout = net.clone();
    for node in &mut layout.nodes {
        if candidates.contains(&node.id) {
            node.support = if supported.contains(&node.id) {
                match node.support {
                    SupportKind::Rest { friction } => SupportKind::Rest { friction },
                    _ => rest.clone(),
                }
            } else {
                SupportKind::Free
            };
        }
    }
    let evaluation = evaluate_coupled(&layout, constraints)?;
    notes.push(
        "Optimal for the linear sustained model (bilateral rests, no lift-off, SL ≤ limit·Sh in every condition); thermal expansion, nozzle loads, friction and gaps are judged afterwards by the coupled evaluation.".into(),
    );
    Ok(ExactSupportResult {
        candidates,
        supported,
        support_cost_usd: best.cost,
        lower_bound_usd,
        optimal,
        nodes_explored: explored,
        reactions_kn,
        predicted_max_sl_ratio,
        network: layout,
        evaluation,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use piping_ir::{Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode};
    use piping_stress::solve_stress;

    use super::*;

    /// Horizontal DN50 water line anchored at both ends (reservoir at the first, demand at
    /// the last), `n` intervals of `step` m; the inner nodes start free.
    fn anchored_line(n: usize, step: f64) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        let nodes = (0..=n)
            .map(|i| PipingNode {
                id: i + 1,
                name: Some(format!("N{}", i + 1)),
                position: [step * i as f64, 0.0, 3.0],
                hydraulic: if i == 0 {
                    HydraulicNodeKind::Reservoir { total_head_m: 60.0 }
                } else {
                    HydraulicNodeKind::Junction { demand_m3_s: if i == n { 0.002 } else { 0.0 } }
                },
                support: if i == 0 || i == n { SupportKind::Anchor } else { SupportKind::Free },
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect();
        let edges = (1..=n)
            .map(|i| PipingEdge {
                id: i,
                name: None,
                from: i,
                to: i + 1,
                kind: EdgeKind::Pipe {
                    dn: 50,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
                material: "a106".into(),
            })
            .collect();
        PipingNetwork {
            version: 1,
            name: "exact-supports".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Warm".into(),
                temperature_c: 30.0,
                pressure_pa: 1.0e6,
                cycles: 7_000,
            }],
            nodes,
            edges,
            obstacles: Vec::new(),
        }
    }

    fn linear_options() -> StressOptions {
        StressOptions { use_nonlinear_contact: false, certify_linear: false, ..Default::default() }
    }

    /// The linear stress check of one layout: (max SL ratio, smallest rest reaction).
    fn check_layout(net: &PipingNetwork, rests: &[NodeId]) -> (f64, f64) {
        let mut layout = net.clone();
        for node in &mut layout.nodes {
            if rests.contains(&node.id) {
                node.support = SupportKind::Rest { friction: 0.0 };
            }
        }
        let res = solve_stress(&layout, &linear_options()).expect("stress");
        let min_reaction = res
            .reactions
            .iter()
            .filter(|r| rests.contains(&r.node_id))
            .map(|r| r.sus_force_kn[2])
            .fold(f64::INFINITY, f64::min);
        (res.max_sl_ratio, min_reaction)
    }

    #[test]
    fn exact_supports_match_the_exhaustive_search_on_the_linear_model() {
        // 10 candidates → 1024 layouts, each checked by the full linear stress solve.
        let net = anchored_line(11, 4.0);
        let constraints = CoupledConstraints {
            max_stress_ratio: 0.5,
            stress_options: Some(linear_options()),
            ..Default::default()
        };
        let opts = ExactSupportOptions { max_sag_m: None, ..Default::default() };
        let out = optimize_supports_exact(&net, &constraints, &opts).unwrap();
        assert!(out.optimal, "{:?}", out.notes);
        assert_eq!(out.candidates, (2..=11).collect::<Vec<_>>());
        let mut best: Option<usize> = None;
        for mask in 0u32..1024 {
            let rests: Vec<NodeId> = (0..10).filter(|b| mask & (1 << b) != 0).map(|b| b + 2).collect();
            if best.is_some_and(|k| rests.len() >= k) {
                continue;
            }
            let (ratio, reaction) = check_layout(&net, &rests);
            if ratio <= 0.5 + 1e-9 && reaction >= -1e-9 {
                best = Some(rests.len());
            }
        }
        let best = best.expect("some layout works");
        let (ratio, reaction) = check_layout(&net, &out.supported);
        eprintln!(
            "exact: {:?} ({} nodes explored), predicted SL ratio {:.6}, linear check {:.6} (of 1.0 = 0.5·Sh), min reaction {reaction:.4} kN; brute force minimum {best} rests",
            out.supported, out.nodes_explored, out.predicted_max_sl_ratio, ratio / 0.5
        );
        assert_eq!(out.supported.len(), best);
        assert!(ratio <= 0.5 * (1.0 + 1e-6) && reaction >= -1e-6);
        // The model's SL is the stress check's SL.
        assert!((out.predicted_max_sl_ratio - ratio / 0.5).abs() < 1e-6, "{} vs {}", out.predicted_max_sl_ratio, ratio / 0.5);
        assert!((out.lower_bound_usd - out.support_cost_usd).abs() < 1e-9);
    }
}

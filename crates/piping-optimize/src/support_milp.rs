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
//! node budget runs out). Only exact solver results (`Solved`, `PrimalInfeasible`) prune or
//! close a subtree; anything less is split further or, on a fixed layout, makes the result
//! not optimal (see [`branch_and_bound`]). The model is the linear sustained case only: thermal expansion,
//! nozzle loads, friction and gaps are not in it, so the chosen layout is then judged by the
//! full coupled evaluation and both verdicts are returned.

use std::collections::{BTreeSet, HashSet};

use clarabel::algebra::CscMatrix;
use clarabel::solver::{
    DefaultSettingsBuilder, DefaultSolver, IPSolver, SolverStatus, SupportedConeT,
};
use piping_ir::{EdgeKind, NodeId, OperatingCondition, PipingNetwork, SupportKind};
use piping_stress::influence::{sustained_influence, InfluenceError, SustainedInfluence};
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
#[derive(Debug, Clone)]
struct Relaxed {
    /// Σ c·x of the relaxed solution.
    cost: f64,
    /// Lower bound on the relaxation's optimum: the smaller of the primal and dual objectives.
    bound: f64,
    x: Vec<f64>,
    reactions: Vec<Vec<f64>>,
}

/// What one relaxation solve established.
#[derive(Debug)]
enum Relaxation {
    /// Solved to the solver's tolerances (`exact`), or only to its reduced ones
    /// (`AlmostSolved`).
    Feasible { relaxed: Relaxed, exact: bool },
    /// Proven infeasible (`exact`), or only almost (`AlmostPrimalInfeasible`).
    Infeasible { exact: bool },
    /// Any other end: iteration limit, numerical trouble, setup error.
    Failed(String),
}

/// The continuous relaxation of the layout problem with x boxed in [lo, hi].
trait Relaxations {
    fn costs(&self) -> &[f64];
    fn solve(&self, lo: &[f64], hi: &[f64]) -> Relaxation;
}

/// The outcome of the branch and bound.
#[derive(Debug, Default)]
struct Search {
    best: Option<Relaxed>,
    explored: usize,
    /// Results without a clear status that were relied on: an incumbent from an
    /// `AlmostSolved` solve, or a fixed layout dropped because its solve was not conclusive.
    inexact: usize,
    /// Relaxations that ended `AlmostSolved` or `AlmostPrimalInfeasible` (or failed) at
    /// nodes that were then branched: they only chose the branching variable.
    unclear_relaxations: usize,
    /// Smallest cost of a fixed layout dropped without a clear status (it may be feasible).
    unresolved_cost: f64,
    /// The first solver failure, for the notes.
    first_failure: Option<String>,
    /// Bounds of the nodes left open when the node budget ran out.
    open_bounds: Vec<f64>,
}

/// A relaxation value within this of an integer counts as integral.
const INTEGRAL_TOL: f64 = 1e-6;
/// With equal costs every layout costs a whole number of supports, so an exact relaxation
/// bound of k + f supports (f > this) proves at least k + 1. The slack absorbs the solver's
/// tolerances (about 1e-8 relative for `Solved`) many times over; a larger slack only prunes
/// less.
const ROUND_UP_SLACK: f64 = 1e-3;

/// Depth-first branch and bound, exploring "support here" first.
///
/// Only exact results close a subtree: a `Solved` relaxation bound (pruning, rounded up when
/// the costs are equal), a `PrimalInfeasible` status, or a fixed layout (a leaf). A relaxation
/// that is only almost solved, almost infeasible or failed bounds nothing: its node is split
/// with the parent's bound, using its x (if any) to pick the variable. A leaf whose solve is
/// not conclusive is dropped and counted in `inexact`, as is an incumbent that is only almost
/// solved, so the search is optimal only when `inexact` is 0 and no node is left open.
fn branch_and_bound(model: &impl Relaxations, max_nodes: usize) -> Search {
    struct Node {
        lo: Vec<f64>,
        hi: Vec<f64>,
        bound: f64,
    }
    let costs = model.costs();
    let nc = costs.len();
    let unit = costs.first().copied().unwrap_or(0.0);
    let equal_costs = unit > 0.0 && costs.iter().all(|c| (*c - unit).abs() < 1e-12);
    let round_up = |bound: f64| if equal_costs { (bound / unit - ROUND_UP_SLACK).ceil() * unit } else { bound };
    let layout_cost = |x: &[f64]| costs.iter().zip(x).map(|(c, v)| c * v.round()).sum::<f64>();
    let mut search = Search { unresolved_cost: f64::INFINITY, ..Default::default() };
    let prunes = |search: &Search, bound: f64| search.best.as_ref().is_some_and(|b| bound >= b.cost - 1e-6);
    // Records the solve of a fixed layout (lo = hi = x).
    let settle = |search: &mut Search, x: &[f64], outcome: Relaxation| match outcome {
        Relaxation::Feasible { relaxed, exact } => {
            if !exact {
                search.inexact += 1;
            }
            let cost = layout_cost(&relaxed.x);
            if search.best.as_ref().is_none_or(|b| cost < b.cost - 1e-6) {
                search.best = Some(Relaxed { cost, ..relaxed });
            }
        }
        Relaxation::Infeasible { exact: true } => {}
        Relaxation::Infeasible { exact: false } => {
            search.inexact += 1;
            search.unresolved_cost = search.unresolved_cost.min(layout_cost(x));
        }
        Relaxation::Failed(msg) => {
            search.inexact += 1;
            search.unresolved_cost = search.unresolved_cost.min(layout_cost(x));
            search.first_failure.get_or_insert(msg);
        }
    };
    // Fixed layouts already solved (as a leaf or as a rounded relaxation).
    let mut settled: HashSet<Vec<bool>> = HashSet::new();
    let key = |x: &[f64]| x.iter().map(|v| v.round() == 1.0).collect::<Vec<_>>();
    // The free variable farthest from an integer in `x` (the first free one without `x`).
    let pick = |lo: &[f64], hi: &[f64], x: Option<&[f64]>| {
        (0..nc).filter(|&i| lo[i] != hi[i]).max_by(|&a, &b| {
            let frac = |i: usize| x.map_or(0.0, |x| 0.5 - (x[i] - 0.5).abs());
            frac(a).total_cmp(&frac(b)).then(b.cmp(&a))
        })
    };

    let mut stack = vec![Node { lo: vec![0.0; nc], hi: vec![1.0; nc], bound: 0.0 }];
    while let Some(node) = stack.pop() {
        if prunes(&search, node.bound) {
            continue;
        }
        if search.explored >= max_nodes {
            stack.push(node);
            break;
        }
        if node.lo == node.hi && settled.contains(&key(&node.lo)) {
            continue;
        }
        search.explored += 1;
        let outcome = model.solve(&node.lo, &node.hi);
        if node.lo == node.hi {
            settled.insert(key(&node.lo));
            settle(&mut search, &node.lo, outcome);
            continue;
        }
        let (bound, x) = match outcome {
            Relaxation::Infeasible { exact: true } => continue,
            Relaxation::Infeasible { exact: false } => {
                search.unclear_relaxations += 1;
                (node.bound, None)
            }
            Relaxation::Failed(msg) => {
                search.unclear_relaxations += 1;
                search.first_failure.get_or_insert(msg);
                (node.bound, None)
            }
            Relaxation::Feasible { relaxed, exact } => {
                let bound = if exact {
                    round_up(relaxed.bound).max(node.bound)
                } else {
                    search.unclear_relaxations += 1;
                    node.bound
                };
                if prunes(&search, bound) {
                    continue;
                }
                let integral = (0..nc).all(|i| node.lo[i] == node.hi[i] || (relaxed.x[i] - relaxed.x[i].round()).abs() <= INTEGRAL_TOL);
                if integral {
                    // Solve the rounded layout itself so that its reactions belong to it.
                    let fixed: Vec<f64> = relaxed.x.iter().map(|v| v.round()).collect();
                    if settled.insert(key(&fixed)) {
                        let outcome = model.solve(&fixed, &fixed);
                        settle(&mut search, &fixed, outcome);
                    }
                    // An exact bound that reaches the incumbent closes the subtree; otherwise
                    // (rounded layout infeasible or unclear, or an inexact bound) split it.
                    if prunes(&search, bound) {
                        continue;
                    }
                }
                (bound, Some(relaxed.x))
            }
        };
        let i = pick(&node.lo, &node.hi, x.as_deref()).expect("a node that is not a leaf has a free variable");
        let mut down = Node { lo: node.lo.clone(), hi: node.hi.clone(), bound };
        down.hi[i] = 0.0;
        let mut up = Node { lo: node.lo, hi: node.hi, bound };
        up.lo[i] = 1.0;
        stack.push(down);
        stack.push(up);
    }
    // Open nodes whose bound already reaches the incumbent cannot improve it.
    search.open_bounds = stack.iter().filter(|n| !prunes(&search, n.bound)).map(|n| n.bound).collect();
    search
}

struct Model<'a> {
    influences: &'a [SustainedInfluence],
    costs: Vec<f64>,
    limit: f64,
    max_sag: Option<f64>,
    big_r: f64,
    big_u: Vec<Vec<f64>>,
}

impl Relaxations for Model<'_> {
    fn costs(&self) -> &[f64] {
        &self.costs
    }

    fn solve(&self, lo: &[f64], hi: &[f64]) -> Relaxation {
        self.solve_clarabel(lo, hi).unwrap_or_else(Relaxation::Failed)
    }
}

impl Model<'_> {
    /// Variables: x (nc), then per condition R (nc) and per end (a, b, c).
    fn solve_clarabel(&self, lo: &[f64], hi: &[f64]) -> Result<Relaxation, String> {
        let nc = self.costs.len();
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
        let status = solver.solution.status;
        Ok(match status {
            SolverStatus::Solved | SolverStatus::AlmostSolved => {
                let x = solver.solution.x.clone();
                let reactions = offsets.iter().map(|&r0| x[r0..r0 + nc].to_vec()).collect();
                let cost: f64 = self.costs.iter().zip(&x).map(|(c, v)| c * v).sum();
                let dual = solver.solution.obj_val_dual;
                Relaxation::Feasible {
                    relaxed: Relaxed {
                        cost,
                        bound: if dual.is_finite() { cost.min(dual) } else { cost },
                        x: x[..nc].to_vec(),
                        reactions,
                    },
                    exact: status == SolverStatus::Solved,
                }
            }
            SolverStatus::PrimalInfeasible => Relaxation::Infeasible { exact: true },
            SolverStatus::AlmostPrimalInfeasible => Relaxation::Infeasible { exact: false },
            other => Relaxation::Failed(format!("the relaxation ended with status {other:?}")),
        })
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
        let attempt: Result<Vec<_>, InfluenceError> =
            conditions.iter().map(|c| sustained_influence(net, c, &stress_opts, &candidates)).collect();
        match attempt {
            Ok(v) => break v,
            Err(InfluenceError::NotAFrameNode(bad)) if opts.candidates.is_empty() => {
                candidates.retain(|&c| c != bad);
                if candidates.is_empty() {
                    return Err("optimizeSupportsExact: no candidate node is on a straight run".into());
                }
            }
            Err(e) => return Err(e.to_string()),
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

    let search = branch_and_bound(&model, opts.max_nodes);
    let explored = search.explored;
    let inexact = search.inexact;
    let failure = search.first_failure.as_deref().map(|m| format!(" (first: {m})")).unwrap_or_default();
    let Some(mut best) = search.best else {
        return Err(if !search.open_bounds.is_empty() {
            "optimizeSupportsExact: no feasible layout found within the node budget".to_string()
        } else if inexact > 0 {
            format!(
                "optimizeSupportsExact: no feasible layout found, but {inexact} layout(s) ended without a clear solver status{failure}, so infeasibility is not proven"
            )
        } else {
            "optimizeSupportsExact: no layout of the candidates meets the sustained limits (add candidates or raise the limit)".to_string()
        });
    };
    best.cost = model.costs.iter().zip(&best.x).map(|(c, v)| c * v.round()).sum();
    let optimal = search.open_bounds.is_empty() && inexact == 0;
    // Every pruned subtree had an exact bound at or above the incumbent; what is left are the
    // open nodes and the layouts whose solve was not conclusive.
    let lower_bound_usd =
        search.open_bounds.iter().copied().fold(best.cost.min(search.unresolved_cost), f64::min).max(0.0);
    if inexact > 0 {
        notes.push(format!(
            "{inexact} layout solve(s) ended without a clear status{failure} (only almost solved, almost infeasible or failed), so optimality is not proven."
        ));
    }
    if search.unclear_relaxations > 0 {
        notes.push(format!(
            "{} relaxation(s) ended without a clear status; their nodes were split instead of bounded or discarded.",
            search.unclear_relaxations
        ));
    }
    if !search.open_bounds.is_empty() {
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

    /// A scripted relaxation: `answer(lo, hi)` for every solve, with unit costs.
    struct Scripted<F: Fn(&[f64], &[f64]) -> Relaxation> {
        costs: Vec<f64>,
        answer: F,
    }

    impl<F: Fn(&[f64], &[f64]) -> Relaxation> Relaxations for Scripted<F> {
        fn costs(&self) -> &[f64] {
            &self.costs
        }
        fn solve(&self, lo: &[f64], hi: &[f64]) -> Relaxation {
            (self.answer)(lo, hi)
        }
    }

    fn feasible(x: Vec<f64>, cost: f64, exact: bool) -> Relaxation {
        Relaxation::Feasible { relaxed: Relaxed { cost, bound: cost, x, reactions: Vec::new() }, exact }
    }

    fn is_fixed(lo: &[f64], hi: &[f64]) -> bool {
        lo == hi
    }

    fn layout(search: &Search) -> Option<Vec<f64>> {
        search.best.as_ref().map(|b| b.x.iter().map(|v| v.round()).collect())
    }

    #[test]
    fn a_near_integral_node_whose_rounding_fails_is_branched_not_dropped() {
        // Only {0, 1} is feasible. The root relaxation is x = (1, 1e-7): within 1e-6 of the
        // integral (1, 0), which is infeasible, so the subtree must still be searched.
        let model = Scripted {
            costs: vec![1.0, 1.0],
            answer: |lo: &[f64], hi: &[f64]| {
                if is_fixed(lo, hi) {
                    return if lo == [1.0, 1.0] { feasible(lo.to_vec(), 2.0, true) } else { Relaxation::Infeasible { exact: true } };
                }
                if hi != [1.0, 1.0] {
                    return Relaxation::Infeasible { exact: true };
                }
                let x = vec![1.0_f64.max(lo[0]), 1e-7_f64.max(lo[1])];
                let cost = x.iter().sum();
                feasible(x, cost, true)
            },
        };
        let search = branch_and_bound(&model, 100);
        assert_eq!(layout(&search), Some(vec![1.0, 1.0]));
        assert_eq!(search.inexact, 0);
        assert!(search.open_bounds.is_empty());
    }

    #[test]
    fn a_failed_solve_of_the_rounded_layout_is_branched_and_counted() {
        // As above, but the rounded layout (1, 0) ends without a clear status: it may be
        // feasible, so optimality cannot be claimed, and (1, 1) is still found.
        let model = Scripted {
            costs: vec![1.0, 1.0],
            answer: |lo: &[f64], hi: &[f64]| {
                if is_fixed(lo, hi) {
                    return match lo {
                        [1.0, 1.0] => feasible(lo.to_vec(), 2.0, true),
                        [1.0, 0.0] => Relaxation::Failed("max iterations".into()),
                        _ => Relaxation::Infeasible { exact: true },
                    };
                }
                if hi[0] == 0.0 {
                    return Relaxation::Infeasible { exact: true };
                }
                let x = vec![1.0, 1e-7_f64.max(lo[1]).min(hi[1])];
                let cost = x.iter().sum();
                feasible(x, cost, true)
            },
        };
        let search = branch_and_bound(&model, 100);
        assert_eq!(layout(&search), Some(vec![1.0, 1.0]));
        assert!(search.inexact > 0);
        assert_eq!(search.unresolved_cost, 1.0);
    }

    #[test]
    fn an_almost_solved_incumbent_is_not_optimal() {
        let model = Scripted { costs: vec![1.0], answer: |lo: &[f64], _: &[f64]| feasible(lo.to_vec(), lo[0], false) };
        let search = branch_and_bound(&model, 100);
        assert_eq!(layout(&search), Some(vec![0.0]));
        assert!(search.inexact > 0);
    }

    #[test]
    fn almost_infeasible_is_not_a_proof_of_infeasibility() {
        // The relaxation of the whole box ends AlmostPrimalInfeasible, yet (1) is feasible.
        let model = Scripted {
            costs: vec![1.0],
            answer: |lo: &[f64], hi: &[f64]| match (lo[0], hi[0]) {
                (1.0, 1.0) => feasible(vec![1.0], 1.0, true),
                (0.0, 0.0) => Relaxation::Infeasible { exact: true },
                _ => Relaxation::Infeasible { exact: false },
            },
        };
        let search = branch_and_bound(&model, 100);
        assert_eq!(layout(&search), Some(vec![1.0]));
        assert_eq!(search.inexact, 0, "only exact results decided anything");
    }

    #[test]
    fn an_almost_solved_bound_does_not_prune_by_rounding() {
        // Layouts (0, 1) (cost 1) and (1, 1) (cost 2) are feasible. Depth first finds (1, 1)
        // first; the relaxation of the x0 = 0 subtree then ends AlmostSolved at 1.00005, which
        // rounding up would turn into 2 and prune, losing the optimum.
        let model = Scripted {
            costs: vec![1.0, 1.0],
            answer: |lo: &[f64], hi: &[f64]| {
                if is_fixed(lo, hi) {
                    return match lo {
                        [0.0, 1.0] | [1.0, 1.0] => {
                            let cost = lo.iter().sum();
                            feasible(lo.to_vec(), cost, true)
                        }
                        _ => Relaxation::Infeasible { exact: true },
                    };
                }
                match (hi[0], lo[0]) {
                    (0.0, _) => feasible(vec![0.0, 1.00005], 1.00005, false),
                    (_, 1.0) => feasible(vec![1.0, 0.5], 1.5, true),
                    _ => feasible(vec![0.5, 0.4], 0.9, true),
                }
            },
        };
        let search = branch_and_bound(&model, 100);
        assert_eq!(layout(&search), Some(vec![0.0, 1.0]));
        assert!(search.open_bounds.is_empty());
        assert_eq!(search.inexact, 0, "the AlmostSolved relaxation only chose the branch");
    }
}

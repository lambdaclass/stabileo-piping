//! Support layout optimization by local search on the exact coupled evaluation.
//!
//! Choosing which nodes get which support is a discrete problem whose constraints (B31.3
//! stress, API 610 nozzle loads, spans, contact) come from nonlinear analyses. This module
//! does not linearize them into a mixed-integer program: every candidate layout is judged by
//! [`evaluate_coupled`], the same evaluation used everywhere else, and the search moves one
//! support at a time.
//!
//! 1. **Repair** (only while the design has failures): add or upgrade one support at the
//!    move that most reduces (failure count, excess over the limits). Free → rest, free →
//!    guide, rest → guide.
//! 2. **Prune**: among moves that remove a support or replace it with a cheaper kind, take
//!    the one that saves the most money without adding a failure, a new failing check, a
//!    review warning, or excess over the limits. Repeat until nothing saves money.
//!
//! 3. **Second start** runs both phases again after freeing editable rests and
//!    covering spans greedily on eligible nodes. Keep the better result.
//!
//! The result is a local optimum: no single removal or downgrade saves money without
//! breaking something. It is not a proof of global optimality.

use std::collections::{BTreeMap, BTreeSet};

use piping_ir::{EdgeKind, NodeId, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

use crate::spans::span_excess;
use crate::coupled::{
    evaluate_coupled, support_cost_usd, CoupledConstraints, CoupledEvaluation, IssueSeverity,
};

/// Friction of supports added by the search (steel on steel).
pub const ADDED_SUPPORT_FRICTION: f64 = 0.3;
/// Radial gap of guides added by the search, m.
pub const ADDED_GUIDE_CLEARANCE_M: f64 = 0.003;
/// Smallest relative reduction of the excess that justifies adding a support.
const MIN_REPAIR_GAIN: f64 = 0.02;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SupportOptimizationOptions {
    /// Most supports the repair phase may add or upgrade.
    pub max_added: usize,
    /// Most coupled evaluations in total.
    pub max_evaluations: usize,
    /// Anchors usually stand for equipment connections; leave them alone unless allowed.
    pub allow_anchor_changes: bool,
    /// Preserve these support assignments, including free nodes. Every pipe with a positive bend radius also locks its destination.
    pub protected_nodes: Vec<NodeId>,
}

impl Default for SupportOptimizationOptions {
    fn default() -> Self {
        Self {
            max_added: 6,
            max_evaluations: 400,
            allow_anchor_changes: false,
            protected_nodes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportChange {
    pub node_id: NodeId,
    pub from: SupportKind,
    pub to: SupportKind,
    /// `repair`, `prune` or `relayout` (moved by the span-minimal second start).
    pub phase: String,
    /// Cost change of this move, USD (negative saves money).
    pub cost_delta_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportOptimization {
    pub network: PipingNetwork,
    pub evaluation: CoupledEvaluation,
    pub changes: Vec<SupportChange>,
    pub initial_feasible: bool,
    pub initial_failures: usize,
    pub initial_cost_usd: f64,
    pub final_cost_usd: f64,
    pub initial_support_cost_usd: f64,
    pub final_support_cost_usd: f64,
    pub evaluations: usize,
    pub budget_exhausted: bool,
    pub method: String,
}

/// What the search compares.
#[derive(Debug, Clone)]
struct Score {
    failures: usize,
    fail_sources: BTreeSet<String>,
    warnings: usize,
    /// Sum of relative excess over the stress limit, the pump allowables and the spans.
    excess: f64,
    cost: f64,
}

fn score(net: &PipingNetwork, ev: &CoupledEvaluation, constraints: &CoupledConstraints) -> Score {
    let fails = ev.issues.iter().filter(|i| i.severity == IssueSeverity::Fail);
    let stress_excess = (ev.stress.max_ratio / constraints.max_stress_ratio - 1.0).max(0.0);
    let pump_excess: f64 = ev
        .stress
        .pump_checks
        .iter()
        .map(|p| p.ratio.map_or(10.0, |r| (r - 1.0).max(0.0)))
        .sum();
    Score {
        failures: fails.clone().count(),
        fail_sources: fails.map(|i| i.source.clone()).collect(),
        warnings: ev.issues.iter().filter(|i| i.severity == IssueSeverity::Warn).count(),
        excess: stress_excess + pump_excess + span_excess(net),
        cost: ev.estimated_cost_usd,
    }
}

fn support_total(net: &PipingNetwork) -> f64 {
    net.nodes.iter().map(|n| support_cost_usd(&n.support)).sum()
}

fn rest() -> SupportKind {
    SupportKind::Rest {
        friction: ADDED_SUPPORT_FRICTION,
    }
}

fn guide() -> SupportKind {
    SupportKind::Guide {
        clearance_m: ADDED_GUIDE_CLEARANCE_M,
        friction: ADDED_SUPPORT_FRICTION,
    }
}

/// Upgrades the repair phase may try at a node.
fn repair_moves(kind: &SupportKind) -> Vec<SupportKind> {
    match kind {
        SupportKind::Free => vec![rest(), guide()],
        SupportKind::Rest { friction } => vec![SupportKind::Guide {
            clearance_m: ADDED_GUIDE_CLEARANCE_M,
            friction: *friction,
        }],
        _ => Vec::new(),
    }
}

/// Cheaper replacements the prune phase may try at a node.
fn prune_moves(kind: &SupportKind) -> Vec<SupportKind> {
    let friction = match kind {
        SupportKind::Rest { friction }
        | SupportKind::Guide { friction, .. }
        | SupportKind::LineStop { friction, .. } => *friction,
        _ => ADDED_SUPPORT_FRICTION,
    };
    let mut moves = vec![SupportKind::Free];
    match kind {
        SupportKind::Free => return Vec::new(),
        SupportKind::Rest { .. } => {}
        SupportKind::Anchor => moves.extend([guide(), SupportKind::Rest { friction }]),
        // Springs, flexible supports, guides and line stops: every cheaper standard kind.
        _ => moves.extend([SupportKind::Rest { friction }, guide()]),
    }
    moves.retain(|m| support_cost_usd(m) < support_cost_usd(kind));
    moves
}

/// Both optimizers only change support assignments on the original node list.
/// A radius belongs to the incoming pipe's destination. Changing its support can
/// silently change the stress model between a trimmed bend and a sharp corner.
#[derive(Default)]
pub(crate) struct SupportLocks(BTreeMap<NodeId, (usize, SupportKind)>);

impl SupportLocks {
    pub(crate) fn new(net: &PipingNetwork, protected: &[NodeId]) -> Self {
        let mut ids: BTreeSet<_> = protected.iter().copied().collect();
        // Keep explicit directions and axial gaps on their original supports.
        ids.extend(net.stress_data.guide_stops.keys());
        ids.extend(net.stress_data.fixed_dofs.keys());
        ids.extend(net.stress_data.one_way_dofs.keys());
        for edge in &net.edges {
            if matches!(edge.kind, EdgeKind::Pipe { bend_radius_m: Some(r), .. } if r > 0.) {
                ids.insert(edge.to);
            }
        }
        Self(
            net.nodes.iter().enumerate()
                .filter(|(_, n)| ids.contains(&n.id))
                .map(|(i, n)| (n.id, (i, n.support.clone())))
                .collect(),
        )
    }

    pub(crate) fn contains(&self, id: NodeId) -> bool {
        self.0.contains_key(&id)
    }

    pub(crate) fn check(&self, net: &PipingNetwork) -> Result<(), String> {
        for (&id, (i, original)) in &self.0 {
            if !net.nodes.get(*i).is_some_and(|n| n.id == id && n.support == *original) {
                return Err(format!("Support optimization changed protected node N{id}"));
            }
        }
        Ok(())
    }
}

struct Search<'a> {
    locks: SupportLocks,
    constraints: &'a CoupledConstraints,
    evaluations: usize,
    max_evaluations: usize,
}

impl Search<'_> {
    fn evaluate(&mut self, net: &PipingNetwork) -> Option<CoupledEvaluation> {
        if self.exhausted() || self.locks.check(net).is_err() {
            return None;
        }
        self.evaluations += 1;
        // A layout the solvers reject (e.g. a mechanism) is simply not a candidate.
        evaluate_coupled(net, self.constraints).ok()
    }

    fn exhausted(&self) -> bool {
        self.evaluations >= self.max_evaluations
    }
}

fn with_support(net: &PipingNetwork, node: NodeId, kind: SupportKind) -> PipingNetwork {
    let mut trial = net.clone();
    if let Some(n) = trial.nodes.iter_mut().find(|n| n.id == node) {
        n.support = kind;
    }
    trial
}

/// Outcome of one repair + prune pass.
struct Pass {
    network: PipingNetwork,
    evaluation: CoupledEvaluation,
    changes: Vec<SupportChange>,
}

/// Repair, then prune, starting from `network` (already evaluated as `evaluation`).
fn repair_and_prune(
    search: &mut Search<'_>,
    mut network: PipingNetwork,
    mut evaluation: CoupledEvaluation,
    opts: &SupportOptimizationOptions,
) -> Pass {
    let constraints = search.constraints;
    let mut changes = Vec::new();
    let editable = |net: &PipingNetwork, locks: &SupportLocks| -> Vec<(NodeId, SupportKind)> {
        net.nodes
            .iter()
            .filter(|n| !locks.contains(n.id))
            .filter(|n| opts.allow_anchor_changes || !matches!(n.support, SupportKind::Anchor))
            .map(|n| (n.id, n.support.clone()))
            .collect()
    };

    // 1. Repair.
    let mut added = 0usize;
    while !evaluation.feasible && added < opts.max_added && !search.exhausted() {
        let current = score(&network, &evaluation, constraints);
        let mut best: Option<(NodeId, SupportKind, SupportKind, Score, PipingNetwork, CoupledEvaluation)> =
            None;
        for (node, kind) in editable(&network, &search.locks) {
            for to in repair_moves(&kind) {
                let trial = with_support(&network, node, to.clone());
                let Some(ev) = search.evaluate(&trial) else { break };
                let s = score(&trial, &ev, constraints);
                let key = (s.failures, s.excess, s.cost);
                if best
                    .as_ref()
                    .is_none_or(|b| key.partial_cmp(&(b.3.failures, b.3.excess, b.3.cost)) == Some(std::cmp::Ordering::Less))
                {
                    best = Some((node, kind.clone(), to, s, trial, ev));
                }
            }
        }
        match best {
            Some((node, from, to, s, trial, ev))
                if s.failures < current.failures
                    || (s.failures == current.failures
                        && s.excess < current.excess * (1.0 - MIN_REPAIR_GAIN)) =>
            {
                changes.push(SupportChange {
                    node_id: node,
                    cost_delta_usd: support_cost_usd(&to) - support_cost_usd(&from),
                    from,
                    to,
                    phase: "repair".into(),
                });
                network = trial;
                evaluation = ev;
                added += 1;
            }
            _ => break,
        }
    }

    // 2. Prune.
    while !search.exhausted() {
        let current = score(&network, &evaluation, constraints);
        let mut best: Option<(NodeId, SupportKind, SupportKind, f64, f64, PipingNetwork, CoupledEvaluation)> =
            None;
        for (node, kind) in editable(&network, &search.locks) {
            for to in prune_moves(&kind) {
                let saving = support_cost_usd(&kind) - support_cost_usd(&to);
                if best.as_ref().is_some_and(|b| saving < b.3) {
                    continue; // cannot beat the best saving found so far
                }
                let trial = with_support(&network, node, to.clone());
                let Some(ev) = search.evaluate(&trial) else { break };
                let s = score(&trial, &ev, constraints);
                let keeps_quality = s.failures <= current.failures
                    && s.fail_sources.is_subset(&current.fail_sources)
                    && s.warnings <= current.warnings
                    && s.excess <= current.excess + 1e-9;
                if !keeps_quality {
                    continue;
                }
                let ratio = ev.stress.max_ratio;
                let better = best.as_ref().is_none_or(|b| saving > b.3 || (saving == b.3 && ratio < b.4));
                if better {
                    best = Some((node, kind.clone(), to, saving, ratio, trial, ev));
                }
            }
        }
        match best {
            Some((node, from, to, saving, _, trial, ev)) if saving > 0.0 => {
                changes.push(SupportChange {
                    node_id: node,
                    from,
                    to,
                    phase: "prune".into(),
                    cost_delta_usd: -saving,
                });
                network = trial;
                evaluation = ev;
            }
            _ => break,
        }
    }
    Pass { network, evaluation, changes }
}

/// Second start: free editable rests, then cover each run greedily using eligible nodes.
/// The coupled evaluation reports spans that still cannot be covered.
/// Returns `None` when this changes nothing.
fn span_minimal_layout(net: &PipingNetwork, locks: &SupportLocks) -> Option<PipingNetwork> {
    let mut trial = net.clone();
    for n in &mut trial.nodes {
        if !locks.contains(n.id) && matches!(n.support, SupportKind::Rest { .. }) {
            n.support = SupportKind::Free;
        }
    }
    crate::spans::support_long_runs(&mut trial, locks);
    let same = trial.nodes.iter().zip(&net.nodes).all(|(a, b)| a.support == b.support);
    (!same).then_some(trial)
}

/// Node-by-node support differences from `before` to `after`, labelled `phase`.
fn diff_changes(before: &PipingNetwork, after: &PipingNetwork, phase: &str) -> Vec<SupportChange> {
    before
        .nodes
        .iter()
        .zip(&after.nodes)
        .filter(|(a, b)| a.support != b.support)
        .map(|(a, b)| SupportChange {
            node_id: a.id,
            from: a.support.clone(),
            to: b.support.clone(),
            phase: phase.into(),
            cost_delta_usd: support_cost_usd(&b.support) - support_cost_usd(&a.support),
        })
        .collect()
}

/// (failures, support cost): what decides between the two starts.
fn rank(net: &PipingNetwork, ev: &CoupledEvaluation, constraints: &CoupledConstraints) -> (bool, usize, f64, f64) {
    let s = score(net, ev, constraints);
    (!ev.feasible, s.failures, s.excess, support_total(net))
}

/// Optimizes the support layout of `net`: repairs failures by adding supports, then removes
/// or downgrades supports while the design stays as good. A second start from the
/// span-minimal rest layout lets supports move, which single removals cannot do. See the
/// module docs.
pub fn optimize_supports(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
    opts: &SupportOptimizationOptions,
) -> Result<SupportOptimization, String> {
    // Trials move and replace supports, which would leave an entered stiffness on another kind.
    net.reject_line_stop_stiffness("optimizeSupports")?;
    let mut search = Search {
        locks: SupportLocks::new(net, &opts.protected_nodes),
        constraints,
        evaluations: 0,
        max_evaluations: opts.max_evaluations.max(1),
    };
    let network = net.clone();
    let evaluation = search
        .evaluate(&network)
        .ok_or("The initial layout could not be evaluated")?;
    let initial = score(&network, &evaluation, constraints);
    let initial_feasible = evaluation.feasible;
    let initial_support_cost = support_total(&network);

    let mut best = repair_and_prune(&mut search, network, evaluation, opts);
    let mut restarted = false;
    if let Some(start) = span_minimal_layout(net, &search.locks) {
        if let Some(ev) = search.evaluate(&start) {
            let pass = repair_and_prune(&mut search, start, ev, opts);
            let better = rank(&pass.network, &pass.evaluation, constraints)
                .partial_cmp(&rank(&best.network, &best.evaluation, constraints))
                == Some(std::cmp::Ordering::Less);
            if better {
                // Net change per node from the given layout; a node the pass itself touched
                // keeps that pass's phase, the rest were moved by the relayout.
                let changes = diff_changes(net, &pass.network, "relayout")
                    .into_iter()
                    .map(|mut c| {
                        if let Some(p) = pass.changes.iter().rev().find(|p| p.node_id == c.node_id) {
                            c.phase = p.phase.clone();
                        }
                        c
                    })
                    .collect();
                best = Pass { changes, ..pass };
                restarted = true;
            }
        }
    }

    search.locks.check(&best.network)?;
    let span_hint = if best.evaluation.long_span_edges.is_empty() {
        ""
    } else if opts.protected_nodes.is_empty() {
        " For remaining long spans, try placeSupports on a copy to add support locations on straights beside bends, then recheck the layout."
    } else {
        " For remaining long spans, add eligible nodes on straight pipe and rerun with the same protectedNodes. Standalone placeSupports does not honor these locks."
    };
    Ok(SupportOptimization {
        initial_feasible,
        initial_failures: initial.failures,
        initial_cost_usd: initial.cost,
        final_cost_usd: best.evaluation.estimated_cost_usd,
        initial_support_cost_usd: initial_support_cost,
        final_support_cost_usd: support_total(&best.network),
        evaluations: search.evaluations,
        budget_exhausted: search.exhausted(),
        method: format!(
            "Local search on the exact coupled evaluation from two starts: the given layout, and the span-minimal rest layout (editable rests freed, then rests on eligible nodes within reach of each span limit). Each start runs greedy repair (add/upgrade one support while failures remain) and best-improvement pruning (remove or downgrade the support that saves the most without adding a failure, a review warning or excess). Protected nodes and destinations of pipes with a positive bend radius keep their original supports. The better result is kept ({}). Result is a local optimum, not a proven global one.{span_hint}",
            if restarted { "span-minimal start won" } else { "given layout kept" }
        ),
        network: best.network,
        evaluation: best.evaluation,
        changes: best.changes,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use piping_ir::{
        EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
        PipingNode,
    };

    use super::*;

    fn node(id: NodeId, x: f64, support: SupportKind, hydraulic: HydraulicNodeKind) -> PipingNode {
        PipingNode {
            id,
            name: Some(format!("N{id}")),
            position: [x, 0.0, 3.0],
            hydraulic,
            support,
            imposed_displacement_m: None,
            external_load_kn: None,
        }
    }

    fn pipe(id: usize, from: NodeId, to: NodeId) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: None,
            from,
            to,
            kind: EdgeKind::Pipe {
                dn: 100,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "a106".into(),
        }
    }

    #[test]
    fn support_searches_refuse_an_entered_line_stop_stiffness() {
        let free = || SupportKind::Free;
        let stop = SupportKind::LineStop { clearance_m: 0.0, friction: 0.0 };
        let mut net = line([SupportKind::Anchor, free(), stop, free(), free(), SupportKind::Anchor]);
        let id = net.nodes[3].id;
        net.stress_data.line_stop_stiffness_kn_m.insert(id, 5e4);
        let constraints = CoupledConstraints::default();
        for error in [
            optimize_supports(&net, &constraints, &Default::default()).unwrap_err(),
            crate::support_milp::optimize_supports_exact(&net, &constraints, &Default::default()).unwrap_err(),
        ] {
            assert!(error.contains("cannot apply the entered line-stop stiffness"), "{error}");
        }
    }

    /// Straight cold DN100 water line, 12 m, anchored at the reservoir, with a node every
    /// 2 m. `supports` gives the support of nodes 2..=7.
    fn line(supports: [SupportKind; 6]) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        let mut nodes = vec![node(1, 0.0, SupportKind::Anchor, HydraulicNodeKind::Reservoir { total_head_m: 40.0 })];
        for (i, s) in supports.into_iter().enumerate() {
            let id = i + 2;
            let demand = if id == 7 { 0.01 } else { 0.0 };
            nodes.push(node(id, 2.0 * (id - 1) as f64, s, HydraulicNodeKind::Junction { demand_m3_s: demand }));
        }
        PipingNetwork {
            version: 1,
            name: "support-opt".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Cold".into(),
                temperature_c: 30.0,
                pressure_pa: 300_000.0,
                cycles: 7_000,
            }],
            nodes,
            edges: (1..=6).map(|i| pipe(i, i, i + 1)).collect(),
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    #[test]
    fn prunes_redundant_supports_on_an_over_supported_line() {
        // A rest every 2 m on DN100 water (B31.1 span 4.3 m) is twice what is needed.
        let r = || SupportKind::Rest { friction: 0.3 };
        let net = line([r(), r(), r(), r(), r(), r()]);
        let constraints = CoupledConstraints::default();
        let out = optimize_supports(&net, &constraints, &SupportOptimizationOptions::default()).unwrap();
        assert!(out.initial_feasible);
        assert!(out.evaluation.feasible, "{:?}", out.evaluation.violations);
        assert!(out.final_support_cost_usd < out.initial_support_cost_usd);
        assert!(out.changes.iter().all(|c| c.cost_delta_usd < 0.0));
        // The global optimum for spans of 4.3 m from the anchor at x = 0 with a free end at
        // 12 m is two rests, at 4 and 8 m (runs 4, 4 and a 4 m overhang). Which start reaches it
        // depends on the pruning order, which follows the stress margins (pruning the given
        // layout stopped at three rests, 2, 6 and 10 m, until S_L took the pressure thrust with
        // its sign, ASME B31.3 §320.2); the better of the two starts is kept either way.
        let rests: Vec<f64> = out
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Rest { .. }))
            .map(|n| n.position[0])
            .collect();
        assert_eq!(rests, vec![4.0, 8.0]);
        assert_eq!(out.final_support_cost_usd, 450.0 + 2.0 * 120.0);
        assert!(
            out.method.contains("span-minimal start won") || out.method.contains("given layout kept"),
            "{}",
            out.method
        );
        assert!(out.evaluation.long_span_edges.is_empty());
        // The pruned layout still has supports: no span may exceed the B31.1 limit.
        let supported = out.network.nodes.iter().filter(|n| !matches!(n.support, SupportKind::Free)).count();
        assert!(supported >= 3, "{supported} supports left");
        assert!(!out.budget_exhausted);
    }

    #[test]
    fn repairs_an_unsupported_line_and_never_touches_anchors() {
        let f = || SupportKind::Free;
        let net = line([f(), f(), f(), f(), f(), f()]);
        let constraints = CoupledConstraints::default();
        let initial = evaluate_coupled(&net, &constraints).unwrap();
        assert!(!initial.feasible, "a 12 m cantilever must fail");
        let out = optimize_supports(&net, &constraints, &SupportOptimizationOptions::default()).unwrap();
        assert!(out.evaluation.feasible, "{:?}", out.evaluation.violations);
        assert!(out.changes.iter().any(|c| matches!(c.to, SupportKind::Rest { .. })));
        assert!(out.changes.iter().all(|c| c.cost_delta_usd > 0.0));
        assert!(out.network.nodes[0].support == SupportKind::Anchor);
        assert!(out.changes.iter().all(|c| c.node_id != 1));
    }

    #[test]
    fn spans_are_measured_between_supports_not_per_edge() {
        // Six 2 m edges with free nodes between the anchor and one rest at the end: every
        // edge is short, but the unsupported run is 12 m (> 4.3 m for DN100 water).
        let f = || SupportKind::Free;
        let net = line([f(), f(), f(), f(), f(), SupportKind::Rest { friction: 0.3 }]);
        assert_eq!(crate::spans::long_span_edges(&net), vec![1, 2, 3, 4, 5, 6]);
        assert!((span_excess(&net) - (12.0 / 4.3 - 1.0)).abs() < 1e-9);
        let (fixed, added) = crate::spans::place_supports_for_spans(&net);
        assert!(added >= 2, "{added}");
        assert!(crate::spans::long_span_edges(&fixed).is_empty());
        assert_eq!(fixed.edges.len(), net.edges.len(), "no edge needed splitting");
    }

    #[test]
    fn flexible_and_spring_supports_may_be_downgraded_to_a_guide() {
        for kind in [
            SupportKind::Flexible { k_trans_kn_m: [10.0, 10.0, 10.0], k_rot_knm_rad: [0.0; 3] },
            SupportKind::Spring { rate_kn_m: 50.0, cold_load_kn: None },
        ] {
            let moves = prune_moves(&kind);
            assert!(moves.iter().any(|m| matches!(m, SupportKind::Guide { .. })), "{kind:?}: {moves:?}");
            assert!(moves.iter().all(|m| support_cost_usd(m) < support_cost_usd(&kind)));
        }
    }

    #[test]
    fn relayout_skips_locked_free_nodes_and_keeps_rest_and_guide_parameters() {
        let mut net = line(std::array::from_fn(|_| SupportKind::Free));
        net.nodes[2].id = 35;
        net.edges[1].to = 35;
        net.edges[2].from = 35;
        net.nodes[4].support = SupportKind::Rest { friction: 0.41 };
        net.nodes[6].support = SupportKind::Guide { friction: 0.47, clearance_m: 0.008 };
        let opts = SupportOptimizationOptions {
            protected_nodes: vec![35, 5, 7],
            ..Default::default()
        };
        let locks = SupportLocks::new(&net, &opts.protected_nodes);
        let trial = span_minimal_layout(&net, &locks).unwrap();
        locks.check(&trial).unwrap();
        assert!(crate::spans::long_span_edges(&trial).is_empty());
        let out = optimize_supports(&net, &CoupledConstraints::default(), &opts).unwrap();
        for id in opts.protected_nodes {
            assert_eq!(out.network.node(id).unwrap().support, net.node(id).unwrap().support);
            assert!(out.changes.iter().all(|c| c.node_id != id));
        }
    }

    #[test]
    fn protected_nodes_and_budget_are_respected() {
        let r = || SupportKind::Rest { friction: 0.3 };
        let net = line([r(), r(), r(), r(), r(), r()]);
        let constraints = CoupledConstraints::default();
        let opts = SupportOptimizationOptions {
            protected_nodes: vec![2, 3, 4, 5, 6, 7],
            ..Default::default()
        };
        let out = optimize_supports(&net, &constraints, &opts).unwrap();
        assert!(out.changes.is_empty());
        let tight = SupportOptimizationOptions {
            max_evaluations: 3,
            ..Default::default()
        };
        let out = optimize_supports(&net, &constraints, &tight).unwrap();
        assert!(out.evaluations <= 3);
        assert!(out.budget_exhausted);
    }
}

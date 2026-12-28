//! Support placement against API 610 pump nozzle loads.
//!
//! A routed line that hangs on its pumps loads their nozzles with the weight of the
//! valves and risers and with the thermal growth of the header. Practice is to support
//! the piping next to the pump so the nozzle carries little of either. This module does
//! that by search, judged by the same coupled evaluation everything else uses: it adds
//! rest supports one at a time, each time at the free node that most reduces the worst
//! pump's API 610 ratio, and stops once every pump passes (within Table 5 if it can),
//! nothing improves, or the
//! budget of supports is spent. A support that would add any other failure is skipped.

use piping_ir::{NodeId, PipingNetwork, SupportKind};

use crate::coupled::{evaluate_coupled, CoupledConstraints, CoupledEvaluation, IssueSeverity};
use crate::support_opt::SupportLocks;

/// Friction of the rest supports placed here (steel on steel).
pub const RELIEF_REST_FRICTION: f64 = 0.3;

/// Outcome of [`relieve_pump_nozzle_loads`].
#[derive(Debug, Clone)]
pub struct NozzleRelief {
    pub network: PipingNetwork,
    pub evaluation: CoupledEvaluation,
    /// Nodes that received a rest support, in the order they were added.
    pub added_rests: Vec<NodeId>,
}

/// How bad an evaluation is for this search, compared lexicographically: first the failures
/// that are not API 610 (never traded for nozzle relief), then how far the worst pump is
/// over its governing allowable (an unevaluable check is infinitely bad), then the worst
/// Table 5 ratio, so that among passing designs the one needing no Annex F approval wins.
fn score(ev: &CoupledEvaluation) -> (usize, f64, f64) {
    let other_failures = ev
        .issues
        .iter()
        .filter(|i| i.severity == IssueSeverity::Fail && i.source != "api610")
        .count();
    let pumps = &ev.stress.pump_checks;
    let worst = |f: fn(&piping_stress::api610::Api610PumpCheckResult) -> Option<f64>| {
        pumps.iter().map(|p| f(p).unwrap_or(f64::INFINITY)).fold(0.0_f64, f64::max)
    };
    (other_failures, worst(|p| p.ratio).max(1.0), worst(|p| p.table5))
}

/// Smallest relative reduction of a ratio that is worth one more support.
const MIN_GAIN: f64 = 0.02;

/// Whether `a` beats `b` by enough to pay for a support: fewer other failures, or a worst
/// governing ratio at least `MIN_GAIN` lower, or one that clears a failing pump (the score
/// floors passing ratios at 1, so a pump just over its allowable would otherwise never look
/// worth a support), or (equal there) a Table 5 ratio that much lower.
fn better(a: (usize, f64, f64), b: (usize, f64, f64)) -> bool {
    let lower = |x: f64, y: f64| x < y * (1.0 - MIN_GAIN);
    let same = |x: f64, y: f64| (x - y).abs() <= 1e-9 * y.abs().max(1.0);
    let clears = a.1 <= 1.0 && b.1 > 1.0;
    a.0 < b.0 || (a.0 == b.0 && (lower(a.1, b.1) || clears || (same(a.1, b.1) && lower(a.2, b.2))))
}

/// Whether `a` is a better candidate than `b` within one round (no minimum gain).
fn preferred(a: (usize, f64, f64), b: (usize, f64, f64)) -> bool {
    (a.0, a.1, a.2).partial_cmp(&(b.0, b.1, b.2)) == Some(std::cmp::Ordering::Less)
}

fn pumps_pass(ev: &CoupledEvaluation) -> bool {
    ev.stress.pump_checks.iter().all(|p| p.passed == Some(true))
}

/// Done when every pump passes within Table 5 (no Annex F purchaser approval needed).
fn pumps_settled(ev: &CoupledEvaluation) -> bool {
    ev.stress
        .pump_checks
        .iter()
        .all(|p| p.passed == Some(true) && !p.requires_purchaser_approval)
}

/// Adds up to `max_rests` rest supports to bring API 610 pump checks within allowables,
/// preferring Table 5 over Annex F. Returns the network unchanged (and its evaluation)
/// when every pump already passes Table 5 or no support helps.
pub fn relieve_pump_nozzle_loads(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
    max_rests: usize,
) -> Result<NozzleRelief, String> {
    let mut network = net.clone();
    let mut evaluation = evaluate_coupled(&network, constraints)?;
    // Do not optimize nozzle loads on a different stiffness model. Return
    // the original checks, including any overloads, for engineering review.
    if !evaluation.stress.ignored_bend_nodes.is_empty() {
        return Ok(NozzleRelief { network, evaluation, added_rests: Vec::new() });
    }
    // A rest at a declared bend would replace the arc by a straight corner.
    // Equal failure counts cannot distinguish that change from a resolved span.
    let locks = SupportLocks::new(net, &[]);
    let mut added_rests = Vec::new();
    // The first state in which every pump passed (possibly only under Annex F): if Table 5
    // is never reached, the extra supports bought nothing and this is what is returned.
    let mut first_pass: Option<(PipingNetwork, CoupledEvaluation, usize)> = None;

    while !pumps_settled(&evaluation) && added_rests.len() < max_rests {
        let current = score(&evaluation);
        let mut best: Option<(NodeId, (usize, f64, f64), PipingNetwork, CoupledEvaluation)> = None;
        for node in network.nodes.iter()
            .filter(|n| matches!(n.support, SupportKind::Free) && !locks.contains(n.id))
        {
            let mut trial = network.clone();
            if let Some(n) = trial.nodes.iter_mut().find(|n| n.id == node.id) {
                n.support = SupportKind::Rest {
                    friction: RELIEF_REST_FRICTION,
                };
            }
            // A candidate the solvers reject (e.g. a mechanism) is simply not a candidate.
            let Ok(ev) = evaluate_coupled(&trial, constraints) else {
                continue;
            };
            if !ev.stress.ignored_bend_nodes.is_empty() {
                continue;
            }
            let s = score(&ev);
            if s.0 > current.0 {
                continue;
            }
            if best.as_ref().is_none_or(|(_, b, _, _)| preferred(s, *b)) {
                best = Some((node.id, s, trial, ev));
            }
        }
        match best {
            Some((id, s, trial, ev)) if better(s, current) => {
                added_rests.push(id);
                network = trial;
                evaluation = ev;
                if first_pass.is_none() && pumps_pass(&evaluation) {
                    first_pass = Some((network.clone(), evaluation.clone(), added_rests.len()));
                }
            }
            _ => break,
        }
    }
    if !pumps_settled(&evaluation) {
        if let Some((net_pass, ev_pass, count)) = first_pass {
            network = net_pass;
            evaluation = ev_pass;
            added_rests.truncate(count);
        }
    }

    Ok(NozzleRelief {
        network,
        evaluation,
        added_rests,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clearing_a_barely_failing_pump_is_worth_a_support() {
        // Ratio 1.000184 → 0.359 (floored to 1.0 in the score): less than the 2 % gain on the
        // floored value, but it turns a failing pump into a passing one.
        assert!(better((0, 1.0, 0.359), (0, 1.000184, 1.000184)));
        // No gain at all between two passing layouts with the same Table 5 ratio.
        assert!(!better((0, 1.0, 0.5), (0, 1.0, 0.5)));
        // A small improvement of a still failing pump is not worth a support.
        assert!(!better((0, 1.5, 1.5), (0, 1.51, 1.51)));
    }
}

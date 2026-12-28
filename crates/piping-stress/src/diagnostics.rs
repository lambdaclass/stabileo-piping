//! Engineering signature & completeness audit for ASME B31.3 piping checks.
//!
//! Ported from Stabileo v1 `issues.ts` and extended with automated auditing of
//! `StressResult` (convergence, pressure design thickness, linear certification,
//! and contact stability diagnostics). A piping check with any open issue is
//! reported as `Incomplete` rather than `Pass`, so an unreviewed gap can never
//! be signed off as passing.

use std::collections::{BTreeMap, BTreeSet};

use piping_ir::{NodeId, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

/// Category of completeness, modeling, or solver issue blocking sign-off.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum PipingIssueKind {
    MissingInput,
    NoPipe,
    NoVerdict,
    Unsolved,
    SupportSkipped,
    SupportFrozen,
    FittingSkipped,
    JunctionOutOfRange,
    JunctionUndeclared,
    FlangeUndeclared,
    Contradiction,
    TemperatureDrift,
    Outdated,
    OccasionalLeftOut,
    EmptyWeightCase,
    DefaultAlpha,
    NozzleAxis,
    LineEdited,
    LowModalMass,
    PressureThicknessFailed,
    TemperatureOutOfRange,
    StressRatioUnverified,
    UncertifiedLinear,
    /// A pump fails its API 610 nozzle load check (Table 5, or Annex F when evaluated).
    Api610Failed,
    /// A pump's API 610 nozzle load check could not be evaluated.
    Api610Unevaluated,
    /// The structural solver reported a warning or error that means its numbers may not
    /// hold for this model (see [`crate::SolverDiagnostic::needs_review`]).
    SolverReview,
}

/// A single open engineering issue with its affected identifiers and message.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PipingIssue {
    pub kind: PipingIssueKind,
    pub items: Vec<String>,
    pub message: String,
}

/// Overall sign-off verdict for a piping stress check.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum PipingVerdict {
    Pass,
    Fail,
    Incomplete,
}

/// Canonical contact state word parsed from a held-state contradiction diagnostic.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum HeldWord {
    Closed,
    Open,
    Stuck,
    Sliding,
}

/// Structured representation of a contact-solver held-state contradiction diagnostic.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedContradiction {
    pub case_id: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap_id: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_id: Option<usize>,
    pub held: HeldWord,
    pub says: HeldWord,
}

/// Collected diagnostic inputs used by [`piping_issues`] to assemble all open
/// engineering issues in canonical review order (inputs -> model -> solve).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct IssueSources {
    pub missing_inputs: Vec<String>,
    pub members_without_pipe: Vec<usize>,
    pub nodes_without_verdict: Vec<usize>,
    pub unsolved_cases: Vec<String>,
    pub skipped_supports: Vec<usize>,
    pub skipped_fittings: Vec<usize>,
    pub junctions_out_of_range: Vec<usize>,
    pub junctions_undeclared: Vec<usize>,
    pub flanges_undeclared: Vec<String>,
    pub contradictions: Vec<String>,
    pub frozen_supports: Vec<String>,
    pub temperature_drift: Vec<String>,
    pub outdated: bool,
    pub occasional_left_out: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub empty_weight_case: Option<String>,
    pub default_alpha_materials: Vec<String>,
    pub nozzles_without_axis: Vec<String>,
    pub line_edited: bool,
    pub low_modal_mass_axes: Vec<String>,
    pub pressure_thickness_failed: Vec<usize>,
    pub temperature_out_of_range: Vec<usize>,
    pub uncertified_linear: bool,
    #[serde(default)]
    pub api610_failed: Vec<String>,
    #[serde(default)]
    pub api610_unevaluated: Vec<String>,
    #[serde(default)]
    pub solver_review: Vec<String>,
}

/// Consolidated engineering sign-off audit report for a solved piping analysis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineeringAuditReport {
    pub verdict: PipingVerdict,
    pub signable: bool,
    pub issues: Vec<PipingIssue>,
    pub summary: String,
}

/// Assembles all open [`PipingIssue`] entries from [`IssueSources`] in review order:
/// inputs first, then model completeness, then solver diagnostics and verdicts.
pub fn piping_issues(src: &IssueSources) -> Vec<PipingIssue> {
    let mut out = Vec::new();

    let push_strings =
        |out: &mut Vec<PipingIssue>, kind: PipingIssueKind, items: &[String], label: &str| {
            if !items.is_empty() {
                out.push(PipingIssue {
                    kind,
                    items: items.to_vec(),
                    message: format!("{label}: {}", items.join(", ")),
                });
            }
        };

    let push_ids =
        |out: &mut Vec<PipingIssue>, kind: PipingIssueKind, ids: &[usize], label: &str| {
            if !ids.is_empty() {
                let items: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
                out.push(PipingIssue {
                    kind,
                    message: format!("{label}: {}", items.join(", ")),
                    items,
                });
            }
        };

    push_strings(
        &mut out,
        PipingIssueKind::MissingInput,
        &src.missing_inputs,
        "Missing required inputs",
    );
    if let Some(ref case_name) = src.empty_weight_case {
        out.push(PipingIssue {
            kind: PipingIssueKind::EmptyWeightCase,
            items: vec![case_name.clone()],
            message: format!("Sustained weight case has no gravity loads: {case_name}"),
        });
    }
    push_strings(
        &mut out,
        PipingIssueKind::DefaultAlpha,
        &src.default_alpha_materials,
        "Materials using default thermal expansion coefficient",
    );
    push_strings(
        &mut out,
        PipingIssueKind::TemperatureDrift,
        &src.temperature_drift,
        "Operating temperature outside material table range",
    );
    push_ids(
        &mut out,
        PipingIssueKind::NoPipe,
        &src.members_without_pipe,
        "Members missing pipe specification",
    );
    push_ids(
        &mut out,
        PipingIssueKind::JunctionOutOfRange,
        &src.junctions_out_of_range,
        "Junctions with unverified stress intensification factors (SIFs)",
    );
    push_ids(
        &mut out,
        PipingIssueKind::JunctionUndeclared,
        &src.junctions_undeclared,
        "Branch junctions with undeclared fitting type",
    );
    push_strings(
        &mut out,
        PipingIssueKind::FlangeUndeclared,
        &src.flanges_undeclared,
        "Flange joints with undeclared type",
    );
    push_ids(
        &mut out,
        PipingIssueKind::SupportSkipped,
        &src.skipped_supports,
        "Supports skipped during model compilation",
    );
    push_ids(
        &mut out,
        PipingIssueKind::FittingSkipped,
        &src.skipped_fittings,
        "Bends or fittings skipped during model compilation",
    );
    push_strings(
        &mut out,
        PipingIssueKind::OccasionalLeftOut,
        &src.occasional_left_out,
        "Occasional load cases omitted from code check",
    );
    if src.line_edited {
        out.push(PipingIssue {
            kind: PipingIssueKind::LineEdited,
            items: Vec::new(),
            message: "Structural model was edited outside the piping line generator".into(),
        });
    }
    if src.outdated {
        out.push(PipingIssue {
            kind: PipingIssueKind::Outdated,
            items: Vec::new(),
            message: "Results are outdated relative to the current piping model".into(),
        });
    }
    push_strings(
        &mut out,
        PipingIssueKind::Unsolved,
        &src.unsolved_cases,
        "Load cases failed to solve or converge",
    );
    push_strings(
        &mut out,
        PipingIssueKind::Contradiction,
        &src.contradictions,
        "Held-support state contradictions require engineering review",
    );
    push_strings(
        &mut out,
        PipingIssueKind::SupportFrozen,
        &src.frozen_supports,
        "Contact supports frozen before equilibrium settled",
    );
    push_strings(
        &mut out,
        PipingIssueKind::NozzleAxis,
        &src.nozzles_without_axis,
        "Equipment nozzles missing a unique pipe axis",
    );
    push_ids(
        &mut out,
        PipingIssueKind::PressureThicknessFailed,
        &src.pressure_thickness_failed,
        "Edges failing ASME B31.3 §304.1.2 pressure design wall thickness",
    );
    push_ids(
        &mut out,
        PipingIssueKind::TemperatureOutOfRange,
        &src.temperature_out_of_range,
        "Edges outside the material temperature limits at installation or in operation",
    );
    push_strings(
        &mut out,
        PipingIssueKind::Api610Failed,
        &src.api610_failed,
        "Pumps failing API 610 allowable nozzle loads",
    );
    push_strings(
        &mut out,
        PipingIssueKind::Api610Unevaluated,
        &src.api610_unevaluated,
        "Pumps whose API 610 nozzle loads could not be evaluated",
    );
    if src.uncertified_linear {
        out.push(PipingIssue {
            kind: PipingIssueKind::UncertifiedLinear,
            items: Vec::new(),
            message: "Linear 3D solve was not interval-certified despite certifyLinear=true".into(),
        });
    }
    push_strings(
        &mut out,
        PipingIssueKind::SolverReview,
        &src.solver_review,
        "Structural solver warnings to review before sign-off: the numbers may not hold for this model",
    );
    push_strings(
        &mut out,
        PipingIssueKind::LowModalMass,
        &src.low_modal_mass_axes,
        "Modal analysis below target cumulative mass participation",
    );
    push_ids(
        &mut out,
        PipingIssueKind::NoVerdict,
        &src.nodes_without_verdict,
        "Nodes or edges without a code verdict",
    );

    out
}

/// Evaluates the overall sign-off verdict from per-edge/node pass flags and open issues.
///
/// - Any `Some(false)` yields `Fail` (additional data can only add to a failure).
/// - Otherwise, empty results, any `None`, or any open issue yields `Incomplete`.
/// - Only non-empty results where every check is `Some(true)` and `issues` is empty yield `Pass`.
pub fn piping_verdict(edge_passed: &[Option<bool>], issues: &[PipingIssue]) -> PipingVerdict {
    if edge_passed.contains(&Some(false)) {
        return PipingVerdict::Fail;
    }
    if edge_passed.is_empty()
        || !issues.is_empty()
        || edge_passed.iter().any(|&p| p != Some(true))
    {
        return PipingVerdict::Incomplete;
    }
    PipingVerdict::Pass
}

/// Filters contact held-state contradictions down to those that block sign-off.
///
/// A sustained load case solved on its hot operating support configuration with a
/// support held open that gravity alone would close represents ASME B31.3's sustained
/// check with the thermally lifted support removed and is intentionally non-blocking.
/// Every other contradiction blocks sign-off.
pub fn blocking_contradictions(
    contradictions: &[String],
    sustained_case_ids: &BTreeSet<usize>,
) -> Vec<String> {
    contradictions
        .iter()
        .filter(|c| {
            let is_expected_lifted_sus = parse_leading_case_id(c)
                .is_some_and(|cid| sustained_case_ids.contains(&cid) && c.contains("held open"));
            !is_expected_lifted_sus
        })
        .cloned()
        .collect()
}

/// Parses a contact-solver held-state contradiction string back into its structured fields.
///
/// Matches the Stabileo / Dedaliano diagnostic format:
/// `Case <id>: (gap|element) <id> is held <state> but (the result|its force <val>) says <state>.`
pub fn read_contradiction(c: &str) -> Option<ParsedContradiction> {
    let body = c.strip_prefix("Case ")?.strip_suffix('.')?;
    let (case_str, rest) = body.split_once(": ")?;
    let case_id = parse_strict_usize(case_str)?;

    let (is_gap, after_kind) = if let Some(r) = rest.strip_prefix("gap ") {
        (true, r)
    } else {
        let r = rest.strip_prefix("element ")?;
        (false, r)
    };

    let (target_str, after_held) = after_kind.split_once(" is held ")?;
    let target_id = parse_strict_usize(target_str)?;

    let (held_str, after_but) = after_held.split_once(" but ")?;
    let says_str = if let Some(s) = after_but.strip_prefix("the result says ") {
        s
    } else {
        let after_force = after_but.strip_prefix("its force ")?;
        let (force_tok, s) = after_force.split_once(" says ")?;
        if force_tok.is_empty() || force_tok.chars().any(char::is_whitespace) {
            return None;
        }
        s
    };

    let held = parse_held_word(held_str)?;
    let says = parse_held_word(says_str)?;

    Some(ParsedContradiction {
        case_id,
        gap_id: is_gap.then_some(target_id),
        element_id: (!is_gap).then_some(target_id),
        held,
        says,
    })
}

/// Groups frozen contact gaps across load-case runs by pipe `NodeId`, deduplicating
/// case IDs per node and returning nodes sorted by ascending `NodeId`.
pub fn frozen_supports(
    runs: &[(usize, Vec<usize>)],
    node_of_gap: impl Fn(usize) -> Option<NodeId>,
) -> Vec<(NodeId, Vec<usize>)> {
    let mut by_node: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();
    for (case_id, frozen_gaps) in runs {
        for &gap_id in frozen_gaps {
            let Some(node_id) = node_of_gap(gap_id) else {
                continue;
            };
            let cases = by_node.entry(node_id).or_default();
            if !cases.contains(case_id) {
                cases.push(*case_id);
            }
        }
    }
    by_node.into_iter().collect()
}

/// Automatically audits a solved [`PipingNetwork`] + [`crate::StressResult`] pair against
/// completeness, convergence, wall-thickness, contact stability, and linear certification
/// requirements, returning an [`EngineeringAuditReport`]. Pass the same effective
/// options as the stress solve, including any overrides derived by coupled analysis.
pub fn audit_stress_result(
    net: &PipingNetwork,
    result: &crate::StressResult,
    opts: &crate::StressOptions,
) -> EngineeringAuditReport {
    let mut src = IssueSources {
        junctions_out_of_range: result.unverified_sif_nodes.iter().copied().collect(),
        skipped_fittings: result.ignored_bends_for_review().into_iter().collect(),
        outdated: result.network_fingerprint.is_some() && !result.matches_network(net),
        ..Default::default()
    };
    if result.network_fingerprint.is_none() {
        src.missing_inputs.push("Missing solve network fingerprint. Recalculate the model.".into());
    }
    if result.options_fingerprint.is_none() {
        src.missing_inputs.push("Missing stress options fingerprint. Recalculate the model.".into());
    }

    if net.nodes.is_empty() {
        src.missing_inputs.push("No nodes defined".into());
    }
    if net.edges.is_empty() {
        src.missing_inputs.push("No piping edges defined".into());
    }
    if net.conditions.is_empty() {
        src.missing_inputs
            .push("No operating conditions defined".into());
    }
    if !net.nodes.is_empty()
        && net
            .nodes
            .iter()
            .all(|n| matches!(n.support, SupportKind::Free))
    {
        src.missing_inputs.push("No pipe supports defined".into());
    }

    if !result.converged {
        src.unsolved_cases
            .push("Stress analysis did not converge".into());
    }

    src.solver_review = result
        .solver_diagnostics
        .iter()
        .filter(|d| d.needs_review())
        .map(crate::SolverDiagnostic::summary)
        .collect();
    if !result.ranges_verified_for(net)
        && !result.solver_diagnostics.iter().any(crate::SolverDiagnostic::is_unverified_range)
    {
        src.solver_review.push("Missing or inconsistent operating range verification. Recalculate the model.".into());
    }
    src.uncertified_linear = !result.used_nonlinear_contact
        && opts.certify_linear && !result.certificate.linear_certified;

    // Inspect solver and compiler warnings for contact instabilities, contradictions, and skipped fittings.
    for w in &result.warnings {
        let lower = w.to_ascii_lowercase();
        if read_contradiction(w).is_some()
            || lower.contains("contradict")
            || lower.contains(" is held ")
        {
            src.contradictions.push(w.clone());
        } else if lower.contains("frozen")
            || lower.contains("oscillat")
            || lower.contains("did not settle")
        {
            src.frozen_supports.push(w.clone());
        }
    }

    // Map solved edge results back to every edge in the piping network.
    let edge_map: BTreeMap<usize, &crate::EdgeStressResult> =
        result.edges.iter().map(|e| (e.edge_id, e)).collect();

    let mut edge_passed: Vec<Option<bool>> = Vec::with_capacity(net.edges.len());
    for edge in &net.edges {
        match edge_map.get(&edge.id) {
            Some(esr) => {
                if !esr.pressure_thickness_ok {
                    src.pressure_thickness_failed.push(edge.id);
                }
                if !esr.temperature_within_limits {
                    src.temperature_out_of_range.push(edge.id);
                }
                let finite = esr.sl_ratio.is_finite()
                    && esr.se_ratio.is_finite()
                    && esr.governing_ratio.is_finite();
                if !finite {
                    src.nodes_without_verdict.push(edge.id);
                }
                edge_passed.push(if !esr.wall_and_temperature_ok() {
                    Some(false)
                } else {
                    finite.then_some(esr.governing_ratio <= 1.0)
                });
            }
            None => {
                src.nodes_without_verdict.push(edge.id);
                edge_passed.push(None);
            }
        }
    }

    for pump in &result.pump_checks {
        let ratio = pump.ratio.map_or("n/a".to_string(), |r| format!("{r:.3}"));
        match pump.passed {
            Some(false) => src
                .api610_failed
                .push(format!("{} (ratio {ratio}, basis {:?})", pump.label, pump.basis)),
            None => src.api610_unevaluated.push(pump.label.clone()),
            Some(true) => {}
        }
    }

    let mut issues = piping_issues(&src);
    if result.options_fingerprint.is_some() && !result.matches_options(opts) {
        issues.push(PipingIssue {
            kind: PipingIssueKind::Outdated,
            items: Vec::new(),
            message: "The stress options differ from those used in the solve. Recalculate the model.".into(),
        });
    }
    // The numerical pass flag is necessary, not sufficient. Displacement certification alone
    // does not bound stress (e.g. OPE without SUS, or a sliding contact state).
    if !src.uncertified_linear && result.converged && result.max_ratio <= 1.0 {
        let cert = &result.certificate;
        let reason = match cert.max_ratio_upper_bound {
            _ if !opts.certify_linear => Some("Certification was disabled; enable certifyLinear for sign-off.".into()),
            _ if !cert.linear_certified => Some(format!("Stress solve not certified: {}", cert.note)),
            None => Some(format!("Missing certified stress ratio bound. {}", cert.note)),
            Some(ub) if !ub.is_finite() || ub < result.max_ratio => Some("Invalid stress ratio bound.".into()),
            Some(ub) if ub > 1.0 => Some(format!(
                "Stress ratio {} is within 1.0 but the certified upper bound {ub} exceeds it; compliance is not established.",
                result.max_ratio
            )),
            Some(_) => None,
        };
        if let Some(message) = reason {
            issues.push(PipingIssue { kind: PipingIssueKind::StressRatioUnverified, items: vec![], message });
        }
    }
    if !result.bilinear_screens.is_empty() {
        issues.push(PipingIssue {
            kind: PipingIssueKind::NoVerdict,
            items: net.stress_data.bilinear_stops.keys().map(|id| format!("N{id}")).collect(),
            message: if result.bilinear_screens.iter().any(|s| s.backbone.is_some()) {
                crate::bilinear::LIMITATION
            } else {
                crate::BILINEAR_LIMITATION
            }.into(),
        });
    }
    // A future solver check must never be silently signed off if its reason is not mapped yet.
    if (!result.passed || !result.max_ratio.is_finite()) && issues.is_empty()
        && !edge_passed.contains(&Some(false))
    {
        issues.push(PipingIssue {
            kind: PipingIssueKind::NoVerdict,
            items: vec![],
            message: "The stress solver did not return a passing result. Review its diagnostics.".into(),
        });
    }
    let verdict = if !src.api610_failed.is_empty() || result.max_ratio > 1.0 {
        PipingVerdict::Fail
    } else {
        piping_verdict(&edge_passed, &issues)
    };
    let signable = verdict == PipingVerdict::Pass;

    let summary = match verdict {
        PipingVerdict::Pass => format!(
            "PASS (signable): {} edge(s) checked, max stress ratio {:.3}, 0 open issues.",
            edge_passed.len(),
            result.max_ratio
        ),
        PipingVerdict::Fail => format!(
            "FAIL (not signable): {} edge(s) checked, max stress ratio {:.3}, {} open issue(s).",
            edge_passed.len(),
            result.max_ratio,
            issues.len()
        ),
        PipingVerdict::Incomplete => format!(
            "INCOMPLETE (not signable): {} edge(s) checked, max stress ratio {:.3}, {} open issue(s) blocking sign-off.",
            edge_passed.len(),
            result.max_ratio,
            issues.len()
        ),
    };

    EngineeringAuditReport {
        verdict,
        signable,
        issues,
        summary,
    }
}

fn parse_strict_usize(s: &str) -> Option<usize> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<usize>().ok()
}

fn parse_leading_case_id(s: &str) -> Option<usize> {
    let rest = s.strip_prefix("Case ")?;
    let (digits, _) = rest.split_once(':')?;
    parse_strict_usize(digits)
}

/// Compatibility with the node diagnostics emitted before typed static bend results.
pub fn ignored_bend_warning_node(s: &str) -> Option<usize> {
    let id = parse_leading_node_id(s)?;
    let lower = s.to_ascii_lowercase();
    (lower.contains("bend radius") && (lower.contains("ignored") || lower.contains("falling back")))
        .then_some(id)
}

fn parse_leading_node_id(s: &str) -> Option<usize> {
    let rest = s.strip_prefix("Node ")?;
    let (digits, _) = rest.split_once(':')?;
    parse_strict_usize(digits)
}

fn parse_held_word(w: &str) -> Option<HeldWord> {
    match w {
        "closed" | "active" => Some(HeldWord::Closed),
        "open" | "inactive" => Some(HeldWord::Open),
        "stuck" => Some(HeldWord::Stuck),
        "sliding" | "sliding forwards" | "sliding backwards" => Some(HeldWord::Sliding),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{solve_stress, StressOptions, StressResult};
    use piping_ir::{
        EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
        PipingNode, SupportKind,
    };

    fn sample_network(with_conditions: bool) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        PipingNetwork {
            version: 1,
            name: "audit-line".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: if with_conditions {
                vec![OperatingCondition {
                    id: "OPE1".into(),
                    name: "Mild".into(),
                    temperature_c: 60.0,
                    pressure_pa: 1_000_000.0,
                    cycles: 7_000,
                }]
            } else {
                vec![]
            },
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("A1".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 10.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("MID".into()),
                    position: [2.5, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("A2".into()),
                    position: [5.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 1,
                    name: Some("P1".into()),
                    from: 1,
                    to: 2,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".into(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".into(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("P2".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".into(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".into(),
                },
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    fn passing_result(net: &PipingNetwork, opts: &StressOptions) -> StressResult {
        let res = solve_stress(net, opts).expect("passing baseline stress solve");
        assert!(res.converged && res.passed && res.certificate.linear_certified);
        res
    }

    #[test]
    fn certified_linear_solve_bounds_the_stress_ratio_from_above() {
        let net = sample_network(true);
        let res = passing_result(&net, &StressOptions::default());
        let ub = res
            .certificate
            .max_ratio_upper_bound
            .expect("certified SUS and OPE give a stress-ratio bound");
        assert!(ub >= res.max_ratio, "bound {ub} below ratio {}", res.max_ratio);
        // The bound covers floating-point error only, so it hugs the computed ratio.
        assert!(ub - res.max_ratio <= 1e-6 * res.max_ratio.max(1e-3), "bound {ub} too loose for {}", res.max_ratio);
        for e in &res.edges {
            let eub = e.governing_ratio_upper_bound.expect("every edge bounded");
            assert!(eub >= e.governing_ratio && eub <= ub);
        }

        let uncertified = solve_stress(
            &net,
            &StressOptions {
                certify_linear: false,
                ..StressOptions::default()
            },
        )
        .unwrap();
        assert!(uncertified.certificate.max_ratio_upper_bound.is_none());
        assert!(uncertified.edges.iter().all(|e| e.governing_ratio_upper_bound.is_none()));
    }

    #[test]
    fn verdict_precedence_fail_over_incomplete_over_pass() {
        let issue = PipingIssue {
            kind: PipingIssueKind::Outdated,
            items: vec![],
            message: "Outdated".into(),
        };

        assert_eq!(piping_verdict(&[Some(true), Some(true)], &[]), PipingVerdict::Pass);
        assert_eq!(
            piping_verdict(&[Some(true), Some(true)], std::slice::from_ref(&issue)),
            PipingVerdict::Incomplete
        );
        assert_eq!(piping_verdict(&[Some(true), None], &[]), PipingVerdict::Incomplete);
        assert_eq!(piping_verdict(&[], &[]), PipingVerdict::Incomplete);
        // Any false fails even when open issues or None verdicts exist.
        assert_eq!(
            piping_verdict(&[Some(true), Some(false), None], &[issue]),
            PipingVerdict::Fail
        );
    }

    #[test]
    fn read_contradiction_parses_all_variants() {
        let c1 = "Case 2: gap 5 is held open but the result says closed.";
        assert_eq!(
            read_contradiction(c1),
            Some(ParsedContradiction {
                case_id: 2,
                gap_id: Some(5),
                element_id: None,
                held: HeldWord::Open,
                says: HeldWord::Closed,
            })
        );

        let c2 = "Case 4: element 11 is held active but its force -12.3kN says inactive.";
        assert_eq!(
            read_contradiction(c2),
            Some(ParsedContradiction {
                case_id: 4,
                gap_id: None,
                element_id: Some(11),
                held: HeldWord::Closed,
                says: HeldWord::Open,
            })
        );

        let c3 = "Case 7: gap 9 is held stuck but the result says sliding forwards.";
        assert_eq!(
            read_contradiction(c3),
            Some(ParsedContradiction {
                case_id: 7,
                gap_id: Some(9),
                element_id: None,
                held: HeldWord::Stuck,
                says: HeldWord::Sliding,
            })
        );

        assert_eq!(read_contradiction("Unrelated solver warning."), None);
    }

    #[test]
    fn blocking_contradictions_exempts_only_sustained_held_open() {
        let contradictions = vec![
            "Case 1: gap 3 is held open but the result says closed.".into(),
            "Case 1: gap 4 is held closed but the result says open.".into(),
            "Case 2: gap 3 is held open but the result says closed.".into(),
        ];
        let mut sus = BTreeSet::new();
        sus.insert(1);

        let blocking = blocking_contradictions(&contradictions, &sus);
        assert_eq!(blocking.len(), 2);
        assert_eq!(blocking[0], contradictions[1]);
        assert_eq!(blocking[1], contradictions[2]);
    }

    #[test]
    fn frozen_supports_groups_deduplicates_and_sorts_by_node() {
        let runs = vec![
            (1, vec![10, 11]),
            (2, vec![10, 20]),
            (3, vec![99]), // unmapped gap ignored
        ];
        let grouped = frozen_supports(&runs, |gid| match gid {
            10 | 11 => Some(5),
            20 => Some(2),
            _ => None,
        });

        assert_eq!(grouped, vec![(2, vec![2]), (5, vec![1, 2])]);
    }

    #[test]
    fn audit_needs_a_ratio_bound_not_just_certified_displacements() {
        let net = sample_network(true);
        let opts = StressOptions::default();
        let disabled = StressOptions { certify_linear: false, ..opts.clone() };
        let unbounded = solve_stress(&net, &disabled).unwrap();
        assert!(unbounded.passed);
        let audit = audit_stress_result(&net, &unbounded, &disabled);
        assert_eq!(audit.verdict, PipingVerdict::Incomplete);
        assert!(!audit.signable);

        let mut result = passing_result(&net, &opts);
        result.max_ratio = 0.999_999;
        result.edges[0].governing_ratio = result.max_ratio;
        for contact in [false, true] {
            result.used_nonlinear_contact = contact;
            for ub in [None, Some(1.000_001), Some(f64::NAN), Some(0.9)] {
                result.certificate.max_ratio_upper_bound = ub;
                let audit = audit_stress_result(&net, &result, &opts);
                assert_eq!(audit.verdict, PipingVerdict::Incomplete, "{contact} {ub:?}");
                assert!(!audit.signable);
                assert!(audit.issues.iter().any(|i| i.kind == PipingIssueKind::StressRatioUnverified));
            }
            result.certificate.max_ratio_upper_bound = Some(1.0);
            assert!(audit_stress_result(&net, &result, &opts).signable);
        }
        result.certificate.max_ratio_upper_bound = None;
        result.edges[0].temperature_within_limits = false;
        result.passed = false;
        assert_eq!(audit_stress_result(&net, &result, &opts).verdict, PipingVerdict::Fail);
    }

    #[test]
    fn a_passing_result_cannot_follow_an_edit_with_unchanged_ids() {
        let net = sample_network(true);
        let opts = StressOptions::default();
        let solved = passing_result(&net, &opts);
        assert!(audit_stress_result(&net, &solved, &opts).signable);
        let mut pressure = net.clone();
        pressure.conditions[0].pressure_pa = 40_000_000.;
        let mut load = net.clone();
        load.nodes[1].external_load_kn = Some([0., 0., -300., 0., 0., 0.]);
        let mut geometry = net.clone();
        geometry.nodes[1].position[0] = 25.;
        geometry.nodes[2].position[0] = 50.;
        for model in [pressure, load, geometry] {
            assert!(solved.ranges_verified_for(&model)); // IDs alone still match.
            let stale = audit_stress_result(&model, &solved, &opts);
            assert!(!stale.signable);
            assert_eq!(stale.verdict, PipingVerdict::Incomplete);
            assert!(stale.issues.iter().any(|i| i.kind == PipingIssueKind::Outdated));
            let fresh = solve_stress(&model, &opts).unwrap();
            assert!(fresh.matches_network(&model));
            assert!(fresh.max_ratio > 1.);
            assert_eq!(audit_stress_result(&model, &fresh, &opts).verdict, PipingVerdict::Fail);
            assert_eq!(audit_stress_result(&net, &fresh, &opts).verdict, PipingVerdict::Fail);
        }
    }

    #[test]
    fn audit_requires_the_effective_stress_options_even_on_the_same_network() {
        let net = sample_network(true);
        let mut opts = StressOptions::default();
        let mut solved = passing_result(&net, &opts);
        assert!(solved.matches_options(&opts));
        opts.edge_pressures_pa.extend([(1, 40_000_000.), (2, 40_000_000.)]);
        assert!(solved.matches_network(&net));
        let stale = audit_stress_result(&net, &solved, &opts);
        assert!(!stale.signable);
        assert_eq!(stale.verdict, PipingVerdict::Incomplete);
        assert!(stale.issues.iter().any(|i| i.kind == PipingIssueKind::Outdated));
        let fresh = solve_stress(&net, &opts).unwrap();
        assert!(fresh.matches_options(&opts));
        assert_eq!(audit_stress_result(&net, &fresh, &opts).verdict, PipingVerdict::Fail);

        opts.edge_pressures_pa.clear();
        opts.span_mesh_hz = Some(10.);
        assert!(!solved.matches_options(&opts));
        opts.span_mesh_hz = None;
        opts.review_geometry.plain.insert(2);
        assert!(!solved.matches_options(&opts));
        solved.options_fingerprint = None;
        assert!(!audit_stress_result(&net, &solved, &StressOptions::default()).signable);
    }

    #[test]
    fn network_identity_survives_json_and_legacy_results_need_a_fresh_solve() {
        let opts = StressOptions::default();
        let mut net = sample_network(true);
        let result = passing_result(&net, &opts);
        let mut json = serde_json::to_value(&result).unwrap();
        let restored: StressResult = serde_json::from_value(json.clone()).unwrap();
        assert!(audit_stress_result(&net, &restored, &opts).signable);
        json.as_object_mut().unwrap().remove("networkFingerprint").unwrap();
        let legacy = serde_json::from_value(json).unwrap();
        let audit = audit_stress_result(&net, &legacy, &opts);
        assert_eq!(audit.verdict, PipingVerdict::Incomplete);
        assert!(!audit.signable);
        assert!(audit.issues.iter().any(|i| i.kind == PipingIssueKind::MissingInput));

        let ambient = sample_network(false);
        assert!(solve_stress(&ambient, &opts).unwrap().matches_network(&ambient));
        let mut second = net.conditions[0].clone();
        second.id = "SECOND".into();
        net.conditions.push(second);
        net.stress_data.corrosion_allowance_m = Some(0.0001);
        let multi = solve_stress(&net, &opts).unwrap();
        let roundtrip = serde_json::from_str(&serde_json::to_string(&net).unwrap()).unwrap();
        assert!(multi.matches_network(&roundtrip));
        net.stress_data.corrosion_allowance_m = None;
        assert!(!multi.matches_network(&net));
        net = roundtrip;
        net.conditions[1].pressure_pa += 1.;
        assert!(!multi.matches_network(&net));
    }

    #[test]
    fn a_certified_single_solve_cannot_sign_off_an_added_condition() {
        let mut net = sample_network(true);
        let opts = StressOptions::default();
        let mut result = passing_result(&net, &opts);
        assert!(audit_stress_result(&net, &result, &opts).signable);
        let mut added = net.conditions[0].clone();
        added.id = "SECOND".into();
        added.pressure_pa += 100_000.;
        net.conditions.push(added);
        let audit = audit_stress_result(&net, &result, &opts);
        assert!(!audit.signable);
        assert_eq!(audit.verdict, PipingVerdict::Incomplete);
        assert!(audit.issues.iter().any(|i| i.message.contains("operating range")));
        result.max_ratio = 1.2;
        assert_eq!(audit_stress_result(&net, &result, &opts).verdict, PipingVerdict::Fail);
    }

    #[test]
    fn audit_cannot_override_a_negative_solver_verdict() {
        let net = sample_network(true);
        let opts = StressOptions::default();
        let mut result = passing_result(&net, &opts);
        result.passed = false;
        let audit = audit_stress_result(&net, &result, &opts);
        assert_eq!(audit.verdict, PipingVerdict::Incomplete);
        assert!(!audit.signable && !audit.issues.is_empty());
    }

    #[test]
    fn audit_stress_result_covers_pass_fail_and_incomplete_paths() {
        let net = sample_network(true);
        let opts = StressOptions::default();

        // 1. Clean certified passing result -> Pass & signable
        let ok_res = passing_result(&net, &opts);
        let report_pass = audit_stress_result(&net, &ok_res, &opts);
        assert_eq!(report_pass.verdict, PipingVerdict::Pass);
        assert!(report_pass.signable);
        assert!(report_pass.issues.is_empty());

        let mut fail_res = ok_res.clone();
        fail_res.unverified_sif_nodes.insert(2);
        let review = audit_stress_result(&net, &fail_res, &opts);
        assert_eq!(review.verdict, PipingVerdict::Incomplete);
        assert!(!review.signable);
        assert_eq!(review.issues[0].kind, PipingIssueKind::JunctionOutOfRange);

        // 2. An actual failure still takes precedence over the unverified junction.
        fail_res.edges[0].governing_ratio = 1.15;
        fail_res.max_ratio = 1.15;
        fail_res.passed = false;
        let report_fail = audit_stress_result(&net, &fail_res, &opts);
        assert_eq!(report_fail.verdict, PipingVerdict::Fail);
        assert!(!report_fail.signable);

        // 3. Pressure thickness failed -> Fail with PressureThicknessFailed issue
        let mut thick_res = ok_res.clone();
        thick_res.edges[0].pressure_thickness_ok = false;
        thick_res.passed = false;
        let report_thick = audit_stress_result(&net, &thick_res, &opts);
        assert_eq!(report_thick.verdict, PipingVerdict::Fail);
        assert!(report_thick
            .issues
            .iter()
            .any(|i| i.kind == PipingIssueKind::PressureThicknessFailed));

        // 4. Uncertified linear solve -> Incomplete & not signable
        let mut uncert_res = ok_res.clone();
        uncert_res.certificate.linear_certified = false;
        let report_uncert = audit_stress_result(&net, &uncert_res, &opts);
        assert_eq!(report_uncert.verdict, PipingVerdict::Incomplete);
        assert!(!report_uncert.signable);
        assert!(report_uncert
            .issues
            .iter()
            .any(|i| i.kind == PipingIssueKind::UncertifiedLinear));

        // 5. Missing operating conditions + frozen support warning -> Incomplete
        let net_no_cond = sample_network(false);
        let mut warn_res = ok_res;
        warn_res
            .warnings
            .push("OPE: gap 2 frozen due to oscillation".into());
        let report_inc = audit_stress_result(&net_no_cond, &warn_res, &opts);
        assert_eq!(report_inc.verdict, PipingVerdict::Incomplete);
        assert!(report_inc
            .issues
            .iter()
            .any(|i| i.kind == PipingIssueKind::MissingInput));
        assert!(report_inc
            .issues
            .iter()
            .any(|i| i.kind == PipingIssueKind::SupportFrozen));
    }
}
